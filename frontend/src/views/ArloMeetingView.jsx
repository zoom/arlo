import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useMeeting } from '../contexts/MeetingContext';
import { useArlo } from '../contexts/ArloContext';
import { useAuth } from '../contexts/AuthContext';
import { useZoomSdk } from '../contexts/ZoomSdkContext';
import { useServerSettings, useNotesProvider } from '../contexts/ServerSettingsContext';
import { useToast } from '../contexts/ToastContext';
import { useSharedIssue } from '../contexts/SharedIssueContext';
import useZoomAuth from '../hooks/useZoomAuth';
import useSecondsLeft from '../hooks/useSecondsLeft';
import { getArloScreen, canControlArlo, canBringArloIn } from '../lib/arloScreen';
import { getTransportView } from '../lib/transportView';
import { accessHidesScreen } from '../lib/meetingAccess';
import MeetingAccessNotice from '../components/MeetingAccessNotice';
import Button from '../components/ui/Button';
import LoadingSpinner from '../components/ui/LoadingSpinner';
import BringArloIn from '../components/arlo/BringArloIn';
import AskHost from '../components/arlo/AskHost';
import LiveNotes from '../components/arlo/LiveNotes';
import ParticipantView from '../components/arlo/ParticipantView';
import AfterMeeting from '../components/arlo/AfterMeeting';
import CollaborateNotes from '../components/arlo/CollaborateNotes';
import SharedIssue from '../components/arlo/SharedIssue';
import './ArloMeetingView.css';
import { savedMode, rememberMode } from '../lib/savedMode';

const FALLBACK_TITLE = 'Meeting notes';
const SHARED_AFTER_TITLE = 'Notes from this meeting';
const STILL_IN_FORCE = { owner: 'Only you', anyone: 'Anyone' };

/** Text is being typed into this element (a radio or a button is not typing). */
function isTextEntry(element) {
  if (!element || element === document.body || !element.isConnected) return false;
  if (element.tagName === 'TEXTAREA' || element.isContentEditable) return true;
  return element.tagName === 'INPUT' && !['radio', 'checkbox', 'button', 'submit', 'reset'].includes(element.type);
}

/**
 * Arlo in a meeting: one screen at a time, chosen by lib/arloScreen.js from
 * confirmed state. No tabs, no dashboard. While the app runs in Zoom's
 * Collaborate mode (an owner opened the notes for everyone) the screen is the
 * notes as a document, for everyone; when Collaborate ends, the screen is the
 * one above again. While an owner shows a GitHub issue to the meeting (Zoom
 * shares their Arlo view as a screen) their screen is that issue as a page.
 *
 * Zoom's Dynamic Indicator needs nothing here: MeetingProvider keeps it in
 * step with the stream on every screen (hooks/useDynamicIndicator.js).
 */
export default function ArloMeetingView({ isGuestMode = false }) {
  const { id: routeId } = useParams();
  const navigate = useNavigate();
  const {
    ws, meetingId, meetingAccess, connectWebSocket,
    rtmsPhase, rtmsLoading, rtmsError, rtmsWaitingLong, rtmsRequestExpiresAt, startRTMS, startAskedHere,
  } = useMeeting();
  const { addToast } = useToast();
  const arlo = useArlo();
  const { isAuthenticated } = useAuth();
  const {
    zoomSdk, meetingContext, userContext, isTestMode, runningContext, inCollaborate,
  } = useZoomSdk();
  const { demoMode, ownStreamAvailable } = useServerSettings();
  const { authorize, isAuthorizing, error: signInError } = useZoomAuth();
  const secondsLeft = useSecondsLeft(rtmsRequestExpiresAt);
  const { shownIssue, stopShowingIssue, stoppingIssue } = useSharedIssue();

  // Signed in to Arlo or not, whichever route opened the screen
  const guest = !isAuthenticated;
  const zoomRole = userContext?.role;
  // Over for this panel: Zoom said the meeting ended, or this person left it
  const meetingEnded = arlo.meetingOver;
  const screen = getArloScreen({
    guest,
    zoomRole,
    arloRole: arlo.role,
    present: arlo.present,
    phase: rtmsPhase,
    meetingEnded,
    hasNotes: arlo.notes !== null,
    everPresent: arlo.everPresent,
    streamFault: rtmsPhase === 'stopped' && rtmsError?.code === 'stream_fault',
    // This panel asked, the stream is up, and the server has not said yet whose it is
    awaitingRole: startAskedHere && arlo.awaitingState,
    notesPending: arlo.notesPending,
  });
  const canControl = canControlArlo({ guest, arloRole: arlo.role });

  // Out of a meeting there is nothing to show, except the notes of the one that
  // just ended. A guest goes to the guest screen for no meeting.
  const outsideMeeting = !isTestMode && runningContext !== null && runningContext !== 'inMeeting';
  const nothingToShow = outsideMeeting && screen !== 'after';
  const leaveTo = guest ? '/guest' : '/home';
  useEffect(() => {
    if (nothingToShow) navigate(leaveTo, { replace: true });
  }, [nothingToShow, leaveTo, navigate]);

  // Another meeting than the one in the address (the panel stayed open on the
  // notes of the last one): the address follows the meeting
  useEffect(() => {
    if (!meetingId || !routeId || routeId === meetingId) return;
    navigate(`${isGuestMode ? '/guest-meeting' : '/meeting'}/${encodeURIComponent(meetingId)}`, { replace: true });
  }, [meetingId, routeId, isGuestMode, navigate]);

  // The meeting socket: signed-in people and guests alike; access is the verified meeting
  useEffect(() => {
    if (ws || !meetingId) return;
    if (isGuestMode || isAuthenticated) connectWebSocket(meetingId);
  }, [isGuestMode, isAuthenticated, ws, meetingId, connectWebSocket]);

  // A guest who signs in gets a socket that knows who they are
  const wasAuthenticatedRef = useRef(isAuthenticated);
  useEffect(() => {
    const signedInNow = isAuthenticated && !wasAuthenticatedRef.current;
    wasAuthenticatedRef.current = isAuthenticated;
    if (signedInNow && ws && meetingId) connectWebSocket(meetingId);
  }, [isAuthenticated, ws, meetingId, connectWebSocket]);

  // "Who can ask Arlo", chosen before Arlo is here. Only an owner may set it,
  // so it is sent when the server says this person is one.
  const [whoCanAskChoice, setWhoCanAskChoice] = useState('owner');
  const pendingChoiceRef = useRef(null);
  const { role: arloRole, whoCanAsk, setWhoCanAsk } = arlo;
  const whoCanAskRef = useRef(whoCanAsk);
  whoCanAskRef.current = whoCanAsk;
  // A choice that was not saved is never silent: say so, and which setting still holds
  // The same for sharing the notes: the control shows what the server holds
  const { setShareNotes } = arlo;
  // Ask Zoom to end Collaborate, once per time the sharing stops (this
  // owner's own "Stop sharing" and the state that follows it are one stop)
  const collaborateClosedRef = useRef(false);
  const closeCollaborate = useCallback(() => {
    if (collaborateClosedRef.current || typeof zoomSdk?.endCollaborate !== 'function') return;
    collaborateClosedRef.current = true;
    Promise.resolve().then(() => zoomSdk.endCollaborate()).catch(() => {});
  }, [zoomSdk]);
  const saveShareNotes = useCallback(async (value) => {
    const saved = await setShareNotes(value);
    if (!saved) addToast('Couldn\'t change sharing. Try again.', 'error');
    // Notes that were opened for everyone are closed with the sharing. This
    // panel cannot be sure whether Collaborate runs (the side panel may stay
    // "in the meeting" while it does; lib/collaborate.js), so Zoom is asked
    // every time, and its "not in collaborate mode" is not an error
    if (saved && value === false) closeCollaborate();
    return saved;
  }, [setShareNotes, addToast, closeCollaborate]);

  // Another owner stopped sharing while this owner's view is the one everyone
  // sees: the notes are off the page (CollaborateNotes) and this panel ends
  // Collaborate itself. A failure is ignored: the page shows no notes anyway
  const { notesShared } = arlo;
  const wasSharedRef = useRef(notesShared);
  const isOwnerHere = isAuthenticated && arlo.role === 'owner';
  useEffect(() => {
    const stopped = wasSharedRef.current === true && notesShared === false;
    wasSharedRef.current = notesShared;
    if (notesShared === true) collaborateClosedRef.current = false;
    if (stopped && inCollaborate === true && isOwnerHere) closeCollaborate();
  }, [notesShared, inCollaborate, isOwnerHere, closeCollaborate]);
  const saveWhoCanAsk = useCallback(async (value) => {
    const saved = await setWhoCanAsk(value);
    if (!saved) {
      const inForce = STILL_IN_FORCE[whoCanAskRef.current] || STILL_IN_FORCE.owner;
      addToast(`Couldn't change who can ask. It is still: ${inForce}.`, 'error');
    }
    return saved;
  }, [setWhoCanAsk, addToast]);
  useEffect(() => {
    if (arloRole !== 'owner' || pendingChoiceRef.current === null) return;
    const choice = pendingChoiceRef.current;
    pendingChoiceRef.current = null;
    if (choice !== whoCanAsk) saveWhoCanAsk(choice);
  }, [arloRole, whoCanAsk, saveWhoCanAsk]);

  // The kind of meeting (a mode; demo mode only), chosen before Arlo is here
  // like "who can ask": only an owner may set it, so it is sent when the
  // server says this person is one. The last choice on this device is
  // preselected while the deployment still offers it.
  const { mode: arloMode, modes: arloModes, setMode } = arlo;
  const notesProvider = useNotesProvider();
  const [modeChoice, setModeChoice] = useState(null);
  const pendingModeRef = useRef(null);
  const offers = (id) => arloModes.some((one) => one.id === id);
  let shownModeChoice = 'general';
  if (modeChoice !== null && offers(modeChoice)) shownModeChoice = modeChoice;
  else if (offers(savedMode())) shownModeChoice = savedMode();
  const chooseMode = useCallback((id) => {
    setModeChoice(id);
    rememberMode(id);
  }, []);
  const saveMode = useCallback(async (value) => {
    const saved = await setMode(value);
    if (!saved) addToast('Couldn\'t set the kind of meeting. Try again in Settings.', 'error');
    return saved;
  }, [setMode, addToast]);
  useEffect(() => {
    // An owner's state always names the meeting's mode where modes are offered
    if (arloRole !== 'owner' || arloMode === null || pendingModeRef.current === null) return;
    const choice = pendingModeRef.current;
    pendingModeRef.current = null;
    if (choice !== arloMode) saveMode(choice);
  }, [arloRole, arloMode, saveMode]);

  const bringArloIn = useCallback(() => {
    if (arloRole === 'owner') {
      if (whoCanAskChoice !== whoCanAsk) saveWhoCanAsk(whoCanAskChoice);
    } else {
      pendingChoiceRef.current = whoCanAskChoice;
    }
    if (arloModes.length > 0) {
      if (arloRole === 'owner' && arloMode !== null) {
        if (shownModeChoice !== arloMode) saveMode(shownModeChoice);
      } else {
        pendingModeRef.current = shownModeChoice;
      }
    }
    startRTMS(false);
  }, [arloRole, whoCanAsk, whoCanAskChoice, saveWhoCanAsk, startRTMS, arloModes, arloMode, shownModeChoice, saveMode]);

  // A start that leaves "who can ask" as it is: asking the host, a stream of
  // one's own beside someone else's, and bringing Arlo in under shared notes
  const askForArlo = useCallback(() => startRTMS(false), [startRTMS]);

  const signIn = useCallback(() => {
    // The reason is shown next to the button; nothing else to do with it here
    authorize().catch(() => {});
  }, [authorize]);

  // The title outlives the meeting context, which Zoom clears when the meeting is left
  const titleRef = useRef(null);
  if (meetingContext?.meetingTopic) titleRef.current = meetingContext.meetingTopic;
  const recordId = encodeURIComponent(meetingId || routeId || '');
  const recordPath = `${isGuestMode ? '/guest-meeting' : '/meeting'}/${recordId}/record`;

  // A new screen takes the focus to its heading, so it is not left on <body>
  // when what had it is gone. Never from an input the user is typing in that
  // is still there (the header's search, for one).
  const accessNotice = accessHidesScreen(meetingAccess) && screen !== 'after';
  // While the app runs in Zoom's Collaborate mode the notes are one document
  // for everyone, whatever screen this person would have otherwise. Not after
  // the meeting, and not before the server said what this person is to Arlo
  const collaborating = inCollaborate === true && screen !== 'after' && screen !== 'loading';
  // An issue this owner shows to the meeting: Zoom shares this view, so the
  // page is all of it (only ever an owner's, in a meeting that is not over
  // and out of Collaborate: contexts/SharedIssueContext.jsx)
  const showingIssue = shownIssue !== null && canControl && !collaborating && screen !== 'after';
  const shownScreen = collaborating ? 'collaborate' : (showingIssue ? 'issue' : screen);
  const viewRef = useRef(null);
  const focusedScreenRef = useRef(null);
  useEffect(() => {
    if (nothingToShow || accessNotice || focusedScreenRef.current === shownScreen) return;
    const target = viewRef.current?.querySelector('[data-arlo-focus]');
    if (!target) return;
    focusedScreenRef.current = shownScreen;
    if (isTextEntry(document.activeElement)) return;
    target.focus();
  }, [shownScreen, nothingToShow, accessNotice]);

  if (nothingToShow) return null;

  if (accessNotice) {
    return (
      <div className="arlo-view">
        {meetingAccess.status === 'idle' ? (
          <div className="arlo-center"><LoadingSpinner size={24} /></div>
        ) : (
          <MeetingAccessNotice
            access={meetingAccess}
            isGuestMode={isGuestMode}
            onRetry={() => connectWebSocket(meetingId)}
          />
        )}
      </div>
    );
  }

  // Why a request failed, was declined or ran out, in these screens' words
  const transport = getTransportView({
    phase: rtmsPhase, active: false, paused: false, waitingLong: rtmsWaitingLong, error: rtmsError, guest,
  });

  let content;
  switch (shownScreen) {
    case 'collaborate': {
      // The owner's view is the one Zoom shares as a screen: see CollaborateNotes.
      // Notes that are not shared are not on it, for the owner either
      const owner = canControl && screen === 'notes';
      content = (
        <CollaborateNotes
          owner={owner}
          notes={arlo.notesShared === true ? arlo.notes : null}
          notesShared={arlo.notesShared}
          actions={arlo.actions}
          status={owner ? {
            present: arlo.present === true,
            paused: arlo.paused,
            myStreamPaused: arlo.myStreamPaused,
            myStreamLive: arlo.myStreamLive,
            canControl,
            thinking: arlo.thinking,
            thinkingStep: arlo.thinkingStep,
            thinkingChannel: arlo.thinkingChannel,
          } : null}
        />
      );
      break;
    }
    case 'issue':
      // On everyone's screen: see SharedIssue. The status as on the Collaborate view
      content = (
        <SharedIssue
          shown={shownIssue}
          onStop={stopShowingIssue}
          stopping={stoppingIssue}
          status={{
            present: arlo.present === true,
            paused: arlo.paused,
            myStreamPaused: arlo.myStreamPaused,
            myStreamLive: arlo.myStreamLive,
            canControl,
            thinking: arlo.thinking,
            thinkingStep: arlo.thinkingStep,
            thinkingChannel: arlo.thinkingChannel,
          }}
        />
      );
      break;
    case 'bring-in':
      content = (
        <BringArloIn
          whoCanAsk={whoCanAskChoice}
          onWhoCanAskChange={setWhoCanAskChoice}
          mode={shownModeChoice}
          modes={arloModes}
          onModeChange={chooseMode}
          zoomWrites={notesProvider === 'zoom' && arlo.notesBy !== 'openrouter'}
          onBringIn={bringArloIn}
          disabled={rtmsLoading}
          message={transport.message}
        />
      );
      break;
    case 'ask-host':
      content = <AskHost onAsk={askForArlo} disabled={rtmsLoading} message={transport.message} />;
      break;
    case 'waiting': {
      // The host's own request needs nobody's permission
      const waitingOnHost = rtmsPhase === 'requested' && zoomRole !== 'host';
      content = (
        <div className="arlo-center">
          <div className="arlo-waiting" role="status" aria-live="polite" tabIndex={-1} data-arlo-focus>
            <span className="arlo-waiting-spinner" aria-hidden="true"><LoadingSpinner size={16} /></span>
            <span>
              {waitingOnHost
                ? `Waiting for the host to allow Arlo…${secondsLeft !== null ? ` ${secondsLeft}s` : ''}`
                : 'Bringing Arlo in…'}
            </span>
          </div>
          {transport.hint && <p className="arlo-muted">{transport.hint}</p>}
          {transport.canStart && (
            <Button variant="outline" size="sm" onClick={askForArlo}>Try again</Button>
          )}
          {transport.message && <p className="arlo-error" role="alert">{transport.message}</p>}
        </div>
      );
      break;
    }
    case 'notes':
      content = (
        <LiveNotes
          notes={arlo.notes}
          present={arlo.present === true}
          paused={arlo.paused}
          myStreamPaused={arlo.myStreamPaused}
          myStreamLive={arlo.myStreamLive}
          canControl={canControl}
          recordPath={recordPath}
          notesShared={arlo.notesShared}
          onShareNotesChange={saveShareNotes}
          thinking={arlo.thinking}
          thinkingStep={arlo.thinkingStep}
          thinkingChannel={arlo.thinkingChannel}
          spokenFailure={arlo.spokenFailure}
        />
      );
      break;
    case 'after':
      // An owner's notes are the meeting's page; a participant's are the ones that were shared
      content = (
        <AfterMeeting
          title={titleRef.current || FALLBACK_TITLE}
          heading={arlo.role === 'owner' ? undefined : SHARED_AFTER_TITLE}
          notes={arlo.notes}
          demoMode={demoMode}
          recordPath={recordPath}
          actions={arlo.actions}
        />
      );
      break;
    case 'participant': {
      // Shared notes read while Arlo is out of the meeting. A start asked for
      // from there is not "Arlo is here" before the server says whose stream it is.
      const sharedNotes = arlo.notesShared ? arlo.notes : null;
      const bringingIn = sharedNotes !== null && arlo.present !== true && startAskedHere && arlo.awaitingState;
      // The stream is confirmed for this panel, or the server says Arlo is here
      const present = !meetingEnded && !bringingIn
        && (arlo.present === true || rtmsPhase === 'active' || rtmsPhase === 'paused' || rtmsPhase === 'interrupted');
      // "Take notes yourself": this person's own request, shown where they clicked.
      // The host's own request needs nobody's permission.
      const requestProgress = rtmsPhase === 'requested'
        ? (zoomRole === 'host' ? 'starting' : 'asking')
        : (rtmsPhase === 'starting' ? 'starting' : null);
      const ownProgress = requestProgress ?? (bringingIn ? 'starting' : null);
      const ownStart = {
        progress: ownProgress,
        secondsLeft,
        hint: ownProgress === 'asking' ? transport.hint : null,
        // Zoom does not say when the host allows Arlo: after a while they may ask again
        mayAskAgain: ownProgress === 'asking' && transport.canStart,
        message: transport.message,
      };
      content = (
        <ParticipantView
          present={present}
          paused={arlo.paused}
          ownerName={arlo.ownerName}
          whoCanAsk={arlo.whoCanAsk}
          guest={guest}
          canBringIn={canBringArloIn(zoomRole)}
          meetingEnded={meetingEnded}
          showRecord={present || arlo.everPresent}
          recordPath={recordPath}
          onSignIn={signIn}
          signingIn={isAuthorizing}
          signInError={signInError ? 'Could not sign in. Try again.' : null}
          ownStart={ownStreamAvailable ? ownStart : null}
          onUseArlo={askForArlo}
          useArloDisabled={rtmsLoading}
          notesRequest={arlo.notesRequest}
          onRequestNotes={arlo.requestNotes}
          requestingNotes={arlo.requestingNotes}
          notesShared={arlo.notesShared}
          notes={sharedNotes}
          actions={arlo.actions}
          bringIn={{
            label: canBringArloIn(zoomRole) ? 'Bring Arlo into this meeting' : 'Ask the host to bring Arlo in',
            start: ownStart,
          }}
        />
      );
      break;
    }
    default:
      content = <div className="arlo-center"><LoadingSpinner size={24} /></div>;
  }

  return (
    <div className="arlo-view" data-screen={shownScreen} ref={viewRef}>
      {content}
    </div>
  );
}
