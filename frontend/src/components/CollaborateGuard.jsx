import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useZoomSdk } from '../contexts/ZoomSdkContext';
import { useAuth } from '../contexts/AuthContext';
import { useMeeting } from '../contexts/MeetingContext';
import { useSharedIssue } from '../contexts/SharedIssueContext';
import { collaborateRedirect } from '../lib/collaborate';

/**
 * While the app runs in Zoom's Collaborate mode the owner's view is shared
 * with the whole meeting as a screen, so the app stays on the meeting's Arlo
 * screen: Settings, Home, the meeting record, the classic dashboard and every
 * other route go back to it (lib/collaborate.js `collaborateRedirect`). The
 * same holds while an owner shows a GitHub issue to the meeting: Zoom shares
 * their whole Arlo view then (contexts/SharedIssueContext.jsx), and the view
 * is the issue page. The one guard for all routes; it renders nothing.
 */
export default function CollaborateGuard() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const { inCollaborate } = useZoomSdk();
  const { isAuthenticated, isLoading } = useAuth();
  const { meetingId } = useMeeting();
  const { shownIssue } = useSharedIssue();
  const target = collaborateRedirect({
    // "The view is on everyone's screen": Collaborate, or the issue page
    inCollaborate: inCollaborate === true || shownIssue !== null, pathname, meetingId, isAuthenticated, authLoading: isLoading,
  });
  useEffect(() => {
    if (target !== null) navigate(target, { replace: true });
  }, [target, navigate]);
  return null;
}
