import { vi } from 'vitest';
import {
  createIndicatorReporter, readIndicatorEvent, newPanelTag, PANEL_TAG,
  REPORT_MAX_EVENTS, REPORT_PACE_MS, REPORT_MAX_WAITING, REPORT_TYPE,
} from './indicatorReport';

const SET = { op: 'set', key: 'step', styled: true, ok: true, code: null, lateMs: 3 };
const HOLDER = {
  op: 'holder', key: 'none', styled: false, ok: true, code: null, lateMs: 0,
  holds: false, supported: true, phase: 'active', startedHere: 'no', guest: false,
};
const WHERE = { ctx: 'inCollaborate', visible: true, panel: '3f2a' };

describe('readIndicatorEvent', () => {
  test('a call to Zoom and a holder change, each with where the panel is', () => {
    expect(readIndicatorEvent(SET, WHERE)).toEqual({ ...SET, ...WHERE });
    expect(readIndicatorEvent({ ...SET, ok: false, code: '10202', styled: false }, { ...WHERE, visible: false }))
      .toEqual({ ...SET, ok: false, code: '10202', styled: false, ...WHERE, visible: false });
    expect(readIndicatorEvent({ op: 'remove', key: 'none', styled: false, ok: true, code: null, lateMs: 0 }, WHERE))
      .toEqual({ op: 'remove', key: 'none', styled: false, ok: true, code: null, lateMs: 0, ...WHERE });
    expect(readIndicatorEvent(HOLDER, WHERE)).toEqual({ ...HOLDER, ...WHERE });
    // the holder's fields are a holder event's only
    expect(readIndicatorEvent({ ...SET, holds: true, phase: 'active' }, WHERE)).toEqual({ ...SET, ...WHERE });
  });

  test('a running context that is not one of Zoom\'s is "other"', () => {
    for (const ctx of ['inMeeting', 'inCollaborate', 'inMainClient', 'inWebinar', 'inImmersive']) {
      expect(readIndicatorEvent(SET, { ...WHERE, ctx }).ctx).toBe(ctx);
    }
    for (const ctx of ['inChat', 'Danny Reyes', '', null, undefined, 7, {}, '__proto__', 'constructor']) {
      expect(readIndicatorEvent(SET, { ...WHERE, ctx }).ctx).toBe('other');
    }
  });

  test('anything outside the fixed words is no event', () => {
    const bad = [
      null, undefined, 'set', [], { ...SET, op: 'Danny Reyes' }, { ...SET, key: 'Arlo is paused' }, { ...SET, key: '__proto__' },
      { ...SET, styled: 'yes' }, { ...SET, ok: 1 }, { ...SET, ok: false, code: 'refused by Danny' }, { ...SET, ok: false, code: null },
      { ...SET, code: '10202' }, { ...SET, ok: false, code: '1234567' }, { ...SET, lateMs: -1 }, { ...SET, lateMs: 1.5 },
      { ...SET, lateMs: 600001 }, { ...SET, lateMs: '3' }, { ...HOLDER, phase: 'Danny Reyes' }, { ...HOLDER, startedHere: true },
      { ...HOLDER, holds: 'no' }, { ...HOLDER, guest: null }, { ...HOLDER, supported: undefined },
    ];
    for (const event of bad) expect(readIndicatorEvent(event, WHERE)).toBeNull();
    for (const panel of ['3F2A', '3f2', '3f2a1', 'user', '', null, 1234]) expect(readIndicatorEvent(SET, { ...WHERE, panel })).toBeNull();
    for (const visible of ['visible', 1, null]) expect(readIndicatorEvent(SET, { ...WHERE, visible })).toBeNull();
  });

  test('the panel\'s tag is four hex characters from the platform\'s random numbers, made once', () => {
    const spy = vi.spyOn(crypto, 'getRandomValues');
    const tag = newPanelTag();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(tag).toMatch(/^[0-9a-f]{4}$/);
    expect(PANEL_TAG).toMatch(/^[0-9a-f]{4}$/);
    spy.mockImplementation((bytes) => { bytes.set([0x03, 0xf2]); return bytes; });
    expect(newPanelTag()).toBe('03f2');
    spy.mockRestore();
  });
});

describe('createIndicatorReporter', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  const reporter = (given = {}) => {
    const sent = [];
    let answer = 'sent';
    const made = createIndicatorReporter({
      send: (message) => {
        if (answer === 'sent') sent.push(message);
        return answer;
      },
      context: () => 'inMeeting',
      visible: () => true,
      panel: '9c1d',
      ...given,
    });
    return { sent, answers: (value) => { answer = value; }, ...made };
  };
  const full = (event) => ({ ...event, ctx: 'inMeeting', visible: true, panel: '9c1d' });

  test('the first event goes at once, as the one message of the socket', () => {
    const { sent, report } = reporter();
    report(SET);
    expect(sent).toEqual([{ type: REPORT_TYPE, payload: { events: [full(SET)] } }]);
    expect(REPORT_TYPE).toBe('arlo.indicator.report');
  });

  test('one message per five seconds: later events wait and go together, twenty at most', () => {
    const { sent, report } = reporter();
    report(SET);
    for (let late = 1; late <= 45; late += 1) report({ ...SET, lateMs: late });
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(REPORT_PACE_MS - 1);
    expect(sent).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(sent).toHaveLength(2);
    expect(sent[1].payload.events).toHaveLength(REPORT_MAX_EVENTS);
    expect(sent[1].payload.events[0].lateMs).toBe(1);
    vi.advanceTimersByTime(REPORT_PACE_MS);
    expect(sent[2].payload.events.map((event) => event.lateMs)).toEqual(Array.from({ length: 20 }, (_, i) => 21 + i));
    vi.advanceTimersByTime(REPORT_PACE_MS);
    expect(sent[3].payload.events.map((event) => event.lateMs)).toEqual([41, 42, 43, 44, 45]);
    vi.advanceTimersByTime(REPORT_PACE_MS * 10);
    expect(sent).toHaveLength(4);
    expect(vi.getTimerCount()).toBe(0);
    // quiet for a while: the next one goes at once again
    report(SET);
    expect(sent).toHaveLength(5);
  });

  test('over a hundred waiting, the oldest are dropped', () => {
    const { sent, report } = reporter();
    report(SET);
    for (let late = 1; late <= REPORT_MAX_WAITING + 30; late += 1) report({ ...SET, lateMs: late });
    vi.advanceTimersByTime(REPORT_PACE_MS);
    expect(sent[1].payload.events[0].lateMs).toBe(31);
    vi.advanceTimersByTime(REPORT_PACE_MS * 10);
    expect(sent.slice(1).flatMap((message) => message.payload.events)).toHaveLength(REPORT_MAX_WAITING);
  });

  test('a socket that is not open: nothing is sent, the events wait and go when it is asked again', () => {
    const { sent, report, flush, answers } = reporter();
    answers('wait');
    report(SET);
    report(HOLDER);
    vi.advanceTimersByTime(REPORT_PACE_MS * 3);
    expect(sent).toEqual([]);
    expect(vi.getTimerCount()).toBe(0);
    answers('sent');
    flush();
    expect(sent).toEqual([{ type: REPORT_TYPE, payload: { events: [full(SET), full(HOLDER)] } }]);
  });

  test('a panel that may not report (a participant\'s, a signed-out one): nothing is sent and nothing is kept', () => {
    const { sent, report, flush, answers } = reporter();
    answers('drop');
    report(SET);
    report(HOLDER);
    answers('sent');
    flush();
    vi.advanceTimersByTime(REPORT_PACE_MS * 3);
    expect(sent).toEqual([]);
    // and anything send() answers that is not "sent" or "wait" is taken as that
    answers(undefined);
    report(SET);
    answers('sent');
    flush();
    expect(sent).toEqual([]);
  });

  test('what is not an event is not reported; clear() forgets what waits; a send that throws is not the caller\'s problem', () => {
    const { sent, report, clear, flush, answers } = reporter();
    report({ ...SET, key: 'Danny Reyes' });
    report(null);
    expect(sent).toEqual([]);
    answers('wait');
    report(SET);
    clear();
    answers('sent');
    flush();
    expect(sent).toEqual([]);
    // a panel that is gone reports nothing, and leaves no timer behind
    const gone = reporter();
    gone.report(SET);
    gone.report(SET);
    gone.stop();
    gone.report(SET);
    gone.flush();
    expect(gone.sent).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
    gone.start();
    gone.report(HOLDER);
    vi.advanceTimersByTime(REPORT_PACE_MS);
    expect(gone.sent).toHaveLength(2);
    const throwing = createIndicatorReporter({ send: () => { throw new Error('closed'); }, context: () => 'inMeeting', visible: () => true, panel: '9c1d' });
    expect(() => throwing.report(SET)).not.toThrow();
  });

  test('where the panel is, is read when the event is reported', () => {
    let ctx = 'inMeeting';
    let seen = true;
    const { sent, report } = reporter({ context: () => ctx, visible: () => seen });
    report(SET);
    ctx = 'inCollaborate';
    seen = false;
    report(SET);
    ctx = 'somewhere new';
    report(SET);
    vi.advanceTimersByTime(REPORT_PACE_MS);
    expect(sent.flatMap((message) => message.payload.events).map((event) => [event.ctx, event.visible]))
      .toEqual([['inMeeting', true], ['inCollaborate', false], ['other', false]]);
  });
});
