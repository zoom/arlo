import React, { useState } from 'react';
import { useArlo } from '../../contexts/ArloContext';
import { doneActions } from '../../lib/arloDid';

const NOTHING_SEEN = Object.freeze({ seen: new Set(), lastId: null });

/** Of these actions the one asked last; of two asked at the same moment, the later in the list. */
const askedLast = (list) => list.reduce((best, one) => (best === null || one.at >= best.at ? one : best), null);

/**
 * The last thing Arlo did in this meeting, on the owner's notes screen: the
 * server's own label of the action this panel most recently learned was done,
 * as text. An action's `at` is when it was asked and never changes, so the
 * greatest `at` is the action asked last, not the one finished last: a post
 * that waited for the owner's approval is done after a timer that was asked
 * later. So this remembers the ids it has seen done; when a render brings a
 * done action it had not seen done, that one becomes the line (of several new
 * at once, as on the first load, the one asked last), and the line stays
 * until something new is done.
 *
 * What it remembers lives as long as the component: after it was unmounted
 * and mounted again (Settings and back), every done action is new at once, so
 * the line is the done action asked last until the next one finishes. The
 * same holds when the action it named is no longer held.
 *
 * Everything else Arlo was asked, and how it ended, is in the meeting record.
 * Rendered by LiveNotes only, so never in Collaborate or on a page everyone sees.
 */
export default function LastDid() {
  const { actions } = useArlo();
  const [held, setHeld] = useState(NOTHING_SEEN);
  const done = doneActions(actions);
  const fresh = done.filter((action) => !held.seen.has(action.id));
  let { lastId } = held;
  if (fresh.length > 0) {
    lastId = askedLast(fresh).id;
    // State set while rendering: React renders again at once with it, before anything is shown
    setHeld({ seen: new Set([...held.seen, ...fresh.map((action) => action.id)]), lastId });
  }
  const last = done.find((action) => action.id === lastId) ?? askedLast(done);
  if (!last) return null;
  return <p className="arlo-last-did" role="status">{`Arlo did: ${last.label}`}</p>;
}
