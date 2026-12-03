/**
 * The Zoom connector's two reads of a user's past meetings, through Zoom's
 * MCP server as that user, with their own Zoom sign-in:
 *
 *   zoom_find_meetings   { query?, when? }
 *   zoom_meeting_summary { query, when? }
 *     -> search_meetings { q?, from, to, page_size }, then
 *        get_meeting_assets { meetingId } for the first three meetings found
 *        that have a summary
 *
 * Both read the same way: what differs is what the asker wanted to know,
 * and that is answered in words by the agent (services/agent/agent.js), from
 * what this module returns.
 *
 * The rules:
 * - Whose Zoom: `call(tool, args, { userId })` runs on the MCP client of that
 *   user and no other (services/connectors/mcpPool.js). The token is never
 *   seen here.
 * - Who can: a user whose stored Zoom scopes include what the tool needs
 *   (`hasAccess`): `meeting:read:search`, and for a summary also
 *   `meeting:read:assets`. Asked again right before the call; without the
 *   scopes nothing is sent.
 * - A model supplies words to search by and one of three time windows, and
 *   nothing else: never a meeting id, a date, a URL or a user. The server
 *   works out `from` and `to` (always both: Zoom answers a different shape
 *   without them) and picks the meeting whose summary is read.
 * - What Zoom answers is untrusted customer content: one text part of JSON.
 *   Only `topic`, the start and end times and `has_summary` are taken from a
 *   meeting, and only the summary's text from its assets; attendees, emails,
 *   the host, join links, ids and the summary's document link are dropped
 *   here. Every string is cleaned to plain text and capped; a date must
 *   parse; anything else is dropped.
 * - Both are reads: the pool may send one again after refused credentials.
 * - `call()` never throws: { ok: true, result } or { ok: false, code }.
 *   The result: { kind: 'zoom_past_meetings', meetings: [{ topic, startedAt,
 *   durationMinutes | null, hasSummary, summary: string | null }] (10 at
 *   most), total } (`summary` null: Zoom has none of that meeting that this
 *   user may read, or it was not among the three asked for). It is for the
 *   agent, which has an answer written from it; it is not what a panel gets.
 * - Nothing is logged here, and nothing is kept after the call.
 *
 * The answer shapes are as seen on 2026-11-29 with real calls; `q` was not
 * exercised then (docs/reference/known-issues.md).
 */

const { ZOOM_MEETING_SEARCH_SCOPE, ZOOM_MEETING_ASSETS_SCOPE } = require('./zoomConfig');
const { plainLine, cutText } = require('../../lib/notesText');
const { plainFromMarkdown } = require('../../lib/zoomSummary');

const MEETING_TOOLS = Object.freeze(['zoom_find_meetings', 'zoom_meeting_summary']);
const SEARCH_TOOL = 'search_meetings';
const ASSETS_TOOL = 'get_meeting_assets';
const SCOPES_FOR = Object.freeze({
  zoom_find_meetings: Object.freeze([ZOOM_MEETING_SEARCH_SCOPE]),
  zoom_meeting_summary: Object.freeze([ZOOM_MEETING_SEARCH_SCOPE, ZOOM_MEETING_ASSETS_SCOPE]),
});
const WINDOW_DAYS = Object.freeze({ last_7_days: 7, last_30_days: 30, last_90_days: 90 });
const WHEN = Object.freeze(Object.keys(WINDOW_DAYS));
const DEFAULT_WHEN = 'last_30_days';

const MIN_QUERY_CHARS = 2;
const MAX_QUERY_CHARS = 100;
const MAX_TOPIC_CHARS = 200;
const MAX_SUMMARY_CHARS = 4000;
const MAX_MEETINGS_SHOWN = 10;
const MAX_MEETINGS_READ = 50;
// How many meetings' summaries one request reads
const MAX_SUMMARIES = 3;
const PAGE_SIZE = 10;
// Zoom's answers are read up to this size (the MCP client bounds a response too)
const MAX_ANSWER_CHARS = 200000;
const MAX_USER_ID_CHARS = 200;
const MAX_SCOPES_READ = 500;
const MAX_MEETING_ID_CHARS = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_DURATION_MINUTES = 24 * 60;

const PASSED_ON = Object.freeze(['not_signed_in', 'busy', 'unreachable', 'unauthorized', 'forbidden', 'timeout', 'bad_response']);

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isUserId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_USER_ID_CHARS;
const absent = (value) => value === undefined || value === null || value === '';
// A meeting id as Zoom gave it is passed back as it is: visible ASCII only
const isMeetingId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_MEETING_ID_CHARS && /^[\x21-\x7E]+$/.test(value);
/** A time as Zoom's API takes one: ISO to the second, UTC. */
const isoSeconds = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;

/**
 * Arlo's arguments as they are used, or null: { query: string | null, when }.
 * `query` is cleaned to one plain line of 2 to 100 characters; a summary
 * needs one. `when` is one of the three windows (30 days when left out).
 * Any other field is no call.
 */
function readMeetingArgs(toolName, args) {
  if (!MEETING_TOOLS.includes(toolName) || !isPlainObject(args)) return null;
  if (!Object.keys(args).every((key) => key === 'query' || key === 'when')) return null;
  let query = null;
  if (!absent(args.query)) {
    if (typeof args.query !== 'string' || args.query.length > MAX_QUERY_CHARS * 4) return null;
    query = plainLine(args.query);
    if (query.length < MIN_QUERY_CHARS || query.length > MAX_QUERY_CHARS) return null;
  }
  if (query === null && toolName === 'zoom_meeting_summary') return null;
  let when = DEFAULT_WHEN;
  if (!absent(args.when)) {
    if (typeof args.when !== 'string' || !WHEN.includes(args.when)) return null;
    when = args.when;
  }
  return { query, when };
}

/** The one text part of an answer as JSON: an object, or null. `{ toolError: true }` when Zoom's tool said it failed. */
function readJson(answer) {
  if (!isPlainObject(answer)) return null;
  if (answer.isError === true) return { toolError: true };
  if (!Array.isArray(answer.texts) || answer.texts.length !== 1) return null;
  const [text] = answer.texts;
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_ANSWER_CHARS) return null;
  try {
    const data = JSON.parse(text);
    return isPlainObject(data) ? { data } : null;
  } catch {
    return null;
  }
}

const timeOf = (value) => {
  if (typeof value !== 'string' || value.length === 0 || value.length > 40) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
};

/**
 * One meeting of a search answer, rebuilt: { shown, id } or null. `shown` is
 * what leaves the connector; `id` (or null) is only for asking Zoom about
 * that meeting in the same call.
 */
function readMeeting(raw) {
  if (!isPlainObject(raw) || !hasOwn(raw, 'topic') || typeof raw.topic !== 'string') return null;
  const topic = cutText(plainLine(raw.topic), MAX_TOPIC_CHARS);
  if (topic.length === 0) return null;
  // The dated search names the times meeting_*; the undated one schedule_*
  const start = timeOf(hasOwn(raw, 'meeting_start_time') ? raw.meeting_start_time : raw.schedule_start_time);
  if (start === null) return null;
  const end = timeOf(hasOwn(raw, 'meeting_end_time') ? raw.meeting_end_time : raw.schedule_end_time);
  const minutes = end === null ? null : Math.round((end - start) / 60000);
  return {
    shown: {
      topic,
      startedAt: new Date(start).toISOString(),
      durationMinutes: minutes !== null && minutes > 0 && minutes <= MAX_DURATION_MINUTES ? minutes : null,
      hasSummary: hasOwn(raw, 'has_summary') && raw.has_summary === true,
    },
    id: hasOwn(raw, 'meeting_uuid') && isMeetingId(raw.meeting_uuid) ? raw.meeting_uuid : null,
  };
}

/** The meetings of a search answer (50 read at most), or a code. */
function readSearch(answer) {
  const read = readJson(answer);
  if (read === null) return { code: 'bad_response' };
  if (read.toolError) return { code: 'tool_error' };
  if (!hasOwn(read.data, 'meetings') || !Array.isArray(read.data.meetings)) return { code: 'bad_response' };
  const meetings = [];
  for (const raw of read.data.meetings.slice(0, MAX_MEETINGS_READ * 10)) {
    const one = readMeeting(raw);
    if (one !== null) meetings.push(one);
    if (meetings.length >= MAX_MEETINGS_READ) break;
  }
  return { meetings };
}

/** Several lines of plain text, each cleaned, cut to `max` as a whole. */
function plainText(value, max) {
  const lines = value.slice(0, max * 4).split(/\r\n?|\n|[\p{Zl}\p{Zp}]/u).map(plainLine).filter((line) => line.length > 0);
  return cutText(lines.join('\n'), max);
}

/** The summary in a meeting's assets as plain text; '' when there is none to read; null when the answer is not one. */
function readSummary(answer) {
  const read = readJson(answer);
  if (read === null) return { code: 'bad_response' };
  if (read.toolError) return { code: 'tool_error' };
  const summary = hasOwn(read.data, 'meeting_summary') ? read.data.meeting_summary : null;
  if (!isPlainObject(summary)) return { text: '' };
  if (hasOwn(summary, 'summary_plain_text') && typeof summary.summary_plain_text === 'string') {
    const text = plainText(summary.summary_plain_text, MAX_SUMMARY_CHARS);
    if (text.length > 0) return { text };
  }
  if (hasOwn(summary, 'summary_markdown') && typeof summary.summary_markdown === 'string') {
    return { text: plainFromMarkdown(summary.summary_markdown.slice(0, MAX_SUMMARY_CHARS * 4), MAX_SUMMARY_CHARS) };
  }
  return { text: '' };
}

/**
 * @param pool      `call(userId, tool, args, { retry })`: the object, or a function that gives it
 * @param scopesOf  (userId) -> the Zoom scopes stored for that user, or anything else for none
 */
function createZoomMeetings({ pool, scopesOf, now = Date.now } = {}) {
  if (typeof scopesOf !== 'function') throw new TypeError('Zoom meetings: scopesOf must be a function');
  const poolIsMade = isPlainObject(pool) && typeof pool.call === 'function';
  if (!poolIsMade && typeof pool !== 'function') throw new TypeError('Zoom meetings: an MCP pool is required');
  const thePool = () => (poolIsMade ? pool : pool());

  /** Whether this user's stored Zoom scopes include what this tool needs. A check that fails says no. */
  function hasAccess(userId, toolName) {
    if (!isUserId(userId) || !MEETING_TOOLS.includes(toolName)) return false;
    try {
      const scopes = scopesOf(userId);
      if (!Array.isArray(scopes)) return false;
      const held = scopes.slice(0, MAX_SCOPES_READ);
      return SCOPES_FOR[toolName].every((scope) => held.includes(scope));
    } catch {
      return false;
    }
  }

  async function search(userId, { query, when }) {
    const to = now();
    const answer = await thePool().call(userId, SEARCH_TOOL, {
      ...(query !== null && { q: query }),
      from: isoSeconds(to - WINDOW_DAYS[when] * DAY_MS),
      to: isoSeconds(to),
      page_size: PAGE_SIZE,
    }, { retry: true });
    return readSearch(answer);
  }

  /**
   * One read as this user. Codes: not_offered, invalid_args, not_signed_in
   * and forbidden without the scopes (nothing was sent); not_found; busy (the
   * pool sent nothing); unauthorized and forbidden (Zoom refused);
   * unreachable, timeout, bad_response, tool_error.
   */
  async function call(toolName, args, { userId } = {}) {
    try {
      if (!MEETING_TOOLS.includes(toolName)) return { ok: false, code: 'not_offered' };
      const read = readMeetingArgs(toolName, args);
      if (read === null) return { ok: false, code: 'invalid_args' };
      if (!isUserId(userId)) return { ok: false, code: 'not_signed_in' };
      if (!hasAccess(userId, toolName)) return { ok: false, code: 'forbidden' };

      const found = await search(userId, read);
      if (found.code) return { ok: false, code: found.code };
      if (found.meetings.length === 0) return { ok: false, code: 'not_found' };

      // The summaries of the first meetings that have one, asked for side by
      // side. One that cannot be read (no permission, gone, no answer in
      // time) leaves that meeting without a summary: the others still count
      const shown = found.meetings.slice(0, MAX_MEETINGS_SHOWN);
      const withSummary = shown.filter((one) => one.shown.hasSummary && one.id !== null).slice(0, MAX_SUMMARIES);
      const summaries = new Map(await Promise.all(withSummary.map(async (one) => {
        try {
          const read = readSummary(await thePool().call(userId, ASSETS_TOOL, { meetingId: one.id }, { retry: true }));
          return [one, read.code || read.text.length === 0 ? null : read.text];
        } catch {
          return [one, null];
        }
      })));
      return {
        ok: true,
        result: {
          kind: 'zoom_past_meetings',
          meetings: shown.map((one) => ({ ...one.shown, summary: summaries.get(one) ?? null })),
          total: found.meetings.length,
        },
      };
    } catch (error) {
      // The code only: an error's message is never passed on
      const code = error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : null;
      return { ok: false, code: PASSED_ON.includes(code) ? code : 'bad_response' };
    }
  }

  return { hasAccess, call };
}

module.exports = {
  createZoomMeetings, readMeetingArgs, MEETING_TOOLS, SEARCH_TOOL, ASSETS_TOOL, WHEN, DEFAULT_WHEN,
  MIN_QUERY_CHARS, MAX_QUERY_CHARS, MAX_TOPIC_CHARS, MAX_SUMMARY_CHARS, MAX_MEETINGS_SHOWN,
};
