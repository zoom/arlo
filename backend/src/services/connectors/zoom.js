/**
 * The Zoom connector, through Zoom's MCP server as one user, with that
 * user's own Zoom sign-in (the access token Arlo holds for them,
 * services/zoomApi.js): "save this meeting's notes as a Zoom Doc" (here), and
 * two reads of the user's past meetings (zoomMeetings.js; `hasMeetingsAccess`
 * and `call` below are that module's).
 *
 *   zoom_save_notes { title?, then: 'show' | 'chat' }
 *     -> create_new_file_with_markdown { content, file_name }   (a write)
 *
 * The rules:
 * - Whose Zoom: `saveNotes({ userId, title, notes })` runs on the MCP client
 *   of that user and no other (services/connectors/mcpPool.js). The token
 *   goes to the one MCP URL (zoomConfig.js) and nowhere else, and is never
 *   seen here.
 * - Who can: a user whose stored Zoom scopes include `docs:write:import`
 *   (`hasDocsAccess`). Asked again right before the call; without the scope
 *   nothing is sent.
 * - Arlo builds everything that is sent: the Markdown from the stored notes
 *   (lib/notesText.js: every piece of notes text cleaned and escaped) under a
 *   title, and the title as the file's name. A model supplies the title and
 *   what happens next, and nothing else: no notes text, URL, folder or file id.
 * - A write is never sent twice (`retry: false`), whatever happened to the
 *   first. After `timeout`, `unreachable` and `bad_response` the document may
 *   exist all the same.
 * - What Zoom answers is untrusted: one text part of JSON whose `file_link`
 *   is a Zoom address (isZoomDocUrl: visible ASCII, https, no credentials or
 *   port, host zoom.us or under it), or it is `bad_response`. The link is
 *   passed on exactly as Zoom gave it. `file_id` and
 *   everything else in the answer is not used.
 * - `saveNotes()` never throws: { ok: true, result: { kind: 'zoom_doc_created',
 *   title, url } } or { ok: false, code }.
 * - The notes are customer content, and the document's title and link are
 *   the owner's: none of them, no token and no user id is logged here.
 *   Nothing is logged here at all.
 */

const { ZOOM_DOCS_SCOPE } = require('./zoomConfig');
const { plainLine, hasNotes, notesToMarkdown } = require('../../lib/notesText');
const { createZoomMeetings } = require('./zoomMeetings');

const TOOL_NAME = 'zoom_save_notes';
const CREATE_TOOL = 'create_new_file_with_markdown';
const THEN = Object.freeze(['show', 'chat']);

const MIN_TITLE_CHARS = 3;
const MAX_TITLE_CHARS = 120;
const MAX_MARKDOWN_CHARS = 20000;
const MAX_URL_CHARS = 300;
// What Zoom answers a create with is short: longer is not read
const MAX_ANSWER_CHARS = 4000;
const MAX_USER_ID_CHARS = 200;
const MAX_SCOPES_READ = 500;

// What a failed call is passed on as; anything else is `bad_response`
const PASSED_ON = Object.freeze(['not_signed_in', 'busy', 'unreachable', 'unauthorized', 'forbidden', 'timeout', 'bad_response']);

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isUserId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_USER_ID_CHARS;
const absent = (value) => value === undefined || value === null || value === '';

/** Whether this is a document title as the tool table gives one: one plain line of 3 to 120 characters. */
const isDocTitle = (value) => typeof value === 'string' && value.length >= MIN_TITLE_CHARS && value.length <= MAX_TITLE_CHARS
  && plainLine(value) === value;

/** The title of a document nobody named: "Meeting notes, 2026-11-29", the day in UTC. */
function defaultTitle(nowMs = Date.now()) {
  const day = new Date(nowMs);
  return `Meeting notes, ${Number.isNaN(day.getTime()) ? new Date().toISOString().slice(0, 10) : day.toISOString().slice(0, 10)}`;
}

/**
 * Arlo's arguments as they are used, or null: { title: string | null, then }.
 * A title is cleaned to one plain line and must then have 3 to 120
 * characters; one that is left out is null (the server names the document).
 * Any other field, and anything else for `then`, is no call.
 */
function readArgs(args) {
  if (!isPlainObject(args) || !Object.keys(args).every((key) => key === 'title' || key === 'then')) return null;
  if (typeof args.then !== 'string' || !THEN.includes(args.then)) return null;
  let title = null;
  if (!absent(args.title)) {
    if (typeof args.title !== 'string' || args.title.length > MAX_TITLE_CHARS * 4) return null;
    const read = plainLine(args.title);
    if (read.length > 0) {
      if (read.length < MIN_TITLE_CHARS || read.length > MAX_TITLE_CHARS) return null;
      title = read;
    }
  }
  return { title, then: args.then };
}

// An address that is opened or posted is visible ASCII and nothing else: no
// whitespace, no control or invisible character, no letter of another script
const URL_CHARS = /^[\x21-\x7E]+$/;

/**
 * Whether this is a link to a Zoom Doc as Arlo opens or posts one, as it is
 * written (it is passed on as Zoom gave it, never written again): at most 300
 * characters of visible ASCII, no backslash, parsed as https, no credentials,
 * no port, and a host that is zoom.us or ends in ".zoom.us". The panel holds
 * the link to the same rule before it opens it.
 */
function isZoomDocUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_URL_CHARS) return false;
  if (!URL_CHARS.test(value) || value.includes('\\')) return false;
  // As written, before any parser is lenient about it: "https://", DNS labels
  // only up to zoom.us, then the path or the end. No user name, no port and no
  // other punctuation in the host: a chat's link reader may end a host at ","
  // or ";" and make "evil.example,.zoom.us" a link to evil.example
  if (!/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*zoom\.us(?:[/?#]|$)/i.test(value)) return false;
  let url;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return false;
  // ":443" is https's own port and reads as none: the address as written must name no port at all
  if (/^https:\/\/[^/?#]*:/i.test(value)) return false;
  const host = url.hostname.toLowerCase();
  return host === 'zoom.us' || host.endsWith('.zoom.us');
}

/** The link in what Zoom answered a create with, or null when the answer is not one. */
function readFileLink(answer) {
  if (!isPlainObject(answer) || answer.isError === true) return null;
  if (!Array.isArray(answer.texts) || answer.texts.length !== 1) return null;
  const [text] = answer.texts;
  if (typeof text !== 'string' || text.length === 0 || text.length > MAX_ANSWER_CHARS) return null;
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(data) || !Object.prototype.hasOwnProperty.call(data, 'file_link')) return null;
  return isZoomDocUrl(data.file_link) ? data.file_link : null;
}

/**
 * @param pool      `call(userId, tool, args, { retry })` (services/connectors/mcpPool.js):
 *                  the object, or a function that gives it (so it is made only when first used)
 * @param scopesOf  (userId) -> the Zoom scopes stored for that user, or anything else for none
 */
function createZoomConnector({ pool, scopesOf, now = Date.now } = {}) {
  if (typeof scopesOf !== 'function') throw new TypeError('Zoom connector: scopesOf must be a function');
  const poolIsMade = isPlainObject(pool) && typeof pool.call === 'function';
  if (!poolIsMade && typeof pool !== 'function') throw new TypeError('Zoom connector: an MCP pool is required');
  const thePool = () => (poolIsMade ? pool : pool());

  /** Whether this user's stored Zoom scopes include the one Zoom Docs needs. A check that fails says no. */
  function hasDocsAccess(userId) {
    if (!isUserId(userId)) return false;
    try {
      const scopes = scopesOf(userId);
      return Array.isArray(scopes) && scopes.slice(0, MAX_SCOPES_READ).includes(ZOOM_DOCS_SCOPE);
    } catch {
      return false;
    }
  }

  /**
   * Writes the notes into a new Zoom Doc of this user. Codes: invalid_args,
   * no_notes and forbidden without the scope (nothing was sent);
   * not_signed_in and busy (the pool sent nothing); unauthorized and
   * forbidden (Zoom refused); unreachable, timeout and bad_response, which do
   * not say that no document was created.
   */
  async function saveNotes({ userId, title, notes } = {}) {
    try {
      if (!isUserId(userId)) return { ok: false, code: 'not_signed_in' };
      if (!isDocTitle(title)) return { ok: false, code: 'invalid_args' };
      if (!hasNotes(notes)) return { ok: false, code: 'no_notes' };
      // The scope once more, at the moment of the call
      if (!hasDocsAccess(userId)) return { ok: false, code: 'forbidden' };
      const content = notesToMarkdown(notes, { title, max: MAX_MARKDOWN_CHARS });
      if (content.length === 0 || content.length > MAX_MARKDOWN_CHARS) return { ok: false, code: 'invalid_args' };
      // A write: sent once, whatever happens to it
      const answer = await thePool().call(userId, CREATE_TOOL, { content, file_name: title }, { retry: false });
      const url = readFileLink(answer);
      if (url === null) return { ok: false, code: 'bad_response' };
      return { ok: true, result: { kind: 'zoom_doc_created', title, url } };
    } catch (error) {
      // The code only: an error's message is never passed on
      const code = error !== null && typeof error === 'object' && typeof error.code === 'string' ? error.code : null;
      return { ok: false, code: PASSED_ON.includes(code) ? code : 'bad_response' };
    }
  }

  // The reads of past meetings, with the same pool and the same stored scopes
  const meetings = createZoomMeetings({ pool, scopesOf, now });

  return {
    name: 'zoom',
    hasDocsAccess,
    saveNotes,
    /** Whether this user's Zoom sign-in may run this read of past meetings right now. */
    hasMeetingsAccess: meetings.hasAccess,
    /** zoom_find_meetings or zoom_meeting_summary as this user: see zoomMeetings.js. */
    call: meetings.call,
  };
}

module.exports = {
  createZoomConnector, readArgs, isDocTitle, isZoomDocUrl, readFileLink, defaultTitle,
  TOOL_NAME, CREATE_TOOL, THEN, MIN_TITLE_CHARS, MAX_TITLE_CHARS, MAX_MARKDOWN_CHARS, MAX_URL_CHARS,
};
