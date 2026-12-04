import { useEffect, useRef } from 'react';
import { useArlo } from '../../contexts/ArloContext';
import { useAuth } from '../../contexts/AuthContext';
import { useZoomSdk } from '../../contexts/ZoomSdkContext';
import { useToast } from '../../contexts/ToastContext';
import { useSharedIssue } from '../../contexts/SharedIssueContext';
import { canControlArlo } from '../../lib/arloScreen';

export const UNSURE_NOTICE = 'Arlo isn\'t sure what was asked.';

/**
 * A request that was said aloud, or written in the meeting chat, and that
 * Arlo could do nothing with (lib/arloDid.js `notUnderstoodOf`): the
 * owner is told in a short notice, on whatever screen they are on, once per
 * request (ArloContext `notUnderstood`, which only an owner in a meeting
 * that is not over holds). The app shell renders it once; it draws nothing
 * itself.
 *
 * The words are fixed and say nothing of the request: what Arlo heard is on
 * the owner's notes screen only (components/arlo/SpokenFailure.jsx) and in
 * their meeting record. Everyone in the meeting reads "Arlo isn't sure what
 * to do" on Zoom's indicator at the same moment (lib/dynamicIndicator.js).
 *
 * Not while this view is on everyone's screen (the notes open for everyone,
 * or an issue shown to the meeting): the notice is the owner's, and one
 * that arrives then is not shown later.
 */
export default function UnsureNotice() {
  const { role, notUnderstood } = useArlo();
  const { isAuthenticated } = useAuth();
  const { inCollaborate } = useZoomSdk();
  const { shownIssue } = useSharedIssue();
  const { addToast } = useToast();
  const seenRef = useRef(null);

  const id = canControlArlo({ guest: !isAuthenticated, arloRole: role }) && typeof notUnderstood?.id === 'string' ? notUnderstood.id : null;
  const shared = inCollaborate === true || shownIssue !== null;
  useEffect(() => {
    if (id === null || id === seenRef.current) return;
    seenRef.current = id;
    if (!shared) addToast(UNSURE_NOTICE, 'info');
  }, [id, shared, addToast]);

  return null;
}
