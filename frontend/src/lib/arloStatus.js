/**
 * Where Arlo is for this person, as the status line says it
 * (components/arlo/StatusLine.jsx) and as an owner's panel tells the server
 * what can be done with their own stream right now (`pause_arlo`,
 * `resume_arlo`, `remove_arlo` in lib/arloActions.js): one reading for both,
 * so Arlo is never offered a Pause the status line would not show.
 *
 * A request first (it is not a state, and says so), then the confirmed stream
 * phase; what the server says about Arlo otherwise.
 *
 *   'asking'        waiting for the host to allow Arlo
 *   'returning'     a start was asked for and has not been confirmed
 *   'others'        an owner whose own stream has stopped, while another
 *                   person's keeps Arlo in the meeting
 *   'reconnecting'  the stream has connection trouble
 *   'paused'        this owner's own stream is paused (for someone who
 *                   controls nothing: every live stream is)
 *   'live'          Arlo is in the meeting
 *   'left'          it is not
 */

// This panel's phases of a stream that runs
const RUNNING_PHASES = new Set(['active', 'paused', 'interrupted']);
// A stream that exists: the only statuses with Pause, Resume or Remove
const OWN_STREAM = new Set(['live', 'paused', 'reconnecting']);

/**
 * Whether this person's own stream runs: the server's word (`myStreamLive`)
 * when it said, this panel's phase when it did not (null).
 */
export const ownStreamLive = (myStreamLive, phase) => (typeof myStreamLive === 'boolean' ? myStreamLive : RUNNING_PHASES.has(phase));

export function arloStatus({ phase, present, paused, myStreamPaused, ownLive, canControl, waitingOnHost }) {
  if (phase === 'requested') return waitingOnHost ? 'asking' : 'returning';
  if (phase === 'starting') return 'returning';
  // An owner whose own stream has stopped while another person's keeps Arlo in
  // the meeting: nothing here is theirs to pause or remove. Whatever that
  // other stream does (a pause, a reconnect), their one action is the same.
  if (canControl && present && !ownLive) return 'others';
  if (phase === 'interrupted') return 'reconnecting';
  // Several people can each run a stream in one meeting. An owner's line is
  // about their OWN stream (`myStreamPaused`), because Resume acts on it:
  // another owner's pause, or the meeting-level `paused`, must not offer it.
  // Someone who controls nothing reads the meeting-level `paused`, for the
  // wording only.
  // The server and this panel can disagree for a while (a pause this client
  // was never told about, or one the server has not reported yet): paused
  // when either says so, so Resume is always within reach.
  const pausedOnServer = canControl ? myStreamPaused : paused;
  if (phase === 'paused' || (pausedOnServer && (present || phase === 'active'))) return 'paused';
  if (phase === 'active' || present) return 'live';
  return 'left';
}

/** Whether a status is one of a stream that exists: Pause, Resume or Remove can be about it. */
export const hasOwnStream = (status) => OWN_STREAM.has(status);

/**
 * An owner's own stream as their panel knows it right now: 'live' (it can be
 * paused), 'paused' (it can be resumed), 'reconnecting' (neither; it can
 * still be removed), or null when there is none of theirs to act on. Exactly
 * when the status line shows Pause, Resume and Remove Arlo to an owner on
 * the notes screen. (On a page everyone sees the line leaves Pause and Remove
 * Arlo out, `quiet`; the stream can be acted on all the same, so this does
 * not change.)
 */
export function ownStreamStatus({ phase, present, myStreamPaused, myStreamLive }) {
  const status = arloStatus({
    phase,
    present: present === true,
    paused: false,
    myStreamPaused: myStreamPaused === true,
    ownLive: ownStreamLive(myStreamLive, phase),
    canControl: true,
    // Only tells 'asking' from 'returning': neither is a stream that exists
    waitingOnHost: false,
  });
  return hasOwnStream(status) ? status : null;
}
