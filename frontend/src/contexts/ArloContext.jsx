import React, { createContext, useContext, useState, useRef, useCallback, useEffect, useMemo } from 'react';
import { useMeeting } from './MeetingContext';
import { useAuth } from './AuthContext';
import { cleanNotes, NOTES_WRITERS } from '../lib/notesText';
import { MODE_ID, readModeList } from '../lib/modes';
import { readMeetingMessage } from '../lib/meetingMessage';
import { usableName } from '../lib/ownerName';
import { identityReport } from '../lib/arloIdentity';
import { parseApproval, approvalTimeLeft, approvalTexts, hasChoiceOption, AGENT_ACTION, AGENT_CHOICE } from '../lib/approvalKinds';
import { createApprovalNotifier } from '../lib/approvalNotice';
import { handsFor, runArloAction, HAND_TOOLS } from '../lib/arloActions';
import { indicatorTimer, endTimerStoppedElsewhere } from '../lib/indicatorTimer';
import { ownStreamStatus } from '../lib/arloStatus';
import { parseAction, mergeActions, spokenFailureOf, notUnderstoodOf } from '../lib/arloDid';
import { isPublicChannel } from '../lib/channel';
import {
  readThinkingStep, readThinkingChannel, readFixedStep, readArloIndicator,
} from '../lib/thinkingStep';
import { parseGithubResult } from '../lib/githubResult';
import { parseZoomResult } from '../lib/zoomResult';
import { parseZoomMeetingsResult, generalAnswerOrigin } from '../lib/zoomMeetingsResult';
import { panelTimeZone } from '../lib/timeZone';
import { useZoomSdk } from './ZoomSdkContext';
import { useServerSettings } from './ServerSettingsContext';

/**
 * What this panel knows about Arlo in the current meeting: is it here, what is
 * this person to it (owner or participant), the live notes (the owner's, and
 * everyone's while an owner shares them), and the private "ask". The server decides all of it; this only holds what it said.
 *
 * - State comes from GET …/arlo/state once meeting access is verified, and
 *   from `arlo.state` on the meeting socket afterwards.
 * - Notes come from GET …/arlo/notes and `notes.updated`: for an owner always,
 *   and for everyone else (a signed-in participant or a guest) only while the
 *   server says the notes are shared (`notesShared`). Becoming someone who may
 *   see them fetches them; the moment sharing stops, or the state says so,
 *   a non-owner's notes are dropped and later ones are not kept.
 *   `setShareNotes(true | false)` is the owner's switch.
 *   `notesStalled`: the server said its last run to write the notes failed
 *   (`notes.status`, or `stalled` with GET …/arlo/notes), for the same people
 *   and no one else. Only its own `true` counts; notes that arrive on the
 *   socket end it (the server does not say when a run succeeds again), as does
 *   no longer holding notes (also when the server refuses a read), another
 *   meeting, sign-out and the meeting being over. The `stalled` of a read is
 *   taken only when the socket said nothing about the notes since that read began.
 *   `shareNotesForOpening()` turns it on for an owner who opens the notes for
 *   everyone (POST …/arlo/open-notes).
 * - A message for another meeting id is ignored (an owner's socket can be
 *   told about another meeting).
 * - Routes and messages go by the meeting id the server verified
 *   (`verifiedMeetingId`), not the one read from the Zoom SDK: the two can
 *   differ. The SDK's id only says when the panel moved to another meeting.
 * - When the meeting ends the server deletes its data and says so: role
 *   'participant', no owner, nothing shared. The panel keeps what it had, so
 *   the notes on screen (the owner's, or the shared ones a participant was
 *   reading) stay until another meeting is opened.
 * - Leaving the meeting is the same for this panel as the meeting ending
 *   (`meetingOver`): the server's word may never arrive, the socket is closed.
 * - While notes are held, the meeting's transcript and timeline are
 *   held with them (MeetingContext), so the meeting record still opens.
 *
 * - `paused` is about the meeting (true only when every live stream in it is
 *   paused); `myStreamPaused` is about this person's own stream. Several people
 *   can each run a stream in one meeting.
 * - `myStreamLive` is the server's word on whether a stream of this person's
 *   own runs right now (owners only): false while Arlo is in the meeting only
 *   through another person's stream, null when the server did not say.
 * - What is held belongs to the signed-in person: when they stop being signed
 *   in (sign-out, session loss, deauthorization) or someone else is signed in,
 *   the state, the notes and the way back to them are dropped. An owner is
 *   always signed in: without a session the role is never 'owner'.
 *
 * - `ownerName` is null when the server has no name for the owner (a blank
 *   counts as none). An owner's panel then tells the server this person's Zoom
 *   screen name, once per meeting; the server shows it only when the account
 *   has no name of its own, and deletes it with the meeting.
 *
 * - Approvals: someone asks the owners for something (today: to share the
 *   notes with everyone in the meeting; the server does it when an owner agrees). An owner's panel reads the open ones from
 *   GET …/arlo/approvals when it learns it is an owner, and keeps them in step
 *   from `arlo.approval` / `arlo.approval.closed`: `approvals`, oldest first,
 *   without duplicates and without those past their time. One that arrives
 *   on the socket while the panel is not on screen is also said through Zoom's
 *   notification, in fixed words (lib/approvalNotice.js). Only an owner holds
 *   any. `answerApproval` reports the owner's answer; for a choice between
 *   two or three things ('agent_choice') the answer names the option that
 *   was pressed. An approval's
 *   `expiresAt` here is by this panel's clock, counted from when it was
 *   received (lib/approvalKinds.js approvalTimeLeft): the server's clock and
 *   the panel's can be minutes apart.
 * - A read the server refuses (401 or 403 from …/arlo/state or …/arlo/notes)
 *   takes away the shared notes a non-owner holds. An owner's own notes stay.
 * - A participant's own request for the notes is `notesRequest`: null, or
 *   where it stands. The outcome comes as `arlo.approval.closed` for the id
 *   the server gave it; it clears by itself two minutes after it ended, and at
 *   once when the notes are shared (they are on screen then).
 *
 * - Hands: an owner's panel tells the server over the socket what it can do
 *   with the Zoom Apps SDK (`arlo.hands`: the Zoom role, and the tools from
 *   lib/arloActions.js handsFor), once the server spoke on that socket, and
 *   again when either changes; someone who stops being an owner clears it.
 *   With the tools goes `state`, what this panel knows about the meeting, as
 *   exactly four booleans and nothing else, so that the server can work out
 *   what "stop that" means: `collaborate` (the notes are open for everyone:
 *   ZoomSdkContext `inCollaborate`), `sharingScreen` (this person shares
 *   their screen, as far as Zoom's share event told this panel:
 *   lib/screenShare.js), `sharingArlo` (this panel shares Arlo's own view, an
 *   issue shown to the meeting, once Zoom took the share:
 *   SharedIssueContext tells it through `reportSharedView`), `timerRunning`
 *   (a countdown this panel started has not ended: lib/indicatorTimer.js).
 *   It is announced again when one of them changes. false is "not known to
 *   be so", never "known not to be": a panel that reloads has forgotten.
 *   Only an owner's panel says any of it; the announcement that clears the
 *   tools carries no state.
 *   Three of the tools are about this person's own stream and are announced
 *   only while they can be done on this panel (pause is per stream):
 *   `pause_arlo` while it is live and not paused, `resume_arlo` while it is
 *   paused, `remove_arlo` while there is one, read exactly as the status
 *   line reads it (lib/arloStatus.js). The announcement follows each change.
 *   They run the status line's own Pause, Resume and Remove Arlo
 *   (MeetingContext). After "Remove Arlo" the stream is gone and this person
 *   is still an owner (the server remembers who ran a stream), so the result
 *   is reported and retried like any other.
 *   An `arlo.action` for this meeting is run once (a repeated `actionId` is
 *   ignored) and its result reported to …/arlo/actions/<id>/result. A report
 *   that does not reach the server is sent again (RESULT_RETRY_MS) while this
 *   panel may still act; Zoom is never asked twice. Only an owner's panel
 *   runs anything, and not after the meeting is over.
 *
 * - `spokenFailure`: a request that was said aloud, or written in the meeting
 *   chat, and that Arlo just could not do, for an owner: null, or
 *   { id, label, heard, channel } (the server's
 *   sentence, and what Arlo heard when the server sent that). Only from an
 *   `arlo.did` that arrives while the panel is open, for SPOKEN_FAILURE_MS or
 *   until the next one; gone with the meeting, its end, and sign-out. For the
 *   owner's notes screen only (components/arlo/SpokenFailure.jsx).
 * - `notUnderstood`: a request said aloud, or written in the meeting chat, that Arlo could do nothing with
 *   (an owners-only `arlo.did` of the tool 'none' that failed), told live:
 *   null, or { id } for NOT_UNDERSTOOD_MS. The id and nothing else: it is
 *   for the short notice in fixed words (components/arlo/UnsureNotice.jsx)
 *   and, through MeetingContext, for "Arlo isn't sure" on Zoom's
 *   indicator. What was heard stays in `spokenFailure` and the record.
 * - `actions`: what Arlo was asked and did in this meeting, oldest first
 *   (lib/arloDid.js). Read from GET …/arlo/actions once access is verified
 *   and the state is known, kept in step by `arlo.did`; one entry per id. The
 *   server gives everyone the public ones and an owner their own private ones
 *   too; a private one is not kept by a panel that is not an owner's. Cleared
 *   with the meeting like the notes, and kept after the meeting only by
 *   someone who holds notes (the meeting record is kept on the same rule).
 * - `thinking`: Arlo is handling a request (`arlo.thinking`, to owners). Off
 *   when the server says so, and by itself THINKING_MS after the last "on".
 *   MeetingContext is told, for Zoom's indicator. `thinkingStep`: what the
 *   server says Arlo is doing right now ("Writing an answer"), or null;
 *   `thinkingChannel`: 'voice' when the request was said in the meeting,
 *   'chat' when it was written in the meeting chat, 'panel' when typed, or
 *   null. Both read as untrusted input (lib/thinkingStep.js), replaced by
 *   every "on" and gone with "off". Zoom's indicator, which everyone in the
 *   meeting sees, gets a step only for a request said aloud or written in the
 *   chat (lib/channel.js `isPublicChannel`), and only as one of its own fixed sentences: the
 *   server's `publicStep` (the step without its name, number or length) when
 *   it is one, else the step when it is one. The status line keeps the step.
 * - Not in the value: the task of a typed request that changes the meeting
 *   (`arlo.indicator` { on, step }, to owners). It is for Zoom's indicator
 *   alone: MeetingContext is told which fixed sentence, and nothing on a
 *   screen changes with it. Off when the server says so, when the socket is
 *   replaced or the meeting changes, and by itself TASK_MS after the last "on".
 * - `ask` answers { answer } or { answer, action: { id, tool, status } } when
 *   the request was something to do: status 'done', 'failed' or
 *   'waiting_approval'. `id` is the action's, as in `actions`. With
 *   `general: true` when the server says the answer is not from this meeting
 *   (a general question, answered from what the model knows), and then with
 *   `searched: true` when the server says the model searched the web for it
 *   and `sources` (host names, three at most) when it named sites that can
 *   be shown. The panel's time zone goes with the question when the browser
 *   names one.
 *
 * Nothing here is logged: state, notes, questions and answers are meeting content.
 */
const ArloContext = createContext();

const ROLES = new Set(['owner', 'participant']);
const WHO_CAN_ASK = new Set(['owner', 'anyone']);
const MAX_QUESTION_CHARS = 500;
// The longest display name the server takes from a panel
const MAX_SUPPLIED_NAME_CHARS = 100;
const MAX_ANSWER_CHARS = 4000;
// After a stream started: how long to wait for the server to say whose it is
const STATE_AFTER_START_MS = 3000;

// `present` and `role` are null until the server answered: "not known" is not "not here"
const NOT_LOADED = Object.freeze({
  loaded: false, present: null, paused: false, myStreamPaused: false, myStreamLive: null, role: null, ownerName: null, whoCanAsk: 'owner',
  notesShared: false, notesBy: null, mode: null, modes: [],
});

/** Who holds notes: an owner, and everyone while the owners share them. */
const mayHoldNotes = (state) => state.role === 'owner' || state.notesShared === true;

// How many approvals an owner's panel holds at once (the server allows 20 open per meeting)
const MAX_APPROVALS = 20;
// The ids of approvals that ended, so one that is announced late is not shown again
const MAX_CLOSED_REMEMBERED = 100;
// After a request for the notes ended, the participant may ask again in this long (the server's rule)
const ASK_NOTES_AGAIN_MS = 2 * 60 * 1000;
// A request that ran out without the server saying so (the socket was away)
const NOTES_REQUEST_LATE_MS = 3000;
const NOTES_OUTCOMES = {
  approved: 'shared', declined: 'declined', expired: 'expired', failed: 'failed',
};
// The longest text from the server this panel shows for a request it would not take
const MAX_SERVER_MESSAGE_CHARS = 200;
const NOTES_REQUEST_MESSAGES = {
  409: 'Arlo isn\'t taking notes for anyone right now.',
  429: 'You asked a moment ago. Give it a couple of minutes.',
  failed: 'Couldn\'t ask for the notes. Try again.',
};

const ASK_MESSAGES = {
  empty: 'Type a question first.',
  tooLong: `Keep the question under ${MAX_QUESTION_CHARS} characters.`,
  busy: 'Arlo is still answering.',
  noMeeting: 'Open Arlo in a meeting to ask.',
  401: 'Sign in to ask Arlo.',
  403: 'You can\'t ask Arlo in this meeting.',
  409: 'Nothing has been said since Arlo joined.',
  429: 'Arlo is busy. Try again in a moment.',
  failed: 'Arlo could not answer right now.',
};

/**
 * The kinds of meeting the server offers (demo mode only) and, for an owner,
 * this meeting's own: { mode, modes }. `mode` is null for anyone but an
 * owner, and when it is not one of the list (lib/modes.js reads the list).
 */
function readModes(data) {
  const modes = readModeList(data.modes);
  const mode = data.role === 'owner' && modes.some((one) => one.id === data.mode) ? data.mode : null;
  return { mode, modes };
}

/** The state object the server sends, rebuilt from known fields. null when it is not one. */
function parseState(data) {
  if (data === null || typeof data !== 'object') return null;
  if (typeof data.present !== 'boolean' || !ROLES.has(data.role)) return null;
  return {
    present: data.present,
    paused: data.paused === true,
    // Absent from a server that does not tell the streams apart yet: false
    myStreamPaused: data.myStreamPaused === true,
    // Owners only. null: the server did not say (a participant, or an older server)
    myStreamLive: data.role === 'owner' && typeof data.myStreamLive === 'boolean' ? data.myStreamLive : null,
    role: data.role,
    ownerName: usableName(data.ownerName),
    whoCanAsk: WHO_CAN_ASK.has(data.whoCanAsk) ? data.whoCanAsk : 'owner',
    // Absent from a server that does not share notes yet: not shared
    notesShared: data.notesShared === true,
    // Who writes the notes, once an owner chose for the meeting. null: nobody
    // chose, the deployment's own writer does
    notesBy: NOTES_WRITERS.has(data.notesBy) ? data.notesBy : null,
    ...readModes(data),
  };
}

const REFUSED = new Set([401, 403]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// The longest Zoom role the server takes in an announcement
const MAX_ZOOM_ROLE_CHARS = 32;
// The ids of the actions this panel was sent, so one that is sent again is not run again
const MAX_ACTIONS_REMEMBERED = 200;
const SOCKET_OPEN = 1;
// "Arlo is thinking…" ends by itself this long after the last "on"
const THINKING_MS = 30 * 1000;
// A task on Zoom's indicator ends by itself this long after the last "on": an "off" that was lost must not leave it standing
const TASK_MS = 30 * 1000;
// A task is kept at least this long after its "on". Sharing the notes or
// posting to the chat is over at once: "off" comes with "on", and Zoom's
// indicator is given a state only when it has lasted (COALESCE_MS in
// hooks/useDynamicIndicator.js), so the task would never show
export const TASK_MIN_MS = 500;
// How long the notes screen says that a spoken request could not be done
const SPOKEN_FAILURE_MS = 10 * 1000;
// How long a request that was not understood is held for the notice (as long as Zoom's indicator says it)
const NOT_UNDERSTOOD_MS = 4 * 1000;
const NO_ACTIONS = Object.freeze([]);
// How a typed request for something to do can stand when the server answers
const ASK_ACTION_STATUSES = new Set(['done', 'failed', 'waiting_approval']);
const MAX_TOOL_CHARS = 64;
const MAX_ACTION_ID_CHARS = 64;
// A result the server did not take is reported again after these waits, then given up
const RESULT_RETRY_MS = [1000, 3000, 7000];
// The server may take it next time: it failed, was busy, or timed out. Any
// other refusal is its answer.
const reportAgainAfter = (status) => status >= 500 || status === 429 || status === 408;

/** What the server's clock said when it answered (the `Date` header), in ms; null when it did not say. */
function serverClock(res) {
  const at = Date.parse(res.headers?.get?.('Date') ?? '');
  return Number.isFinite(at) ? at : null;
}

/** The server's own words for a refusal, when they are short text; null otherwise. Shown as text only. */
function shortServerMessage(data) {
  const text = typeof data?.message === 'string' ? data.message.trim() : '';
  return text.length > 0 && text.length <= MAX_SERVER_MESSAGE_CHARS ? text : null;
}

const arloUrl = (meetingId, name) => `/api/meetings/by-zoom-id/${encodeURIComponent(meetingId)}/arlo/${name}`;

export function ArloProvider({ children }) {
  const {
    ws, meetingId, verifiedMeetingId, meetingAccess, meetingEnded, leftMeeting, lastMeetingId, switchingMeeting,
    setRecordRetained, setArloThinking, setArloThinkingStep, setArloTask, setArloWaiting, reportArloDid, reportArloUnsure,
    rtmsPhase, pauseRTMS, resumeRTMS, stopRTMS,
  } = useMeeting();
  // The status line's own Pause, Resume and Remove Arlo, for Arlo's `pause_arlo`, `resume_arlo` and `remove_arlo`
  const streamControlsRef = useRef(null);
  streamControlsRef.current = { pauseRTMS, resumeRTMS, stopRTMS };
  // The id for everything asked of the server and accepted from it; none before
  // access is verified or out of the meeting
  const serverMeetingId = meetingId ? verifiedMeetingId : null;
  // Over for this panel: Zoom said the meeting ended, or this person left it
  const meetingOver = meetingEnded === true || leftMeeting === true;
  const { isAuthenticated, user } = useAuth();
  const {
    userContext, zoomSdk, chatSupported, waitingRoomSupported, invitationSupported, reactionSupported, muteSupported, openUrlSupported,
    dynamicIndicatorSupported, collaborateSupported, endCollaborateSupported, stopShareSupported, inCollaborate, sharingScreen,
    noteScreenShareStopped, muteEveryoneSupported, extendTimerSupported, createRoomsSupported, closeRoomsSupported,
  } = useZoomSdk();
  const noteScreenShareStoppedRef = useRef(noteScreenShareStopped);
  noteScreenShareStoppedRef.current = noteScreenShareStopped;
  // The deployment's GitHub repository, from the server's settings: an issue is opened only
  // there (lib/arloActions.js checks the value and the URL the server sends)
  const { features } = useServerSettings();
  const githubRepo = typeof features?.github?.repo === 'string' ? features.github.repo : null;
  const githubRepoRef = useRef(githubRepo);
  githubRepoRef.current = githubRepo;
  // The deployment lets Arlo save notes to Zoom Docs: only then does this panel open a document for it
  const zoomDocsEnabled = features?.zoomDocs?.enabled === true;
  const zoomDocsEnabledRef = useRef(zoomDocsEnabled);
  zoomDocsEnabledRef.current = zoomDocsEnabled;
  // This person's role in the Zoom meeting, as Zoom reports it
  const zoomRole = typeof userContext?.role === 'string' && userContext.role.length > 0
    && userContext.role.length <= MAX_ZOOM_ROLE_CHARS ? userContext.role : 'attendee';
  const zoomRoleRef = useRef(zoomRole);
  zoomRoleRef.current = zoomRole;
  const zoomSdkRef = useRef(zoomSdk);
  zoomSdkRef.current = zoomSdk;
  // Who this person is in the Zoom meeting, when Zoom said: Arlo cannot mute them through their own panel
  const selfParticipantUUIDRef = useRef(null);
  selfParticipantUUIDRef.current = typeof userContext?.participantUUID === 'string' && userContext.participantUUID.length > 0
    ? userContext.participantUUID : null;
  // Zoom's notification for a sheet that arrives while the panel is not on screen, once per approval
  const [notifyApproval] = useState(createApprovalNotifier);
  // Who is signed in; null when nobody is
  const identity = isAuthenticated ? String(user?.id ?? '') : null;
  const signedInRef = useRef(isAuthenticated);
  signedInRef.current = isAuthenticated;
  const accessVerified = meetingAccess?.status === 'verified';

  const [state, setState] = useState(NOT_LOADED);
  // This person's own stream, as the status line reads it: 'live', 'paused',
  // 'reconnecting', or null when there is none of theirs (lib/arloStatus.js)
  const ownStream = state.role === 'owner'
    ? ownStreamStatus({ phase: rtmsPhase, present: state.present, myStreamPaused: state.myStreamPaused, myStreamLive: state.myStreamLive })
    : null;
  const ownStreamRef = useRef(ownStream);
  ownStreamRef.current = ownStream;
  const [everPresent, setEverPresent] = useState(false);
  const [notes, setNotes] = useState(null);
  // The notes route has answered for this meeting (an owner without notes is known then)
  const [notesAnswered, setNotesAnswered] = useState(false);
  // The server said its last run to write the notes failed (`notes.status`, GET …/arlo/notes)
  const [notesStalled, setNotesStalled] = useState(false);
  // How many times the socket spoke about this meeting's notes (`notes.updated`,
  // `notes.status`): a read that began before the last one is older than it
  const notesWordsRef = useRef(0);
  // The server said a stream started and has not yet sent the state that follows it
  const [awaitingState, setAwaitingState] = useState(false);
  const [asking, setAsking] = useState(false);
  // Requests waiting for this owner's answer, oldest first
  const [approvals, setApprovals] = useState([]);
  // This participant's own request for the notes: null, or where it stands
  const [notesRequest, setNotesRequest] = useState(null);
  const [requestingNotes, setRequestingNotes] = useState(false);

  // What Arlo was asked and did in this meeting, oldest first
  const [actions, setActions] = useState(NO_ACTIONS);
  // What Arlo last found or did on GitHub for this owner (lib/githubResult.js), or null.
  // Private to them: from their own typed request, or one they approved
  const [githubResult, setGithubResult] = useState(null);
  // The Zoom Doc Arlo last saved the notes to for this owner (lib/zoomResult.js), or null.
  // One result at a time: this one and a GitHub result take each other's place
  const [zoomDocResult, setZoomDocResult] = useState(null);
  // What Zoom last answered about this owner's past meetings (lib/zoomMeetingsResult.js), or null
  const [zoomMeetingsResult, setZoomMeetingsResult] = useState(null);
  // Arlo is handling a request: null, or { step, channel, publicStep } as the
  // last "on" said. A new object per "on", so each restarts the wait
  const [thinkingNow, setThinkingNow] = useState(null);
  // The task of a typed request that changes the meeting, for Zoom's indicator
  // only: null, or { step } with one of its fixed sentences. A new object per "on"
  const [taskNow, setTaskNow] = useState(null);
  // The same task, readable where a message is handled: an "off" needs to know which "on" it ends
  const taskRef = useRef(null);
  const showTask = useCallback((task) => {
    taskRef.current = task;
    setTaskNow(task);
  }, []);
  // A request said aloud that just failed, told live by `arlo.did` (never one
  // read from GET …/arlo/actions): null, or { id, label, heard }. A new object
  // per message, so each one restarts the wait and takes the last one's place
  const [spokenFailure, setSpokenFailure] = useState(null);
  // A request said aloud that Arlo could do nothing with, told live: null, or { id }
  const [notUnderstood, setNotUnderstood] = useState(null);
  // Arlo's own view is shared as a screen by this panel, as SharedIssueContext
  // says (it sits below this provider), and how that share is stopped
  const [sharingArlo, setSharingArlo] = useState(false);
  const stopSharedViewRef = useRef(null);
  const reportSharedView = useCallback((sharing, stop) => {
    const shared = sharing === true && typeof stop === 'function';
    stopSharedViewRef.current = shared ? stop : null;
    setSharingArlo(shared);
  }, []);
  // A countdown this panel started on Zoom's indicator has not ended
  const [timerRunning, setTimerRunning] = useState(() => indicatorTimer.running());
  useEffect(() => {
    const read = () => setTimerRunning(indicatorTimer.running());
    const stopStart = indicatorTimer.onStart(read);
    const stopEnd = indicatorTimer.onEnd(read);
    read();
    return () => {
      stopStart();
      stopEnd();
    };
  }, []);
  // The socket the server has spoken on about this meeting: it is subscribed
  const [liveSocket, setLiveSocket] = useState(null);

  // Read by the socket handler, which must not wait for a render
  const ranActionsRef = useRef(new Set());
  const resultTimersRef = useRef(new Set());
  const handsSentRef = useRef({ socket: null, json: null });
  const stateRef = useRef(NOT_LOADED);
  const endedRef = useRef(false);
  const askingRef = useRef(false);
  const closedApprovalsRef = useRef(new Map()); // id -> outcome, the newest MAX_CLOSED_REMEMBERED
  // The approvals held right now, for an answer that names an option
  const approvalsRef = useRef([]);
  approvalsRef.current = approvals;
  const requestingNotesRef = useRef(false);
  const notesRequestRef = useRef(null);

  const putNotesRequest = useCallback((value) => {
    notesRequestRef.current = value;
    setNotesRequest(value);
  }, []);

  /** Nothing of the approvals or of a request for the notes is held any more. */
  const dropApprovals = useCallback(() => {
    closedApprovalsRef.current = new Map();
    setApprovals([]);
    putNotesRequest(null);
  }, [putNotesRequest]);
  const serverMeetingIdRef = useRef(serverMeetingId);
  serverMeetingIdRef.current = serverMeetingId;
  // The meeting this state belongs to. Leaving the meeting (no id) keeps it;
  // only another meeting replaces it.
  const heldMeetingIdRef = useRef(null);

  useEffect(() => {
    if (!meetingId || heldMeetingIdRef.current === meetingId) return;
    const hadMeeting = heldMeetingIdRef.current !== null;
    heldMeetingIdRef.current = meetingId;
    if (!hadMeeting) return;
    stateRef.current = NOT_LOADED;
    endedRef.current = false;
    setState(NOT_LOADED);
    setEverPresent(false);
    setNotes(null);
    setNotesAnswered(false);
    setNotesStalled(false);
    setAwaitingState(false);
    setActions(NO_ACTIONS);
    setThinkingNow(null);
    showTask(null);
    setSpokenFailure(null);
    setNotUnderstood(null);
    setGithubResult(null);
    setZoomDocResult(null);
    setZoomMeetingsResult(null);
    ranActionsRef.current = new Set();
    dropApprovals();
  }, [meetingId, dropApprovals, showTask]);

  // The person signed out, lost the session, was deauthorized, or someone else
  // is signed in: nothing held for the person before may show any more. With
  // no notes held, MeetingContext drops the kept transcript and timeline too.
  const identityRef = useRef(identity);
  useEffect(() => {
    const previous = identityRef.current;
    identityRef.current = identity;
    if (previous === null || previous === identity) return;
    stateRef.current = NOT_LOADED;
    setState(NOT_LOADED);
    setEverPresent(false);
    setNotes(null);
    setNotesAnswered(false);
    setNotesStalled(false);
    setAwaitingState(false);
    setActions(NO_ACTIONS);
    setThinkingNow(null);
    showTask(null);
    setSpokenFailure(null);
    setNotUnderstood(null);
    setGithubResult(null);
    setZoomDocResult(null);
    setZoomMeetingsResult(null);
    dropApprovals();
  }, [identity, dropApprovals, showTask]);

  useEffect(() => {
    if (!awaitingState) return undefined;
    const timer = setTimeout(() => setAwaitingState(false), STATE_AFTER_START_MS);
    return () => clearTimeout(timer);
  }, [awaitingState]);

  useEffect(() => {
    endedRef.current = meetingOver;
  }, [meetingOver]);

  // A result is for the meeting it was asked in: gone when that is over or left
  useEffect(() => {
    if (meetingOver || !meetingId) {
      setGithubResult(null);
      setZoomDocResult(null);
      setZoomMeetingsResult(null);
    }
  }, [meetingOver, meetingId]);

  // A result from the server, for an owner in a meeting that is not over:
  // what GitHub answered, or the Zoom Doc the notes were saved to. One this
  // panel may not show (lib/githubResult.js, lib/zoomResult.js) changes
  // nothing; one it may show takes the place of the one before, of either kind
  // Answers whether the result is shown. There is one place for what Arlo
  // last answered or found: a result that is shown stands there alone, and
  // the Ask box then shows no sentence of its own beside it
  const takeResult = useCallback((value) => {
    if (stateRef.current.role !== 'owner' || !signedInRef.current || endedRef.current) return false;
    const fromGithub = parseGithubResult(value, githubRepoRef.current);
    if (fromGithub !== null) {
      setGithubResult(fromGithub);
      setZoomDocResult(null);
      setZoomMeetingsResult(null);
      return true;
    }
    const fromZoom = parseZoomResult(value);
    if (fromZoom !== null) {
      setZoomDocResult(fromZoom);
      setGithubResult(null);
      setZoomMeetingsResult(null);
      return true;
    }
    const fromMeetings = parseZoomMeetingsResult(value);
    if (fromMeetings !== null) {
      setZoomMeetingsResult(fromMeetings);
      setGithubResult(null);
      setZoomDocResult(null);
      return true;
    }
    return false;
  }, []);
  const dismissZoomMeetingsResult = useCallback(() => setZoomMeetingsResult(null), []);
  const dismissGithubResult = useCallback(() => setGithubResult(null), []);
  const dismissZoomDocResult = useCallback(() => setZoomDocResult(null), []);

  const applyState = useCallback((data) => {
    const parsed = parseState(data);
    if (!parsed) return;
    // Only a signed-in person owns a stream. A socket opened before the session
    // ended can still be told "owner": that is no longer this panel's role.
    const next = signedInRef.current || parsed.role !== 'owner'
      ? parsed
      : { ...parsed, role: 'participant', myStreamPaused: false, myStreamLive: null, mode: null };
    const prev = stateRef.current;
    // After the meeting ended the server has nothing left to say about it:
    // Arlo is gone, and who this person was to it stays as it was.
    const merged = endedRef.current && prev.loaded
      ? { ...prev, present: false, paused: false, myStreamPaused: false, myStreamLive: prev.myStreamLive === null ? null : false }
      : { loaded: true, ...next };
    stateRef.current = merged;
    setState(merged);
    if (merged.present) setEverPresent(true);
  }, []);

  // The server refused a read (401, 403): shared notes held by someone who is
  // not an owner go, and what was said about them. An owner's own notes follow their own rules.
  const dropRefusedNotes = useCallback(() => {
    if (stateRef.current.role === 'owner' && signedInRef.current) return;
    setNotes(null);
    setNotesStalled(false);
  }, []);

  // The state again, when something says it changed and the socket's word may
  // have been missed. Silent: the socket's `arlo.state` is the usual way.
  const refreshState = useCallback(() => {
    const id = serverMeetingIdRef.current;
    if (!id) return;
    fetch(arloUrl(id, 'state'), { credentials: 'include' })
      .then((res) => {
        if (REFUSED.has(res.status) && serverMeetingIdRef.current === id) dropRefusedNotes();
        return res.ok ? res.json() : null;
      })
      .then((data) => { if (data && serverMeetingIdRef.current === id) applyState(data); })
      .catch(() => {});
  }, [applyState, dropRefusedNotes]);

  // Newer notes win. Notes for someone who may not see them are not kept: an
  // owner is always signed in; anyone else holds notes only while they are shared.
  // `fromSocket`: they just arrived on the socket, so they are not behind; the
  // answer of a read says for itself whether they are (`stalled`)
  const applyNotes = useCallback((value, { fromSocket = true } = {}) => {
    const clean = cleanNotes(value);
    if (!clean) return;
    const current = stateRef.current;
    const asOwner = current.role === 'owner' && signedInRef.current;
    if (!asOwner && current.notesShared !== true) return;
    // Notes arrived: they are current (the server says nothing more when a run succeeds again)
    if (fromSocket) setNotesStalled(false);
    setNotes((prev) => (
      prev && prev.throughSeqNo !== null && clean.throughSeqNo !== null && prev.throughSeqNo > clean.throughSeqNo
        ? prev
        : clean
    ));
  }, []);

  // A request for this owner's answer. Kept once, oldest first; not for someone
  // who is not an owner, not when it already ended or is past its time.
  // `fetched`: read from the server (an older one), not just announced on the
  // socket; `serverNow`: the server's clock when it answered, if it said.
  // Held with `expiresAt` by this panel's clock, counted from now.
  // `announce`: it just arrived, so one this panel shows is also said through
  // Zoom when the panel is not on screen (lib/approvalNotice.js).
  const addApprovals = useCallback((values, { fetched = false, serverNow = null, announce = false } = {}) => {
    if (stateRef.current.role !== 'owner' || !signedInRef.current) return;
    const now = Date.now();
    const fresh = (Array.isArray(values) ? values : []).map(parseApproval)
      .filter((one) => one !== null && !closedApprovalsRef.current.has(one.id))
      .map((one) => ({
        id: one.id,
        kind: one.kind,
        askedBy: one.askedBy,
        // An 'agent_action''s texts, whole (lib/approvalKinds.js); null otherwise.
        // An 'agent_choice' has the question, the request and its options
        question: one.question,
        options: one.options,
        primaryLabel: one.primaryLabel,
        body: one.body,
        request: one.request,
        askerVerified: one.askerVerified,
        channel: one.channel,
        expiresAt: now + approvalTimeLeft(one, { now, fetched, serverNow }),
        serverExpiresAt: one.expiresAt,
      }))
      .filter((one) => one.expiresAt > now);
    if (fresh.length === 0) return;
    if (announce) {
      fresh.filter((one) => approvalTexts(one) !== null).forEach((one) => notifyApproval(zoomSdkRef.current, one.id));
    }
    setApprovals((prev) => {
      const next = [...prev];
      fresh.forEach((one) => {
        if (next.length < MAX_APPROVALS && !next.some((held) => held.id === one.id)) next.push(one);
      });
      // They all wait equally long, so the one the server closes first was asked first
      return next.length === prev.length ? prev : next.sort((a, b) => a.serverExpiresAt - b.serverExpiresAt);
    });
  }, [notifyApproval]);

  /** An approval ended (answered here or elsewhere, or it ran out): it leaves the line. */
  const closeApproval = useCallback((id, outcome) => {
    if (typeof id !== 'string' || id.length === 0 || id.length > 64) return;
    const closed = closedApprovalsRef.current;
    closed.delete(id);
    if (closed.size >= MAX_CLOSED_REMEMBERED) closed.delete(closed.keys().next().value);
    closed.set(id, outcome);
    setApprovals((prev) => (prev.some((one) => one.id === id) ? prev.filter((one) => one.id !== id) : prev));
    // This person's own request: how it ended
    const mine = notesRequestRef.current;
    if (mine && mine.status === 'asked' && mine.id === id && NOTES_OUTCOMES[outcome]) {
      putNotesRequest({ status: NOTES_OUTCOMES[outcome] });
      // Agreed: the notes are shared now. The state says so; read it in case
      // the socket's word was missed
      if (outcome === 'approved' && stateRef.current.notesShared !== true) refreshState();
    }
  }, [putNotesRequest, refreshState]);

  // What Arlo was asked and did, put with what is held. A private action is
  // for its owner alone: a panel that is not an owner's does not keep one.
  const addActions = useCallback((values) => {
    const asOwner = stateRef.current.role === 'owner' && signedInRef.current;
    const fresh = (Array.isArray(values) ? values : []).map(parseAction)
      .filter((one) => one !== null && (one.public || asOwner));
    if (fresh.length > 0) setActions((prev) => mergeActions(prev, fresh));
  }, []);

  // Something for this panel to do with the Zoom Apps SDK, once: only an
  // owner's panel does, and not after the meeting is over. How it went is
  // reported to the server; nothing of it is logged or kept.
  const runAction = useCallback((data) => {
    if (stateRef.current.role !== 'owner' || !signedInRef.current || endedRef.current) return;
    const id = serverMeetingIdRef.current;
    const { actionId } = data;
    if (!id || typeof actionId !== 'string' || !UUID.test(actionId)) return;
    const ran = ranActionsRef.current;
    if (ran.has(actionId)) return;
    if (ran.size >= MAX_ACTIONS_REMEMBERED) ran.delete(ran.values().next().value);
    ran.add(actionId);
    // Asked again before Zoom acts on something that took time to prepare
    const stillAllowed = () => stateRef.current.role === 'owner' && signedInRef.current && !endedRef.current
      && serverMeetingIdRef.current === id;
    // The result, until the server has it: without it the server records a
    // failure although Zoom acted, and asking again would act twice. The same
    // result is sent each time (the server takes a repeat); Zoom is not asked again.
    const report = async (body, attempt) => {
      let again = false;
      try {
        const res = await fetch(arloUrl(id, `actions/${encodeURIComponent(actionId)}/result`), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body,
        });
        again = reportAgainAfter(res.status);
      } catch {
        again = true;
      }
      // Given up: the server stops waiting by itself
      if (!again || attempt >= RESULT_RETRY_MS.length) return;
      const timers = resultTimersRef.current;
      const timer = setTimeout(() => {
        timers.delete(timer);
        if (stillAllowed()) report(body, attempt + 1);
      }, RESULT_RETRY_MS[attempt]);
      timers.add(timer);
    };
    runArloAction(zoomSdkRef.current, { tool: data.tool, args: data.args }, {
      zoomRole: zoomRoleRef.current,
      stillAllowed,
      selfParticipantUUID: selfParticipantUUIDRef.current,
      githubRepo: githubRepoRef.current,
      zoomDocsEnabled: zoomDocsEnabledRef.current,
      // A countdown on Zoom's indicator: the same record the status hook reads (MeetingContext)
      indicatorTimer,
      // Arlo's own view shared by this panel: stopped the way "Stop showing" does it
      sharedView: {
        sharing: () => stopSharedViewRef.current !== null,
        stop: async () => { await stopSharedViewRef.current?.(); },
      },
      // This person's own stream: what it does now, and the status line's own Pause, Resume and Remove Arlo
      arloStream: {
        status: () => ownStreamRef.current,
        pause: () => streamControlsRef.current.pauseRTMS(),
        // The server may know of a pause this panel was not told about: Zoom is asked all the same
        resume: () => streamControlsRef.current.resumeRTMS({ pausedOnServer: stateRef.current.myStreamPaused === true }),
        remove: () => streamControlsRef.current.stopRTMS(),
      },
    })
      .then((result) => {
        // This person's screen share was just ended by this panel: known at
        // once, whether or not Zoom's share event says so (lib/screenShare.js)
        if (result.ok === true && data.tool === HAND_TOOLS.stopShare) noteScreenShareStoppedRef.current?.();
        return report(JSON.stringify(result.ok === true ? { ok: true } : { ok: false, code: result.code }), 0);
      });
  }, []);

  // A panel that goes away reports nothing more
  useEffect(() => {
    const timers = resultTimersRef.current;
    return () => {
      timers.forEach((timer) => clearTimeout(timer));
      timers.clear();
    };
  }, []);

  // The state, once the server lets this panel ask. Again when the socket is
  // replaced (a reconnect) and when who is signed in changes (their role can change).
  useEffect(() => {
    if (!serverMeetingId || !accessVerified) return undefined;
    let cancelled = false;
    fetch(arloUrl(serverMeetingId, 'state'), { credentials: 'include' })
      .then((res) => {
        if (!cancelled && REFUSED.has(res.status)) dropRefusedNotes();
        return res.ok ? res.json() : null;
      })
      .then((data) => { if (!cancelled && data) applyState(data); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [serverMeetingId, accessVerified, identity, ws, applyState, dropRefusedNotes]);

  useEffect(() => {
    if (!ws || !serverMeetingId) return undefined;
    const onMessage = (event) => {
      const message = readMeetingMessage(event, serverMeetingId);
      if (!message) return;
      const data = message.data;
      // The server speaks about this meeting on this socket: it is subscribed
      setLiveSocket(ws);
      switch (message.type) {
        case 'meeting.status':
          // Set here too, so the `arlo.state` that follows in the same turn is read correctly
          if (data.status === 'rtms_stopped' && data.meetingEnded === true) endedRef.current = true;
          else if (data.status === 'rtms_started') {
            endedRef.current = false;
            // The server sends `arlo.state` right after this: until then the role may be stale
            setAwaitingState(true);
          }
          break;
        case 'arlo.state':
          // Arlo is in the meeting, so it has not ended: covers a missed "started"
          if (data.present === true) endedRef.current = false;
          setAwaitingState(false);
          applyState(data);
          break;
        case 'notes.updated':
          notesWordsRef.current += 1;
          applyNotes(data.notes);
          break;
        case 'notes.status':
          notesWordsRef.current += 1;
          // Only the server's own `true` says the notes are behind, and only
          // to someone who may hold the notes
          if (mayHoldNotes(stateRef.current)) setNotesStalled(data.stalled === true);
          break;
        case 'arlo.approval':
          addApprovals([data], { announce: true });
          break;
        case 'arlo.approval.closed':
          closeApproval(data.id, typeof data.outcome === 'string' ? data.outcome : null);
          break;
        case 'arlo.action':
          runAction(data);
          break;
        case 'arlo.did': {
          addActions([data.action]);
          // Done just now, while this panel is open: Zoom's indicator says so
          // for a moment. Only the tool goes on: never the label or a name
          const told = parseAction(data.action);
          if (told !== null && told.status === 'done' && stateRef.current.role === 'owner' && signedInRef.current && !endedRef.current) {
            reportArloDid({ id: told.id, tool: told.tool });
            // "Stop the timer" was done, on whichever owner's panel: the
            // countdown is off Zoom's indicator, so this panel's own record
            // of a timer ends and its status is put back (lib/indicatorTimer.js)
            endTimerStoppedElsewhere(indicatorTimer, told);
          }
          // Said aloud and not done, just now: the owner's notes screen says
          // so for a moment, with what Arlo heard when the server sent it.
          // What was heard is on that screen only: never on Zoom's indicator,
          // never in a toast
          if (told !== null && stateRef.current.role === 'owner' && signedInRef.current && !endedRef.current) {
            const failure = spokenFailureOf(told);
            if (failure !== null) setSpokenFailure(failure);
            // No tool fits what was said: Zoom's indicator says "Arlo isn't
            // sure" for a moment and this owner gets a short notice,
            // both in fixed words. Only the id goes on
            const unsure = notUnderstoodOf(told);
            if (unsure !== null) {
              reportArloUnsure?.(unsure);
              setNotUnderstood(unsure);
            }
          }
          break;
        }
        case 'arlo.result':
          // What a request this owner approved came to (GitHub, or a saved Zoom Doc)
          takeResult(data.result);
          break;
        case 'arlo.thinking':
          // For owners; anything but `true` is "off"
          if (data.on === true && stateRef.current.role === 'owner' && signedInRef.current && !endedRef.current) {
            setThinkingNow({
              step: readThinkingStep(data.step), channel: readThinkingChannel(data.channel), publicStep: readFixedStep(data.publicStep),
            });
          } else if (data.on === false) {
            setThinkingNow(null);
          }
          break;
        case 'arlo.indicator': {
          // For owners, and for Zoom's indicator only. A message that is not
          // exactly "on" with a fixed sentence, or "off", is ignored
          const told = readArloIndicator(data);
          if (told === null) break;
          if (!told.on) {
            // Off: at once when the task was on long enough, else when it has been
            const task = taskRef.current;
            const wait = task === null ? 0 : TASK_MIN_MS - (Date.now() - task.since);
            if (wait <= 0) showTask(null);
            else setTimeout(() => { if (taskRef.current === task) showTask(null); }, wait);
          } else if (stateRef.current.role === 'owner' && signedInRef.current && !endedRef.current) {
            showTask({ step: told.step, since: Date.now() });
          }
          break;
        }
        default:
          break;
      }
    };
    ws.addEventListener('message', onMessage);
    return () => {
      ws.removeEventListener('message', onMessage);
      setAwaitingState(false);
    };
  }, [ws, serverMeetingId, applyState, applyNotes, addApprovals, closeApproval, runAction, addActions, reportArloDid, reportArloUnsure, takeResult, showTask]);

  // What Arlo did so far, once the server lets this panel ask and its state is
  // known. Again when the role changes (an owner gets their private ones),
  // when who is signed in changes, and when the socket is replaced.
  const stateLoaded = state.loaded;
  useEffect(() => {
    if (!serverMeetingId || !accessVerified || !stateLoaded || meetingOver) return undefined;
    let cancelled = false;
    fetch(arloUrl(serverMeetingId, 'actions'), { credentials: 'include' })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => { if (!cancelled && data) addActions(data.actions); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [serverMeetingId, accessVerified, stateLoaded, state.role, identity, ws, meetingOver, addActions]);

  // No longer an owner (or no longer signed in): the private ones go
  const keepsPrivate = state.role === 'owner' && isAuthenticated;
  useEffect(() => {
    if (keepsPrivate) return;
    setActions((prev) => (prev.some((one) => !one.public) ? prev.filter((one) => one.public) : prev));
  }, [keepsPrivate]);

  // "Thinking" without an "off" ends by itself; a socket that is replaced may
  // have missed the "off"
  useEffect(() => {
    if (thinkingNow === null) return undefined;
    const timer = setTimeout(() => setThinkingNow(null), THINKING_MS);
    return () => clearTimeout(timer);
  }, [thinkingNow]);
  useEffect(() => () => setThinkingNow(null), [ws]);
  // The same for a task on Zoom's indicator
  useEffect(() => {
    if (taskNow === null) return undefined;
    const timer = setTimeout(() => showTask(null), TASK_MS);
    return () => clearTimeout(timer);
  }, [taskNow, showTask]);
  useEffect(() => () => showTask(null), [ws, showTask]);

  // What is said about a spoken request that failed goes by itself
  useEffect(() => {
    if (spokenFailure === null) return undefined;
    const timer = setTimeout(() => setSpokenFailure(null), SPOKEN_FAILURE_MS);
    return () => clearTimeout(timer);
  }, [spokenFailure]);

  // The notice about a request that was not understood is for a moment only
  useEffect(() => {
    if (notUnderstood === null) return undefined;
    const timer = setTimeout(() => setNotUnderstood(null), NOT_UNDERSTOOD_MS);
    return () => clearTimeout(timer);
  }, [notUnderstood]);

  // What this panel can do for Arlo, said to the server on a subscribed socket:
  // by an owner, and again when the Zoom role, the abilities (what can be done
  // with this person's own stream right now is one of them) or what the panel
  // knows about the meeting (`state`: four booleans) change. Someone who
  // announced and is no longer an owner (or whose meeting is over) clears it,
  // and says nothing about the meeting. An owner's announcement also names
  // the panel's time zone when the browser names one (lib/timeZone.js), for
  // an answer to something said aloud.
  const hands = useMemo(
    () => handsFor({
      chatSupported, waitingRoomSupported, invitationSupported, reactionSupported, muteSupported, openUrlSupported, githubRepo,
      zoomDocsEnabled, indicatorSupported: dynamicIndicatorSupported, collaborateSupported, endCollaborateSupported, stopShareSupported,
      zoomRole, muteEveryoneSupported, extendTimerSupported, createRoomsSupported, closeRoomsSupported, ownStream,
    }),
    [chatSupported, waitingRoomSupported, invitationSupported, reactionSupported, muteSupported, openUrlSupported, githubRepo,
      zoomDocsEnabled, dynamicIndicatorSupported, collaborateSupported, endCollaborateSupported, stopShareSupported, zoomRole,
      muteEveryoneSupported, extendTimerSupported, createRoomsSupported, closeRoomsSupported, ownStream],
  );
  // Exactly these four keys, each true or false: the server refuses anything else
  const handsState = useMemo(() => ({
    collaborate: inCollaborate === true,
    sharingScreen: sharingScreen === true,
    sharingArlo: sharingArlo === true,
    timerRunning: timerRunning === true,
  }), [inCollaborate, sharingScreen, sharingArlo, timerRunning]);
  const hasHands = state.role === 'owner' && isAuthenticated && !meetingOver;
  useEffect(() => {
    if (!ws || liveSocket !== ws || ws.readyState !== SOCKET_OPEN) return;
    const sent = handsSentRef.current.socket === ws ? handsSentRef.current.json : null;
    if (!hasHands && sent === null) return;
    const timeZone = hasHands ? panelTimeZone() : null;
    const payload = hasHands
      ? { zoomRole, can: hands, state: handsState, ...(timeZone !== null && { timeZone }) }
      : { zoomRole, can: [] };
    const json = JSON.stringify(payload);
    if (json === sent) return;
    try {
      ws.send(JSON.stringify({ type: 'arlo.hands', payload }));
      handsSentRef.current = { socket: ws, json };
    } catch {
      // A socket that closed meanwhile: its replacement is told
    }
  }, [ws, liveSocket, hasHands, hands, handsState, zoomRole]);

  // Becoming someone who may see the notes (an owner, or anyone once they are
  // shared) fetches them; no longer being one clears them
  const role = state.role;
  const notesShared = state.notesShared === true;
  const canHoldNotes = mayHoldNotes(state);
  useEffect(() => {
    if (!canHoldNotes) {
      setNotes(null);
      setNotesStalled(false);
      return undefined;
    }
    if (!serverMeetingId || !accessVerified) return undefined;
    let cancelled = false;
    const wordsBefore = notesWordsRef.current;
    fetch(arloUrl(serverMeetingId, 'notes'), { credentials: 'include' })
      .then((res) => {
        if (!cancelled && REFUSED.has(res.status)) dropRefusedNotes();
        return res.ok ? res.json() : null;
      })
      .then((data) => {
        if (cancelled || !data) return;
        applyNotes(data.notes, { fromSocket: false });
        // What the socket said about the notes while this read was on its way is newer than its answer
        if (notesWordsRef.current !== wordsBefore) return;
        if (mayHoldNotes(stateRef.current)) setNotesStalled(data.stalled === true);
      })
      .catch(() => {})
      .finally(() => { if (!cancelled) setNotesAnswered(true); });
    return () => { cancelled = true; };
  }, [canHoldNotes, serverMeetingId, accessVerified, applyNotes, dropRefusedNotes]);

  // The notes are shared: a request for them has nothing left to say
  useEffect(() => {
    if (notesShared && notesRequestRef.current !== null) putNotesRequest(null);
  }, [notesShared, notesRequest, putNotesRequest]);

  // Becoming an owner reads the requests that are waiting (a panel that
  // reloads, or a socket that was away); no longer being one drops them
  useEffect(() => {
    if (role !== 'owner') {
      setApprovals([]);
      return undefined;
    }
    if (!serverMeetingId || !accessVerified) return undefined;
    let cancelled = false;
    fetch(arloUrl(serverMeetingId, 'approvals'), { credentials: 'include' })
      .then(async (res) => (res.ok ? { data: await res.json(), serverNow: serverClock(res) } : null))
      .then((answer) => {
        if (!cancelled && answer?.data) addApprovals(answer.data.approvals, { fetched: true, serverNow: answer.serverNow });
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [role, serverMeetingId, accessVerified, ws, addApprovals]);

  // An approval past its time leaves the line by itself, whatever the socket says
  useEffect(() => {
    if (approvals.length === 0) return undefined;
    const soonest = Math.min(...approvals.map((one) => one.expiresAt));
    const timer = setTimeout(() => {
      setApprovals((prev) => prev.filter((one) => one.expiresAt > Date.now()));
    }, Math.max(0, soonest - Date.now()) + 1);
    return () => clearTimeout(timer);
  }, [approvals]);

  // A request for the notes that ended makes room for the next one after a
  // while; one that is waiting runs out here too if the server's word is missed
  useEffect(() => {
    if (!notesRequest || notesRequest.retry) return undefined;
    const asked = notesRequest.status === 'asked';
    const wait = asked ? Math.max(0, notesRequest.expiresAt - Date.now()) + NOTES_REQUEST_LATE_MS : ASK_NOTES_AGAIN_MS;
    const timer = setTimeout(() => putNotesRequest(asked ? { status: 'expired' } : null), wait);
    return () => clearTimeout(timer);
  }, [notesRequest, putNotesRequest]);

  // The server has no name for the owner, and this person is one: their Zoom
  // screen name is offered, once per meeting. A nicety: the answer is not read
  // (the server tells every panel over the socket) and a failure is silent.
  const screenName = usableName(userContext?.screenName, MAX_SUPPLIED_NAME_CHARS);
  const nameless = state.loaded && state.ownerName === null;
  const nameSentForRef = useRef(null);
  useEffect(() => {
    if (role !== 'owner' || !nameless || !screenName || !serverMeetingId || !accessVerified) return;
    if (nameSentForRef.current === serverMeetingId) return;
    nameSentForRef.current = serverMeetingId;
    fetch(arloUrl(serverMeetingId, 'settings'), {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ displayName: screenName }),
    }).catch(() => {});
  }, [role, nameless, screenName, serverMeetingId, accessVerified]);

  // A measurement: the owner's panel tells the server who Zoom says they are
  // in this meeting, once per meeting for each person who signs in on this
  // panel, so the server can count how often a transcript line's speaker
  // equals that. The answer is not read and a failure is silent.
  const identityJson = useMemo(() => {
    const report = identityReport(userContext);
    return report ? JSON.stringify(report) : null;
  }, [userContext]);
  const identitySentForRef = useRef(new Set());
  useEffect(() => {
    if (role !== 'owner' || identity === null || !identityJson || !serverMeetingId || !accessVerified) return;
    // By meeting and person: neither can hold the separator
    const sentFor = JSON.stringify([serverMeetingId, identity]);
    if (identitySentForRef.current.has(sentFor)) return;
    identitySentForRef.current.add(sentFor);
    fetch(arloUrl(serverMeetingId, 'identity'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: identityJson,
    }).catch(() => {});
  }, [role, identity, identityJson, serverMeetingId, accessVerified]);

  // One setting of this meeting, sent by an owner. Resolves true when the
  // server took it; its answer is the caller's new state, applied unless the
  // panel has moved to another meeting meanwhile.
  const putSetting = useCallback(async (body) => {
    const id = serverMeetingIdRef.current;
    if (!id) return false;
    try {
      const res = await fetch(arloUrl(id, 'settings'), {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      if (serverMeetingIdRef.current === id) applyState(data);
      return true;
    } catch {
      return false;
    }
  }, [applyState]);

  const setWhoCanAsk = useCallback(async (value) => (WHO_CAN_ASK.has(value) ? putSetting({ whoCanAsk: value }) : false), [putSetting]);

  /**
   * An owner chooses who writes this meeting's notes and summaries: 'zoom' or
   * 'openrouter' (only a deployment with Zoom AI Services takes it). Resolves
   * true when the server took it.
   */
  const setNotesBy = useCallback(async (value) => (NOTES_WRITERS.has(value) ? putSetting({ notesBy: value }) : false), [putSetting]);

  /**
   * An owner chooses the kind of meeting (one of `modes`; demo mode only): the
   * notes are then written again in that kind's sections. Resolves true when
   * the server took it.
   */
  const setMode = useCallback(async (value) => (
    typeof value === 'string' && MODE_ID.test(value) ? putSetting({ mode: value }) : false
  ), [putSetting]);

  /**
   * The owner shares the notes with everyone in the meeting who has Arlo open
   * (true), or stops (false). Resolves true when the server took it; the
   * caller says so when it did not.
   */
  const setShareNotes = useCallback(async (value) => (typeof value === 'boolean' ? putSetting({ shareNotes: value }) : false), [putSetting]);

  /**
   * The owner is about to open the notes for everyone (Zoom's Collaborate
   * mode, started by this panel right after): the server turns sharing the
   * notes on, so the panels Zoom opens have notes to show. Resolves true when
   * the server took it. The new state arrives over the socket.
   */
  const shareNotesForOpening = useCallback(async () => {
    const id = serverMeetingIdRef.current;
    if (!id) return false;
    try {
      const res = await fetch(arloUrl(id, 'open-notes'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: '{}',
      });
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      return data?.shared === true;
    } catch {
      return false;
    }
  }, []);

  const ask = useCallback(async (question) => {
    const text = typeof question === 'string' ? question.trim() : '';
    if (text.length === 0) return { error: ASK_MESSAGES.empty };
    if (text.length > MAX_QUESTION_CHARS) return { error: ASK_MESSAGES.tooLong };
    const id = serverMeetingIdRef.current;
    if (!id) return { error: ASK_MESSAGES.noMeeting };
    if (askingRef.current) return { error: ASK_MESSAGES.busy };
    askingRef.current = true;
    setAsking(true);
    // For a date in the answer: this person's zone, when the browser names one
    const timeZone = panelTimeZone();
    try {
      const res = await fetch(arloUrl(id, 'ask'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ question: text, ...(timeZone !== null && { timeZone }) }),
      });
      // The server's own error text is not shown: short, known messages only
      if (!res.ok) return { error: ASK_MESSAGES[res.status] || ASK_MESSAGES.failed };
      const data = await res.json().catch(() => null);
      if (typeof data?.answer !== 'string' || data.answer.trim().length === 0) {
        return { error: ASK_MESSAGES.failed };
      }
      const answer = data.answer.trim().slice(0, MAX_ANSWER_CHARS);
      // What Arlo found or did on GitHub, for the same meeting it was asked in
      // A result that is shown is the answer on the screen: once, in one place
      const inResult = data.result !== undefined && serverMeetingIdRef.current === id && takeResult(data.result) === true;
      // A plain answer takes that place from an earlier result
      if (!inResult) {
        setGithubResult(null);
        setZoomDocResult(null);
        setZoomMeetingsResult(null);
      }
      // The request was something to do: how it stands
      const { id: actionId, tool, status } = data.action ?? {};
      const known = typeof actionId === 'string' && actionId.length > 0 && actionId.length <= MAX_ACTION_ID_CHARS
        && typeof tool === 'string' && tool.length > 0 && tool.length <= MAX_TOOL_CHARS
        && ASK_ACTION_STATUSES.has(status);
      // Only the server's own `true` marks an answer as not from this meeting,
      // and only such an answer as written after a web search
      const general = data.general === true;
      const origin = generalAnswerOrigin(general ? data : null);
      return {
        answer,
        ...(general && { general: true }),
        ...(origin.searched && { searched: true }),
        ...(origin.webSources.length > 0 && { sources: origin.webSources }),
        ...(known && { action: { id: actionId, tool, status } }),
        ...(inResult && { inResult: true }),
      };
    } catch {
      return { error: ASK_MESSAGES.failed };
    } finally {
      askingRef.current = false;
      setAsking(false);
    }
  }, [takeResult]);

  /**
   * The owner's answer: { approve: true | false }, and for a choice between
   * two or three things ('agent_choice') that is agreed to, `option`: the id
   * of the option that was pressed. Agreeing is all the panel does: the
   * server does what was asked (it shares the notes, or runs what Arlo was
   * asked to do, or the option that was chosen). Only `approve` is sent,
   * whatever else is passed, and `option` only for a choice this panel holds
   * that has that option; a choice agreed to without one is not sent at all
   * (the server would refuse it) and stays open.
   * Resolves how it went: 'taken' (the server has the answer and, for an
   * agreement, did it), 'failed' (it has the answer and could not do it) or
   * 'unsent' (the answer did not reach it, or it refused it). Either way the
   * request leaves this panel's line: it is answered, or no longer open.
   */
  const answerApproval = useCallback(async (approvalId, answer) => {
    const id = serverMeetingIdRef.current;
    if (!id || typeof approvalId !== 'string' || typeof answer?.approve !== 'boolean') return 'unsent';
    const body = { approve: answer.approve };
    const held = approvalsRef.current.find((one) => one.id === approvalId) ?? null;
    if (held?.kind === AGENT_CHOICE && answer.approve === true) {
      if (!hasChoiceOption(held, answer.option)) return 'unsent';
      body.option = answer.option;
    }
    let went = 'unsent';
    try {
      const res = await fetch(arloUrl(id, `approvals/${encodeURIComponent(approvalId)}`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      const data = res.ok ? await res.json().catch(() => null) : null;
      // 'failed': the owner agreed and the server could not do it
      if (res.ok) went = data?.outcome === 'failed' ? 'failed' : 'taken';
    } catch {
      // The server lets it run out
    }
    if (serverMeetingIdRef.current === id) closeApproval(approvalId, null);
    return went;
  }, [closeApproval]);

  /** A participant asks the owners to share the notes with everyone in the meeting. */
  const requestNotes = useCallback(async () => {
    const id = serverMeetingIdRef.current;
    if (!id || requestingNotesRef.current) return;
    const held = notesRequestRef.current;
    if (held && !held.retry) return;
    requestingNotesRef.current = true;
    setRequestingNotes(true);
    let next;
    try {
      const res = await fetch(arloUrl(id, 'notes-request'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: '{}',
      });
      const data = res.ok ? await res.json().catch(() => null) : null;
      if (res.ok && typeof data?.id === 'string' && data.id.length > 0 && data.id.length <= 64) {
        const expiresAt = typeof data.expiresAt === 'number' && Number.isFinite(data.expiresAt) ? data.expiresAt : Date.now() + 60000;
        // Answered before this response arrived
        const already = NOTES_OUTCOMES[closedApprovalsRef.current.get(data.id)];
        next = already ? { status: already } : { status: 'asked', id: data.id, expiresAt };
      } else if (res.status === 429) {
        // The server knows why (asked a moment ago, or too many requests are
        // waiting): its words when they are short text, else this panel's
        const said = shortServerMessage(await res.json().catch(() => null));
        next = { status: 'error', message: said ?? NOTES_REQUEST_MESSAGES[429] };
      } else if (res.status === 409 && (await res.json().catch(() => null))?.error === 'already_shared') {
        // Nothing to ask for and nothing to say: the notes show once the state is read
        next = null;
        refreshState();
      } else {
        next = { status: 'error', message: NOTES_REQUEST_MESSAGES[res.status] || NOTES_REQUEST_MESSAGES.failed, retry: true };
      }
    } catch {
      next = { status: 'error', message: NOTES_REQUEST_MESSAGES.failed, retry: true };
    } finally {
      requestingNotesRef.current = false;
      setRequestingNotes(false);
    }
    if (serverMeetingIdRef.current === id) putNotesRequest(next);
  }, [putNotesRequest, refreshState]);

  // Held only by someone who may see them; said here too, so the render between
  // sharing being stopped and the notes being dropped shows none
  const holdsNotes = canHoldNotes && notes !== null;
  useEffect(() => {
    setRecordRetained(holdsNotes);
  }, [holdsNotes, setRecordRetained]);

  // Out of the meeting, what Arlo did stays only with notes that are held: the
  // meeting record is kept on the same rule (MeetingContext `setRecordRetained`)
  useEffect(() => {
    if (meetingId || holdsNotes) return;
    setActions((prev) => (prev.length > 0 ? NO_ACTIONS : prev));
  }, [meetingId, holdsNotes]);

  // Only an owner is told, and not about a meeting that is over
  const thinking = thinkingNow !== null && role === 'owner' && isAuthenticated && !meetingOver && !switchingMeeting;
  const thinkingStep = thinking ? thinkingNow.step : null;
  const thinkingChannel = thinking ? thinkingNow.channel : null;
  // Zoom's indicator is read by everyone in the meeting: it says "Arlo is
  // thinking…" only for a request that was said aloud there, or written in
  // its chat: one everyone could hear or read. An owner's private typed
  // question shows on their own status line and nowhere else
  const thinkingAloud = thinking && isPublicChannel(thinkingChannel);
  useEffect(() => {
    setArloThinking(thinkingAloud);
  }, [thinkingAloud, setArloThinking]);
  // The step of a request said aloud goes with it; the indicator shows it only
  // when it is one of its own fixed sentences (never a name or a number). The
  // server's step without its variable part comes first: "Muting someone"
  // where the status line says who
  const stepAloud = thinkingAloud ? (thinkingNow.publicStep ?? thinkingStep) : null;
  useEffect(() => {
    setArloThinkingStep?.(stepAloud);
  }, [stepAloud, setArloThinkingStep]);
  // The task of a typed request that changes the meeting: to Zoom's indicator
  // and nowhere else. Only an owner's, and not about a meeting that is over
  const task = taskNow !== null && role === 'owner' && isAuthenticated && !meetingOver && !switchingMeeting ? taskNow.step : null;
  useEffect(() => {
    setArloTask?.(task);
  }, [task, setArloTask]);
  const shownActions = switchingMeeting ? NO_ACTIONS : actions;
  // Only for an owner, and not about a meeting that is over
  const resultsHidden = switchingMeeting || role !== 'owner' || !isAuthenticated || meetingOver;
  const shownGithubResult = resultsHidden ? null : githubResult;
  const shownZoomDocResult = resultsHidden ? null : zoomDocResult;
  const shownZoomMeetingsResult = resultsHidden ? null : zoomMeetingsResult;
  const shownSpokenFailure = resultsHidden ? null : spokenFailure;
  const shownNotUnderstood = resultsHidden ? null : notUnderstood;
  // Not an owner any more, or the meeting is over: it does not come back later
  useEffect(() => {
    if (!resultsHidden) return;
    setSpokenFailure((prev) => (prev === null ? prev : null));
    setNotUnderstood((prev) => (prev === null ? prev : null));
  }, [resultsHidden]);

  // The render between Zoom reporting another meeting and the reset above
  // already shows nothing of the previous one
  const shown = switchingMeeting ? NOT_LOADED : state;
  const shownNotes = switchingMeeting || !canHoldNotes ? null : notes;
  // Only for someone who may hold the notes, and not about a meeting that is over: nothing is tried again then
  const shownNotesStalled = notesStalled && canHoldNotes && !switchingMeeting && !meetingOver;
  // Only an owner is asked, and not about a meeting that is over
  const shownApprovals = useMemo(
    () => (switchingMeeting || role !== 'owner' || meetingOver ? [] : approvals),
    [switchingMeeting, role, meetingOver, approvals],
  );
  // A sheet of Arlo's is open on this owner's panel, for one action or for a
  // choice between several: Zoom's indicator says "Arlo needs your OK"
  const waitingForOk = shownApprovals.some((one) => one.kind === AGENT_ACTION || one.kind === AGENT_CHOICE);
  useEffect(() => {
    setArloWaiting(waitingForOk);
  }, [waitingForOk, setArloWaiting]);
  const shownNotesRequest = switchingMeeting ? null : notesRequest;
  // The meeting whose notes are still on screen after it is over, for the way
  // back to them. For a signed-in person: the way back is a signed-in route.
  const afterNotesMeetingId = !switchingMeeting && holdsNotes && meetingOver && identity !== null ? lastMeetingId : null;
  // An owner whose notes are on their way: not yet "an owner without notes"
  const notesPending = role === 'owner' && notes === null && !notesAnswered
    && Boolean(serverMeetingId) && accessVerified && !switchingMeeting;

  const value = useMemo(() => ({
    loaded: shown.loaded,
    present: shown.present,
    paused: shown.paused,
    myStreamPaused: shown.myStreamPaused,
    myStreamLive: shown.myStreamLive,
    role: shown.role,
    ownerName: shown.ownerName,
    whoCanAsk: shown.whoCanAsk,
    notesShared: shown.notesShared,
    notesBy: shown.notesBy,
    setNotesBy,
    mode: shown.mode,
    modes: shown.modes,
    setMode,
    everPresent: everPresent && !switchingMeeting,
    notes: shownNotes,
    notesStalled: shownNotesStalled,
    notesPending,
    awaitingState,
    meetingOver: meetingOver && !switchingMeeting,
    afterNotesMeetingId,
    setWhoCanAsk,
    setShareNotes,
    shareNotesForOpening,
    ask,
    asking,
    approvals: shownApprovals,
    answerApproval,
    notesRequest: shownNotesRequest,
    requestNotes,
    requestingNotes,
    actions: shownActions,
    thinking,
    thinkingStep,
    thinkingChannel,
    githubResult: shownGithubResult,
    dismissGithubResult,
    zoomDocResult: shownZoomDocResult,
    dismissZoomDocResult,
    zoomMeetingsResult: shownZoomMeetingsResult,
    dismissZoomMeetingsResult,
    spokenFailure: shownSpokenFailure,
    notUnderstood: shownNotUnderstood,
    reportSharedView,
  }), [shownNotUnderstood, reportSharedView, shownZoomMeetingsResult, dismissZoomMeetingsResult, shownSpokenFailure, shownGithubResult, dismissGithubResult, shownZoomDocResult, dismissZoomDocResult, shownActions, thinking, thinkingStep, thinkingChannel, shown, everPresent, switchingMeeting, shownNotes, shownNotesStalled, notesPending, awaitingState, meetingOver, afterNotesMeetingId, setWhoCanAsk, setShareNotes, setNotesBy, setMode, shareNotesForOpening, ask, asking,
    shownApprovals, answerApproval, shownNotesRequest, requestNotes, requestingNotes]);

  return (
    <ArloContext.Provider value={value}>
      {children}
    </ArloContext.Provider>
  );
}

export function useArlo() {
  const context = useContext(ArloContext);
  if (!context) {
    throw new Error('useArlo must be used within an ArloProvider');
  }
  return context;
}
