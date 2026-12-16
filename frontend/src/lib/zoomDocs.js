/**
 * Giving Arlo access to this person's Zoom Docs, from Settings.
 *
 * Arlo saves notes to Zoom Docs with the person's own Zoom sign-in, and that
 * sign-in needs one more permission than an earlier one has. It is added by
 * signing in to Zoom again in the system browser, through the server's web
 * sign-in (GET /api/auth/start, the route "Install" on the landing page
 * uses): Zoom's consent page then lists what the app asks for now. The panel
 * learns of it the next time it is opened; nothing is polled.
 *
 * The one URL opened from here is that path on this app's own origin, with
 * no query: nothing from the server is in it.
 */

const START_PATH = '/api/auth/start';

/** The URL "Add access in your browser" opens, or null when `origin` is not a web origin. */
export function zoomDocsAccessUrl(origin = window.location.origin) {
  if (typeof origin !== 'string' || origin.length === 0) return null;
  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return null;
  }
  // An origin and nothing more: scheme, host and port as the browser writes them
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || parsed.origin !== origin) return null;
  return `${origin}${START_PATH}`;
}

/**
 * Send this person's system browser to Zoom's sign-in. `inZoom`: the app
 * runs in the Zoom client, where only Zoom opens the browser.
 * 'opened' | 'refused' (Zoom did not open the browser, or there is no URL).
 */
export async function openZoomDocsAccess({ zoomSdk, inZoom }) {
  const url = zoomDocsAccessUrl();
  if (url === null) return 'refused';
  try {
    if (!inZoom) {
      // With "noopener" the answer is null whether or not a tab opened
      window.open(url, '_blank', 'noopener,noreferrer');
      return 'opened';
    }
    if (typeof zoomSdk?.openUrl !== 'function') return 'refused';
    await zoomSdk.openUrl({ url });
    return 'opened';
  } catch {
    return 'refused';
  }
}
