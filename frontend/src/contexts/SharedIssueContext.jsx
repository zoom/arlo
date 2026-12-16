import React, {
  createContext, useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import { useZoomSdk } from './ZoomSdkContext';
import { useAuth } from './AuthContext';
import { useMeeting } from './MeetingContext';
import { useArlo } from './ArloContext';
import { useToast } from './ToastContext';
import { readShareAppEvent, startSharingApp, stopSharingApp } from '../lib/shareIssue';

// Outside the provider (a component rendered on its own): nothing is shown, nothing can be
const NOTHING = Object.freeze({
  shownIssue: null,
  canShowIssue: false,
  stoppingIssue: false,
  showIssue: async () => {},
  stopShowingIssue: async () => {},
});

const SharedIssueContext = createContext(NOTHING);

/**
 * The GitHub issue this owner is showing to the meeting, or none. While one
 * is shown, Zoom screen-shares this panel's whole view (`shareApp`,
 * lib/shareIssue.js), so the view is the issue page and nothing else:
 * views/ArloMeetingView.jsx renders components/arlo/SharedIssue.jsx in place
 * of the notes screen, the shell hides its header and banner, every other
 * route goes back (components/CollaborateGuard.jsx), and a request for the
 * owner's approval is the reduced sheet (components/arlo/ApprovalHost.jsx).
 *
 *   shownIssue        null, or { repo, issue, phase: 'starting' | 'showing' }:
 *                     the issue as the owner confirmed it (a later result
 *                     from GitHub does not replace what is on everyone's
 *                     screen). 'starting' until Zoom took the share.
 *   canShowIssue      the client took shareApp, the panel is an owner's in a
 *                     meeting that is not over, and Arlo's view is not in
 *                     Collaborate (that view is shared already).
 *   showIssue(result) the page comes up, then Zoom is asked to share the
 *                     view, once. Refused: back to the notes screen, with the
 *                     reason as an error toast.
 *   stopShowingIssue  Zoom is asked to stop (a failure is ignored), then the
 *                     notes screen is back. Never before Zoom answered or the
 *                     wait ran out: the notes are not for everyone's screen.
 *
 * The page is also left, without a word from the owner, when Zoom says the
 * share stopped (onShareApp; no second stop is sent), when the meeting is
 * over or another one, when the panel is no longer an owner's (Zoom is asked
 * to stop then: what follows is not for everyone's screen either), and when
 * Arlo's view enters Collaborate (nothing is asked: Collaborate shares the
 * view itself).
 *
 * ArloContext is told while Zoom shares the view (phase 'showing', never
 * before Zoom took the share) and how to stop it (`reportSharedView`): the
 * server hears "Arlo's view is shared" with the panel's tools, and Arlo's
 * "stop the screen share" stops it the way "Stop showing" does.
 *
 * In memory only: a panel that reloads is on the notes screen, and nothing is
 * called when it mounts (lib/shareIssue.js `afterReload`). Nothing here is
 * logged, and Zoom's Dynamic Indicator is not told.
 */
export function SharedIssueProvider({ children }) {
  const {
    zoomSdk, shareAppSupported, shareAppEventSupported, inCollaborate,
  } = useZoomSdk();
  const { isAuthenticated } = useAuth();
  const { meetingId } = useMeeting();
  const { role, meetingOver, reportSharedView } = useArlo();
  const { addToast } = useToast();

  const [shown, setShown] = useState(null);
  // What is shown right now, for the calls that answer later
  const shownRef = useRef(null);
  const put = useCallback((value) => {
    shownRef.current = value;
    setShown(value);
  }, []);
  const lastIdRef = useRef(0);
  const [stopping, setStopping] = useState(false);
  const stoppingRef = useRef(false);

  const owner = isAuthenticated && role === 'owner' && !meetingOver && Boolean(meetingId);
  const collaborating = inCollaborate === true;
  const collaboratingRef = useRef(collaborating);
  collaboratingRef.current = collaborating;
  const canShowIssue = shareAppSupported === true && owner && !collaborating;
  const canShowRef = useRef(canShowIssue);
  canShowRef.current = canShowIssue;
  const meetingIdRef = useRef(meetingId);
  meetingIdRef.current = meetingId;

  // Still this owner's page in this meeting; otherwise it is left
  const holds = shown !== null && owner && !collaborating && shown.meetingId === meetingId;
  useEffect(() => {
    const current = shownRef.current;
    if (current === null || holds) return;
    put(null);
    // A share that has not started is stopped by the start's own answer (showIssue)
    if (current.phase === 'showing' && !collaboratingRef.current) stopSharingApp(zoomSdk);
  }, [holds, shown, put, zoomSdk]);

  const showIssue = useCallback(async (result) => {
    if (!canShowRef.current || shownRef.current !== null) return;
    if (result?.kind !== 'github_issue' || !result.issue) return;
    lastIdRef.current += 1;
    const entry = {
      id: lastIdRef.current, meetingId: meetingIdRef.current, repo: result.repo, issue: result.issue, phase: 'starting',
    };
    put(entry);
    const outcome = await startSharingApp(zoomSdk);
    const stillUp = shownRef.current?.id === entry.id;
    if (outcome.ok) {
      if (stillUp) put({ ...entry, phase: 'showing' });
      // The page was left while Zoom started the share: what is on the view
      // now is not for everyone's screen
      else if (!collaboratingRef.current) stopSharingApp(zoomSdk);
      return;
    }
    if (!stillUp) return;
    put(null);
    addToast(outcome.message, 'error');
  }, [zoomSdk, put, addToast]);

  const stopShowingIssue = useCallback(async () => {
    const current = shownRef.current;
    if (current === null || stoppingRef.current) return;
    stoppingRef.current = true;
    setStopping(true);
    await stopSharingApp(zoomSdk);
    stoppingRef.current = false;
    setStopping(false);
    if (shownRef.current?.id === current.id) put(null);
  }, [zoomSdk, put]);

  // Zoom says the share stopped (its own controls): the page goes, and no stop is sent
  useEffect(() => {
    if (shareAppEventSupported !== true || typeof zoomSdk?.onShareApp !== 'function') return undefined;
    const handler = (payload) => {
      if (readShareAppEvent(payload) !== 'stopped') return;
      if (shownRef.current?.phase === 'showing') put(null);
    };
    zoomSdk.onShareApp(handler);
    return () => {
      try {
        zoomSdk.removeEventListener?.('onShareApp', handler);
      } catch {
        // A client without removeEventListener: the handler does nothing once nothing is shown
      }
    };
  }, [zoomSdk, shareAppEventSupported, put]);

  // Nothing of a page that is being left is rendered, also in the render before the effect above
  const shownIssue = holds ? shown : null;

  // Zoom shares this view now: ArloContext says so with the panel's tools, and can stop it
  const sharingView = shownIssue !== null && shownIssue.phase === 'showing';
  useEffect(() => {
    if (typeof reportSharedView !== 'function') return undefined;
    reportSharedView(sharingView, stopShowingIssue);
    return () => reportSharedView(false, null);
  }, [reportSharedView, sharingView, stopShowingIssue]);
  const value = useMemo(() => ({
    shownIssue,
    canShowIssue,
    stoppingIssue: stopping,
    showIssue,
    stopShowingIssue,
  }), [shownIssue, canShowIssue, stopping, showIssue, stopShowingIssue]);

  return (
    <SharedIssueContext.Provider value={value}>
      {children}
    </SharedIssueContext.Provider>
  );
}

export const useSharedIssue = () => useContext(SharedIssueContext);
