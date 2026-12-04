/**
 * Every sentence Arlo's agent writes: what the record says it was asked and
 * did, what the approval sheet asks an owner, and what a panel is answered.
 * And the one place text bound for the meeting chat, or for the approval
 * sheet, is cleaned (chatText, cleanLine).
 *
 * The sentences are templates of this server. The only things filled in are a
 * tool call's arguments after validateToolCall() accepted them
 * (services/agent/tools.js). A model's own words are never a label, a
 * question or a button: text a model wrote that is to be posted is the
 * sheet's `body`, shown as what it is.
 *
 * What a panel is told Arlo is doing right now (STEPS, toolStep) is from this
 * file too, picked by where the run is; the one thing filled in is the name
 * of someone to admit or mute, cleaned and cut here.
 *
 * The emoji of a reaction is from this file as well (REACTIONS): a model
 * names one of six reactions, and never writes the character that is shown.
 *
 * An issue's number in a sentence is the one the tool table rebuilt
 * (lib/github.js); anything else is "an issue". Its URL and the repository
 * are in no sentence. The record, which everyone in the meeting reads, never
 * has the number: it says "an issue". The number is in what the owners see
 * (the sheet, the step) and in what the asker's own panel is answered.
 *
 * What Arlo is asked to do on GitHub (list, look up, create an issue) is in
 * the record without anything of GitHub's: no number, no title, no
 * repository. What GitHub answered goes to one owner's panel as a result
 * (services/agent/agent.js), never into a sentence of this file; the two
 * things of it in a sentence are the repository (the deployment's setting)
 * and a number the server rebuilt, and only in what that one owner is told.
 *
 * Saving the notes as a Zoom Doc (zoom_save_notes) is in the record without
 * the document's title or its link: both are the owner's, and everyone reads
 * the record. The title is on the sheet, which only owners see; the link goes
 * to the one owner who agreed, as a result. The one line Arlo writes for the
 * chat itself is DOC_LINK_LINE and that link, after an owner agreed to
 * exactly that on the sheet ("… and post its link in the meeting chat?").
 *
 * The choice sheet ("What should Arlo do?", when two or three things fit
 * what was asked) is built from this file alone: its question, and per
 * button the fixed `choice` text of a tool. A tool has one only when it is
 * fully said without arguments and posts nothing a model wrote; any other
 * tool is never a button. And when what was asked fits nothing that runs,
 * what Arlo says it found is from here too (NOT_RUNNING).
 *
 * Arlo posts no line of its own to the chat: not "I am busy", not "the host
 * declined". A line nobody approved is unapproved content; those outcomes are
 * in the record only.
 */

const { cleanName } = require('../../lib/displayName');
const { isIssueNumber } = require('../../lib/github');

// Never part of text that is shown or posted: control characters, invisible
// format characters (a direction override turns the text around it),
// private-use and unassigned characters, lone surrogates, line and paragraph
// separators. The joiners that names and emoji sequences need are allowed, as
// in lib/displayName.js. The tool table refuses an argument that has one
// (services/agent/tools.js); text a model wrote loses them here.
const NOT_IN_TEXT = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/u;
const NOT_IN_TEXT_ANYWHERE = new RegExp(NOT_IN_TEXT.source, 'gu');
// "Arlo:" at the start, any case, with or without spaces, a full-width colon too
const OWN_PREFIX = /^(?:arlo\s*[:：]\s*)+/iu;

const MAX_CHAT_ANSWER_CHARS = 500;
const MAX_CHAT_MESSAGE_CHARS = 300;
const MAX_SHEET_REQUEST_CHARS = 200;
const MAX_SHEET_NAME_CHARS = 60;

/** NFC, every line break and run of whitespace one space, no character of NOT_IN_TEXT, trimmed. */
function plainLine(value) {
  return value.normalize('NFC')
    .replace(/\s+/gu, ' ')
    .replace(NOT_IN_TEXT_ANYWHERE, '')
    .replace(/\s+/gu, ' ')
    .trim();
}

/** At most `max` characters: cut at a word where there is one, with an ellipsis, never ending in half an emoji. */
function cutAtWord(value, max) {
  if (value.length <= max) return value;
  let kept = value.slice(0, max - 1);
  const space = kept.lastIndexOf(' ');
  // A word that fills more than half of what is allowed is cut inside
  if (value[max - 1] !== ' ' && space >= max / 2) kept = kept.slice(0, space);
  return `${kept.replace(/[\uD800-\uDBFF]$/, '').trimEnd()}…`;
}

/**
 * One line of plain text of at most `max` characters, or null when nothing is
 * left: what someone asked, or a name, as the approval sheet shows it and as
 * the model that picks a tool gets it.
 */
function cleanLine(value, max) {
  if (typeof value !== 'string') return null;
  const line = cutAtWord(plainLine(value), max);
  return line.length > 0 ? line : null;
}

/**
 * Text as it may be posted to the meeting chat, or null when nothing is left:
 * one line of plain text (cleanLine), without an "Arlo:" of its own at the
 * start (the posted line gets the one prefix, so a second speaker line cannot
 * be faked), at most `max` characters. Cleaning a cleaned text changes nothing.
 */
function chatText(value, max) {
  if (typeof value !== 'string') return null;
  const text = cutAtWord(plainLine(value).replace(OWN_PREFIX, '').trim(), max);
  return text.length > 0 ? text : null;
}

// An answer that is not from the meeting (answer_general) is longer in the
// asker's own panel than in the chat, and keeps its lines there
const MAX_GENERAL_ANSWER_CHARS = 1200;
// The first words of a general answer in the meeting chat, so nobody takes it
// for something that was said or decided here. Arlo's own, never a model's
const GENERAL_PREFIX = 'From general knowledge: ';
// The same for an answer written after a web search: the server knows that
// one ran from OpenRouter's count, never from what the model wrote
const WEB_PREFIX = 'From a web search: ';

// A markdown link or image: its text is kept, where it points is not. Both
// parts bounded, so a long run of "[" costs little
const MARKDOWN_LINK = /!?\[([^\]\n]{0,300})\]\([^)\n]{0,500}\)/gu;
// Emphasis and code marks. A "*" with a digit or a space on both sides is a
// multiplication sign ("0.15 * 240", "12*12") and stays; a "_" inside a word
// ("snake_case") is part of the word and stays
const MARKDOWN_MARKS = /\*(?![ \d])|(?<![ \d])\*|(?<![\p{L}\p{N}])_+|_+(?![\p{L}\p{N}])|`/gu;
// What opens a heading, a quote or a list item at the start of a line. Not
// "1.": a number left at the start of a line is plain text
const LINE_MARKS = /^(?:\s*(?:#{1,6}|>+|[-+\u2022]\s))+\s*/u;
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/u;
// Taking a mark out can put an address together ("ht*tp://"): looked at again, this often at most
const MAX_PLAIN_PASSES = 5;
// More than a model is ever given room to write; what is beyond it is not looked at
const MAX_PLAIN_INPUT_CHARS = 4000;
// The endings a bare name is taken for an address by ("evil.com"). Not every
// ending there is: one that is also a word ("Node.js", "ends.It") would take
// ordinary text with it. A name with any ending and a path ("a.zz/b") is one too
const ADDRESS_ENDINGS = 'com|org|net|io|co|gov|edu|info|biz|app|dev|xyz|top|link|site|online|ru|cn|uk|de|fr|jp|ly';
const BARE_ADDRESS = new RegExp(`^(?:[\\p{L}\\p{N}-]+\\.)+(?:(?:${ADDRESS_ENDINGS})(?=$|[/:?#])|[\\p{L}]{2,}/)`, 'iu');
const MAIL_ADDRESS = /@[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)+/u;
const AROUND_A_WORD = /^[("'\[{<]+|[)"'\]}>.,;:!?]+$/gu;

/**
 * Whether a word (no space in it) is an address of some kind: anything with
 * "://", a "//" or "www." start, "mailto:" or "tel:", a mail address, or a
 * bare domain name. Such a word is dropped whole from a model's answer.
 */
function isAddress(word) {
  if (word.includes('://') || /^(?:mailto|tel):/iu.test(word) || MAIL_ADDRESS.test(word)) return true;
  const bare = word.replace(AROUND_A_WORD, '');
  return bare.startsWith('//') || /^www\./iu.test(bare) || /(?<![\p{L}\p{N}])www\./iu.test(bare) || BARE_ADDRESS.test(bare);
}
const withoutAddresses = (line) => line.split(' ').filter((word) => !isAddress(word)).join(' ');


/**
 * An answer a model wrote from what it knows (answer_general), rebuilt as
 * plain text of at most `max` characters, or null when nothing is left. The
 * model is told to write plain sentences; this holds whatever it wrote:
 *   - control and invisible characters are removed (NOT_IN_TEXT);
 *   - a markdown link "[text](address)" becomes its text;
 *   - "*" (but not one between two spaces: a multiplication sign), "_" and
 *     backticks are removed, and what opens a heading, a quote
 *     or a list item at the start of a line (a number and a dot stay: an
 *     answer may begin with one);
 *   - a word that is an address is dropped whole (isAddress: "://", "www.",
 *     "mailto:", a mail address, a bare domain name with a common ending or
 *     a path), also one that only appears once the marks are gone;
 *   - whitespace is one space within a line, and a line with nothing left is
 *     dropped. Lines stay lines: the asker's panel shows them; for the chat
 *     the text goes through chatText as well.
 * Cleaning a cleaned text changes nothing.
 */
function plainAnswer(value, max) {
  if (typeof value !== 'string') return null;
  // One pass: marks out, addresses out, spaces single. A line is done when a pass changes nothing
  const pass = (line) => withoutAddresses(line.replace(MARKDOWN_LINK, '$1').replace(MARKDOWN_MARKS, '').replace(LINE_MARKS, ''))
    .replace(/ +/gu, ' ').trim();
  const lines = value.slice(0, MAX_PLAIN_INPUT_CHARS).normalize('NFC').split(LINE_BREAK).map((raw) => {
    let line = raw.replace(/\s/gu, ' ').replace(NOT_IN_TEXT_ANYWHERE, '').replace(/ +/gu, ' ').trim();
    for (let turn = 0; turn < MAX_PLAIN_PASSES; turn += 1) {
      const next = pass(line);
      if (next === line) return line;
      line = next;
    }
    // Still changing after that many passes: built to get past the cleaning. Nothing of the line is kept
    return pass(line) === line ? line : '';
  }).filter((line) => line.length > 0);
  const text = cutAtWord(lines.join('\n'), max).trim();
  // Nothing anyone could read (marks, joiners): no answer
  return /[\p{L}\p{N}]/u.test(text) ? text : null;
}

/**
 * A general answer as the approval sheet shows it and as it is posted: the
 * fixed first words, then the answer as one line for the chat; at most 500
 * characters together. null when nothing is left of the answer. `searched`:
 * only `true` gives the words of a web search. A source is never part of it.
 */
function generalChatBody(value, searched = false) {
  const prefix = searched === true ? WEB_PREFIX : GENERAL_PREFIX;
  const text = chatText(value, MAX_CHAT_ANSWER_CHARS - prefix.length);
  return text === null ? null : `${prefix}${text}`;
}

/**
 * Per tool:
 *   asked(args)     the record while it waits, and when it was declined, ran out or failed
 *   done(args)      the record when it was done
 *   question(args)  the approval sheet's question. Text that will be posted is never in
 *                   it: that is the sheet's `body` (services/agent/agent.js)
 *   primary(args)   the sheet's button that agrees
 *   reply(args)     what the panel of someone who typed the request is answered when it is done
 *   choice()        only on a tool that is fully said without arguments and
 *                   without a body: its button on a choice sheet ("What should
 *                   Arlo do?", services/agent/agent.js askChoice). A tool
 *                   without it is never offered in a choice
 */
/**
 * The reactions Arlo can send, and the emoji each is shown as. The names are
 * what a model may pick from (the tool table's enum, services/agent/tools.js)
 * and what the panel is sent; the emoji is only ever taken from here.
 */
const REACTIONS = Object.freeze({
  thumbs_up: '\u{1F44D}',
  clap: '\u{1F44F}',
  heart: '\u2764\uFE0F',
  joy: '\u{1F602}',
  tada: '\u{1F389}',
  open_mouth: '\u{1F62E}',
});
const REACTION_NAMES = Object.freeze(Object.keys(REACTIONS));

/** The emoji of the reaction in a tool call's arguments, or null when it is not one of the table's. */
function reactionEmoji(args) {
  const name = args !== null && typeof args === 'object' ? args.reaction : null;
  return typeof name === 'string' && Object.prototype.hasOwnProperty.call(REACTIONS, name) ? REACTIONS[name] : null;
}
/** "a 👍 reaction", or "a reaction" for one that is not in the table (the tool table lets none through). */
const aReaction = (args) => (reactionEmoji(args) === null ? 'a reaction' : `a ${reactionEmoji(args)} reaction`);

/** The issue as it is shown: "issue #42" with the rebuilt number, or "an issue" for anything else. */
const AN_ISSUE = 'an issue';
const issueName = (args) => (args !== null && typeof args === 'object' && isIssueNumber(args.number) ? `issue #${args.number}` : AN_ISSUE);
/** Whether the share dialog is opened after the issue. */
const sharesToo = (args) => args !== null && typeof args === 'object' && args.share === true;

// A timer runs for whole minutes, from one to two hours
const TIMER_MIN_MINUTES = 1;
const TIMER_MAX_MINUTES = 120;
/** Whether this is a timer's length as the tool table gives it. */
const isTimerMinutes = (value) => Number.isInteger(value) && value >= TIMER_MIN_MINUTES && value <= TIMER_MAX_MINUTES;
/** "a 5 minute timer", or "a timer" for minutes that are not the tool table's (it lets none through). */
const aTimer = (args) => (args !== null && typeof args === 'object' && isTimerMinutes(args.minutes) ? `a ${args.minutes} minute timer` : 'a timer');

// Both reads of past Zoom meetings are recorded the same way while they wait or when they fail
const ZOOM_ASKED_TO_LOOK = 'Asked to look at past meetings';
const PAST_MEETINGS_TEXTS = Object.freeze({
  asked: () => ZOOM_ASKED_TO_LOOK,
  done: () => 'Answered from past meetings',
  // "your Zoom account": the owner who agrees is the one Zoom is asked as, and the one who gets the answer
  question: () => 'Look up your past Zoom meetings with your Zoom account? Only you see the answer.',
  primary: () => 'Look up',
  // The answer a model wrote from what Zoom returned (already cleaned and cut by the agent)
  reply: (args, result) => (result !== null && typeof result === 'object' && typeof result.answer === 'string' && result.answer.length > 0
    ? result.answer
    : 'Answered from your past meetings.'),
});
// Both reads of GitHub are recorded the same way while they wait or when they fail
const GITHUB_ASKED_TO_LOOK = 'Asked to look at GitHub issues';
// The repository in a connector's result: the deployment's own setting, as "owner/name"
const repoOf = (result) => (result !== null && typeof result === 'object' && typeof result.repo === 'string'
  && /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9_.-]{1,100}$/.test(result.repo) ? result.repo : null);

/**
 * What the sheet for a new GitHub issue shows, and so what is sent: the
 * title, and when there is a description a blank line and the description.
 * GitHub gets those two and nothing else (services/connectors/github.js).
 */
function issueSheetBody(args) {
  if (args === null || typeof args !== 'object' || typeof args.title !== 'string') return '';
  return typeof args.body === 'string' && args.body.length > 0 ? `${args.title}\n\n${args.body}` : args.title;
}

/** Whether the new Zoom Doc's link goes to the chat; otherwise it is opened with the share dialog. */
const docToChat = (args) => args !== null && typeof args === 'object' && args.then === 'chat';
// Saving the notes to Zoom Docs, as the record says it while it waits and when it was declined or ran out
const ZOOM_ASKED = 'Asked to save the notes to Zoom Docs';
// What is posted for a new Zoom Doc, before its link: one fixed sentence
const DOC_LINK_LINE = 'Meeting notes as a Zoom Doc: ';

// The sheet for text a model wrote (an answer, a summary): the text is the body
const POST_ANSWER_QUESTION = 'Post Arlo\'s answer in the meeting chat?';
const POST_ANSWER_PRIMARY = 'Post answer';

const TOOL_TEXTS = Object.freeze({
  answer_from_meeting: Object.freeze({
    asked: () => 'Asked a question',
    done: () => 'Answered a question',
    question: () => POST_ANSWER_QUESTION,
    primary: () => POST_ANSWER_PRIMARY,
    reply: () => 'Done: answered.',
  }),
  // A question about the world: the labels say that one was asked, never what,
  // and not whether the web was searched for it (nothing the meeting needs)
  answer_general: Object.freeze({
    asked: () => 'Asked a general question',
    done: () => 'Answered a general question',
    question: () => POST_ANSWER_QUESTION,
    primary: () => POST_ANSWER_PRIMARY,
    reply: () => 'Done: answered.',
  }),
  summarize_so_far: Object.freeze({
    asked: () => 'Asked for a summary',
    done: () => 'Summarized the meeting so far',
    question: () => POST_ANSWER_QUESTION,
    primary: () => POST_ANSWER_PRIMARY,
    reply: () => 'Done: summarized the meeting so far.',
  }),
  post_to_chat: Object.freeze({
    asked: () => 'Asked to post to chat',
    done: () => 'Posted to chat',
    // The message is the sheet's body: what the owner approves is what is posted
    question: () => 'Post this in the meeting chat?',
    primary: () => 'Post to chat',
    reply: () => 'Done: posted to chat.',
  }),
  admit_from_waiting_room: Object.freeze({
    asked: (args) => `Asked to admit ${args.name} from the waiting room`,
    done: (args) => `Admitted ${args.name} from the waiting room`,
    question: (args) => `Admit ${args.name} from the waiting room?`,
    primary: (args) => `Admit ${args.name}`,
    reply: (args) => `Done: admitted ${args.name} from the waiting room.`,
  }),
  share_notes: Object.freeze({
    asked: () => 'Asked to share the notes with everyone',
    done: () => 'Shared the notes with everyone',
    question: () => 'Share the notes with everyone in the meeting?',
    primary: () => 'Share notes',
    reply: () => 'Done: shared the notes with everyone.',
    choice: () => 'Share the notes with everyone',
  }),
  stop_sharing_notes: Object.freeze({
    asked: () => 'Asked to stop sharing the notes',
    done: () => 'Stopped sharing the notes',
    question: () => 'Stop sharing the notes with everyone? Notes that are open for everyone close too.',
    primary: () => 'Stop sharing',
    reply: () => 'Done: stopped sharing the notes.',
    choice: () => 'Stop sharing the notes',
  }),
  close_notes_for_everyone: Object.freeze({
    asked: () => 'Asked to close the notes for everyone',
    done: () => 'Closed the notes for everyone',
    question: () => 'Close the notes for everyone? They stay shared in Arlo.',
    primary: () => 'Close notes',
    reply: () => 'Done: closed the notes for everyone.',
    choice: () => 'Close the notes for everyone',
  }),
  invite_everyone: Object.freeze({
    asked: () => 'Asked to share the notes and invite everyone to open Arlo',
    done: () => 'Shared the notes and invited everyone to open Arlo',
    question: () => 'Share the notes and invite everyone to open Arlo?',
    primary: () => 'Share and invite',
    reply: () => 'Done: shared the notes and invited everyone to open Arlo.',
  }),
  open_notes_for_everyone: Object.freeze({
    asked: () => 'Asked to open the notes for everyone',
    done: () => 'Opened the notes for everyone',
    // "Your Arlo view": Zoom shows the panel of the owner who agrees to people without the app
    question: () => 'Open the notes for everyone in the meeting? Your Arlo view will be shared, and the notes stay shared until you stop sharing.',
    primary: () => 'Open notes',
    reply: () => 'Done: opened the notes for everyone.',
    choice: () => 'Open the notes for everyone',
  }),
  send_reaction: Object.freeze({
    asked: (args) => `Asked to send ${aReaction(args)}`,
    done: (args) => `Sent ${aReaction(args)}`,
    // "as you": it is sent from the panel of the owner who agrees, under their name
    question: (args) => `Send ${aReaction(args)} as you?`,
    primary: (args) => (reactionEmoji(args) === null ? 'Send reaction' : `Send ${reactionEmoji(args)}`),
    reply: (args) => `Done: sent ${aReaction(args)}.`,
  }),
  mute_participant: Object.freeze({
    asked: (args) => `Asked to mute ${args.name}`,
    done: (args) => `Muted ${args.name}`,
    question: (args) => `Mute ${args.name}?`,
    primary: () => 'Mute',
    reply: (args) => `Done: muted ${args.name}.`,
  }),
  set_timer: Object.freeze({
    asked: (args) => `Asked to start ${aTimer(args)}`,
    done: (args) => `Started ${aTimer(args)}`,
    // "for everyone": it counts down in Zoom's own meeting window
    question: (args) => `Start ${aTimer(args)} for everyone?`,
    primary: () => 'Start timer',
    reply: (args) => `Done: started ${aTimer(args)}.`,
  }),
  stop_timer: Object.freeze({
    asked: () => 'Asked to stop the timer',
    done: () => 'Stopped the timer',
    question: () => 'Stop the timer?',
    primary: () => 'Stop timer',
    reply: () => 'Done: stopped the timer.',
    choice: () => 'Stop the timer',
  }),
  stop_screen_share: Object.freeze({
    asked: () => 'Asked to stop the screen share',
    done: () => 'Stopped the screen share',
    // "your screen": it is the share of the owner who agrees that ends
    question: () => 'Stop sharing your screen?',
    primary: () => 'Stop sharing',
    reply: () => 'Done: stopped the screen share.',
    choice: () => 'Stop the screen share',
  }),
  open_issue: Object.freeze({
    // The record is read by everyone in the meeting: no number in it
    asked: () => 'Asked to open an issue',
    done: (args) => `Opened an issue${sharesToo(args) ? ' and opened the share dialog' : ''}`,
    // "your": it opens on the panel of the owner who agrees, and they pick what is shared
    question: (args) => `Open ${issueName(args)} in your browser${sharesToo(args) ? ' and share your screen' : ''}?`,
    primary: (args) => (sharesToo(args) ? 'Open and share' : 'Open'),
    reply: (args) => `Done: opened ${issueName(args)}${sharesToo(args) ? ' and opened the share dialog' : ''}.`,
  }),
  // The record is read by everyone in the meeting: nothing of GitHub's in it.
  // reply(args, result): `result` is what the connector rebuilt, for the one
  // owner whose GitHub was asked
  github_list_issues: Object.freeze({
    asked: () => GITHUB_ASKED_TO_LOOK,
    done: () => 'Listed GitHub issues',
    // "your GitHub account": the owner who agrees is the one GitHub is asked as
    question: () => 'Look up GitHub issues with your GitHub account?',
    primary: () => 'Look up',
    reply: (args, result) => {
      const repo = repoOf(result);
      const some = result !== null && typeof result === 'object' && Array.isArray(result.issues) && result.issues.length > 0;
      if (some) return repo === null ? 'Open issues:' : `Open issues in ${repo}:`;
      const filtered = args !== null && typeof args === 'object' && (Boolean(args.query) || Boolean(args.label));
      return `No ${filtered ? 'matching ' : ''}open issues${repo === null ? '' : ` in ${repo}`}.`;
    },
  }),
  github_get_issue: Object.freeze({
    asked: () => GITHUB_ASKED_TO_LOOK,
    done: () => 'Looked up a GitHub issue',
    question: (args) => (issueName(args) === AN_ISSUE ? 'Look up an issue with your GitHub account?' : `Look up ${issueName(args)} with your GitHub account?`),
    primary: () => 'Look up',
    reply: (args) => (issueName(args) === AN_ISSUE ? 'The issue:' : `Issue #${args.number}:`),
  }),
  github_create_issue: Object.freeze({
    asked: () => 'Asked to create a GitHub issue',
    done: () => 'Created a GitHub issue',
    // The title and the description are the sheet's body: what the owner approves is what is sent
    question: () => 'Create this GitHub issue as you?',
    primary: () => 'Create issue',
    reply: (args, result) => (result !== null && typeof result === 'object' && isIssueNumber(result.number)
      ? `Done: created issue #${result.number}.`
      : 'Done: created the issue.'),
  }),
  // The record is read by everyone in the meeting: never the document's title or its link
  // The asker's past Zoom meetings: nothing of them in the record, the
  // question or a step. reply(args, result): for the one owner whose Zoom was asked
  // Both are answered in words, from what Zoom returned, for that one owner
  zoom_find_meetings: PAST_MEETINGS_TEXTS,
  zoom_meeting_summary: PAST_MEETINGS_TEXTS,
  zoom_save_notes: Object.freeze({
    asked: () => ZOOM_ASKED,
    done: (args) => (docToChat(args) ? 'Saved the notes to Zoom Docs and posted the link' : 'Saved the notes to Zoom Docs and opened the share dialog'),
    // "your account": the document is created as the owner who agrees, and is theirs alone
    question: (args) => (docToChat(args)
      ? 'Save the notes as a Zoom Doc in your account and post its link in the meeting chat? People can open it once you give them access in Zoom Docs.'
      : 'Save the notes as a Zoom Doc in your account, open it and share your screen?'),
    primary: (args) => (docToChat(args) ? 'Save and post' : 'Save and open'),
    reply: (args) => (docToChat(args)
      ? 'Done: saved the notes to Zoom Docs and posted the link.'
      : 'Done: saved the notes to Zoom Docs and opened the share dialog.'),
  }),
});

/** A request the model that picks a tool could not be asked about. Owners only. */
const NOT_UNDERSTOOD_LABEL = 'Could not understand a request';

/**
 * The choice sheet: two or three things fit what was asked and none wins, so
 * an owner picks. The question and the record's line while it waits are
 * these; each button is a tool's own `choice()` above. Nothing a model wrote
 * is on it.
 */
const CHOICE_QUESTION = 'What should Arlo do?';
const CHOICE_ASKED_LABEL = 'Asked Arlo to do something';
// A button of the choice sheet is at most this long (services/approvals.js holds the same limit)
const MAX_CHOICE_LABEL_CHARS = 60;

/** The button for this tool on a choice sheet, or null for a tool that is never offered in one. */
function choiceLabel(toolName) {
  if (typeof toolName !== 'string' || !Object.prototype.hasOwnProperty.call(TOOL_TEXTS, toolName)) return null;
  const { choice } = TOOL_TEXTS[toolName];
  if (typeof choice !== 'function') return null;
  const label = choice();
  return typeof label === 'string' && label.length > 0 && label.length <= MAX_CHOICE_LABEL_CHARS ? label : null;
}

/**
 * What was asked fits nothing that runs (outcome code 'not_running': the
 * tool's `appliesWhen` said no, services/agent/tools.js). By tool: `reply`,
 * what the asker's panel is answered, and `label`, the record's line, which
 * keeps what was asked. No sheet was shown and nothing was done.
 */
const NOT_RUNNING = Object.freeze({
  stop_sharing_notes: Object.freeze({
    reply: 'The notes are not shared right now.',
    label: 'Asked to stop sharing the notes. They are not shared right now.',
  }),
  close_notes_for_everyone: Object.freeze({
    reply: 'The notes are not open for everyone right now.',
    label: 'Asked to close the notes for everyone. They are not open right now.',
  }),
});
// A tool that has no sentence of its own for it (none today)
const NOT_RUNNING_ANY = Object.freeze({ reply: 'That is not running right now.', label: 'Asked for something that is not running right now' });
/** { reply, label } for a tool whose thing is known not to run. */
const notRunning = (toolName) => (typeof toolName === 'string' && Object.prototype.hasOwnProperty.call(NOT_RUNNING, toolName)
  ? NOT_RUNNING[toolName]
  : NOT_RUNNING_ANY);

// Why something was not done, by outcome code
const REASONS = Object.freeze({
  no_hands: 'nobody who can do it has Arlo open in the meeting',
  timeout: 'it took too long',
  not_found: 'nobody by that name is in the waiting room',
  several_match: 'several people in the waiting room match that name',
  no_notes: 'there are no notes yet',
  sdk_error: 'Zoom did not do it',
  unsupported: 'this version of Zoom or Arlo cannot do that',
  not_allowed: 'that is not allowed here',
  no_transcript: 'nothing has been said since Arlo joined',
  model_rate_limited: 'the AI models are rate limited right now',
  model_error: 'the AI service could not answer right now',
  busy: 'too many requests are waiting for an answer',
  empty: 'there was nothing to post',
  not_running: 'that is not running right now',
});

/** What a panel is answered when a request it typed was not done. */
const couldNot = (code) => `I couldn't do that: ${Object.prototype.hasOwnProperty.call(REASONS, code) ? REASONS[code] : 'something went wrong'}.`;

/**
 * What the asker's panel is answered when a tool failed in a way that has a
 * sentence of its own, by tool and outcome code. Anything not here is
 * answered with couldNot(code), or noHands(tool) for 'no_hands'.
 */
const TOOL_FAILURES = Object.freeze({
  mute_participant: Object.freeze({
    not_found: (args) => `I couldn't find ${args.name} in the meeting.`,
    several_match: (args) => `Several people in the meeting match ${args.name}. Ask again with the full name.`,
  }),
  open_issue: Object.freeze({
    // Half of it was done: the issue is open in the browser. null when no share was asked for
    share_failed: (args) => (sharesToo(args) ? issueShareFailed(args) : null),
  }),
  // Nothing of it runs: said as what Arlo found, not as something that went wrong
  stop_sharing_notes: Object.freeze({ not_running: () => NOT_RUNNING.stop_sharing_notes.reply }),
  close_notes_for_everyone: Object.freeze({ not_running: () => NOT_RUNNING.close_notes_for_everyone.reply }),
});

/**
 * GitHub, as one person. What their panel is told when it did not work:
 * they have not connected GitHub; a create that may have arrived all the
 * same (no answer, or one that could not be read); anything else.
 */
const GITHUB_CONNECT_FIRST = 'Connect GitHub in Settings to let Arlo do that.';
const GITHUB_NOT_CONFIRMED = 'GitHub didn\'t confirm. Check whether the issue was created.';
const GITHUB_NO_ANSWER = 'GitHub didn\'t answer.';
// The record of a request no owner could be asked about: none of them has connected GitHub
const GITHUB_NOBODY_CONNECTED_LABEL = 'Asked to use GitHub. Nobody who brought Arlo in has connected it.';
// What someone who is not an owner is answered then: connecting is not theirs to do
const GITHUB_NOBODY_CONNECTED = 'Nobody who brought Arlo in has connected GitHub.';
const GITHUB_TOOLS = new Set(['github_list_issues', 'github_get_issue', 'github_create_issue']);
// After a create these do not say that no issue was created
const MAYBE_CREATED = new Set(['timeout', 'unreachable', 'bad_response', 'error']);
// Outcomes that are not GitHub's: said as for any other tool
const NOT_GITHUBS = new Set(['busy', 'not_allowed', 'unsupported']);

/** Whether a create that ended with this code may have created the issue all the same. */
const createNotConfirmed = (toolName, code) => toolName === 'github_create_issue' && MAYBE_CREATED.has(code);

function githubFailedReply(toolName, code) {
  if (NOT_GITHUBS.has(code)) return null;
  if (code === 'not_connected') return GITHUB_CONNECT_FIRST;
  return createNotConfirmed(toolName, code) ? GITHUB_NOT_CONFIRMED : GITHUB_NO_ANSWER;
}

/**
 * Past Zoom meetings, as one person with their own Zoom sign-in. What their
 * panel is told when it did not work: their sign-in lacks the scope; nothing
 * was found; Zoom refused; anything else. Never a word of Zoom's.
 */
const ZOOM_MEETINGS_ADD_ACCESS = 'Add access to your past Zoom meetings in Settings to let Arlo do that.';
const ZOOM_MEETINGS_NOT_FOUND = 'I couldn\'t find a past meeting like that.';
const ZOOM_MEETINGS_NO_ACCESS = 'Arlo doesn\'t have access to your past Zoom meetings.';
const ZOOM_MEETINGS_NO_ANSWER = 'Zoom didn\'t answer.';
// The record of a request no owner could be asked about, and what someone who is not an owner is answered
const ZOOM_MEETINGS_NOBODY_LABEL = 'Asked to look at past meetings. Nobody who brought Arlo in has given Arlo access to theirs.';
const ZOOM_MEETINGS_NOBODY = 'Nobody who brought Arlo in has given Arlo access to their past Zoom meetings.';
const ZOOM_MEETING_TOOLS = new Set(['zoom_find_meetings', 'zoom_meeting_summary']);

function zoomMeetingsFailedReply(code) {
  if (NOT_GITHUBS.has(code)) return null;
  if (code === 'not_connected') return ZOOM_MEETINGS_ADD_ACCESS;
  if (code === 'not_found') return ZOOM_MEETINGS_NOT_FOUND;
  if (code === 'forbidden' || code === 'unauthorized') return ZOOM_MEETINGS_NO_ACCESS;
  return ZOOM_MEETINGS_NO_ANSWER;
}

/**
 * When no owner could be asked to use their account for this tool: the
 * record's label, what an owner who typed it is told, and what anyone else is.
 */
function nobodyConnected(toolName) {
  return ZOOM_MEETING_TOOLS.has(toolName)
    ? { label: ZOOM_MEETINGS_NOBODY_LABEL, owner: ZOOM_MEETINGS_ADD_ACCESS, other: ZOOM_MEETINGS_NOBODY }
    : { label: GITHUB_NOBODY_CONNECTED_LABEL, owner: GITHUB_CONNECT_FIRST, other: GITHUB_NOBODY_CONNECTED };
}

/** The sentence of its own for this tool and code, or null when there is none. */
function failedReply(toolName, code, args) {
  if (typeof toolName !== 'string' || typeof code !== 'string') return null;
  if (GITHUB_TOOLS.has(toolName)) return githubFailedReply(toolName, code);
  if (ZOOM_MEETING_TOOLS.has(toolName)) return zoomMeetingsFailedReply(code);
  if (!Object.prototype.hasOwnProperty.call(TOOL_FAILURES, toolName)) return null;
  const byCode = TOOL_FAILURES[toolName];
  return Object.prototype.hasOwnProperty.call(byCode, code) ? byCode[code](args) : null;
}

/**
 * Opening an issue and sharing is two things: the browser opened the issue,
 * and then Zoom's share dialog did not come up. The asker's panel is told
 * both halves with the number; the record says them without it.
 */
function issueShareFailed(args) {
  return `Opened ${issueName(args)}. Couldn't open the share dialog.`;
}
const ISSUE_SHARE_FAILED_LABEL = 'Opened an issue. Couldn\'t open the share dialog.';

/**
 * Inviting everyone is two things: the notes were shared, and then the
 * invitation was not sent. Sharing stays on; the record and the asker's panel
 * say both halves.
 */
const INVITE_NOT_SENT = 'Shared the notes. Couldn\'t send the invitation.';

/**
 * Opening the notes for everyone is two things as well: the notes were
 * shared, and then they were not opened as a shared document. Sharing stays
 * on, and nothing else is done in its place: the sheet asked for nothing else.
 */
const NOTES_NOT_OPENED = 'Shared the notes. Couldn\'t open them for everyone.';

/**
 * Saving the notes as a Zoom Doc, as one owner with their own Zoom sign-in.
 * The record's sentences (read by everyone: no title, no link), and what a
 * panel that typed the request is answered.
 */
// No owner could be asked: none of them has given Arlo the Zoom scope
const ZOOM_NOBODY = 'Nobody who brought Arlo in has given Arlo access to Zoom Docs.';
const ZOOM_NOBODY_LABEL = `${ZOOM_ASKED}. ${ZOOM_NOBODY}`;
// What an owner is answered then: adding the access is theirs to do
const ZOOM_ADD_ACCESS = 'Add Zoom Docs access in Settings to let Arlo do that.';
const ZOOM_NO_NOTES_LABEL = `${ZOOM_ASKED}. There are no notes yet.`;
// Zoom refused the owner who agreed (no scope, or the sign-in is not taken): nothing was created
const ZOOM_NO_ACCESS = 'Arlo doesn\'t have access to Zoom Docs.';
const ZOOM_NO_ACCESS_LABEL = `${ZOOM_ASKED}. ${ZOOM_NO_ACCESS}`;
// The create may have arrived all the same, and it is never sent a second time
const ZOOM_NOT_CONFIRMED = 'Zoom didn\'t confirm. Check Zoom Docs for the document.';
// Codes after which nothing was created, because Zoom did not take the sign-in for it
const ZOOM_REFUSED = new Set(['forbidden', 'not_signed_in', 'unauthorized']);
// Codes that do not say that no document was created
const ZOOM_MAYBE_CREATED = new Set(['timeout', 'unreachable', 'bad_response', 'error']);
/**
 * The document exists and the second half was not done: it was not opened, or
 * its link was not posted. The owner who agreed has the link on their panel.
 */
const docHalfDone = (args) => (docToChat(args)
  ? 'Saved the notes to Zoom Docs. Couldn\'t post the link.'
  : 'Saved the notes to Zoom Docs. Couldn\'t open it.');

const ZOOM_BUSY = 'Asked to save the notes to Zoom Docs. Zoom is busy right now. Try again in a moment.';

/**
 * How a failed save to Zoom Docs is said: { label, reply }, each a sentence
 * or null when the outcome has none of its own (then it is said as for any
 * tool). `created`: the document exists. `ownerTyped`: the asker is an owner
 * at their own panel.
 */
function zoomFailure(code, args, { created = false, ownerTyped = false } = {}) {
  if (created === true) return { label: docHalfDone(args), reply: docHalfDone(args) };
  if (code === 'no_zoom_access') return { label: ZOOM_NOBODY_LABEL, reply: ownerTyped ? ZOOM_ADD_ACCESS : ZOOM_NOBODY };
  if (code === 'no_notes') return { label: ZOOM_NO_NOTES_LABEL, reply: null };
  if (ZOOM_REFUSED.has(code)) return { label: ZOOM_NO_ACCESS_LABEL, reply: ZOOM_NO_ACCESS };
  if (ZOOM_MAYBE_CREATED.has(code)) return { label: ZOOM_NOT_CONFIRMED, reply: ZOOM_NOT_CONFIRMED };
  // The pool had no room for the call: nothing was sent to Zoom
  if (code === 'busy') return { label: ZOOM_BUSY, reply: ZOOM_BUSY };
  return { label: null, reply: null };
}

/**
 * No panel of the owner who typed or approved it can do it: what the record
 * and the asker's panel say. An action runs only on that owner's own panel.
 */
const NO_HANDS = Object.freeze({
  host: 'Arlo needs the host\'s panel for that.',
  chat: 'Open Arlo to let it post in the chat.',
  panel: 'Open Arlo to let it do that.',
});
// The tools only a host's or co-host's panel runs (`needsHost` in the tool
// table; a test holds the two lists together), and the ones any panel of the
// owner runs that post nothing to the chat
const NEEDS_HOST_PANEL = new Set(['admit_from_waiting_room', 'mute_participant']);
const NEEDS_OWN_PANEL = new Set([
  'invite_everyone', 'open_notes_for_everyone', 'close_notes_for_everyone', 'send_reaction', 'open_issue', 'set_timer', 'stop_timer',
  'stop_screen_share', 'zoom_save_notes',
]);
function noHands(toolName) {
  if (NEEDS_HOST_PANEL.has(toolName)) return NO_HANDS.host;
  return NEEDS_OWN_PANEL.has(toolName) ? NO_HANDS.panel : NO_HANDS.chat;
}
/** The record of a request that was dropped because the owners have as many sheets open as they take. */
const TOO_MANY_WAITING_LABEL = 'Too many requests are waiting';

const REPLIES = Object.freeze({
  none: 'I didn\'t catch a request.',
  waitingApproval: 'I asked the person who brought Arlo in to approve that.',
  // The asker is an owner and the sheet is on their own panel
  waitingApprovalOwn: 'Check the request on your screen and confirm it.',
});

/**
 * What an owner's panel is told Arlo is doing right now (`step` of
 * `arlo.thinking`). A fixed table: where the run is picks the sentence, never
 * a model, and no request, answer or transcript text is in one.
 *
 * These sentences are also all that everyone in the meeting may read of a
 * step (`publicStep` of `arlo.thinking`, `step` of `arlo.indicator`: Zoom's
 * Dynamic Indicator). The panel holds the same list (`STEP_TEXT`,
 * frontend/src/lib/dynamicIndicator.js): add one here and there.
 */
const MAX_STEP_CHARS = 120;
const MAX_STEP_NAME_CHARS = 60;
const STEPS = Object.freeze({
  // A spoken request was detected; no model has been asked yet
  heard: 'Heard a request',
  // A model picks a tool
  choosing: 'Working out what was asked',
  answering: 'Writing an answer',
  summarizing: 'Writing a summary',
  posting: 'Posting to the meeting chat',
  sharing: 'Sharing the notes with everyone',
  admittingSomeone: 'Admitting someone from the waiting room',
  inviting: 'Inviting everyone to open Arlo',
  openingNotes: 'Opening the notes for everyone',
  reacting: 'Sending a reaction',
  mutingSomeone: 'Muting someone',
  openingIssue: 'Opening an issue',
  // Nothing of what is looked up or created: every owner is told the step of a spoken request
  lookingAtGithub: 'Looking at GitHub issues',
  creatingGithubIssue: 'Creating a GitHub issue',
  // Without its length: what everyone may read of "Starting a 5 minute timer"
  startingTimer: 'Starting a timer',
  stoppingTimer: 'Stopping the timer',
  // Neither the title nor what happens with the document
  savingToZoomDocs: 'Saving the notes to Zoom Docs',
  // The second half of saving to Zoom Docs: the share dialog, or the link in the chat
  openingZoomDoc: 'Opening the Zoom Doc',
  postingZoomDocLink: 'Posting the notes link to the chat',
  // Nothing of what is looked up, and not whose: every owner is told the step of a spoken request
  lookingAtPastMeetings: 'Looking at past meetings',
  endingSharing: 'Ending note sharing',
  stoppingScreenShare: 'Stopping the screen share',
  closingNotes: 'Closing the notes for everyone',
});
// The name came with the request: shown only when it is a name (lib/displayName.js), and short
const stepName = (args) => cleanName(args !== null && typeof args === 'object' ? args.name : null, MAX_STEP_NAME_CHARS);
const TOOL_STEPS = Object.freeze({
  answer_from_meeting: () => STEPS.answering,
  answer_general: () => STEPS.answering,
  summarize_so_far: () => STEPS.summarizing,
  post_to_chat: () => STEPS.posting,
  share_notes: () => STEPS.sharing,
  stop_sharing_notes: () => STEPS.endingSharing,
  admit_from_waiting_room: (args) => {
    const name = stepName(args);
    return name.length > 0 ? `Admitting ${name} from the waiting room` : STEPS.admittingSomeone;
  },
  invite_everyone: () => STEPS.inviting,
  open_notes_for_everyone: () => STEPS.openingNotes,
  // Which reaction is not part of the step
  send_reaction: () => STEPS.reacting,
  mute_participant: (args) => {
    const name = stepName(args);
    return name.length > 0 ? `Muting ${name}` : STEPS.mutingSomeone;
  },
  // The minutes only as the tool table gives them
  set_timer: (args) => `Starting ${aTimer(args)}`,
  stop_timer: () => STEPS.stoppingTimer,
  stop_screen_share: () => STEPS.stoppingScreenShare,
  close_notes_for_everyone: () => STEPS.closingNotes,
  github_list_issues: () => STEPS.lookingAtGithub,
  github_get_issue: () => STEPS.lookingAtGithub,
  github_create_issue: () => STEPS.creatingGithubIssue,
  zoom_save_notes: () => STEPS.savingToZoomDocs,
  zoom_find_meetings: () => STEPS.lookingAtPastMeetings,
  zoom_meeting_summary: () => STEPS.lookingAtPastMeetings,
  // The number only as the tool table rebuilt it; whether it is shared is not part of the step
  open_issue: (args) => (issueName(args) === AN_ISSUE ? STEPS.openingIssue : `Opening ${issueName(args)}`),
});

/** The step while this tool runs, or null for a tool that has none (then the step before it stays). */
function toolStep(toolName, args) {
  if (typeof toolName !== 'string' || !Object.prototype.hasOwnProperty.call(TOOL_STEPS, toolName)) return null;
  const step = TOOL_STEPS[toolName](args);
  return step.length <= MAX_STEP_CHARS ? step : null;
}

/** Every sentence of the table, and so every step that may be shown to everyone. */
const FIXED_STEPS = Object.freeze(Object.values(STEPS));
const FIXED_STEP_SET = new Set(FIXED_STEPS);
/** Whether this is one of the table's sentences, exactly. Anything with a name, a number or a length in it is not. */
const isFixedStep = (step) => typeof step === 'string' && FIXED_STEP_SET.has(step);

// The step of each tool without its variable part. By the tool's name alone:
// what came with the request has no way into it
const PUBLIC_TOOL_STEPS = Object.freeze({
  answer_from_meeting: STEPS.answering,
  answer_general: STEPS.answering,
  summarize_so_far: STEPS.summarizing,
  post_to_chat: STEPS.posting,
  share_notes: STEPS.sharing,
  stop_sharing_notes: STEPS.endingSharing,
  admit_from_waiting_room: STEPS.admittingSomeone,
  invite_everyone: STEPS.inviting,
  open_notes_for_everyone: STEPS.openingNotes,
  send_reaction: STEPS.reacting,
  mute_participant: STEPS.mutingSomeone,
  set_timer: STEPS.startingTimer,
  stop_timer: STEPS.stoppingTimer,
  stop_screen_share: STEPS.stoppingScreenShare,
  close_notes_for_everyone: STEPS.closingNotes,
  github_list_issues: STEPS.lookingAtGithub,
  github_get_issue: STEPS.lookingAtGithub,
  github_create_issue: STEPS.creatingGithubIssue,
  zoom_save_notes: STEPS.savingToZoomDocs,
  zoom_find_meetings: STEPS.lookingAtPastMeetings,
  zoom_meeting_summary: STEPS.lookingAtPastMeetings,
  open_issue: STEPS.openingIssue,
});

/**
 * What everyone may read of the step while this tool runs: one of the fixed
 * sentences (no name, number or length), or null for something that is not a tool.
 */
function publicToolStep(toolName) {
  if (typeof toolName !== 'string' || !Object.prototype.hasOwnProperty.call(PUBLIC_TOOL_STEPS, toolName)) return null;
  return PUBLIC_TOOL_STEPS[toolName];
}

// Over at once, and a timer is on the indicator itself: nothing is said there while one of these runs
const NO_INDICATOR_STEP = new Set(['send_reaction', 'set_timer', 'stop_timer']);

/**
 * The step a typed request puts on Zoom's Dynamic Indicator while this tool
 * runs (`arlo.indicator`), or null when it puts none. Whether the tool
 * changes the meeting is the tool table's to say (services/agent/agent.js asks both).
 */
function indicatorToolStep(toolName) {
  return typeof toolName === 'string' && NO_INDICATOR_STEP.has(toolName) ? null : publicToolStep(toolName);
}

// What is posted to the meeting chat is this, then the text an owner approved or typed
const CHAT_PREFIX = 'Arlo: ';

module.exports = {
  TOOL_TEXTS,
  NOT_UNDERSTOOD_LABEL,
  CHOICE_QUESTION,
  CHOICE_ASKED_LABEL,
  MAX_CHOICE_LABEL_CHARS,
  choiceLabel,
  NOT_RUNNING,
  notRunning,
  REPLIES,
  CHAT_PREFIX,
  couldNot,
  noHands,
  failedReply,
  INVITE_NOT_SENT,
  NOTES_NOT_OPENED,
  issueShareFailed,
  ISSUE_SHARE_FAILED_LABEL,
  issueSheetBody,
  createNotConfirmed,
  GITHUB_CONNECT_FIRST,
  GITHUB_NOT_CONFIRMED,
  GITHUB_NO_ANSWER,
  GITHUB_NOBODY_CONNECTED_LABEL,
  GITHUB_NOBODY_CONNECTED,
  nobodyConnected,
  DOC_LINK_LINE,
  zoomFailure,
  docHalfDone,
  ZOOM_NOBODY,
  ZOOM_NOBODY_LABEL,
  ZOOM_ADD_ACCESS,
  ZOOM_NO_NOTES_LABEL,
  ZOOM_NO_ACCESS_LABEL,
  ZOOM_NOT_CONFIRMED,
  REACTIONS,
  REACTION_NAMES,
  TIMER_MIN_MINUTES,
  TIMER_MAX_MINUTES,
  isTimerMinutes,
  NEEDS_HOST_PANEL,
  TOO_MANY_WAITING_LABEL,
  cleanLine,
  chatText,
  plainAnswer,
  generalChatBody,
  GENERAL_PREFIX,
  WEB_PREFIX,
  MAX_GENERAL_ANSWER_CHARS,
  NOT_IN_TEXT,
  MAX_CHAT_ANSWER_CHARS,
  MAX_CHAT_MESSAGE_CHARS,
  MAX_SHEET_REQUEST_CHARS,
  MAX_SHEET_NAME_CHARS,
  STEPS,
  toolStep,
  FIXED_STEPS,
  isFixedStep,
  publicToolStep,
  indicatorToolStep,
  MAX_STEP_CHARS,
};
