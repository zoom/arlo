import React, { useEffect, useState } from 'react';
import { useMeeting } from '../../contexts/MeetingContext';
import { useZoomSdk } from '../../contexts/ZoomSdkContext';
import { getTransportView } from '../../lib/transportView';
import { arloStatus, hasOwnStream, ownStreamLive } from '../../lib/arloStatus';
import { isPublicChannel } from '../../lib/channel';
import Button from '../ui/Button';

const LABELS = {
  live: 'Arlo is in the meeting',
  paused: 'Arlo is paused',
  reconnecting: 'Reconnecting…',
  returning: 'Bringing Arlo back…',
  asking: 'Waiting for the host to allow Arlo…',
  left: 'Arlo has left',
  // Here through another person's stream; this owner's own has stopped
  others: 'Arlo is in the meeting',
};
const THINKING = 'Arlo is thinking…';
// Arlo is in the meeting: the statuses in which it can be handling a request
const CAN_THINK = new Set(['live', 'paused', 'reconnecting', 'others']);
const OTHERS_LINE = 'Your own Arlo has stopped. Notes continue from another person\'s.';
// How long "Remove Arlo?" waits for the second click
const CONFIRM_MS = 5000;

/**
 * Where Arlo is (lib/arloStatus.js, which an owner's panel also reads to tell
 * the server what Arlo can do with their stream), and the few things that can be done about it. The actions
 * are for an owner only (lib/arloScreen.js canControlArlo): they act on the
 * caller's own stream. Each action is a request: the label
 * changes when Zoom confirms it.
 *
 * `paused`: every live stream in the meeting is paused. `myStreamPaused`: this
 * person's own stream is. `myStreamLive`: the server's word on whether this
 * person's own stream runs; when it did not say (null), this panel's phase
 * decides. Pause, Resume and Remove are for a stream of one's own that runs.
 * `thinking`: Arlo is handling a request (ArloContext `thinking`): until it
 * is done the label says what Arlo is doing (`thinkingStep`, a sentence from
 * the server, already read as untrusted input and rendered as text), or
 * "Arlo is thinking…" when the server did not say. The section is marked
 * `data-thinking` meanwhile, and `data-heard` when the request was said in
 * the meeting or written in its chat (`thinkingChannel` 'voice' or 'chat',
 * lib/channel.js): the dot and the label move by
 * those marks, in CSS only (views/ArloMeetingView.css), and stand still for
 * someone who asked for reduced motion.
 * `quiet`: on a page everyone sees: where Arlo is, without Pause and Remove.
 * Resume stays while Arlo is paused: Arlo can still be asked to pause there
 * (what the panel tells the server it can do does not read this), and a
 * paused Arlo hears no request to come back. Bringing Arlo back stays too.
 */
export default function StatusLine({
  present, paused, myStreamPaused = false, myStreamLive = null, canControl, thinking = false,
  thinkingStep = null, thinkingChannel = null, quiet = false,
}) {
  const {
    rtmsPhase, rtmsActive, rtmsPaused, rtmsLoading, rtmsError, rtmsWaitingLong,
    startRTMS, stopRTMS, pauseRTMS, resumeRTMS,
  } = useMeeting();
  const { userContext } = useZoomSdk();
  const [confirmingRemove, setConfirmingRemove] = useState(false);

  // The host's own request needs nobody's permission
  const waitingOnHost = userContext?.role !== 'host';
  const ownLive = ownStreamLive(myStreamLive, rtmsPhase);
  const status = arloStatus({
    phase: rtmsPhase, present, paused, myStreamPaused, ownLive, canControl, waitingOnHost,
  });
  const inMeeting = hasOwnStream(status);
  // While Arlo handles a request the line says so; the actions stay those of the status
  const showThinking = thinking === true && CAN_THINK.has(status);
  const thinkingLabel = typeof thinkingStep === 'string' && thinkingStep.length > 0 ? thinkingStep : THINKING;
  // Why a control failed or the stream ended, in this screen's words
  const { message } = getTransportView({
    phase: rtmsPhase, active: rtmsActive, paused: rtmsPaused, error: rtmsError, guest: !canControl,
  });
  // Zoom does not say when the host allows Arlo: after a while the owner may ask again
  const mayAskAgain = rtmsPhase === 'requested' && rtmsWaitingLong;

  useEffect(() => {
    if (!confirmingRemove) return undefined;
    const timer = setTimeout(() => setConfirmingRemove(false), CONFIRM_MS);
    return () => clearTimeout(timer);
  }, [confirmingRemove]);
  useEffect(() => {
    // No armed "Remove Arlo?" is left behind for when the button is back
    if (!inMeeting || quiet) setConfirmingRemove(false);
  }, [inMeeting, quiet]);

  const remove = () => {
    if (!confirmingRemove) {
      setConfirmingRemove(true);
      return;
    }
    setConfirmingRemove(false);
    stopRTMS();
  };

  return (
    <section
      className="arlo-status"
      data-status={status}
      data-thinking={showThinking ? 'true' : undefined}
      data-heard={showThinking && isPublicChannel(thinkingChannel) ? 'true' : undefined}
      aria-label="Arlo"
    >
      <div className="arlo-status-row">
        <div className="arlo-status-label" role="status" aria-live="polite">
          <span className="arlo-dot" aria-hidden="true" />
          <span className="arlo-status-text">{showThinking ? thinkingLabel : LABELS[status]}</span>
        </div>
        {canControl && (
          <div className="arlo-status-actions">
            {!quiet && status === 'live' && (
              <Button variant="ghost" size="sm" onClick={() => pauseRTMS()} disabled={rtmsLoading}>Pause</Button>
            )}
            {status === 'paused' && (
              <Button variant="ghost" size="sm" onClick={() => resumeRTMS({ pausedOnServer: myStreamPaused })} disabled={rtmsLoading}>Resume</Button>
            )}
            {!quiet && inMeeting && (
              <Button
                variant="ghost"
                size="sm"
                className={confirmingRemove ? 'arlo-remove-confirm' : ''}
                onClick={remove}
                disabled={rtmsLoading}
              >
                {confirmingRemove ? 'Remove Arlo?' : 'Remove Arlo'}
              </Button>
            )}
            {mayAskAgain && (
              <Button variant="outline" size="sm" onClick={() => startRTMS(false)}>Try again</Button>
            )}
            {(status === 'left' || status === 'others') && (
              <Button variant="outline" size="sm" onClick={() => startRTMS(false)} disabled={rtmsLoading}>
                Bring Arlo back
              </Button>
            )}
          </div>
        )}
      </div>
      {canControl && status === 'others' && <p className="arlo-muted arlo-status-note">{OTHERS_LINE}</p>}
      {message && <p className="arlo-error" role="alert">{message}</p>}
    </section>
  );
}
