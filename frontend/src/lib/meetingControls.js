/**
 * The meeting controls Arlo has besides muting one person and the timer's
 * start and stop: asking someone to unmute, muting everyone, adding time to a
 * running timer, breakout rooms. Only the calls to Zoom are here; who may ask
 * for them and what is checked first is in lib/arloActions.js, which also
 * runs pausing, resuming and removing Arlo (the status line's own code paths,
 * contexts/MeetingContext.jsx).
 *
 * From Zoom's reference, read 2026-12-04 (@zoom/appssdk v0.16.43,
 * https://appssdk.zoom.us/classes/ZoomSdk.ZoomSdk.html and the type pages),
 * and not guessed around:
 *
 *   toggleParticipantMediaAudio(options: ToggleParticipantMediaAudioOptions):
 *       Promise<GeneralMessageResponse>. "Allows hosts and co-hosts to mute
 *       and unmute all, or specific, meeting participants. The action
 *       doesn't affect the person initiating the request." Options:
 *       { audio: boolean; participants?: string[]; participantUUIDs?:
 *       string[] }, "true = unmute, false = mute", `participants`
 *       deprecated, and for `participantUUIDs`: "If list is empty, all
 *       participants are muted or unmuted based on the action specified.
 *       Maximum 10 participantUUIDs." Host and co-host; no guest mode.
 *       Zoom asks before an unmute: "[AppName] wants to unmute this
 *       participant: [Screen name]" [Don't Allow] [Allow]. Errors: 10105
 *       (all), 10106 (specific), 10107 (more than 10), 10108 "Self
 *       participant is not allowed to include.", 10109 "This participant
 *       didn't join audio."
 *   extendDynamicIndicator(options: { extendDuration: number }):
 *       Promise<GeneralMessageResponse>. "Adds additional time to an existing
 *       dynamic indicator timer. Only works for timers with a down
 *       direction." Desktop 5.17.5; every role; guest mode too.
 *   createBreakoutRooms(options: CreateBreakoutRoomsOptions):
 *       Promise<BreakoutRoomsResponse>. "Deletes all existing breakout rooms
 *       and creates new ones." Options: { numberOfRooms: number; assign:
 *       BreakoutRoomAssignmentMethods; names?: string[] }, "Amount of
 *       breakout rooms to create. Between 1 and 50.", and
 *       BreakoutRoomAssignmentMethods: "automatically" | "manually" |
 *       "participantsChoose". Host and co-host. Errors: 10122, 10095 "The
 *       count is over the max count.", 10096, 10097.
 *   openBreakoutRooms(): Promise<GeneralMessageResponse>. Host and co-host.
 *       Errors: 10121 "Breakout Rooms are already open.", 10100.
 *   closeBreakoutRooms(): Promise<GeneralMessageResponse>. Host and co-host.
 *       Errors: 10092 "Breakout Rooms are not open.", 10101.
 *   pauseRTMS(), resumeRTMS(), stopRTMS(): no options, a
 *       GeneralMessageResponse each, "for the invoking app, for the current
 *       session". No error code is listed for any of them.
 *
 * None of this could be tried against a real Zoom client when it was written
 * (2026-12-04). What the reference does not say, or says two ways, is in
 * MEETING_CONTROL_GUESSES, the one place to correct after a real meeting:
 *
 *   everyoneIsTheEmptyList   "everyone" is sent as `participantUUIDs: []`.
 *                        The reference: "If list is empty, all participants
 *                        are muted or unmuted". Whether leaving the list out
 *                        (it is optional) means the same is not stated, so
 *                        the empty list is what is sent.
 *   everyoneIncludes     not known: whether "all" includes co-hosts or people
 *                        who join later. Only "The action doesn't affect the
 *                        person initiating the request." is stated.
 *   muteAsksNobody       the three consent texts on the page all say
 *                        "unmute"; none is shown for a mute, and the page
 *                        does not say that a mute has none. Taken: a mute
 *                        that resolves has muted.
 *   unmuteResolvedIsAsked  toggleParticipantMediaAudio resolving for an
 *                        unmute is taken as "that person was asked", not
 *                        "they are unmuted". On whose screen Zoom's question
 *                        appears (the caller's or the participant's), and
 *                        whether the call resolves before or after the
 *                        answer, is not stated. Arlo's words for it are
 *                        "asked to unmute" either way.
 *   hostRoles            the caller's role is read from getUserContext, whose
 *                        values are 'host' and 'coHost' (GetUserContextResponse);
 *                        OnParticipantChangeParticipantType writes "cohost".
 *                        Only the first two are taken as host or co-host,
 *                        here as for muting one person (lib/arloActions.js).
 *   extendDurationPerMinute  the unit of `extendDuration` is NOT on the page
 *                        ("extendDuration: number" and nothing else; the
 *                        words "second" and "minute" do not occur in the
 *                        dynamic indicator sections). Taken to be the unit of
 *                        `timer.start`, which is itself a guess: seconds
 *                        (INDICATOR_GUESSES.timerStartPerMinute in
 *                        lib/dynamicIndicator.js). This is that value, so
 *                        one correction there moves both.
 *   extendLimits         not known: a longest extension or a longest timer.
 *                        Arlo adds 1 to 60 minutes at a time (the server's
 *                        rule); what Zoom refuses is 'sdk_error'. No error
 *                        code is listed for extendDynamicIndicator.
 *   extendKeepsText      not known: whether an extended countdown keeps its
 *                        text and its notification. Nothing is sent with it.
 *                        The status the panel sends over a running timer
 *                        starts the countdown again at the time that is left
 *                        (lib/indicatorTimer.js), which after an extension
 *                        includes it.
 *   errorCodeField       a ZoomApiError is taken to carry Zoom's code as
 *                        `code`, a number or digits as text. The reference's
 *                        ZoomApiError page is an index without the shape;
 *                        the rest of the app reads `error.code` the same way
 *                        (contexts/MeetingContext.jsx, 10308).
 *   notOpenCode          '10092', "Breakout Rooms are not open.": documented
 *                        for closeBreakoutRooms. Read from `code` (above).
 *   alreadyOpenCode      '10121', "Breakout Rooms are already open.":
 *                        documented for openBreakoutRooms.
 *   alreadyOpenIsOpened  after rooms were created, openBreakoutRooms
 *                        answering 10121 is taken as "they are open": done.
 *                        Not known: whether createBreakoutRooms ("Deletes all
 *                        existing breakout rooms and creates new ones") works
 *                        at all while rooms are open, whether it closes them,
 *                        or whether the rooms then open are the new ones.
 *   openMovesPeople      not known: whether people assigned "automatically"
 *                        are moved into their rooms when the rooms open, or
 *                        asked to join. configureBreakoutRooms has
 *                        `automaticallyMoveParticipantsIntoRooms`; it is not
 *                        called (its `closeAfter` is minutes in the options
 *                        and seconds in the response, and its response is
 *                        0 | 1 in the type and true / false in the example),
 *                        so the meeting's own setting decides.
 *   roomsContext         no running context is listed for the breakout
 *                        methods, and createBreakoutRooms and
 *                        openBreakoutRooms list a desktop version only
 *                        (5.8.6). What Zoom refuses elsewhere is 'sdk_error'.
 *   roomsAndThePanel     not known: what happens to this panel, its stream
 *                        and its transcript while its person is in a
 *                        breakout room, or the main room is empty. There is
 *                        no event for rooms opening or closing.
 *   rtmsAcceptedIsDone   pauseRTMS, resumeRTMS and stopRTMS resolving is
 *                        taken as done for Arlo's report, as the status line
 *                        takes it for a request: Zoom took it, and the label
 *                        changes when Zoom confirms. No error code is listed
 *                        for any RTMS method, so a refusal is 'sdk_error'
 *                        whatever its reason.
 *
 * Nothing here is logged: a participant's id is a person's, and Zoom's error
 * text may name someone.
 */
import { INDICATOR_GUESSES } from './dynamicIndicator';

export const MEETING_CONTROL_GUESSES = Object.freeze({
  everyoneIsTheEmptyList: true,
  everyoneIncludes: 'unknown',
  muteAsksNobody: true,
  unmuteResolvedIsAsked: true,
  hostRoles: Object.freeze(['host', 'coHost']),
  extendDurationPerMinute: INDICATOR_GUESSES.timerStartPerMinute,
  extendLimits: 'unknown',
  extendKeepsText: 'unknown',
  errorCodeField: 'code',
  notOpenCode: '10092',
  alreadyOpenCode: '10121',
  alreadyOpenIsOpened: true,
  openMovesPeople: 'unknown',
  roomsContext: 'unknown',
  roomsAndThePanel: 'unknown',
  rtmsAcceptedIsDone: true,
});

// ToggleParticipantMediaAudioOptions.audio: "true = unmute, false = mute"
const UNMUTE = true;
const MUTE = false;
// BreakoutRoomAssignmentMethods: the one Arlo uses, and the sheet says so
const ASSIGN = 'automatically';
// CreateBreakoutRoomsOptions.numberOfRooms: "Between 1 and 50"
const MIN_ROOMS = 1;
const MAX_ROOMS = 50;
const CODE_DIGITS = /^[0-9]{1,10}$/;

/** Whether this is a number of breakout rooms: whole, from 1 to 50 (Zoom's rule and the server's). */
export const isRoomCount = (value) => Number.isInteger(value) && value >= MIN_ROOMS && value <= MAX_ROOMS;

/**
 * Zoom's code of an error as text ("10092"), or null when the error has none
 * that is a whole number or digits. Untrusted like everything Zoom answers:
 * only compared, never shown or logged.
 */
export function zoomErrorCode(error) {
  if (error === null || typeof error !== 'object') return null;
  const code = error[MEETING_CONTROL_GUESSES.errorCodeField];
  if (typeof code === 'number') return Number.isInteger(code) && code >= 0 && CODE_DIGITS.test(String(code)) ? String(code) : null;
  return typeof code === 'string' && CODE_DIGITS.test(code) ? code : null;
}

/** Ask this one person to unmute. Always exactly one UUID: with an empty list Zoom acts on everyone. */
export async function askToUnmute(zoomSdk, participantUUID) {
  if (typeof participantUUID !== 'string' || participantUUID.length === 0) throw new Error('no participant');
  await zoomSdk.toggleParticipantMediaAudio({ participantUUIDs: [participantUUID], audio: UNMUTE });
}

/** Mute everyone but the caller: the empty list, and never an unmute. */
export async function muteEveryone(zoomSdk) {
  await zoomSdk.toggleParticipantMediaAudio({ participantUUIDs: [], audio: MUTE });
}

/** Add whole minutes to the countdown on Zoom's indicator, in the unit it was started in. */
export async function extendCountdown(zoomSdk, minutes) {
  await zoomSdk.extendDynamicIndicator({ extendDuration: minutes * MEETING_CONTROL_GUESSES.extendDurationPerMinute });
}

/** Create this many breakout rooms, people assigned automatically. Rooms that exist are replaced (Zoom's rule). */
export async function createRooms(zoomSdk, count) {
  if (!isRoomCount(count)) throw new Error('not a number of rooms');
  await zoomSdk.createBreakoutRooms({ numberOfRooms: count, assign: ASSIGN });
}

/** Open the breakout rooms: true when they are open now, false when Zoom did not open them. Never rejects. */
export async function openRooms(zoomSdk) {
  try {
    await zoomSdk.openBreakoutRooms();
    return true;
  } catch (error) {
    return MEETING_CONTROL_GUESSES.alreadyOpenIsOpened && zoomErrorCode(error) === MEETING_CONTROL_GUESSES.alreadyOpenCode;
  }
}

/** Close the breakout rooms: true when Zoom took it, false when it says none are open. Any other refusal rejects. */
export async function closeRooms(zoomSdk) {
  try {
    await zoomSdk.closeBreakoutRooms();
    return true;
  } catch (error) {
    if (zoomErrorCode(error) === MEETING_CONTROL_GUESSES.notOpenCode) return false;
    throw error;
  }
}
