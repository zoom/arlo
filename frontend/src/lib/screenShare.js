/**
 * Whether this person shares their screen, as far as this panel can know it,
 * and the call that ends their share. The server is told (`arlo.hands`
 * `state.sharingScreen`), so that "Arlo, stop that" can mean the share
 * (`stop_screen_share` in lib/arloActions.js).
 *
 * From Zoom's reference, read 2026-12-03 (@zoom/appssdk v0.16.43), and not
 * guessed around:
 *
 *   onShareScreen    "This event triggers when a user in the meeting starts
 *                    or stops sharing their screen." Its payload,
 *                    OnShareScreenEvent: { participantUUID: string
 *                    ("participant id of user sharing screen"), timestamp:
 *                    number, action: "start" | "stop", withSound: boolean }.
 *                    Desktop 5.13.5; host, co-host, panelist, participant and
 *                    attendee; guest mode too.
 *   stopShareScreen  "Stops an ongoing share screen.", no arguments, answers
 *                    a GeneralMessageResponse. Desktop 5.14.0; every role;
 *                    guest mode too. Errors: 10189 "There is no ongoing
 *                    screen share by this user.", 10190 "Collaboration in
 *                    progress."
 *
 * The event is about anyone in the meeting, so it is this person's share
 * only when its `participantUUID` is this person's own (getUserContext).
 * Both are read as untrusted input: an event that is not exactly the
 * documented shape says nothing.
 *
 * None of this could be tried against a real Zoom client when it was
 * written. What the reference does not say is in SCREEN_SHARE_GUESSES, the
 * one place to correct after a real meeting:
 *
 *   sameId             the event's `participantUUID` is taken to be the same
 *                      value getUserContext gives this person as
 *                      `participantUUID`. If Zoom uses another id there, no
 *                      share is ever seen as this person's (the server then
 *                      hears "not known", never a wrong "yes").
 *   firesForOwnShare   the event is taken to fire in the panel of the person
 *                      who shares, not only in everyone else's.
 *   otherStartEndsMine someone else's "start" is taken to end this person's
 *                      share: a meeting has one share at a time unless the
 *                      host allows several, and the reference does not say
 *                      whether a "stop" is sent for the share that was
 *                      replaced. Where several may share at once this makes
 *                      the panel forget a share that still runs.
 *   resolvedIsStopped  stopShareScreen resolving is taken as "the share has
 *                      stopped", without waiting for the event.
 *   appShare           not known: whether sharing Arlo's own view (shareApp,
 *                      lib/shareIssue.js) or Collaborate's screen share also
 *                      fires onShareScreen for this person. If it does,
 *                      `sharingScreen` is true beside `sharingArlo` or
 *                      `collaborate`, which costs nothing: stopping Arlo's
 *                      own share goes first (lib/arloActions.js).
 *   beforeLoad         a share that began before this panel loaded is not
 *                      known: the reference has no call that asks whether
 *                      this person shares. `sharingScreen` is false then,
 *                      which the server reads as "not known", never as "no
 *                      share".
 *
 * So `sharingScreen` false never means "nothing is shared", and true can be
 * out of date in the ways above. A stop that Zoom refuses (10189) is a
 * plain 'sdk_error' of the action. Nothing here is logged: a participant id
 * is a person's.
 */
export const SCREEN_SHARE_GUESSES = Object.freeze({
  sameId: 'participantUUID',
  firesForOwnShare: true,
  otherStartEndsMine: true,
  resolvedIsStopped: true,
  appShare: 'unknown',
  beforeLoad: 'not known',
});

// OnShareScreenEvent.action, as documented
const ACTIONS = new Set(['start', 'stop']);
const MAX_ID_CHARS = 200;

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;

/**
 * What an onShareScreen event says: 'mine_started', 'mine_stopped',
 * 'other_started' or 'other_stopped'; null for anything that is not the
 * documented shape. `selfParticipantUUID`: this person's participant UUID
 * in the meeting, as getUserContext gave it; without one nobody's share is
 * theirs.
 */
export function readShareScreenEvent(payload, selfParticipantUUID) {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const { participantUUID, action } = payload;
  if (!isId(participantUUID) || typeof action !== 'string' || !ACTIONS.has(action)) return null;
  const mine = isId(selfParticipantUUID) && participantUUID === selfParticipantUUID;
  return `${mine ? 'mine' : 'other'}_${action === 'start' ? 'started' : 'stopped'}`;
}

/** Whether this person shares their screen after this event, given what the panel knew before it. */
export function sharingScreenAfter(sharing, payload, selfParticipantUUID) {
  const before = sharing === true;
  switch (readShareScreenEvent(payload, selfParticipantUUID)) {
    case 'mine_started':
      return true;
    case 'mine_stopped':
      return false;
    case 'other_started':
      return SCREEN_SHARE_GUESSES.otherStartEndsMine ? false : before;
    default:
      return before;
  }
}

/**
 * Ask Zoom to stop this person's screen share. Rejects as Zoom does (10189
 * no share by this user, 10190 Collaborate in progress): the caller reports
 * it, and Zoom's error text is never shown or logged.
 */
export async function stopOwnScreenShare(zoomSdk) {
  await zoomSdk.stopShareScreen();
}
