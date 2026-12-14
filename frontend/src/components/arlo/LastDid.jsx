import React from 'react';
import { useArlo } from '../../contexts/ArloContext';
import { doneActions } from '../../lib/arloDid';

/**
 * The last thing Arlo did in this meeting, on the owner's notes screen: the
 * server's own label of the newest action that was done, as text. Everything
 * else Arlo was asked, and how it ended, is in the meeting record. Rendered
 * by LiveNotes only, so never in Collaborate or on a page everyone sees.
 */
export default function LastDid() {
  const { actions } = useArlo();
  const done = doneActions(actions);
  const last = done[done.length - 1];
  if (!last) return null;
  return <p className="arlo-last-did" role="status">{`Arlo did: ${last.label}`}</p>;
}
