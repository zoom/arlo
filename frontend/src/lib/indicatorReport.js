/**
 * What an owner's panel tells the server about Zoom's Dynamic Indicator: how
 * each call to Zoom ended, and whether this panel holds the indicator at all
 * (hooks/useDynamicIndicator.js, "Reports"). Diagnostics: the server writes
 * one log line per event and keeps nothing (backend
 * services/indicatorReport.js). It is how a meeting in which the room did
 * not see a sentence is explained afterwards.
 *
 * Every field is one of a few fixed words, a boolean or a small number.
 * Never the indicator's text, an error's message, a name, a user id or
 * anything else of the meeting; an event with any other value is not sent.
 *
 *   op       'set' | 'remove' | 'holder'
 *   key      which kind of sentence ('step': a task sentence; 'none': a
 *            removal or a holder event)
 *   styled   the call carried colors
 *   ok       Zoom accepted it
 *   code     null when ok, else the SDK error's code as up to six digits,
 *            else 'other'
 *   lateMs   how long after its time the timer that sent it fired
 *            (0 to 600000): a hidden webview's timers are slowed down
 *   ctx      Zoom's running context, 'inCollaborate' while the app runs in
 *            Collaborate mode, 'other' for one not listed here
 *   visible  whether the page was visible
 *   panel    four random hex characters made once per page load: tells two
 *            panels of one owner apart, and says nothing of who they are
 *   and for 'holder': holds, supported, phase, startedHere ('here' |
 *   'server' | 'no'), guest
 *
 * Sent on the meeting's socket as
 *   { type: 'arlo.indicator.report', payload: { events: [...] } }
 * with at most REPORT_MAX_EVENTS events, at most one message per
 * REPORT_PACE_MS. Later events wait; over REPORT_MAX_WAITING the oldest are
 * dropped.
 */

export const REPORT_TYPE = 'arlo.indicator.report';
export const REPORT_MAX_EVENTS = 20;
export const REPORT_PACE_MS = 5000;
export const REPORT_MAX_WAITING = 100;

const OPS = new Set(['set', 'remove', 'holder']);
const KEYS = new Set(['paused', 'waiting', 'thinking', 'step', 'unsure', 'did', 'transcribing', 'timer', 'none']);
const CONTEXTS = new Set(['inMeeting', 'inCollaborate', 'inMainClient', 'inWebinar', 'inImmersive']);
const PHASES = new Set([
  'idle', 'requested', 'starting', 'stalled', 'active', 'paused', 'interrupted', 'stopped', 'denied', 'failed', 'expired', 'other',
]);
const STARTED = new Set(['here', 'server', 'no']);
const MAX_LATE_MS = 600000;
const PANEL = /^[0-9a-f]{4}$/;
const CODE = /^[0-9]{1,6}$/;

const oneOf = (set, value) => typeof value === 'string' && set.has(value);

/** Four hex characters from the platform's random numbers. */
export function newPanelTag() {
  const bytes = crypto.getRandomValues(new Uint8Array(2));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** This page load's tag. Not an id of a person: a reload has another one. */
export const PANEL_TAG = newPanelTag();

/**
 * The event as it is sent, built from the known fields, or null when any of
 * them is not one of the fixed values. `where`: { ctx, visible, panel }; a
 * running context that is not listed is said as 'other'.
 */
export function readIndicatorEvent(event, where) {
  if (event === null || typeof event !== 'object' || Array.isArray(event)) return null;
  const {
    op, key, styled, ok, code, lateMs,
  } = event;
  if (!oneOf(OPS, op) || !oneOf(KEYS, key) || typeof styled !== 'boolean' || typeof ok !== 'boolean') return null;
  if (ok ? code !== null : !(code === 'other' || (typeof code === 'string' && CODE.test(code)))) return null;
  if (!Number.isInteger(lateMs) || lateMs < 0 || lateMs > MAX_LATE_MS) return null;
  if (typeof where?.visible !== 'boolean' || typeof where.panel !== 'string' || !PANEL.test(where.panel)) return null;
  const read = {
    op, key, styled, ok, code, lateMs,
    ctx: oneOf(CONTEXTS, where.ctx) ? where.ctx : 'other',
    visible: where.visible,
    panel: where.panel,
  };
  if (op !== 'holder') return read;
  const {
    holds, supported, phase, startedHere, guest,
  } = event;
  if (typeof holds !== 'boolean' || typeof supported !== 'boolean' || typeof guest !== 'boolean') return null;
  if (!oneOf(PHASES, phase) || !oneOf(STARTED, startedHere)) return null;
  return {
    ...read, holds, supported, phase, startedHere, guest,
  };
}

/**
 * Collects the events and sends them in paced messages.
 *
 *   send(message)  asked to send one message now. It answers 'sent'; 'wait'
 *                  when it cannot yet (the socket is not open, or who this
 *                  panel is to Arlo is not known yet): the events are kept,
 *                  and flush() tries again; anything else when this panel
 *                  may not report (a participant's, a signed-out one): what
 *                  waits is dropped
 *   context()      Zoom's running context now
 *   visible()      whether the page is visible now
 *
 * report(event) takes an event of the hook; flush() tries to send what
 * waits (call it when the socket opened or the role became known); clear()
 * forgets what waits (another meeting); stop() also ends the timer, and
 * nothing is taken until start() (the panel is gone).
 */
export function createIndicatorReporter({
  send,
  context,
  visible = () => document.visibilityState === 'visible',
  panel = PANEL_TAG,
  now = Date.now,
}) {
  let waiting = [];
  let lastSentAt = null;
  let timer = null;
  let stopped = false;

  const pump = () => {
    if (stopped || timer !== null || waiting.length === 0) return;
    const wait = lastSentAt === null ? 0 : lastSentAt + REPORT_PACE_MS - now();
    if (wait > 0) {
      timer = setTimeout(() => {
        timer = null;
        pump();
      }, wait);
      return;
    }
    const events = waiting.slice(0, REPORT_MAX_EVENTS);
    let answer;
    try {
      answer = send({ type: REPORT_TYPE, payload: { events } });
    } catch {
      answer = 'wait';
    }
    if (answer === 'wait') return;
    if (answer !== 'sent') {
      waiting = [];
      return;
    }
    waiting = waiting.slice(events.length);
    lastSentAt = now();
    pump();
  };

  return {
    report(event) {
      let read = null;
      try {
        read = readIndicatorEvent(event, { ctx: context(), visible: visible(), panel });
      } catch {
        // diagnostics only
      }
      if (read === null || stopped) return;
      waiting.push(read);
      if (waiting.length > REPORT_MAX_WAITING) waiting = waiting.slice(waiting.length - REPORT_MAX_WAITING);
      pump();
    },
    flush: pump,
    clear() {
      waiting = [];
    },
    start() {
      stopped = false;
    },
    stop() {
      stopped = true;
      waiting = [];
      clearTimeout(timer);
      timer = null;
    },
  };
}
