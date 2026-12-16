import {
  useCallback, useEffect, useRef, useState,
} from 'react';
import {
  indicatorState, hasDidText, countdownFrom, INDICATOR_GUESSES, INDICATOR_TEXT, DID_TEXT,
} from '../lib/dynamicIndicator';

/** Changes of state within this time are one call to Zoom: the last one. */
export const COALESCE_MS = 250;
/** How long "Arlo posted to chat" and the like, and "Arlo isn't sure", are shown, from when Zoom accepted them. */
export const DID_MS = 4000;
/** How long after it arrived such a sentence may still wait for Zoom to accept it; then it is dropped. */
export const MOMENT_MAX_MS = 15000;
/** How long the first task sentence of a run ("Reading the request") stays before another state takes its place: long enough to read. */
export const MIN_TASK_MS = 1500;
/** How long a task sentence that follows another one stays: every step of a fast run is seen, and the run does not fall far behind. */
export const MIN_STEP_MS = 1000;
/** How long after Zoom refused a call the same state is sent again, when it is still the state. */
export const RETRY_MS = 2000;
/** How long Zoom has to answer a call before the next one stops waiting for it. */
export const ANSWER_MS = 5000;
/** How often a refused state is sent again. */
export const MAX_RETRIES = 2;
/** How many task sentences that were not sent yet are kept for their turn: the most recent ones. */
export const MAX_QUEUED_TASKS = 2;
/** How long after Zoom refused a style one is sent again, with the next other sentence that has one. */
export const STYLE_RETRY_MS = 60000;

// A task sentence: what Arlo is doing, in the thinking slot, and not the plain "Arlo is thinking…"
const isTask = (state) => state !== null && state.key === 'thinking' && state.text !== INDICATOR_TEXT.thinking;
// Never held back: the room is told at once that Arlo is paused or waits for an OK
const goesAtOnce = (state) => state.key === 'paused' || state.key === 'waiting';
// Said for a moment: its DID_MS count from when Zoom accepted it
const isMoment = (state) => state.key === 'did' || state.key === 'unsure';

// What Zoom was last asked to show, as text: the sentence and its style
const signatureOf = (state, textOnly) => (
  state === null ? null : `${state.text}\n${!textOnly && state.style ? JSON.stringify(state.style) : ''}`
);
// Nothing is known about what Zoom shows (a timer was on it, or it refused to take the indicator down): whatever is sent next is sent
const UNKNOWN = Symbol('unknown');

// For the reports (lib/indicatorReport.js): fixed words only, never the sentence itself
const MAX_LATE_MS = 600000;
/** The stream phases a report names (lib/rtmsMachine.js); any other value is said as "other". */
export const REPORT_PHASES = Object.freeze(new Set([
  'idle', 'requested', 'starting', 'stalled', 'active', 'paused', 'interrupted', 'stopped', 'denied', 'failed', 'expired',
]));
const HOLDERS = new Set(['here', 'server', 'no']);
// Which kind of sentence was sent: a task sentence is "step", the countdown's own text is "timer"
const kindOf = (state, text) => {
  if (text === INDICATOR_GUESSES.timerText) return 'timer';
  if (state.key === 'thinking') return isTask(state) ? 'step' : 'thinking';
  return state.key;
};
// The SDK error's code when it is a short number, never its message
const codeOf = (error) => {
  const code = error?.code;
  const digits = typeof code === 'number' || typeof code === 'string' ? String(code) : '';
  return /^[0-9]{1,6}$/.test(digits) ? digits : 'other';
};
// A timer that tells what it runs how many ms after its time it fired (a hidden webview's timers are throttled)
const later = (ms, run) => {
  const due = Date.now() + ms;
  return setTimeout(() => run(Math.min(MAX_LATE_MS, Math.max(0, Math.round(Date.now() - due)))), ms);
};

/**
 * Keeps Zoom's Dynamic Indicator in step with Arlo's state
 * (lib/dynamicIndicator.js `indicatorState`; no state = no indicator).
 * Does nothing when the Zoom client did not accept the API. Failures are
 * logged and never reach the user: the indicator is an extra, not a feature
 * anything depends on.
 *
 *   inputs      what indicatorState() takes, but for `didTool` and `unsure`
 *   did         { id, tool }: the newest action of this meeting that ended as
 *               done while this panel was open, or null. Each id is shown
 *               once, for DID_MS, when its tool has a sentence. One timer,
 *               cleared when the panel goes; dropped when there is no
 *               indicator to show it on
 *   unsure      { id }: the newest request said aloud that Arlo could do
 *               nothing with, told while this panel was open, or null. Each
 *               id is shown once, for DID_MS, as "Arlo isn't sure". It
 *               shares the place and the timer of `did`: the newer of the
 *               two is shown, and neither is kept for later
 *   timer       the panel's countdown on the indicator (lib/indicatorTimer.js)
 *   meetingKey  the meeting the panel is in, or null: a timer does not
 *               outlive it
 *   report      told of every call to Zoom and how it ended, and whether
 *               this panel holds the indicator (see "Reports" below), or
 *               none
 *   holder      for the reports only: why `startedHere` holds: 'here' (this
 *               panel started the stream), 'server' (the server says this
 *               person's stream runs) or 'no'
 *
 * Zoom is called only when the text or the style changed, COALESCE_MS after
 * the last change, so a state that comes and goes within that time is never
 * sent.
 *
 * What Zoom shows is what it last accepted: a call it refuses changes
 * nothing here. A refused state is sent again RETRY_MS later when it is
 * still the state, MAX_RETRIES times, and then left until the state changes
 * or the panel is seen again. Any change of state forgets the refusals: a
 * sentence that was given up gets all its tries when it is the state again. No more than one call is under way (but for
 * "paused", "Arlo needs your OK" and taking the indicator down, which never
 * wait): the next one goes when Zoom answered. A call Zoom has not answered
 * after ANSWER_MS counts as refused (reported with code 'other'), so that
 * one lost answer does not stop the indicator for good; what Zoom answers
 * later is still taken as accepted (and reported a second time) when no
 * newer call was made, and it does not give the state its tries again.
 * The answer to a call that a newer one overtook says nothing of what Zoom
 * shows, whichever came first: that is not known then, and the state of
 * the moment is sent again.
 *
 * A task sentence is shown long enough to read: once Zoom accepted one, the
 * next state is not sent before MIN_TASK_MS after that, or MIN_STEP_MS when
 * the sentence before it was a task too. "Arlo is paused" and "Arlo needs
 * your OK" are not held and go at once, and so does taking the indicator
 * down. A plain "Arlo is thinking…" holds nothing, and neither
 * does a task Zoom refused.
 *
 * Every task gets its turn. A task sentence that becomes the state while
 * something is held, waits out its coalescing time or is under way, and is
 * replaced before it could be sent, is kept: the MAX_QUEUED_TASKS most
 * recent ones, never the same sentence twice in a row. When the hold ends
 * they are sent in order, each held in turn, and then the state of that
 * moment (a change younger than COALESCE_MS still waits out that time). So
 * the step of a fast tool is seen between "Reading the request" and
 * what Arlo did. "Paused", "Arlo needs your OK" and the end of the stream
 * drop what was kept: no task is shown after them. A kept task Zoom refuses
 * is not tried again.
 *
 * The DID_MS of `did` and `unsure` count from when Zoom first accepted the
 * sentence, whatever the state is by then, so a hold, a queue, a slow
 * answer or a refused try before it takes nothing from them. They count
 * once: a moment that something else interrupted is sent again only for
 * what is left of them. Until Zoom accepted it:
 *   - for DID_MS from its arrival it is kept whatever the state is;
 *   - after that it is kept only while it is the state and waits for its
 *     turn (behind a hold, kept tasks, a call under way or a retry). When
 *     something else is the state then (paused, a sheet waits, Arlo is
 *     thinking), or Zoom shows its sentence already, or Zoom refused it
 *     MAX_RETRIES + 1 times and it was given up, it is dropped;
 *   - MOMENT_MAX_MS after its arrival it is dropped in any case.
 * A moment whose time is over is never sent, also when the timer that ends
 * it fires late: that is looked at before every call.
 *
 * A style Zoom refuses: the same text is sent again without one. Only when
 * Zoom then accepts it does this panel send text only; a refusal of both
 * says nothing about styles. Text only is not for good: once STYLE_RETRY_MS
 * have passed since the last refused style, the next sentence with a style
 * that is not the one it was refused for is sent with its style again. When
 * Zoom accepts that, styles are sent as before; when it refuses, the text
 * alone follows and the next STYLE_RETRY_MS begin, also when Zoom refuses
 * the text too. So at most one more call per STYLE_RETRY_MS.
 *
 * When the panel becomes visible again (`visibilitychange`, `pageshow`) the
 * state of that moment is sent if it is not what Zoom last accepted: a
 * hidden webview's timers are slowed down, and a call made from one may
 * have been refused.
 *
 * `pagehide` takes the indicator down, and from then on nothing is sent,
 * whatever answer or timer comes, until `pageshow`.
 *
 * While a timer this panel started runs, a status text alone might end the
 * countdown (not known), so every status is sent with the countdown started
 * again at the time that is left, and "Arlo is transcribing" is said as
 * "Timer". Nothing is sent in a countdown's last seconds. When the timer is
 * over the state of that moment is set, whatever was shown before; a panel that has no state to show
 * (it does not own the indicator) takes the indicator down instead, unless a
 * "stop the timer" did that already. The stream this panel started stopping
 * ends the timer with it.
 *
 * Reports, for finding out why the room did not see a sentence. Fixed words
 * only: never the sentence, the error's message or anything of the meeting.
 *   { op: 'set' | 'remove', key, styled, ok, code, lateMs }
 *     key     which kind of sentence: 'paused' | 'waiting' | 'thinking' |
 *             'step' (a task sentence) | 'unsure' | 'did' | 'transcribing' |
 *             'timer' ("Timer"), and 'none' for a removal
 *     code    null when Zoom accepted; else the error's code when it is up
 *             to six digits, else 'other'
 *     lateMs  how long after its time the timer that sent it fired
 *   { op: 'holder', holds, supported, phase, startedHere, guest, … }
 *     whenever one of them changes: whether this panel has a state to show
 */
export function useDynamicIndicator({
  zoomSdk, supported, inputs, did = null, unsure = null, timer = null, meetingKey = null, report = null, holder = null,
}) {
  // What is said for a moment: null, { tool } (Arlo did it) or { unsure: true }
  const [moment, setMoment] = useState(null);
  const state = indicatorState({ ...inputs, didTool: moment?.tool ?? null, unsure: moment?.unsure === true });
  const shown = state !== null;

  const shownRef = useRef(null); // what Zoom last accepted (signatureOf), null for no indicator
  const shownTaskRef = useRef(false); // whether that is a task sentence
  const pendingRef = useRef(null); // the call under way: { signature, seq }
  const seqRef = useRef(0); // counts the calls: only the newest one starts a hold or a retry
  const epochRef = useRef(0); // counts the times what Zoom shows became unknown: an answer from before says nothing
  const queueRef = useRef([]); // task sentences that wait for their turn, oldest first
  const arrivedRef = useRef(null); // the state of now: { wanted, state, waits, tried }
  const failRef = useRef(null); // the state Zoom refused last: { signature, count }
  const retryRef = useRef(null); // the timer of its next try, while it runs
  const answerRef = useRef(null); // the timer of ANSWER_MS for the call under way
  const textOnlyRef = useRef(false); // Zoom refused a style and took the text alone: no style is sent for now
  const styleRefusedRef = useRef(null); // the last style Zoom refused while it took the text: { at, text }
  const flushRef = useRef(null);
  const holdRef = useRef(null); // the timer of a task sentence's hold, while it runs
  const applyRef = useRef(null);
  const aliveRef = useRef(true);
  const didTimerRef = useRef(null);
  const momentRef = useRef(null); // the moment: { text, arrivedAt, acceptedAt }, its own sentence, and acceptedAt null until Zoom accepted that
  const awayRef = useRef(false); // the page was hidden away (`pagehide`) and not shown again: nothing is sent
  const styledOkRef = useRef(0); // the newest call (seqRef) Zoom accepted with a style
  const checkMomentRef = useRef(null);
  const seenDidRef = useRef(null);
  const seenUnsureRef = useRef(null);
  const sdkRef = useRef(zoomSdk);
  sdkRef.current = zoomSdk;
  const supportedRef = useRef(supported);
  supportedRef.current = supported;
  const stateRef = useRef(state);
  stateRef.current = state;
  const timerRef = useRef(timer);
  timerRef.current = timer;
  const reportRef = useRef(report);
  reportRef.current = report;

  const timed = () => timerRef.current?.running() === true;

  // A report never gets in the indicator's way
  const tell = (event) => {
    try {
      if (typeof reportRef.current === 'function') reportRef.current(event);
    } catch {
      // diagnostics only
    }
  };

  const endHold = () => {
    clearTimeout(holdRef.current);
    holdRef.current = null;
  };
  const forgetFailure = () => {
    clearTimeout(retryRef.current);
    retryRef.current = null;
    failRef.current = null;
  };
  // Zoom refused this state: once more in RETRY_MS, MAX_RETRIES times
  const noteFailure = (signature) => {
    const count = (failRef.current !== null && failRef.current.signature === signature ? failRef.current.count : 0) + 1;
    clearTimeout(retryRef.current);
    retryRef.current = null;
    failRef.current = { signature, count };
    if (count > MAX_RETRIES || !aliveRef.current) return;
    retryRef.current = later(RETRY_MS, (late) => {
      retryRef.current = null;
      applyRef.current?.(late);
    });
  };
  // Zoom answered: whatever waited for that is sent now
  const goOn = () => {
    if (aliveRef.current && holdRef.current === null && pendingRef.current === null) applyRef.current?.();
  };
  const ended = (seq) => {
    if (pendingRef.current?.seq !== seq) return;
    pendingRef.current = null;
    clearTimeout(answerRef.current);
    answerRef.current = null;
  };
  // Zoom has ANSWER_MS to answer the call under way; then `unanswered` runs
  const awaitAnswer = (unanswered) => {
    clearTimeout(answerRef.current);
    answerRef.current = setTimeout(() => {
      answerRef.current = null;
      unanswered();
    }, ANSWER_MS);
  };

  const remove = useCallback((lateMs = 0) => {
    endHold();
    queueRef.current = [];
    seqRef.current += 1;
    const seq = seqRef.current;
    const epoch = epochRef.current;
    pendingRef.current = { signature: null, seq };
    const said = { op: 'remove', key: 'none', styled: false, lateMs };
    let over = false; // answered, or no longer waited for
    const left = (error) => {
      if (over) return;
      over = true;
      ended(seq);
      // Whether the indicator still stands is not known: whatever comes next is sent
      if (seqRef.current === seq) {
        if (shownRef.current !== null) shownRef.current = UNKNOWN;
        shownTaskRef.current = false;
        if (stateRef.current === null && shownRef.current !== null) noteFailure(null);
      }
      tell({ ...said, ok: false, code: codeOf(error) });
      console.warn('[indicator] remove failed:', error?.code, error?.message);
      goOn();
    };
    awaitAnswer(() => left(null));
    new Promise((resolve) => { resolve(sdkRef.current.removeDynamicIndicator()); }).then((result) => {
      over = true;
      ended(seq);
      if (epochRef.current === epoch && seqRef.current === seq) {
        shownRef.current = null;
        shownTaskRef.current = false;
      }
      tell({ ...said, ok: true, code: null });
      console.log('[indicator] remove: Zoom answered', result?.message ?? result);
      goOn();
    }, left);
  }, []);

  // The moment's end (see "The DID_MS of `did` and `unsure`" above): now, or
  // one timer for when it is looked at again
  const checkMoment = useCallback(() => {
    clearTimeout(didTimerRef.current);
    didTimerRef.current = null;
    const said = momentRef.current;
    if (said === null || !aliveRef.current) return;
    const at = Date.now();
    let end = at;
    if (said.acceptedAt !== null) {
      end = said.acceptedAt + DID_MS;
    } else if (at < said.arrivedAt + DID_MS) {
      end = said.arrivedAt + DID_MS;
    } else {
      // Still the state, not what Zoom shows already, and not given up: it waits for its turn
      const now = stateRef.current;
      const signature = signatureOf(now, textOnlyRef.current);
      const failed = failRef.current;
      const givenUp = retryRef.current === null && failed !== null && failed.signature === signature && failed.count > MAX_RETRIES;
      const waits = now !== null && isMoment(now) && !givenUp
        && !(pendingRef.current === null && shownRef.current === signature);
      if (waits) end = said.arrivedAt + MOMENT_MAX_MS;
    }
    if (at >= end) {
      momentRef.current = null;
      setMoment(null);
      return;
    }
    didTimerRef.current = setTimeout(() => {
      didTimerRef.current = null;
      checkMomentRef.current?.();
    }, end - at);
  }, []);
  checkMomentRef.current = checkMoment;

  /**
   * Ask Zoom for what is due now, when it is not what Zoom shows or is being
   * asked: the oldest task that waits for its turn, else the state of this
   * moment. `lateMs`: how late the timer that calls fired (for the report).
   */
  const apply = useCallback((lateMs = 0) => {
    const sdk = sdkRef.current;
    if (!aliveRef.current || !supportedRef.current || !sdk || awayRef.current) return;
    // A moment whose time is over is not sent, also when its own timer is late
    checkMoment();
    const now = stateRef.current;
    // It was dropped: the state without it is sent when it is rendered
    if (now !== null && isMoment(now) && momentRef.current === null) return;
    const counting = timed();
    // A panel with no status of its own leaves a countdown alone; so does any panel in its last seconds
    if (counting && (now === null || timerRef.current.remainingSeconds() < INDICATOR_GUESSES.timerResendMinSeconds)) return;
    // No task is shown once the stream stopped or paused, or while a sheet waits
    if (now === null || goesAtOnce(now)) queueRef.current = [];
    const underWay = pendingRef.current;
    const believed = underWay !== null ? underWay.signature : shownRef.current;
    // A task that waits for its turn comes before the state of this moment; not the sentence that is shown already
    let next = now;
    let queued = false;
    while (queueRef.current.length > 0) {
      const [head] = queueRef.current;
      if (signatureOf(head, textOnlyRef.current) !== believed) {
        next = head;
        queued = true;
        break;
      }
      queueRef.current.shift();
    }
    const signature = signatureOf(next, textOnlyRef.current);
    if (signature === believed) return;
    // A change of state waits out its coalescing time: its own timer sends it
    if (!queued && flushRef.current !== null) return;
    // Zoom refused this one: it waits for its next try, or was given up
    const refusedBefore = !queued && failRef.current !== null && failRef.current.signature === signature;
    if (refusedBefore && (retryRef.current !== null || failRef.current.count > MAX_RETRIES)) return;
    if (next === null) {
      if (!refusedBefore) forgetFailure();
      remove(lateMs);
      return;
    }
    // A task sentence is held, or Zoom has not answered the last call: this one waits for that
    if (!goesAtOnce(next) && (holdRef.current !== null || underWay !== null)) return;
    endHold();
    if (!refusedBefore) forgetFailure();
    if (queued) queueRef.current.shift();
    else if (arrivedRef.current !== null) arrivedRef.current.tried = true;
    seqRef.current += 1;
    const seq = seqRef.current;
    const epoch = epochRef.current;
    pendingRef.current = { signature, seq };
    // Text only, and STYLE_RETRY_MS since a style was refused: this sentence, when it is another one, goes with its style
    const refusedStyle = styleRefusedRef.current;
    const styleAgain = textOnlyRef.current && Boolean(next.style) && refusedStyle !== null
      && refusedStyle.text !== next.text && Date.now() - refusedStyle.at >= STYLE_RETRY_MS;
    // Beside a countdown, "Arlo is transcribing" is said as "Timer"
    const text = counting && next.key === 'transcribing' ? INDICATOR_GUESSES.timerText : next.text;
    const style = textOnlyRef.current && !styleAgain ? null : next.style;
    const said = { op: 'set', key: kindOf(next, text), lateMs };
    // The countdown goes with every status sent while it runs, at the time that is left then
    const withCountdown = (options) => (timed() && timerRef.current.remainingSeconds() >= INDICATOR_GUESSES.timerResendMinSeconds
      ? { ...options, timer: countdownFrom(timerRef.current.remainingSeconds()) }
      : options);
    const send = (options) => new Promise((resolve) => { resolve(sdk.setDynamicIndicator(options)); });
    let over = false; // answered, or no longer waited for
    const accepted = (asSignature, styled) => (result) => {
      // Something newer was asked since: this answer says nothing of what Zoom shows, whichever of the two it took last
      const stale = seqRef.current !== seq;
      over = true;
      ended(seq);
      if (styled) {
        styledOkRef.current = Math.max(styledOkRef.current, seq);
        // Zoom takes styles again: also what comes next is sent with one
        if (textOnlyRef.current) {
          textOnlyRef.current = false;
          styleRefusedRef.current = null;
        }
      }
      // What Zoom shows is not known then: the state of this moment is sent again
      if (stale && epochRef.current === epoch) {
        shownRef.current = UNKNOWN;
        shownTaskRef.current = false;
      }
      // Not when what Zoom shows became unknown since (a countdown ended): the state is sent again
      if (epochRef.current === epoch && !stale) {
        const afterTask = shownTaskRef.current;
        shownRef.current = asSignature;
        shownTaskRef.current = isTask(next);
        // Long enough to read, from here; not when something newer was asked for meanwhile
        if (isTask(next) && seqRef.current === seq && aliveRef.current) {
          holdRef.current = later(afterTask ? MIN_STEP_MS : MIN_TASK_MS, (late) => {
            holdRef.current = null;
            applyRef.current?.(late);
          });
        }
        // The moment's DID_MS count from here, once, whatever the state is by now
        const moment = momentRef.current;
        if (isMoment(next) && moment !== null && moment.acceptedAt === null && moment.text === next.text) {
          moment.acceptedAt = Date.now();
          checkMomentRef.current?.();
        }
      }
      // Not for an answer to an older call: the try under way is still one of the state's tries
      if (!stale && failRef.current !== null && failRef.current.signature === signature) forgetFailure();
      tell({ ...said, styled, ok: true, code: null });
      // Status texts only (fixed sentences, no meeting content), so they are safe to log
      console.log(`[indicator] set "${text}": Zoom answered`, result?.message ?? result);
      goOn();
    };
    const refused = (styled, error) => {
      if (over) return;
      tell({ ...said, styled, ok: false, code: codeOf(error) });
      console.warn(`[indicator] set "${text}" failed:`, error?.code, error?.message);
    };
    // Nothing changed at Zoom and no hold starts. The state of this moment is tried again; a task that had its turn is not
    const left = () => {
      if (over) return;
      over = true;
      ended(seq);
      if (!queued && seqRef.current === seq) noteFailure(signature);
      // A moment that was given up does not wait any longer
      checkMomentRef.current?.();
      goOn();
    };
    awaitAnswer(() => {
      refused(style !== null, null);
      // Whether Zoom took it is not known: whatever comes next is sent
      if (seqRef.current === seq) shownRef.current = UNKNOWN;
      left();
    });
    send(withCountdown(style ? { text, ...style } : { text })).then(accepted(signatureOf(next, style === null), style !== null), (error) => {
      refused(style !== null, error);
      // The one styled call of these STYLE_RETRY_MS, whatever Zoom says to the text alone
      if (styleAgain && styleRefusedRef.current !== null) styleRefusedRef.current = { ...styleRefusedRef.current, at: Date.now() };
      // Without a style there is nothing else to try; neither when something newer was asked for, or this call was given up
      if (!style || seqRef.current !== seq || over) {
        left();
        return undefined;
      }
      // The colors' format is a guess (lib/dynamicIndicator.js): the same text without them
      return send(withCountdown({ text })).then((result) => {
        // The text alone was accepted, so it was the style: text only for STYLE_RETRY_MS, and for this sentence.
        // Not when Zoom accepted a style in a newer call meanwhile
        if (styledOkRef.current < seq) {
          textOnlyRef.current = true;
          styleRefusedRef.current = { at: Date.now(), text: next.text };
          console.warn('[indicator] Zoom refused the style and accepted the text; text only for now');
        }
        accepted(signatureOf(next, true), false)(result);
      }, (again) => {
        // Both refused: that says nothing about styles
        refused(false, again);
        left();
      });
    });
  }, [remove, checkMoment]);
  applyRef.current = apply;

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  // The panel is closing: an indicator this client set would otherwise stay.
  // Declared first, so on unmount it runs before the effects below clean up
  useEffect(() => {
    if (!supported) return undefined;
    const clear = () => {
      clearTimeout(flushRef.current);
      flushRef.current = null;
      endHold();
      forgetFailure();
      clearTimeout(answerRef.current);
      answerRef.current = null;
      queueRef.current = [];
      const hadTimer = timed();
      if (hadTimer) timerRef.current.end('closed');
      // Also one Zoom was asked for and has not answered yet
      if (!shownRef.current && pendingRef.current === null && !hadTimer) return;
      seqRef.current += 1;
      epochRef.current += 1;
      pendingRef.current = null;
      shownRef.current = null;
      shownTaskRef.current = false;
      const said = { op: 'remove', key: 'none', styled: false, lateMs: 0 };
      try {
        Promise.resolve(sdkRef.current?.removeDynamicIndicator()).then(
          () => tell({ ...said, ok: true, code: null }),
          (error) => tell({ ...said, ok: false, code: codeOf(error) }),
        );
      } catch {
        // best effort
      }
    };
    // Hidden away: nothing is sent until the page is shown again, whatever answer or timer comes
    const away = () => {
      awayRef.current = true;
      clear();
    };
    const back = () => { awayRef.current = false; };
    window.addEventListener('pagehide', away);
    window.addEventListener('pageshow', back);
    return () => {
      window.removeEventListener('pagehide', away);
      window.removeEventListener('pageshow', back);
      clear();
    };
  }, [supported]);

  // The panel is seen again: Zoom gets the state of this moment when it is
  // not what it last accepted, also one that was given up
  useEffect(() => {
    if (!supported) return undefined;
    const again = () => {
      // Not a moment whose time is over
      checkMomentRef.current?.();
      forgetFailure();
      applyRef.current?.();
    };
    const visible = () => {
      if (document.visibilityState === 'visible') again();
    };
    document.addEventListener('visibilitychange', visible);
    window.addEventListener('pageshow', again);
    return () => {
      document.removeEventListener('visibilitychange', visible);
      window.removeEventListener('pageshow', again);
    };
  }, [supported]);

  // Said for DID_MS from when Zoom accepts it (apply), in the place of
  // whatever was said there before; how long it may wait for that: checkMoment
  const sayForAMoment = useCallback((value) => {
    const text = value.unsure === true ? INDICATOR_TEXT.unsure : DID_TEXT[value.tool];
    momentRef.current = { text, arrivedAt: Date.now(), acceptedAt: null };
    setMoment(value);
    checkMoment();
  }, [checkMoment]);
  // What Arlo just did: each action once, for DID_MS
  useEffect(() => {
    const id = did?.id;
    if (typeof id !== 'string' || id === seenDidRef.current) return;
    seenDidRef.current = id;
    if (!hasDidText(did.tool)) return;
    sayForAMoment({ tool: did.tool });
  }, [did, sayForAMoment]);
  // A request said aloud that Arlo could do nothing with: each one once, for DID_MS
  useEffect(() => {
    const id = unsure !== null && typeof unsure === 'object' ? unsure.id : null;
    if (typeof id !== 'string' || id.length === 0 || id === seenUnsureRef.current) return;
    seenUnsureRef.current = id;
    sayForAMoment({ unsure: true });
  }, [unsure, sayForAMoment]);
  // Nothing to show it on: it is not kept for when there is
  useEffect(() => {
    if (shown || moment === null) return;
    clearTimeout(didTimerRef.current);
    didTimerRef.current = null;
    momentRef.current = null;
    setMoment(null);
  }, [shown, moment]);
  useEffect(() => () => clearTimeout(didTimerRef.current), []);

  // The state changed: Zoom is asked once things have been still for COALESCE_MS.
  // A task sentence that was the state until now, came while something was
  // held, waiting or under way, and was not sent, is kept for its turn
  const wanted = signatureOf(state, false);
  useEffect(() => {
    if (!supported || !zoomSdk) return undefined;
    const now = stateRef.current;
    const before = arrivedRef.current;
    if (before === null || before.wanted !== wanted) {
      // Another state: what Zoom refused before is forgotten, so a sentence that was given up gets its tries again
      forgetFailure();
      const busy = holdRef.current !== null || flushRef.current !== null || pendingRef.current !== null || queueRef.current.length > 0;
      if (now === null || goesAtOnce(now)) {
        queueRef.current = [];
      } else if (before !== null && isTask(before.state) && before.waits && !before.tried) {
        const queue = queueRef.current;
        if (queue.length === 0 || queue[queue.length - 1].text !== before.state.text) queue.push(before.state);
        if (queue.length > MAX_QUEUED_TASKS) queue.shift();
      }
      arrivedRef.current = { wanted, state: now, waits: isTask(now) && busy, tried: false };
    }
    clearTimeout(flushRef.current);
    flushRef.current = later(COALESCE_MS, (late) => {
      flushRef.current = null;
      apply(late);
    });
    return undefined;
  }, [zoomSdk, supported, wanted, apply]);
  useEffect(() => () => {
    clearTimeout(flushRef.current);
    clearTimeout(holdRef.current);
    clearTimeout(retryRef.current);
  }, []);
  // The state changed: a moment Zoom has not accepted is kept only while it is the state (checkMoment)
  useEffect(() => {
    checkMoment();
  }, [wanted, checkMoment]);

  // Whether this panel holds the indicator, told when that changes (see "Reports")
  const phase = inputs?.phase;
  const guest = inputs?.guest === true;
  const startedBy = HOLDERS.has(holder) ? holder : (inputs?.startedHere === true ? 'here' : 'no');
  useEffect(() => {
    tell({
      op: 'holder',
      key: 'none',
      styled: false,
      ok: true,
      code: null,
      lateMs: 0,
      holds: shown,
      supported: supported === true,
      phase: REPORT_PHASES.has(phase) ? phase : 'other',
      startedHere: startedBy,
      guest,
    });
  }, [shown, supported, phase, startedBy, guest]);

  // A timer of this panel is over: Zoom shows the countdown's end, or nothing
  useEffect(() => {
    if (!timer) return undefined;
    return timer.onEnd((reason) => {
      // The panel is closing: the indicator is removed there
      if (reason === 'closed' || !supportedRef.current || !sdkRef.current) return;
      if (stateRef.current === null) {
        // No status of this panel's to put back. A stop took the indicator down already
        if (reason === 'stopped') shownRef.current = null;
        else remove();
        return;
      }
      shownRef.current = UNKNOWN;
      epochRef.current += 1;
      apply();
    });
  }, [timer, apply, remove]);

  // The stream this panel started stopped (the indicator goes): its timer goes with it
  const wasShownRef = useRef(false);
  useEffect(() => {
    if (wasShownRef.current && !shown && timed()) timerRef.current.end('stream');
    wasShownRef.current = shown;
  }, [shown]);

  // Another meeting, or none: a timer is the meeting's it was started in
  useEffect(() => () => {
    if (timed()) timerRef.current.end('meeting');
  }, [meetingKey]);
}

export default useDynamicIndicator;
