/**
 * "Arlo, …" written in the meeting chat: whether one chat message is a
 * request to Arlo, and what is asked.
 *
 * A message is a request when, after cleaning, it begins with the name as an
 * address and more text follows (any case):
 *   "Arlo, …"       the name and a comma (spaces may stand before the comma);
 *   "@Arlo …"       "@Arlo" and a space or a comma;
 *   "hey Arlo …"    "hey", "hi", "ok" or "okay", the name (with or without
 *                   "@"), and a space or a comma.
 * What follows is the request: one line of plain text of 1 to 500 characters
 * that begins with a letter, a digit or an emoji.
 *
 * Never a request:
 *   - the name and then a word, without a comma ("Arlo has started taking
 *     notes", "Arlo will post the notes", "Arlo summarize this"): in writing
 *     that is how people talk about Arlo, and everyone in the meeting can
 *     write in the chat. The comma, the "@" or the greeting is what makes it
 *     an address;
 *   - a message that begins "Arlo:" (any case and spacing, a full-width colon
 *     too). That is the prefix of Arlo's own posts (CHAT_PREFIX,
 *     services/agent/texts.js), and they come back through the chat stream
 *     from the client of the owner who approved them: taken as a request,
 *     Arlo would answer itself. The same after the address, when the name
 *     stood alone on the first line ("Arlo,\nArlo: …");
 *   - a rest that begins with punctuation of any kind: a colon after any
 *     form of the address, a character that looks like one ("﹕", "∶", "꞉"),
 *     a dash, a bracket, a quotation mark;
 *   - a message that mentions Arlo later ("can someone ask Arlo, …"): the
 *     name must be the message's first word, not a sentence's;
 *   - talk about Arlo after "@Arlo" or a greeting ("@Arlo is …", "hey Arlo
 *     was …"), as in speech (services/agent/commandDetector.js);
 *   - the name alone, or with nothing after it that has a word;
 *   - a request of more than 500 characters: refused, not cut. What someone
 *     wrote is done as written or not at all.
 *
 * No model is asked whether a message is a request. The text is untrusted:
 * this module only finds and bounds it. It decides nothing about what may be
 * done, keeps nothing and logs nothing.
 */
const { cleanLine } = require('./texts');

// As long as a chat message is taken at all (routes/rtms.js)
const MAX_CHAT_TEXT_CHARS = 2000;
const MAX_CHAT_REQUEST_CHARS = 500;

// "Arlo:" at the start: Arlo's own post. The same form chatText() takes off a
// text before it is posted (OWN_PREFIX, services/agent/texts.js)
const OWN_POST = /^arlo\s*[:：]/iu;
// The same at the start of what follows the address, with the characters
// that look like a colon
const OWN_POST_AGAIN = /^arlo\s*[:：﹕∶꞉︓ː˸]/iu;
// The name as an address at the start, then more text: the name and a comma,
// or "@" or a greeting before the name and then a comma or a space.
// Groups 1 and 2: the comma, if any
const ADDRESS = /^(?:arlo\s*(,)\s*|(?:@|(?:hey|hi|ok|okay),?\s+@?)arlo(?:\s*(,)\s*|\s+))(?=\S)/iu;
// What a request begins with: a letter, a digit or an emoji (a flag too).
// Not a modifier letter: no word begins with one, and "ː" looks like a colon
const STARTS_AS_TEXT = /^(?!\p{Lm})[\p{L}\p{N}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
// "@Arlo is taking notes": about Arlo. "Arlo, is the timer running?": to Arlo
const ABOUT_ARLO = /^(?:is|was|isn't|wasn't|isn’t|wasn’t)(?![\p{L}\p{N}])/iu;
const HAS_WORD = /[\p{L}\p{N}]/u;

/** (text) -> the request, one clean line, or null when the message is not one. Never throws. */
function readChatRequest(text) {
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_CHAT_TEXT_CHARS) return null;
  // One line, nothing invisible: the patterns below then read what a person
  // would read. (A cleaned line is never longer than the text was, but for
  // NFC: twice the length is room for that, so nothing is cut here.)
  const line = cleanLine(text, MAX_CHAT_TEXT_CHARS * 2);
  if (line === null || OWN_POST.test(line)) return null;
  const address = ADDRESS.exec(line);
  if (address === null) return null;
  const rest = line.slice(address[0].length).trim();
  if (rest.length === 0 || rest.length > MAX_CHAT_REQUEST_CHARS) return null;
  if (!STARTS_AS_TEXT.test(rest) || !HAS_WORD.test(rest) || OWN_POST_AGAIN.test(rest)) return null;
  const comma = address[1] ?? address[2];
  if (comma === undefined && ABOUT_ARLO.test(rest)) return null;
  return rest;
}

module.exports = { readChatRequest, MAX_CHAT_REQUEST_CHARS, MAX_CHAT_TEXT_CHARS };
