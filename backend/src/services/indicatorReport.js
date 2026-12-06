/**
 * What an owner's panel reports about Zoom's Dynamic Indicator
 * (`arlo.indicator.report` on the meeting's socket; the panel's side is
 * frontend/src/lib/indicatorReport.js): how each call to Zoom ended, and
 * whether that panel holds the indicator at all. Diagnostics for a meeting
 * in which the room did not see a sentence: one log line per event. Nothing
 * is stored and nothing is sent on to anyone.
 *
 * A panel's message is untrusted, and a log line is read by people, so an
 * event is taken only when it is exactly the known fields and every one of
 * them is one of a few fixed words, a boolean or a small whole number. One
 * event that is not, and the whole message is ignored: nothing is cleaned
 * into shape. A line is then written from those words alone, so it can hold
 * no text of the meeting, no sentence of the indicator, no name and no id of
 * a person or a meeting.
 *
 *   payload   exactly { events }, 1 to MAX_EVENTS of them
 *   an event  op       'set' | 'remove' | 'holder'
 *             key      which kind of sentence ('step': what Arlo is doing;
 *                      'none': a removal or a holder event)
 *             styled   the call carried colors
 *             ok       Zoom accepted it
 *             code     null with ok, else the SDK error's code as 1 to 6
 *                      digits, or 'other'
 *             lateMs   how long after its time the timer that made the call
 *                      fired, 0 to 600000 (a hidden webview's timers are
 *                      slowed down)
 *             ctx      Zoom's running context, or 'other'
 *             visible  whether the panel's page was visible
 *             panel    four hex characters the panel made at random when it
 *                      loaded: tells two panels of one owner apart
 *             and with op 'holder' also: holds, supported, guest (booleans),
 *             phase (the stream phase the panel is in, or 'other') and
 *             startedHere ('here' | 'server' | 'no')
 *
 * The lines:
 *   Arlo indicator: set step styled ok late=3ms ctx=inCollaborate visible panel=3f2a
 *   Arlo indicator: set did text-only failed code=10202 late=0ms ctx=inMeeting hidden panel=9c1d
 *   Arlo indicator: remove ok late=0ms ctx=inMeeting visible panel=9c1d
 *   Arlo indicator: holder no (supported=yes phase=active startedHere=no guest=no) ctx=inCollaborate visible panel=3f2a
 *
 * takeIndicatorReport() is what the socket calls: only for a signed-in user
 * who is an owner of the socket's own verified meeting, and at most
 * CAP_EVENTS events per socket in CAP_WINDOW_MS; the rest are ignored
 * without a word.
 */

const MAX_EVENTS = 20;
const CAP_EVENTS = 200;
const CAP_WINDOW_MS = 10 * 60 * 1000;
const MAX_LATE_MS = 600000;

const OPS = ['set', 'remove', 'holder'];
const KEYS = ['paused', 'waiting', 'thinking', 'step', 'unsure', 'did', 'transcribing', 'timer', 'none'];
const CONTEXTS = ['inMeeting', 'inCollaborate', 'inMainClient', 'inWebinar', 'inImmersive', 'other'];
const PHASES = ['idle', 'requested', 'starting', 'stalled', 'active', 'paused', 'interrupted', 'stopped', 'denied', 'failed', 'expired', 'other'];
const STARTED = ['here', 'server', 'no'];
const CODE = /^[0-9]{1,6}$/;
const PANEL = /^[0-9a-f]{4}$/;

const CALL_FIELDS = ['op', 'key', 'styled', 'ok', 'code', 'lateMs', 'ctx', 'visible', 'panel'];
const HOLDER_FIELDS = [...CALL_FIELDS, 'holds', 'supported', 'phase', 'startedHere', 'guest'];

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const oneOf = (list, value) => typeof value === 'string' && list.includes(value);
const isBoolean = (value) => value === true || value === false;

/** One event rebuilt from its known fields, or null when it is not exactly those with allowed values. */
function readEvent(event) {
  if (!isPlainObject(event) || !own(event, 'op') || !oneOf(OPS, event.op)) return null;
  const fields = event.op === 'holder' ? HOLDER_FIELDS : CALL_FIELDS;
  if (Object.keys(event).length !== fields.length || !fields.every((field) => own(event, field))) return null;
  const {
    op, key, styled, ok, code, lateMs, ctx, visible, panel,
  } = event;
  if (!oneOf(KEYS, key) || !isBoolean(styled) || !isBoolean(ok) || !isBoolean(visible)) return null;
  if (ok ? code !== null : !(code === 'other' || (typeof code === 'string' && CODE.test(code)))) return null;
  if (!Number.isInteger(lateMs) || lateMs < 0 || lateMs > MAX_LATE_MS) return null;
  if (!oneOf(CONTEXTS, ctx) || typeof panel !== 'string' || !PANEL.test(panel)) return null;
  const read = {
    op, key, styled, ok, code, lateMs, ctx, visible, panel,
  };
  if (op !== 'holder') return read;
  const {
    holds, supported, phase, startedHere, guest,
  } = event;
  if (!isBoolean(holds) || !isBoolean(supported) || !isBoolean(guest)) return null;
  if (!oneOf(PHASES, phase) || !oneOf(STARTED, startedHere)) return null;
  return {
    ...read, holds, supported, phase, startedHere, guest,
  };
}

/** The events of a panel's report, each rebuilt, or null when the payload or any one event is not as described above. */
function readIndicatorReport(payload) {
  if (!isPlainObject(payload)) return null;
  const keys = Object.keys(payload);
  if (keys.length !== 1 || keys[0] !== 'events') return null;
  const { events } = payload;
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_EVENTS) return null;
  const read = [];
  for (const event of events) {
    const one = readEvent(event);
    if (one === null) return null;
    read.push(one);
  }
  return read;
}

const yesNo = (value) => (value ? 'yes' : 'no');

/** The log line of one event that readIndicatorReport() gave: fixed words, digits and the panel's four hex characters. */
function indicatorLogLine(event) {
  const where = `ctx=${event.ctx} ${event.visible ? 'visible' : 'hidden'} panel=${event.panel}`;
  if (event.op === 'holder') {
    return `Arlo indicator: holder ${yesNo(event.holds)} (supported=${yesNo(event.supported)} phase=${event.phase} startedHere=${event.startedHere} guest=${yesNo(event.guest)}) ${where}`;
  }
  const outcome = `${event.ok ? 'ok' : `failed code=${event.code}`} late=${event.lateMs}ms`;
  if (event.op === 'remove') return `Arlo indicator: remove ${outcome} ${where}`;
  return `Arlo indicator: set ${event.key} ${event.styled ? 'styled' : 'text-only'} ${outcome} ${where}`;
}

/**
 * A report that arrived on a socket: one line per event, when it may be
 * read. Answers how many lines were written.
 *
 *   payload    what the panel sent
 *   userId     the socket's signed-in user right now, or null (a guest)
 *   meetingId  the meeting the socket's access was verified for
 *   isOwner    (meetingId, userId) -> whether that user is an owner of it now
 *   counter    an object kept on the socket: { since, count } is written to it
 *   now, log   the clock and where the lines go (tests)
 */
function takeIndicatorReport({
  payload, userId, meetingId, isOwner, counter, now = Date.now(), log = console.log,
}) {
  if (typeof userId !== 'string' || userId.length === 0 || typeof meetingId !== 'string' || meetingId.length === 0) return 0;
  let owner = false;
  try {
    owner = isOwner(meetingId, userId) === true;
  } catch {
    owner = false;
  }
  if (!owner) return 0;
  const events = readIndicatorReport(payload);
  if (events === null || !isPlainObject(counter)) return 0;
  if (typeof counter.since !== 'number' || now - counter.since >= CAP_WINDOW_MS) {
    counter.since = now;
    counter.count = 0;
  }
  const taken = events.slice(0, Math.max(0, CAP_EVENTS - counter.count));
  counter.count += taken.length;
  for (const event of taken) log(indicatorLogLine(event));
  return taken.length;
}

module.exports = {
  readIndicatorReport,
  indicatorLogLine,
  takeIndicatorReport,
  MAX_EVENTS,
  CAP_EVENTS,
  CAP_WINDOW_MS,
};
