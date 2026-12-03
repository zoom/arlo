/**
 * Arlo's answer to a question about this person's past Zoom meetings, as the
 * server sends it to the one owner whose Zoom sign-in was used (`arlo.result`
 * on the socket, or the answer to their own typed request), read as
 * untrusted input: a model wrote the answer from what Zoom returned, and the
 * topics are other meetings' content. The result is rebuilt here from known
 * fields; anything that is not exactly this is no result (null) and nothing
 * is shown.
 *
 *   { kind: 'zoom_meetings_answer', answer, sources: [{ topic, startedAt }] }
 *
 * `answer`: plain text of 1 to 1500 characters, its line breaks kept (longer
 * is no result, never a cut one: the server sends at most that). `sources`:
 * the meetings the answer is from, three at most; `topic` one line of 1 to
 * 200 characters, `startedAt` an ISO time that parses; one that is not in
 * that form is left out. Everything is only ever rendered as text: there is
 * no link in a result. The answer is posted to the chat only by this
 * person's own button, after they read the exact message; nothing of it is
 * logged.
 */
import { CHAT_MESSAGE_MAX_CHARS } from './notesText';

export const ZOOM_MEETINGS_ANSWER = 'zoom_meetings_answer';
// An answer from this meeting's transcript to something the owner asked Arlo aloud:
// { kind: 'meeting_answer', answer } (4000 characters at most, no sources)
export const MEETING_ANSWER = 'meeting_answer';
// An answer to a general question the owner asked Arlo aloud, written by a
// model from what it knows and nothing of this meeting: { kind: 'general_answer', answer }
// (read as a meeting answer is: plain text, 4000 characters at most, no sources).
// With `searched: true` the model searched the web for it, and `sources` may
// name the sites as host names: then the result has `searched: true` and
// `webSources` (see webSources below)
export const GENERAL_ANSWER = 'general_answer';
// Under a general answer wherever one is shown: fixed words
export const GENERAL_ANSWER_MARKER = 'Not from this meeting. May be wrong.';
// Under a general answer the model wrote after a web search (the server's
// `searched: true`), in place of the line above: fixed words
export const WEB_ANSWER_MARKER = 'From a web search. May be wrong.';
// What this owner posts of a general answer says where it is from, as the server's sheet does
const GENERAL_CHAT_PREFIX = 'From general knowledge: ';
// The same for one written after a web search: the server's WEB_PREFIX
const WEB_CHAT_PREFIX = 'From a web search: ';
// A site a searched answer is from: a lowercase host name and nothing else.
// The server's rule (backend lib/webSource.js), checked again here: two or
// more labels of a-z, 0-9 and "-", none starting or ending with "-", and a
// letter in the last one (never an IP address)
const WEB_SOURCE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.(?=[a-z0-9-]*[a-z])[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const MAX_WEB_SOURCE_CHARS = 100;
const MAX_WEB_SOURCES = 3;
// More entries than this are not looked at
const MAX_RAW_SOURCES = 20;
export const ZOOM_MEETINGS_LIMITS = Object.freeze({ answer: 1500, meetingAnswer: 4000, topic: 200, sources: 3 });
// Text longer than this is not looked at
const MAX_RAW_CHARS = 20000;
const MAX_TIME_CHARS = 40;

// As lib/zoomResult.js: invisible format characters, private-use and
// unassigned characters and lone surrogates are never shown; the two joiners
// that names and emoji sequences need stay
const NOT_SHOWN = /(?![\u200C\u200D])[\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu;
const BREAKS = /[\t\n\v\f\r\u0085\p{Zl}\p{Zp}]/gu;
const LINE_BREAKS = /\r\n?|[\n\v\f\u0085\p{Zl}\p{Zp}]/gu;
const CONTROLS = /\p{Cc}/gu;

const POSTED_KINDS = new Set([ZOOM_MEETINGS_ANSWER, MEETING_ANSWER, GENERAL_ANSWER]);

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const oneLine = (value) => value.replace(BREAKS, ' ').replace(CONTROLS, '').replace(NOT_SHOWN, '').replace(/\s+/gu, ' ').trim();

/** One line of 1 to `max` characters as it can be shown, or null. */
function lineOf(value, max) {
  if (typeof value !== 'string' || value.length > MAX_RAW_CHARS) return null;
  const text = oneLine(value);
  const length = Array.from(text).length;
  return length >= 1 && length <= max ? text : null;
}

/** An ISO time that parses, as it came; otherwise null. */
function timeOf(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_TIME_CHARS) return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

function sourceOf(value) {
  if (!isObject(value)) return null;
  const topic = lineOf(value.topic, ZOOM_MEETINGS_LIMITS.topic);
  const startedAt = timeOf(value.startedAt);
  return topic === null || startedAt === null ? null : { topic, startedAt };
}

/** The answer as lines of plain text, or null when it is not one. */
function answerOf(value, max) {
  if (typeof value !== 'string' || value.length > MAX_RAW_CHARS) return null;
  const text = value.split(LINE_BREAKS).map(oneLine).filter((line) => line.length > 0).join('\n');
  const length = Array.from(text).length;
  return length >= 1 && length <= max ? text : null;
}

/**
 * The sites a searched answer is from, as the server names them, read as
 * untrusted input: host names in lowercase ("weather.gov"), each once, three
 * at most. Anything else (a URL, a path, a capital, a space, more than 100
 * characters, not text) is dropped, never repaired; what is not a list is no
 * sources. They are only ever shown as text: a name here is never a link.
 */
export function webSources(value) {
  if (!Array.isArray(value)) return [];
  const names = value.slice(0, MAX_RAW_SOURCES)
    .filter((one) => typeof one === 'string' && one.length <= MAX_WEB_SOURCE_CHARS && WEB_SOURCE.test(one));
  return [...new Set(names)].slice(0, MAX_WEB_SOURCES);
}

/** The quiet line under a searched answer: "Sources: a.com, b.org"; '' for none. */
export function webSourcesLine(value) {
  const names = webSources(value);
  return names.length === 0 ? '' : `Sources: ${names.join(', ')}`;
}

/**
 * Where a general answer is from, read from what the server sent with it
 * (the answer to a typed question, or an `arlo.result`): `searched` only for
 * the server's own `true`, and the sites only then.
 */
export function generalAnswerOrigin(value) {
  const searched = isObject(value) && value.searched === true;
  return { searched, webSources: searched ? webSources(value.sources) : [] };
}

/** The result as this panel may show it, or null. */
export function parseZoomMeetingsResult(value) {
  if (!isObject(value)) return null;
  if (value.kind === MEETING_ANSWER || value.kind === GENERAL_ANSWER) {
    const own = answerOf(value.answer, ZOOM_MEETINGS_LIMITS.meetingAnswer);
    if (own === null) return null;
    // Only a general answer is ever from a web search; `sources` stays the past meetings' (none here)
    const origin = value.kind === GENERAL_ANSWER ? generalAnswerOrigin(value) : null;
    return { kind: value.kind, answer: own, sources: [], ...(origin?.searched && origin) };
  }
  if (value.kind !== ZOOM_MEETINGS_ANSWER) return null;
  const answer = answerOf(value.answer, ZOOM_MEETINGS_LIMITS.answer);
  if (answer === null) return null;
  const sources = (Array.isArray(value.sources) ? value.sources.slice(0, 20) : [])
    .map(sourceOf).filter((one) => one !== null).slice(0, ZOOM_MEETINGS_LIMITS.sources);
  return { kind: ZOOM_MEETINGS_ANSWER, answer, sources };
}

/** The day a meeting started, in this person's own time zone. */
export const meetingDay = (startedAt) => new Date(startedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

const shortDay = (startedAt) => new Date(startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

/**
 * Where an answer is from, as one line: "From: <topic> · Nov 25, 2026" for
 * one meeting; for several "From 3 meetings: Nov 29, Nov 30" (each day once,
 * in the order given). '' for none.
 */
export function sourcesLine(sources) {
  const list = Array.isArray(sources) ? sources : [];
  if (list.length === 0) return '';
  if (list.length === 1) return `From: ${list[0].topic} · ${meetingDay(list[0].startedAt)}`;
  const days = [...new Set(list.map((one) => shortDay(one.startedAt)))];
  return `From ${list.length} meetings: ${days.join(', ')}`;
}

/**
 * What "Post to chat" posts for a result (already parsed): the answer on one
 * line, as Arlo (a general answer after "From general knowledge: ", or after
 * "From a web search: " when it was written after one). Never a meeting's
 * topic and never a site the answer is from. '' when there is nothing this
 * panel would post.
 */
export function zoomAnswerChatMessage(result) {
  if (!POSTED_KINDS.has(result?.kind) || typeof result.answer !== 'string') return '';
  const line = oneLine(result.answer);
  if (line.length === 0) return '';
  const general = result.searched === true ? WEB_CHAT_PREFIX : GENERAL_CHAT_PREFIX;
  const message = `Arlo: ${result.kind === GENERAL_ANSWER ? general : ''}${line}`;
  return message.length <= CHAT_MESSAGE_MAX_CHARS ? message : '';
}
