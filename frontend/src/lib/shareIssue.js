/**
 * Showing a GitHub issue to the meeting from inside Zoom: Arlo renders the
 * issue as a page in its own view (components/arlo/SharedIssue.jsx) and asks
 * Zoom to screen-share that view (`shareApp`: "screenshares the current
 * app"). The owner's whole Arlo view is then on everyone's screen, so while
 * it lasts the view is that page and nothing else
 * (contexts/SharedIssueContext.jsx).
 *
 * None of this could be tried against a real Zoom client when it was written.
 * Everything that is taken from the reference and not seen working, or not in
 * the reference at all, is in SHARE_APP_GUESSES, the one place to correct
 * after a real meeting:
 *
 *   start            shareApp({ action: 'start' }). The reference's example is
 *                    { action: "start", withSound: true }.
 *   withoutSound     `withSound` is left out, and that is taken to mean no
 *                    computer sound is shared. Not known: the default.
 *   stop             shareApp({ action: 'stop' }) ends the share. NOT in the
 *                    reference: assumed from the example's `action`.
 *   resolvedIsShared a call that resolves is taken as "Zoom shares the app
 *                    now", whatever its answer says (GeneralMessageResponse,
 *                    a message). Not known for 10137 ("the call succeeded but
 *                    the user must stop the ongoing share before a new one
 *                    can begin"): it is read as a refusal when it arrives as
 *                    a rejection; if Zoom resolves with it, the page stays up
 *                    although nothing new is shared (nothing private is on
 *                    it, and "Stop showing" leaves it).
 *   errorCode        a refusal's code arrives as `error.code`, a number or
 *                    text; both are read (as lib/collaborate.js does).
 *   disabledCodes    10023 "screen share is disabled in this meeting".
 *   busyCodes        10024 "screen share has started in this meeting", 10059
 *                    "the client is sharing screen or other apps", 10137 (see
 *                    above): someone, or this person, shares something else.
 *                    Everything else (10018 "failed to share the app", 10025
 *                    "screen share did not start in this meeting", no code)
 *                    is a plain "Zoom could not share Arlo."
 *   eventFields      onShareApp "fires when the user clicks the share icon in
 *                    the Zoom App sidebar during a meeting, and when the user
 *                    stops the share". Its payload is NOT documented: an
 *                    object is read, its `action` when that is text,
 *                    otherwise its `status`.
 *   stoppedWords     the values of that field read as "the share stopped"
 *                    (compared in lower case, trimmed). Anything else,
 *                    "start" included, changes nothing.
 *   eventOnOwnStop   not known: whether onShareApp also fires for a stop this
 *                    panel asked for with shareApp, or for a share ended with
 *                    Zoom's own "Stop share" control and not the sidebar's
 *                    icon. If it does not fire for the latter, the page stays
 *                    up after the share ended until "Stop showing".
 *   eventWhileStarting a "stopped" event while the start is still pending is
 *                    ignored: it can be about a share that ended before this
 *                    one. The start call's own outcome decides.
 *   stopWaitMs       how long "Stop showing" waits for Zoom's answer before
 *                    the notes screen comes back anyway: a call that never
 *                    answers must not keep the owner on the page.
 *   afterReload      the page is state in memory: a panel that reloads is on
 *                    the notes screen again, and Zoom may still be sharing
 *                    the view then. Nothing is called on mount (there is no
 *                    documented way to ask whether the app is shared); the
 *                    owner stops the share with Zoom's own control.
 *
 * Also from the reference, and not guessed around: shareApp is for host,
 * co-host, participant and panelist, guest mode included, desktop 5.6.7.
 *
 * Zoom's error text is never shown or logged.
 */
export const SHARE_APP_GUESSES = Object.freeze({
  start: 'start',
  stop: 'stop',
  withoutSound: true,
  resolvedIsShared: true,
  errorCode: 'code',
  disabledCodes: Object.freeze([10023]),
  busyCodes: Object.freeze([10024, 10059, 10137]),
  eventFields: Object.freeze(['action', 'status']),
  stoppedWords: Object.freeze(['stop', 'stopped', 'end', 'ended']),
  eventOnOwnStop: 'unknown',
  eventWhileStarting: 'ignored',
  stopWaitMs: 5000,
  afterReload: 'nothing is called',
});

export const SHARE_REFUSALS = Object.freeze({
  disabled: 'Screen sharing is turned off in this meeting.',
  busy: 'Stop the share that is running, then try again.',
  other: 'Zoom could not share Arlo.',
});

/** Why Zoom did not share the app, in this app's words, by the error's code. */
export function shareRefusalMessage(error) {
  const raw = error !== null && typeof error === 'object' ? error[SHARE_APP_GUESSES.errorCode] : null;
  const code = typeof raw === 'number' || typeof raw === 'string' ? String(raw).trim() : '';
  if (SHARE_APP_GUESSES.disabledCodes.some((one) => String(one) === code)) return SHARE_REFUSALS.disabled;
  if (SHARE_APP_GUESSES.busyCodes.some((one) => String(one) === code)) return SHARE_REFUSALS.busy;
  return SHARE_REFUSALS.other;
}

/**
 * Ask Zoom to screen-share Arlo's view. `{ ok: true }` when Zoom took it,
 * otherwise `{ ok: false, message }` with the sentence to show. Never
 * rejects, and logs nothing.
 */
export async function startSharingApp(zoomSdk) {
  if (typeof zoomSdk?.shareApp !== 'function') return { ok: false, message: SHARE_REFUSALS.other };
  try {
    await zoomSdk.shareApp({ action: SHARE_APP_GUESSES.start });
    return { ok: true };
  } catch (error) {
    return { ok: false, message: shareRefusalMessage(error) };
  }
}

/**
 * Ask Zoom to stop sharing Arlo's view. Resolves when Zoom answered, refused,
 * or did not answer in time (`waitMs`); a failure is ignored. Never rejects.
 */
export async function stopSharingApp(zoomSdk, waitMs = SHARE_APP_GUESSES.stopWaitMs) {
  if (typeof zoomSdk?.shareApp !== 'function') return;
  let timer = null;
  try {
    await Promise.race([
      Promise.resolve().then(() => zoomSdk.shareApp({ action: SHARE_APP_GUESSES.stop })),
      new Promise((resolve) => { timer = setTimeout(resolve, waitMs); }),
    ]);
  } catch {
    // Not in a share any more, or Zoom refused: either way the page is left
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What an onShareApp event says, read as untrusted input: 'stopped' when the
 * share ended, null for everything else (a start, a payload that is no
 * object, a field that is no text, a word that is not known).
 */
export function readShareAppEvent(payload) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const field = SHARE_APP_GUESSES.eventFields.find((name) => typeof payload[name] === 'string');
  if (field === undefined) return null;
  const word = payload[field].trim().toLowerCase();
  return SHARE_APP_GUESSES.stoppedWords.includes(word) ? 'stopped' : null;
}
