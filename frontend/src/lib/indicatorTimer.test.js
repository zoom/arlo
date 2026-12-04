import { vi } from 'vitest';
import {
  createIndicatorTimer, isTimerMinutes, isTimerExtensionMinutes, indicatorTimer, endTimerStoppedElsewhere,
} from './indicatorTimer';
import { INDICATOR_GUESSES } from './dynamicIndicator';

const GRACE = INDICATOR_GUESSES.timerEndGraceMs;

describe('the timer a panel started on Zoom\'s indicator', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('whole minutes from 1 to 120, and nothing else', () => {
    for (const minutes of [1, 5, 120]) expect(isTimerMinutes(minutes)).toBe(true);
    for (const minutes of [0, -1, 121, 5.5, '5', NaN, Infinity, null, undefined, true, [5], {}]) expect(isTimerMinutes(minutes)).toBe(false);
  });

  test('runs from its start to its end time, then says it expired, once', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    timer.onEnd(ended);
    expect(timer.running()).toBe(false);
    expect(timer.start(5)).toBe(true);
    expect(timer.running()).toBe(true);
    vi.advanceTimersByTime(5 * 60 * 1000 + GRACE - 1);
    expect(timer.running()).toBe(true);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(timer.running()).toBe(false);
    expect(ended.mock.calls).toEqual([['expired']]);
    vi.advanceTimersByTime(60 * 60 * 1000);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  test('a length that is not one starts nothing', () => {
    const timer = createIndicatorTimer();
    for (const minutes of [0, 121, 5.5, '5', null]) expect(timer.start(minutes)).toBe(false);
    expect(timer.running()).toBe(false);
    vi.advanceTimersByTime(3 * 60 * 60 * 1000);
    expect(timer.running()).toBe(false);
  });

  test('ended before its time: the reason is passed on, and the end time does not fire later', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    timer.onEnd(ended);
    timer.start(5);
    timer.end('stopped');
    expect(timer.running()).toBe(false);
    expect(ended.mock.calls).toEqual([['stopped']]);
    vi.advanceTimersByTime(10 * 60 * 1000);
    expect(ended).toHaveBeenCalledTimes(1);
  });

  test('an end is told also when no timer of this panel runs: the indicator was taken down all the same', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    timer.onEnd(ended);
    timer.end('stopped');
    expect(ended.mock.calls).toEqual([['stopped']]);
  });

  test('a new timer replaces the one that runs, without an end in between', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    timer.onEnd(ended);
    timer.start(1);
    vi.advanceTimersByTime(30 * 1000);
    timer.start(2);
    vi.advanceTimersByTime(60 * 1000 + GRACE);
    expect(timer.running()).toBe(true);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60 * 1000);
    expect(ended.mock.calls).toEqual([['expired']]);
  });

  test('a listener that left is not told, and one that throws does not stop the others', () => {
    const timer = createIndicatorTimer();
    const gone = vi.fn();
    const stays = vi.fn();
    timer.onEnd(gone)();
    timer.onEnd(() => { throw new Error('x'); });
    timer.onEnd(stays);
    timer.start(1);
    timer.end('stream');
    expect(gone).not.toHaveBeenCalled();
    expect(stays.mock.calls).toEqual([['stream']]);
  });

  test('a "stop the timer" that was done on another owner\'s panel ends this panel\'s record as stopped', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    timer.onEnd(ended);
    timer.start(5);
    expect(endTimerStoppedElsewhere(timer, { id: 'a-1', tool: 'stop_timer', status: 'done' })).toBe(true);
    expect(timer.running()).toBe(false);
    expect(ended.mock.calls).toEqual([['stopped']]);
    // told also when no timer runs here: the indicator went all the same
    vi.advanceTimersByTime(60 * 1000);
    expect(endTimerStoppedElsewhere(timer, { id: 'a-2', tool: 'stop_timer', status: 'done' })).toBe(true);
    expect(ended).toHaveBeenCalledTimes(2);
  });

  test('anything else that ended is not a stop: the record runs on', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    timer.onEnd(ended);
    timer.start(5);
    for (const action of [
      { tool: 'stop_timer', status: 'failed' }, { tool: 'stop_timer', status: 'declined' }, { tool: 'stop_timer', status: 'pending' },
      { tool: 'stop_timer' }, { tool: 'set_timer', status: 'done' }, { tool: 'post_to_chat', status: 'done' }, { status: 'done' },
      null, undefined, 'stop_timer', {},
    ]) expect(endTimerStoppedElsewhere(timer, action)).toBe(false);
    expect(timer.running()).toBe(true);
    expect(ended).not.toHaveBeenCalled();
    expect(endTimerStoppedElsewhere(null, { tool: 'stop_timer', status: 'done' })).toBe(false);
  });

  test('the report of the stop this panel just did itself is not a second stop; the next one is', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    timer.onEnd(ended);
    timer.start(5);
    timer.end('stopped'); // this panel removed the indicator itself
    expect(endTimerStoppedElsewhere(timer, { tool: 'stop_timer', status: 'done' })).toBe(false);
    expect(ended).toHaveBeenCalledTimes(1);
    // another stop, by someone else, right after: told
    expect(endTimerStoppedElsewhere(timer, { tool: 'stop_timer', status: 'done' })).toBe(true);
    expect(ended).toHaveBeenCalledTimes(2);
    // a stop of this panel's long ago does not swallow one that comes now
    timer.end('stopped');
    vi.advanceTimersByTime(31 * 1000);
    expect(endTimerStoppedElsewhere(timer, { tool: 'stop_timer', status: 'done' })).toBe(true);
    // a timer started since: the stop is about that one
    timer.end('stopped');
    timer.start(1);
    expect(endTimerStoppedElsewhere(timer, { tool: 'stop_timer', status: 'done' })).toBe(true);
    expect(timer.running()).toBe(false);
  });

  test('says how many whole seconds of the countdown are left, and none when no timer runs', () => {
    const timer = createIndicatorTimer();
    expect(timer.remainingSeconds()).toBe(0);
    timer.start(2);
    expect(timer.remainingSeconds()).toBe(120);
    vi.advanceTimersByTime(30 * 1000 + 400);
    expect(timer.remainingSeconds()).toBe(90);
    vi.advanceTimersByTime(90 * 1000);
    // The countdown is over; the record waits a moment longer
    expect(timer.running()).toBe(true);
    expect(timer.remainingSeconds()).toBe(0);
    timer.start(1);
    timer.end('stopped');
    expect(timer.remainingSeconds()).toBe(0);
  });

  test('an extension is whole minutes from 1 to 60, and nothing else', () => {
    for (const minutes of [1, 5, 60]) expect(isTimerExtensionMinutes(minutes)).toBe(true);
    for (const minutes of [0, -1, 61, 120, 5.5, '5', NaN, Infinity, null, undefined, true, [5], {}]) expect(isTimerExtensionMinutes(minutes)).toBe(false);
  });

  test('extended: the end and the time that is left move by the same minutes, and it expires once, at the new end', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    const started = vi.fn();
    timer.onEnd(ended);
    timer.onStart(started);
    timer.start(2);
    vi.advanceTimersByTime(30 * 1000);
    expect(timer.remainingSeconds()).toBe(90);
    expect(timer.extend(5)).toBeTruthy();
    expect(timer.remainingSeconds()).toBe(390);
    // Still the same timer: nobody is told that one started or ended
    expect(started).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(90 * 1000 + GRACE);
    expect(timer.running()).toBe(true);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5 * 60 * 1000 - 1);
    expect(timer.running()).toBe(true);
    vi.advanceTimersByTime(1);
    expect(timer.running()).toBe(false);
    expect(ended.mock.calls).toEqual([['expired']]);
  });

  test('nothing to extend when no timer runs, and no length that is not one', () => {
    const timer = createIndicatorTimer();
    expect(timer.extend(5)).toBe(false);
    expect(timer.running()).toBe(false);
    expect(timer.remainingSeconds()).toBe(0);
    timer.start(2);
    for (const minutes of [0, -5, 61, 2.5, '5', NaN, null, undefined]) expect(timer.extend(minutes)).toBe(false);
    expect(timer.remainingSeconds()).toBe(120);
    const extended = timer.extend(5);
    timer.end('stopped');
    expect(timer.extend(5)).toBe(false);
    expect(timer.takeBack(extended)).toBe(false);
    // only what extend() gave is taken back: not a number of minutes, not something made up
    timer.start(2);
    for (const made of [5, null, undefined, {}, { minutes: 5 }, { minutes: 5, timer: 1 }]) expect(timer.takeBack(made)).toBe(false);
    expect(timer.remainingSeconds()).toBe(120);
  });

  test('an extension taken back: the timer is as it was, and one whose time is then up ends as expired', () => {
    const timer = createIndicatorTimer();
    const ended = vi.fn();
    timer.onEnd(ended);
    timer.start(2);
    const ten = timer.extend(10);
    expect(timer.takeBack(ten)).toBe(true);
    // once: the same extension is not taken back a second time
    expect(timer.takeBack(ten)).toBe(false);
    expect(timer.remainingSeconds()).toBe(120);
    vi.advanceTimersByTime(2 * 60 * 1000 + GRACE);
    expect(ended.mock.calls).toEqual([['expired']]);

    timer.start(1);
    const one = timer.extend(1);
    vi.advanceTimersByTime(90 * 1000);
    expect(timer.takeBack(one)).toBe(true);
    expect(timer.remainingSeconds()).toBe(0);
    vi.advanceTimersByTime(GRACE);
    expect(timer.running()).toBe(false);
    expect(ended.mock.calls).toEqual([['expired'], ['expired']]);
  });

  test('an extension is taken back only from the timer it was added to: not from one started since, or after a stop', () => {
    const timer = createIndicatorTimer();
    timer.start(5);
    const old = timer.extend(3);
    // another timer replaces it before Zoom's refusal of the extension arrives
    timer.start(10);
    expect(timer.takeBack(old)).toBe(false);
    expect(timer.remainingSeconds()).toBe(600);
    // its own extension is still its own
    const own = timer.extend(2);
    expect(timer.remainingSeconds()).toBe(720);
    // stopped and started again with the same length: another timer all the same
    timer.end('stopped');
    timer.start(10);
    expect(timer.takeBack(own)).toBe(false);
    expect(timer.remainingSeconds()).toBe(600);
    // and one whose time ran out
    const late = timer.extend(1);
    vi.advanceTimersByTime(11 * 60 * 1000 + GRACE);
    expect(timer.running()).toBe(false);
    timer.start(4);
    expect(timer.takeBack(late)).toBe(false);
    expect(timer.remainingSeconds()).toBe(240);
  });

  test('the panel has one', () => {
    expect(typeof indicatorTimer.start).toBe('function');
    expect(indicatorTimer.running()).toBe(false);
  });
});

describe('being told that a timer started', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('every start is told, when the timer already runs; a length that is not one starts nothing and tells nobody', () => {
    const timer = createIndicatorTimer();
    const started = vi.fn(() => expect(timer.running()).toBe(true));
    const stop = timer.onStart(started);
    expect(timer.start(0)).toBe(false);
    expect(started).not.toHaveBeenCalled();
    timer.start(5);
    expect(started).toHaveBeenCalledTimes(1);
    // one that replaces a running one is a start too
    timer.start(1);
    expect(started).toHaveBeenCalledTimes(2);
    stop();
    timer.start(2);
    expect(started).toHaveBeenCalledTimes(2);
    timer.end('closed');
  });

  test('one listener\'s trouble is not the others\', and the timer runs all the same', () => {
    const timer = createIndicatorTimer();
    const second = vi.fn();
    timer.onStart(() => { throw new Error('boom'); });
    timer.onStart(second);
    expect(timer.start(5)).toBe(true);
    expect(second).toHaveBeenCalledTimes(1);
    expect(timer.running()).toBe(true);
    timer.end('closed');
  });
});
