import { INDICATOR_GUESSES } from './dynamicIndicator';

/**
 * The countdown this panel started on Zoom's Dynamic Indicator ("Arlo, set a
 * five minute timer"), as far as the panel can know it: Zoom runs the
 * countdown and tells nobody when it is over, so the panel keeps the end time
 * itself.
 *
 * Why it is kept: a status text sent while a timer runs may cancel the timer
 * (not documented, not tried). So while running() is true the hook that keeps
 * Arlo's status on the indicator (hooks/useDynamicIndicator.js) sends every
 * status together with the countdown, started again at the time that is left
 * (remainingSeconds()), and when the timer is over it is told (onEnd) and
 * puts the status back, or takes the indicator down when this panel has no
 * status to show.
 *
 *   start(minutes)  a timer of this panel runs from now for that long (plus a
 *                   moment, INDICATOR_GUESSES.timerEndGraceMs). Replaces one
 *                   that runs. false for a length that is not one
 *   end(reason)     it is over, and every listener is told why:
 *                     'expired'  its time is up
 *                     'stopped'  someone asked to stop it, and the indicator
 *                                was taken down already
 *                     'failed'   Zoom refused to start it
 *                     'stream'   the stream this panel started stopped
 *                     'meeting'  the panel is in another meeting, or in none
 *                     'closed'   the panel is closing
 *                   Told also when none runs here: after a "stop the timer"
 *                   the indicator is gone whoever's timer it was
 *   extend(minutes) its end moves that many whole minutes later (1 to 60:
 *                   "Arlo, add five minutes to the timer"), and with it the
 *                   time that is left. Answers with a token for that
 *                   extension, or false when none runs here, or for a
 *                   length that is not one: nothing changes then
 *   takeBack(token) the opposite, for an extension Zoom then refused: the
 *                   token extend() gave. Only its own extension is undone,
 *                   once, and only while the timer it was added to still
 *                   runs: a timer started since (or after a stop) is another
 *                   one and is left alone. true when the end was moved back
 *   running()       whether a timer of this panel runs now
 *   remainingSeconds()  the whole seconds left of its countdown, 0 when none
 *   onEnd(fn)       → a function that stops listening
 *   onStart(fn)     told at every start, once the timer runs (the panel
 *                   tells the server that a timer runs: ArloContext
 *                   `arlo.hands` `state.timerRunning`); → a function that
 *                   stops listening
 *
 * A timer is the meeting's, and any owner's panel can stop it: the panel that
 * did calls end('stopped') itself; every other owner's panel learns of it
 * from `arlo.did` and ends its own record the same way
 * (endTimerStoppedElsewhere). Without that, the panel that keeps Arlo's status
 * would stay silent until its own record ran out.
 *
 * In memory only: a panel that reloads no longer knows of its timer, and its
 * next status may then end the countdown early.
 */
const MIN_MINUTES = 1;
const MAX_MINUTES = 120;

/** Whether this is a timer's length: whole minutes, from one to two hours (the server's rule too). */
export const isTimerMinutes = (value) => Number.isInteger(value) && value >= MIN_MINUTES && value <= MAX_MINUTES;

const MAX_EXTENSION_MINUTES = 60;

/** Whether this is a length to add to a running timer: whole minutes, from one to sixty (the server's rule too). */
export const isTimerExtensionMinutes = (value) => Number.isInteger(value) && value >= MIN_MINUTES && value <= MAX_EXTENSION_MINUTES;

export function createIndicatorTimer() {
  let handle = null;
  // When Zoom's countdown reaches zero, by this panel's clock
  let endsAt = null;
  const listeners = new Set();
  const startListeners = new Set();
  // Which timer this is: another number after every start and every end, so
  // an extension knows whether the timer it was added to is still the one that runs
  let generation = 0;
  // The extensions that can still be taken back: token → { minutes, generation }
  const extensions = new WeakMap();

  // When end('stopped') was last told, by this record's own clock
  let stoppedAt = null;
  const end = (reason) => {
    if (handle !== null) clearTimeout(handle);
    handle = null;
    endsAt = null;
    generation += 1;
    stoppedAt = reason === 'stopped' ? Date.now() : null;
    [...listeners].forEach((listener) => {
      try {
        listener(reason);
      } catch {
        // one listener's trouble is not the others'
      }
    });
  };

  // Over when the end time is reached, and a moment more
  const arm = () => {
    if (handle !== null) clearTimeout(handle);
    handle = setTimeout(() => {
      handle = null;
      end('expired');
    }, Math.max(0, endsAt - Date.now()) + INDICATOR_GUESSES.timerEndGraceMs);
  };
  // The end of a timer that runs, moved by whole minutes either way
  const move = (minutes, direction) => {
    if (handle === null || endsAt === null || !isTimerExtensionMinutes(minutes)) return false;
    endsAt += direction * minutes * 60 * 1000;
    arm();
    return true;
  };

  return {
    start(minutes) {
      if (!isTimerMinutes(minutes)) return false;
      stoppedAt = null;
      generation += 1;
      endsAt = Date.now() + minutes * 60 * 1000;
      arm();
      [...startListeners].forEach((listener) => {
        try {
          listener();
        } catch {
          // one listener's trouble is not the others', and not the timer's
        }
      });
      return true;
    },
    end,
    extend(minutes) {
      if (!move(minutes, 1)) return false;
      const token = Object.freeze({});
      extensions.set(token, { minutes, generation });
      return token;
    },
    takeBack(token) {
      const extension = token !== null && typeof token === 'object' ? extensions.get(token) : undefined;
      if (extension === undefined) return false;
      extensions.delete(token);
      // Another timer runs now, or none: there is nothing of this extension in it
      return extension.generation === generation && move(extension.minutes, -1);
    },
    running: () => handle !== null,
    /** The whole seconds left of the countdown; 0 when none runs or it is at its end. */
    remainingSeconds: () => (handle === null || endsAt === null ? 0 : Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))),
    /**
     * Whether a stop was told here within the last `withinMs` and no timer was
     * started since. Answered true once per stop: the next question is about
     * another one.
     */
    takeOwnStop(withinMs) {
      const recent = stoppedAt !== null && Date.now() - stoppedAt <= withinMs;
      stoppedAt = null;
      return recent;
    },
    onEnd(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    onStart(listener) {
      startListeners.add(listener);
      return () => { startListeners.delete(listener); };
    },
  };
}

// The report of a stop this panel did itself comes back within this time
const OWN_STOP_ECHO_MS = 30 * 1000;

/**
 * An action that ended, as `arlo.did` tells an owner's panel. When it is a
 * "stop the timer" that was done, the indicator was taken down by whoever
 * stopped it: this panel's record ends as 'stopped', and the hook that keeps
 * the status sets it again (or knows there is nothing left to take down).
 * Not a second time for the stop this panel just did itself. true when the
 * record was told.
 */
export function endTimerStoppedElsewhere(timer, action) {
  if (action === null || typeof action !== 'object' || action.tool !== 'stop_timer' || action.status !== 'done') return false;
  if (timer === null || typeof timer !== 'object' || typeof timer.end !== 'function') return false;
  if (!timer.running() && typeof timer.takeOwnStop === 'function' && timer.takeOwnStop(OWN_STOP_ECHO_MS)) return false;
  timer.end('stopped');
  return true;
}

/** This panel's timer: the action that starts one and the hook that keeps the status share it. */
export const indicatorTimer = createIndicatorTimer();
