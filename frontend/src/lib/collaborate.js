/**
 * Zoom's Collaborate mode, as far as Arlo uses it: the owner opens Arlo's
 * notes for everyone in the meeting. Zoom then opens the app for everyone who
 * has it, and shows the owner's app view as a screen share to people who
 * cannot join (no app, a browser client, account restrictions).
 *
 * None of this could be tried against a real Zoom client when it was written.
 * Everything that is taken from the reference and not seen working is in
 * COLLABORATE_GUESSES, the one place to correct after a real meeting:
 *
 *   runningContext   'inCollaborate': RunningContext "The app is running in
 *                    Collaborate mode." Not known: whether the panel that was
 *                    open changes to it in place (then onRunningContextChange
 *                    or onCollaborateChange tells), or Zoom loads the app
 *                    anew in the meeting window (then getRunningContext
 *                    answers it at start). Both are handled
 *                    (contexts/ZoomSdkContext.jsx). 'inCollaborateSidecar'
 *                    ("running in sidecar webview instance") is not taken
 *                    for it.
 *   asMeeting        Collaborate happens inside a meeting, so everything in
 *                    the panel that asks "are we in a meeting" is told
 *                    'inMeeting' while Zoom says 'inCollaborate', and the
 *                    meeting's id is read the same way (getMeetingUUID,
 *                    getMeetingContext). Not known: whether those two answer
 *                    in Collaborate.
 *   shareScreen      StartCollaborateOptions { shareScreen?: boolean },
 *                    default true: people who cannot join see the
 *                    initiator's app view. Passed as true all the same, so
 *                    the fallback does not hang on a default.
 *   alreadyStarted   error 10084 "The app is in collaborate mode." from
 *                    startCollaborate: read as "it is open for everyone".
 *                    Not known: whether the code arrives as `error.code`, as
 *                    a number or as text; both are read.
 *
 * Also from the reference, and not guessed around: startCollaborate is for
 * host, co-host and participant, not for guests (desktop 5.10.0, a
 * participant from 5.12.6); 10089 "This app cannot support collaborate mode."
 * (the feature is not switched on for the app in Marketplace) and 10090
 * "Collaboration isn't supported in webinar and breakout meeting." are plain
 * refusals. onCollaborateChange "fires on start, end, join, and leave" and
 * carries no state to rely on, so the running context is read again on it.
 * endCollaborate "Ends Collaborate mode in a meeting", no arguments, for
 * host, co-host and (from 5.12.6) participant, not for guests; its errors
 * 10085 "The app isn't in collaborate mode.", 10087 "you aren't in
 * collaborate mode." and 10088 "You can only end collaboration." are plain
 * refusals too: none is read as "it is closed".
 */
export const COLLABORATE_GUESSES = Object.freeze({
  runningContext: 'inCollaborate',
  asMeeting: 'inMeeting',
  shareScreen: true,
  alreadyStarted: 10084,
});

/** Whether Zoom says this app instance runs in Collaborate mode. */
export const isInCollaborate = (runningContext) => runningContext === COLLABORATE_GUESSES.runningContext;

/**
 * The running context as the rest of the panel reads it: Collaborate is in a
 * meeting. Every other value is as Zoom gave it.
 */
export const meetingRunningContext = (runningContext) => (
  isInCollaborate(runningContext) ? COLLABORATE_GUESSES.asMeeting : runningContext
);

// The meeting's Arlo screen, for a signed-in person and for a guest
const ARLO_SCREEN_PATH = /^\/(?:guest-)?meeting\/[^/]+$/;
// Where the app starts and signs in: nothing of a meeting is on them, and
// they lead to the meeting's screen themselves
const START_PATHS = new Set(['/', '/auth']);

/**
 * Where the app must be while it runs in Collaborate: the owner's view is on
 * everyone's screen then, so the only screen is the meeting's Arlo screen
 * (the notes as a document). The path to go to, or null to stay: null out of
 * Collaborate, on that screen already, while the app starts or signs in, and
 * before the meeting or who is signed in is known.
 *
 * `inCollaborate` is also given as true while an owner shows a GitHub issue
 * to the meeting (components/CollaborateGuard.jsx): the view is on everyone's
 * screen then too, and the rule is the same.
 */
export function collaborateRedirect({
  inCollaborate, pathname, meetingId, isAuthenticated, authLoading,
} = {}) {
  if (inCollaborate !== true || typeof pathname !== 'string') return null;
  if (ARLO_SCREEN_PATH.test(pathname) || START_PATHS.has(pathname)) return null;
  if (authLoading === true || typeof meetingId !== 'string' || meetingId.length === 0) return null;
  return `/${isAuthenticated === true ? 'meeting' : 'guest-meeting'}/${encodeURIComponent(meetingId)}`;
}

/** The context out of getRunningContext's answer ({ context } or the bare value), or null. */
export function readRunningContext(answer) {
  const value = answer !== null && typeof answer === 'object' && !Array.isArray(answer) ? answer.context : answer;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * Start Collaborate with the screen-share fallback. true when Zoom took it,
 * or says the app is in Collaborate already; false for every other outcome.
 * Never rejects, and logs nothing.
 */
export async function startCollaborateForEveryone(zoomSdk) {
  if (typeof zoomSdk?.startCollaborate !== 'function') return false;
  try {
    await zoomSdk.startCollaborate({ shareScreen: COLLABORATE_GUESSES.shareScreen });
    return true;
  } catch (error) {
    const code = error !== null && typeof error === 'object' ? error.code : null;
    return String(code) === String(COLLABORATE_GUESSES.alreadyStarted);
  }
}

/**
 * End Collaborate for everyone ("close the notes for everyone"; the notes
 * stay shared in Arlo). true when Zoom took it; false for every other
 * outcome, a refusal because nothing was open included. Never rejects, and
 * logs nothing.
 */
export async function endCollaborateForEveryone(zoomSdk) {
  if (typeof zoomSdk?.endCollaborate !== 'function') return false;
  try {
    await zoomSdk.endCollaborate();
    return true;
  } catch {
    return false;
  }
}
