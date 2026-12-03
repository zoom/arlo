/**
 * What Zoom answered about this person's past meetings, as the server sends
 * it to the one owner whose Zoom sign-in was used (`arlo.result` on the
 * socket, or the answer to their own typed request), read as untrusted
 * input: the topics and the summary are other meetings' content, written by
 * whoever named and summarized them. The result is rebuilt here from known
 * fields; anything that is not exactly one of these is no result (null) and
 * nothing is shown.
 *
 *   { kind: 'zoom_meetings', meetings: [{ topic, startedAt, durationMinutes | null, hasSummary }], total }
 *   { kind: 'zoom_meeting_summary', meeting: { topic, startedAt }, summary: string | null }
 *
 * `topic`: one line of plain text, 1 to 200 characters. `startedAt`: an ISO
 * time that parses. `summary`: plain text of at most 4000 characters, its
 * line breaks kept; null when Zoom has none. Everything is only ever rendered
 * as text: there is no link in a result, and nothing of it is posted, copied
 * to another screen or logged.
 */
export const ZOOM_MEETINGS = 'zoom_meetings';
export const ZOOM_MEETING_SUMMARY = 'zoom_meeting_summary';
export const ZOOM_MEETINGS_LIMITS = Object.freeze({ topic: 200, summary: 4000, meetings: 10, durationMinutes: 24 * 60 });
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

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const oneLine = (value) => value.replace(BREAKS, ' ').replace(CONTROLS, '').replace(NOT_SHOWN, '').replace(/\s+/gu, ' ').trim();

/** One line of 1 to `max` characters as it can be shown, or null (longer is not cut: the server sends at most that). */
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

function meetingOf(value) {
  if (!isObject(value)) return null;
  const topic = lineOf(value.topic, ZOOM_MEETINGS_LIMITS.topic);
  const startedAt = timeOf(value.startedAt);
  return topic === null || startedAt === null ? null : { topic, startedAt };
}

/** The summary as lines of plain text: a string, null for none, undefined when it is not one. */
function summaryOf(value) {
  if (value === null) return null;
  if (typeof value !== 'string' || value.length > MAX_RAW_CHARS) return undefined;
  const text = value.split(LINE_BREAKS).map(oneLine).filter((line) => line.length > 0).join('\n');
  if (Array.from(text).length > ZOOM_MEETINGS_LIMITS.summary) return undefined;
  return text.length > 0 ? text : null;
}

/** The result as this panel may show it, or null. */
export function parseZoomMeetingsResult(value) {
  if (!isObject(value)) return null;
  if (value.kind === ZOOM_MEETINGS) {
    if (!Array.isArray(value.meetings)) return null;
    const meetings = [];
    for (const raw of value.meetings.slice(0, 100)) {
      const meeting = meetingOf(raw);
      if (meeting === null) continue;
      const minutes = raw.durationMinutes;
      meetings.push({
        ...meeting,
        durationMinutes: Number.isInteger(minutes) && minutes > 0 && minutes <= ZOOM_MEETINGS_LIMITS.durationMinutes ? minutes : null,
        hasSummary: raw.hasSummary === true,
      });
      if (meetings.length >= ZOOM_MEETINGS_LIMITS.meetings) break;
    }
    if (meetings.length === 0) return null;
    const total = Number.isInteger(value.total) && value.total >= meetings.length && value.total <= 1000 ? value.total : meetings.length;
    return { kind: ZOOM_MEETINGS, meetings, total };
  }
  if (value.kind === ZOOM_MEETING_SUMMARY) {
    const meeting = meetingOf(value.meeting);
    const summary = summaryOf(value.summary);
    return meeting === null || summary === undefined ? null : { kind: ZOOM_MEETING_SUMMARY, meeting, summary };
  }
  return null;
}

/** The day a meeting started, in this person's own time zone. */
export const meetingDay = (startedAt) => new Date(startedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });

/** When a meeting was: the day, and its length when known. */
export const meetingWhen = (meeting) => (meeting.durationMinutes === null || meeting.durationMinutes === undefined
  ? meetingDay(meeting.startedAt)
  : `${meetingDay(meeting.startedAt)} · ${meeting.durationMinutes} min`);
