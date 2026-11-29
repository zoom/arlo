/**
 * The Zoom Doc Arlo saved the meeting's notes to, as the server sends it to
 * the owner who approved it (`arlo.result` on the socket), read as untrusted
 * input: the title can come from a model, the link from Zoom's MCP server.
 * The result is rebuilt here from known fields; anything that is not exactly
 * this is no result (null) and nothing is shown.
 *
 *   { kind: 'zoom_doc_created', title, url }
 *
 * `title`: one line of plain text, 1 to 120 characters once control and
 * invisible characters are gone (longer is no result, never a cut one: the
 * server sends at most that). `url`: a plain https link to zoom.us or a host
 * under it (lib/arloActions.js `zoomDocUrl`), kept as it came. Both are only
 * ever rendered as text; the link is opened, and posted, by a button.
 *
 * The document is private to the person who created it. Its title and link
 * are theirs: never logged, never on a page other people see.
 */
import { zoomDocUrl } from './arloActions';

export const ZOOM_RESULT_LIMITS = Object.freeze({ title: 120 });
export const ZOOM_DOC_CREATED = 'zoom_doc_created';
// Text longer than this is not looked at
const MAX_RAW_CHARS = 10000;

// As lib/githubResult.js: invisible format characters, private-use and
// unassigned characters and lone surrogates are never shown; the two joiners
// that names and emoji sequences need stay
const NOT_SHOWN = /(?![\u200C\u200D])[\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu;
// A tab and every kind of line break: a space on one line. Other control characters go
const BREAKS = /[\t\n\v\f\r\u0085\p{Zl}\p{Zp}]/gu;
const CONTROLS = /\p{Cc}/gu;

/** The title as it can be shown, or null. */
function titleOf(value) {
  if (typeof value !== 'string' || value.length > MAX_RAW_CHARS) return null;
  const text = value.replace(BREAKS, ' ').replace(CONTROLS, '').replace(NOT_SHOWN, '').replace(/\s+/gu, ' ').trim();
  const length = Array.from(text).length;
  return length >= 1 && length <= ZOOM_RESULT_LIMITS.title ? text : null;
}

/** The result as this panel may show it, or null. */
export function parseZoomResult(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  if (value.kind !== ZOOM_DOC_CREATED) return null;
  const title = titleOf(value.title);
  const url = zoomDocUrl(value.url);
  return title === null || url === null ? null : { kind: ZOOM_DOC_CREATED, title, url };
}

/**
 * What "Post link to chat" posts for a result (already parsed): the one line
 * the server posts for "share the notes as a doc", as Arlo, with the link.
 * Never the title. '' when there is nothing this panel would post.
 */
export function zoomDocChatMessage(result) {
  if (result?.kind !== ZOOM_DOC_CREATED) return '';
  const url = zoomDocUrl(result.url);
  return url === null ? '' : `Arlo: Meeting notes as a Zoom Doc: ${url}`;
}

/**
 * Open the document in this person's system browser, at the link as it was
 * checked. `inZoom`: the app runs in the Zoom client, where only Zoom opens
 * the browser. true when it was opened. Nothing is logged.
 */
export async function openZoomDoc({ zoomSdk, inZoom, url }) {
  const checked = zoomDocUrl(url);
  if (checked === null) return false;
  try {
    if (!inZoom) {
      window.open(checked, '_blank', 'noopener,noreferrer');
      return true;
    }
    if (typeof zoomSdk?.openUrl !== 'function') return false;
    await zoomSdk.openUrl({ url: checked });
    return true;
  } catch {
    return false;
  }
}
