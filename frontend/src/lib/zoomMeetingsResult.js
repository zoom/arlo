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
// (read as a meeting answer is: plain text, 4000 characters at most, no sources)
export const GENERAL_ANSWER = 'general_answer';
// Under a general answer wherever one is shown: fixed words
export const GENERAL_ANSWER_MARKER = 'Not from this meeting. May be wrong.';
// What this owner posts of a general answer says where it is from, as the server's sheet does
const GENERAL_CHAT_PREFIX = 'From general knowledge: ';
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

/** The result as this panel may show it, or null. */
export function parseZoomMeetingsResult(value) {
  if (!isObject(value)) return null;
  if (value.kind === MEETING_ANSWER || value.kind === GENERAL_ANSWER) {
    const own = answerOf(value.answer, ZOOM_MEETINGS_LIMITS.meetingAnswer);
    return own === null ? null : { kind: value.kind, answer: own, sources: [] };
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
 * line, as Arlo (a general answer after "From general knowledge: "). Never a
 * meeting's topic. '' when there is nothing this panel would post.
 */
export function zoomAnswerChatMessage(result) {
  if (!POSTED_KINDS.has(result?.kind) || typeof result.answer !== 'string') return '';
  const line = oneLine(result.answer);
  if (line.length === 0) return '';
  const message = `Arlo: ${result.kind === GENERAL_ANSWER ? GENERAL_CHAT_PREFIX : ''}${line}`;
  return message.length <= CHAT_MESSAGE_MAX_CHARS ? message : '';
}
