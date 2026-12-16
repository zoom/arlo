import {
  DENIED_MESSAGE, EXPIRED_MESSAGE, CONNECT_FAILED_MESSAGE, FAULT_MESSAGE, STALLED_MESSAGE, REQUEST_STATUS_OUTCOME,
} from './rtmsMachine';

/**
 * The machine's messages speak of "transcription" and a Start button. The
 * Arlo screens have neither: the action there is "Bring Arlo into this
 * meeting", "Ask the host to bring Arlo in" or "Bring Arlo back". This says
 * the same things in those words. A message that is not listed (Zoom's own
 * reason for refusing a request, for one) is shown as it is.
 */
const ARLO_WORDING = new Map([
  [DENIED_MESSAGE, 'Arlo did not join. The host may have declined the request.'],
  [EXPIRED_MESSAGE, 'No answer from the host (Zoom cancels a request after 60 seconds). Try again.'],
  [CONNECT_FAILED_MESSAGE, 'Arlo could not connect to the meeting\'s transcript. Try again.'],
  [FAULT_MESSAGE, 'Arlo left because of a connection problem.'],
  [STALLED_MESSAGE, 'Zoom allows Arlo, but it has not joined yet. Try again.'],
  [REQUEST_STATUS_OUTCOME[1].message, 'Zoom declined the request to bring Arlo in.'],
  [REQUEST_STATUS_OUTCOME[2].message, 'Arlo can\'t join because the app owner is not in the meeting.'],
  [REQUEST_STATUS_OUTCOME[3].message, 'The host declined the request to bring Arlo in.'],
  [REQUEST_STATUS_OUTCOME[4].message, 'Arlo can\'t join: live transcripts are not enabled for this app\'s account (license expired or feature turned off).'],
  [REQUEST_STATUS_OUTCOME[5].message, 'Arlo can\'t join: no RTMS concurrency limit is set for this app\'s account.'],
  [REQUEST_STATUS_OUTCOME[6].message, 'Zoom\'s transcript server failed. Try again.'],
]);

/**
 * What a screen says about a request for the stream, and whether it may be
 * made (again):
 *
 *   message   why a request failed, was declined or ran out, or why the stream
 *             ended; null when there is nothing to say, and always for a guest
 *   hint      a line under a request that has waited long on the host
 *   canStart  whether asking Zoom for the stream is offered now
 */
export function getTransportView({
  phase, active, paused, waitingLong, error, guest,
}) {
  // Guests watch; only people who can control Arlo see why a control failed
  if (guest) return { message: null, hint: null, canStart: false };
  const message = error ? (ARLO_WORDING.get(error.message) || error.message) : null;
  if (paused || active || phase === 'starting') return { message, hint: null, canStart: false };
  if (phase === 'requested') {
    // Zoom does not tell the app when the host allows it, so the user can ask again
    return waitingLong
      ? { message, hint: 'Has the host allowed Arlo?', canStart: true }
      : { message, hint: null, canStart: false };
  }
  return { message, hint: null, canStart: true };
}
