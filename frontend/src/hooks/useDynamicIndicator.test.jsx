import { vi } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import {
  useDynamicIndicator, COALESCE_MS, DID_MS, MIN_TASK_MS, MIN_STEP_MS, RETRY_MS, ANSWER_MS, MOMENT_MAX_MS, STYLE_RETRY_MS,
} from './useDynamicIndicator';
import { INDICATOR_STYLES, INDICATOR_STRINGS, STEP_TEXT } from '../lib/dynamicIndicator';
import { createIndicatorTimer, endTimerStoppedElsewhere } from '../lib/indicatorTimer';

const ACTIVE = { phase: 'active', startedHere: true, guest: false, voiceEnabled: false, voiceProcessing: false, thinking: false, waiting: false };
const fakeSdk = () => ({
  setDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
  removeDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
});
/** Let the coalescing time pass and every promise settle. */
const settle = async (ms = COALESCE_MS) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
const mount = (props) => renderHook((given) => useDynamicIndicator(given), {
  initialProps: { supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1', ...props },
});
const sets = (sdk) => sdk.setDynamicIndicator.mock.calls.map((call) => call[0]);

describe('useDynamicIndicator', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  test('sets the state\'s text, with its style when it has one, and removes the indicator when there is no state', async () => {
    const zoomSdk = fakeSdk();
    const { rerender } = mount({ zoomSdk });
    await settle();
    expect(sets(zoomSdk)).toEqual([{ text: 'Arlo is transcribing' }]);

    rerender({ zoomSdk, supported: true, inputs: { ...ACTIVE, thinking: true }, did: null, timer: null, meetingKey: 'm-1' });
    await settle();
    expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo is thinking…', ...INDICATOR_STYLES.thinking });

    rerender({ zoomSdk, supported: true, inputs: { ...ACTIVE, phase: 'paused' }, did: null, timer: null, meetingKey: 'm-1' });
    await settle();
    expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo is paused', ...INDICATOR_STYLES.paused });
    expect(zoomSdk.removeDynamicIndicator).not.toHaveBeenCalled();

    // the stream stopped: removed, as before
    rerender({ zoomSdk, supported: true, inputs: { ...ACTIVE, phase: 'stopped' }, did: null, timer: null, meetingKey: 'm-1' });
    await settle();
    expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
  });

  test('no call when nothing changed, and changes within the coalescing time are one call', async () => {
    const zoomSdk = fakeSdk();
    const props = { zoomSdk, supported: true, did: null, timer: null, meetingKey: 'm-1' };
    const { rerender } = mount({ zoomSdk });
    await settle();
    // the same state again, as a new object
    rerender({ ...props, inputs: { ...ACTIVE } });
    rerender({ ...props, inputs: { ...ACTIVE, voiceProcessing: true } });
    await settle();
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(1);

    // thinking on and off again within the time: nothing is sent
    rerender({ ...props, inputs: { ...ACTIVE, thinking: true } });
    await settle(COALESCE_MS - 50);
    rerender({ ...props, inputs: ACTIVE });
    await settle();
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(1);

    // three changes in a row: the last one, once
    rerender({ ...props, inputs: { ...ACTIVE, thinking: true } });
    rerender({ ...props, inputs: { ...ACTIVE, waiting: true, thinking: true } });
    rerender({ ...props, inputs: { ...ACTIVE, phase: 'paused' } });
    await settle();
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo is paused');

    // a stream that drops and is back within the time: neither removed nor set again
    rerender({ ...props, inputs: { ...ACTIVE, phase: 'interrupted' } });
    rerender({ ...props, inputs: { ...ACTIVE, phase: 'paused' } });
    await settle();
    expect(zoomSdk.removeDynamicIndicator).not.toHaveBeenCalled();
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
  });

  test('Zoom refuses a style: the same text is sent without one, and from then on text only', async () => {
    const zoomSdk = fakeSdk();
    zoomSdk.setDynamicIndicator.mockImplementation(async (options) => {
      if ('textColor' in options) throw Object.assign(new Error('invalid color'), { code: '10001' });
      return { message: 'Success' };
    });
    const props = { zoomSdk, supported: true, did: null, timer: null, meetingKey: 'm-1' };
    const { rerender } = mount({ zoomSdk, inputs: { ...ACTIVE, thinking: true } });
    await settle();
    expect(sets(zoomSdk)).toEqual([{ text: 'Arlo is thinking…', ...INDICATOR_STYLES.thinking }, { text: 'Arlo is thinking…' }]);

    rerender({ ...props, inputs: { ...ACTIVE, phase: 'paused' } });
    await settle();
    rerender({ ...props, inputs: { ...ACTIVE, waiting: true } });
    await settle();
    expect(sets(zoomSdk).slice(2)).toEqual([{ text: 'Arlo is paused' }, { text: 'Arlo needs your OK' }]);
  });

  test('Zoom refuses a text: tried again after two seconds, twice, and then left', async () => {
    const zoomSdk = fakeSdk();
    zoomSdk.setDynamicIndicator.mockRejectedValue(Object.assign(new Error('no'), { code: '10002' }));
    mount({ zoomSdk });
    await settle();
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(1);
    await settle(RETRY_MS - 1);
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(1);
    await settle(1);
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
    await settle(RETRY_MS);
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
    await settle(RETRY_MS * 10);
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
    // with a style: each try is the style and then the text alone
    const styled = fakeSdk();
    styled.setDynamicIndicator.mockRejectedValue(new Error('no'));
    mount({ zoomSdk: styled, inputs: { ...ACTIVE, thinking: true } });
    await settle();
    expect(styled.setDynamicIndicator).toHaveBeenCalledTimes(2);
    await settle(RETRY_MS * 10);
    expect(styled.setDynamicIndicator).toHaveBeenCalledTimes(6);
  });

  test('what Arlo did is shown for four seconds, then the state before it', async () => {
    const zoomSdk = fakeSdk();
    const props = { zoomSdk, supported: true, inputs: ACTIVE, timer: null, meetingKey: 'm-1' };
    const { rerender } = mount({ zoomSdk });
    await settle();
    rerender({ ...props, did: { id: 'a-1', tool: 'post_to_chat' } });
    await settle();
    expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo posted to chat', ...INDICATOR_STYLES.did });
    // four seconds from when it was sent (250 ms after it arrived), and then the usual coalescing time
    await settle(DID_MS - 1);
    await settle(COALESCE_MS);
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
    await settle(1);
    await settle();
    expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo is transcribing' });
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);

    // the same action told again shows nothing again
    rerender({ ...props, did: { id: 'a-1', tool: 'post_to_chat' } });
    await settle();
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);

    // a tool without a sentence shows nothing, and does not cut short the one that shows
    rerender({ ...props, did: { id: 'a-2', tool: 'share_notes' } });
    await settle();
    rerender({ ...props, did: { id: 'a-3', tool: 'send_reaction' } });
    await settle(1000);
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo shared notes');
    await settle(DID_MS);
    await settle();
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo is transcribing');
  });

  test('what Arlo did is not kept for later: gone with the stream, and its timer with the panel', async () => {
    const zoomSdk = fakeSdk();
    const props = { zoomSdk, supported: true, timer: null, meetingKey: 'm-1' };
    const { rerender, unmount } = mount({ zoomSdk });
    await settle();
    rerender({ ...props, inputs: ACTIVE, did: { id: 'a-1', tool: 'post_to_chat' } });
    await settle();
    rerender({ ...props, inputs: { ...ACTIVE, phase: 'stopped' }, did: { id: 'a-1', tool: 'post_to_chat' } });
    await settle();
    rerender({ ...props, inputs: ACTIVE, did: { id: 'a-1', tool: 'post_to_chat' } });
    await settle();
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo is transcribing');

    rerender({ ...props, inputs: ACTIVE, did: { id: 'a-2', tool: 'share_notes' } });
    await settle();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('"Arlo isn\'t sure" is shown for four seconds, muted, once per request, then the state before it', async () => {
    const zoomSdk = fakeSdk();
    const props = { zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' };
    const { rerender } = mount({ zoomSdk });
    await settle();
    rerender({ ...props, unsure: { id: 'u-1' } });
    await settle();
    expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo isn\'t sure', ...INDICATOR_STYLES.unsure });
    await settle(DID_MS - 1);
    await settle(COALESCE_MS);
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
    await settle(1);
    await settle();
    expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo is transcribing' });

    // the same one told again (a new object, the same id) shows nothing again
    rerender({ ...props, unsure: { id: 'u-1' } });
    await settle();
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
    // one that is not one shows nothing
    for (const unsure of [{}, { id: 7 }, 'u-2', true]) {
      rerender({ ...props, unsure });
      await settle();
    }
    expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
    sets(zoomSdk).forEach((options) => expect(INDICATOR_STRINGS).toContain(options.text));
  });

  test('"not sure" and what Arlo did share one place: the newer one is shown, for its own four seconds', async () => {
    const zoomSdk = fakeSdk();
    const props = { zoomSdk, supported: true, inputs: ACTIVE, timer: null, meetingKey: 'm-1' };
    const { rerender, unmount } = mount({ zoomSdk });
    await settle();
    rerender({ ...props, did: { id: 'a-1', tool: 'post_to_chat' }, unsure: null });
    await settle(1000);
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo posted to chat');
    rerender({ ...props, did: { id: 'a-1', tool: 'post_to_chat' }, unsure: { id: 'u-1' } });
    await settle(1000);
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo isn\'t sure');
    // past the end of the first one's time: still shown
    await settle(2500);
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo isn\'t sure');
    rerender({ ...props, did: { id: 'a-2', tool: 'share_notes' }, unsure: { id: 'u-1' } });
    await settle();
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo shared notes');
    await settle(DID_MS);
    await settle();
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo is transcribing');

    // waiting and thinking are said before it; with no indicator to show it on it is not kept for later
    rerender({ ...props, inputs: { ...ACTIVE, waiting: true }, did: null, unsure: { id: 'u-2' } });
    await settle();
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo needs your OK');
    rerender({ ...props, inputs: { ...ACTIVE, phase: 'stopped' }, did: null, unsure: { id: 'u-3' } });
    await settle();
    rerender({ ...props, inputs: ACTIVE, did: null, unsure: { id: 'u-3' } });
    await settle();
    expect(sets(zoomSdk).at(-1).text).toBe('Arlo is transcribing');
    rerender({ ...props, inputs: ACTIVE, did: null, unsure: { id: 'u-4' } });
    await settle();
    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  test('nothing when the client did not accept the API; removed when the panel closes', async () => {
    const off = fakeSdk();
    mount({ zoomSdk: off, supported: false });
    await settle();
    expect(off.setDynamicIndicator).not.toHaveBeenCalled();

    const zoomSdk = fakeSdk();
    const { unmount } = mount({ zoomSdk });
    await settle();
    unmount();
    expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
  });

  describe('while a timer this panel started runs', () => {
    const withTimer = async (inputs = ACTIVE) => {
      const zoomSdk = fakeSdk();
      const timer = createIndicatorTimer();
      const props = { zoomSdk, supported: true, did: null, timer, meetingKey: 'm-1' };
      const view = mount({ zoomSdk, timer, inputs });
      await settle();
      zoomSdk.setDynamicIndicator.mockClear();
      zoomSdk.removeDynamicIndicator.mockClear();
      return { zoomSdk, timer, props, ...view };
    };

    const countdown = (seconds) => ({ action: 'start', direction: 'down', start: seconds, showNotification: true, withSound: false });

    test('a status goes out with the countdown at the time that is left, and "Timer" comes back when Arlo is only transcribing', async () => {
      const { zoomSdk, timer, props, rerender } = await withTimer();
      timer.start(5);
      await settle(10 * 1000 - COALESCE_MS);
      expect(zoomSdk.setDynamicIndicator).not.toHaveBeenCalled();

      rerender({ ...props, inputs: { ...ACTIVE, thinking: true, thinkingStep: 'Writing an answer' } });
      await settle();
      expect(sets(zoomSdk)).toEqual([
        { text: 'Writing an answer', ...INDICATOR_STYLES.thinking, timer: countdown(290) },
      ]);

      await settle(10 * 1000 - COALESCE_MS);
      rerender({ ...props, inputs: ACTIVE });
      await settle();
      expect(sets(zoomSdk).slice(1)).toEqual([{ text: 'Timer', timer: countdown(280) }]);
      expect(zoomSdk.removeDynamicIndicator).not.toHaveBeenCalled();
      for (const sent of sets(zoomSdk)) expect(INDICATOR_STRINGS.has(sent.text)).toBe(true);
    });

    test('in its last seconds nothing is sent; at its end the state of that moment is set, without a countdown', async () => {
      const { zoomSdk, timer, props, rerender } = await withTimer();
      timer.start(1);
      await settle(58 * 1000);
      rerender({ ...props, inputs: { ...ACTIVE, waiting: true } });
      await settle();
      expect(zoomSdk.setDynamicIndicator).not.toHaveBeenCalled();

      await settle(60 * 1000);
      expect(timer.running()).toBe(false);
      expect(sets(zoomSdk)).toEqual([{ text: 'Arlo needs your OK', ...INDICATOR_STYLES.waiting }]);
    });

    test('Zoom refuses the style: the same text goes again without one, still with the countdown', async () => {
      const { zoomSdk, timer, props, rerender } = await withTimer();
      timer.start(5);
      zoomSdk.setDynamicIndicator.mockRejectedValueOnce(Object.assign(new Error('bad style'), { code: '10001' }));
      rerender({ ...props, inputs: { ...ACTIVE, thinking: true } });
      await settle();
      expect(sets(zoomSdk)).toEqual([
        { text: 'Arlo is thinking…', ...INDICATOR_STYLES.thinking, timer: countdown(300) },
        { text: 'Arlo is thinking…', timer: countdown(300) },
      ]);
    });

    test('at its end the same state as before it is set again: Zoom shows the timer, not that state', async () => {
      const { zoomSdk, timer } = await withTimer();
      timer.start(1);
      await settle(2 * 60 * 1000);
      expect(sets(zoomSdk)).toEqual([{ text: 'Arlo is transcribing' }]);
      expect(zoomSdk.removeDynamicIndicator).not.toHaveBeenCalled();
    });

    test('stopped: the indicator was taken down, so the state is set again, and not removed twice', async () => {
      const { zoomSdk, timer } = await withTimer();
      timer.start(5);
      timer.end('stopped');
      await settle();
      expect(sets(zoomSdk)).toEqual([{ text: 'Arlo is transcribing' }]);
      expect(zoomSdk.removeDynamicIndicator).not.toHaveBeenCalled();
    });

    test('a panel that does not own the indicator: at the end it takes the timer down; after a stop there is nothing left to take down', async () => {
      const { zoomSdk, timer } = await withTimer({ ...ACTIVE, startedHere: false });
      timer.start(1);
      await settle(2 * 60 * 1000);
      expect(zoomSdk.setDynamicIndicator).not.toHaveBeenCalled();
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);

      timer.start(1);
      timer.end('stopped');
      await settle();
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
    });

    test('the stream this panel started stops: the timer ends with it and the indicator is removed once', async () => {
      const { zoomSdk, timer, props, rerender } = await withTimer();
      timer.start(5);
      rerender({ ...props, inputs: { ...ACTIVE, phase: 'stopped' } });
      await settle();
      expect(timer.running()).toBe(false);
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      expect(zoomSdk.setDynamicIndicator).not.toHaveBeenCalled();
    });

    test('another meeting, or none: the timer ends; the panel closes: the indicator is removed', async () => {
      const first = await withTimer({ ...ACTIVE, startedHere: false });
      first.timer.start(5);
      first.rerender({ ...first.props, inputs: { ...ACTIVE, startedHere: false }, meetingKey: null });
      await settle();
      expect(first.timer.running()).toBe(false);
      expect(first.zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);

      const second = await withTimer();
      second.timer.start(5);
      second.unmount();
      expect(second.timer.running()).toBe(false);
      expect(second.zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      expect(second.zoomSdk.setDynamicIndicator).not.toHaveBeenCalled();
    });

    test('a style Zoom refuses while a timer starts: the text goes again without one, with the countdown', async () => {
      const zoomSdk = fakeSdk();
      const timer = createIndicatorTimer();
      let refuse;
      zoomSdk.setDynamicIndicator.mockImplementation(() => new Promise((resolve, reject) => { refuse = reject; }));
      mount({ zoomSdk, timer, inputs: { ...ACTIVE, thinking: true } });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(1);
      timer.start(1);
      zoomSdk.setDynamicIndicator.mockImplementation(async () => ({}));
      await act(async () => { refuse(new Error('no')); });
      await settle();
      expect(sets(zoomSdk).slice(1)).toEqual([{ text: 'Arlo is thinking…', timer: countdown(60) }]);
      // when the timer is over: the text, without a style or a countdown
      await settle(2 * 60 * 1000);
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo is thinking…' });
    });
  });

  describe('two owners\' panels and one timer', () => {
    const STOP_DONE = { id: 'act-stop', tool: 'stop_timer', status: 'done' };
    /** Panel A started the stream (it keeps Arlo's status); panel B is another owner's. Each has its own record and its own Zoom client. */
    const twoPanels = async () => {
      const a = { zoomSdk: fakeSdk(), timer: createIndicatorTimer() };
      const b = { zoomSdk: fakeSdk(), timer: createIndicatorTimer() };
      a.view = mount({ zoomSdk: a.zoomSdk, timer: a.timer, inputs: ACTIVE });
      b.view = mount({ zoomSdk: b.zoomSdk, timer: b.timer, inputs: { ...ACTIVE, startedHere: false } });
      await settle();
      for (const panel of [a, b]) {
        panel.zoomSdk.setDynamicIndicator.mockClear();
        panel.zoomSdk.removeDynamicIndicator.mockClear();
      }
      return { a, b };
    };
    /** What the panel that runs "stop the timer" does (lib/arloActions.js): the indicator comes down, its record is told. */
    const stopsOn = (panel) => {
      panel.zoomSdk.removeDynamicIndicator();
      panel.timer.end('stopped');
    };
    /** Every owner's panel is told the action ended (`arlo.did`). */
    const tellBoth = ({ a, b }, action = STOP_DONE) => [a, b].map((panel) => endTimerStoppedElsewhere(panel.timer, action));

    test('A started the timer, B stops it: A\'s record ends and A sets the status again, at once and not at the timer\'s end', async () => {
      const panels = await twoPanels();
      const { a, b } = panels;
      a.timer.start(30);
      stopsOn(b);
      expect(a.timer.running()).toBe(true);
      expect(tellBoth(panels)).toEqual([true, false]);
      await settle();
      expect(a.timer.running()).toBe(false);
      expect(sets(a.zoomSdk)).toEqual([{ text: 'Arlo is transcribing' }]);
      expect(a.zoomSdk.removeDynamicIndicator).not.toHaveBeenCalled();
      // B has no status of its own: it removed the indicator once, and sets nothing
      expect(b.zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      expect(b.zoomSdk.setDynamicIndicator).not.toHaveBeenCalled();
      // and nothing more happens when A's timer would have run out
      await settle(31 * 60 * 1000);
      expect(a.zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(1);
    });

    test('the same text as before the timer is sent again: the memo of what was shown is reset by the stop', async () => {
      const panels = await twoPanels();
      const { a, b } = panels;
      b.timer.start(5); // B's timer covers A's status on Zoom's indicator; A never knew
      stopsOn(b);
      tellBoth(panels);
      await settle();
      expect(sets(a.zoomSdk)).toEqual([{ text: 'Arlo is transcribing' }]);
      expect(b.timer.running()).toBe(false);
    });

    test('A stops its own timer: its status is set once, not again when the report of that stop arrives', async () => {
      const panels = await twoPanels();
      const { a, b } = panels;
      a.timer.start(5);
      stopsOn(a);
      await settle();
      expect(sets(a.zoomSdk)).toEqual([{ text: 'Arlo is transcribing' }]);
      expect(tellBoth(panels)).toEqual([false, true]);
      await settle();
      expect(a.zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(1);
      expect(a.zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      expect(b.zoomSdk.removeDynamicIndicator).not.toHaveBeenCalled();
      expect(b.zoomSdk.setDynamicIndicator).not.toHaveBeenCalled();
    });

    test('a stop that was not done changes nothing on either panel', async () => {
      const panels = await twoPanels();
      const { a, b } = panels;
      a.timer.start(5);
      for (const status of ['failed', 'declined', 'expired', 'waiting_approval']) tellBoth(panels, { ...STOP_DONE, status });
      await settle();
      expect(a.timer.running()).toBe(true);
      for (const panel of [a, b]) {
        expect(panel.zoomSdk.setDynamicIndicator).not.toHaveBeenCalled();
        expect(panel.zoomSdk.removeDynamicIndicator).not.toHaveBeenCalled();
      }
    });
  });

  test('every text this hook ever sends is one of the fixed sentences', async () => {
    const zoomSdk = fakeSdk();
    const props = { zoomSdk, supported: true, timer: null, meetingKey: 'm-1' };
    const { rerender } = mount({ zoomSdk });
    const hostile = [
      { inputs: { ...ACTIVE, thinking: true, step: 'Muting Danny Reyes', askedBy: 'Danny Reyes' }, did: null },
      { inputs: ACTIVE, did: { id: 'a-1', tool: 'mute_participant', label: 'Muted Danny Reyes', askedBy: 'Priya' } },
      { inputs: ACTIVE, did: { id: 'a-2', tool: 'Muted Danny Reyes' } },
      { inputs: { ...ACTIVE, waiting: true, question: 'Admit Danny Reyes?' }, did: null },
      { inputs: ACTIVE, did: { id: 'a-3', tool: 'open_issue', label: 'Opened issue #123 in acme/arlo-app' } },
      { inputs: { ...ACTIVE, phase: 'paused', text: 'Buy now' }, did: null },
    ];
    for (const given of hostile) {
      rerender({ ...props, ...given });
      await settle();
      await settle(DID_MS);
      await settle();
    }
    expect(zoomSdk.setDynamicIndicator.mock.calls.length).toBeGreaterThan(5);
    for (const options of sets(zoomSdk)) {
      expect(INDICATOR_STRINGS.has(options.text)).toBe(true);
      expect(JSON.stringify(options)).not.toMatch(/Danny|Priya|PROJ|Buy|Admit/);
    }
  });
  describe('a task is shown long enough to read', () => {
    const TASK = 'Muting someone';
    const texts = (sdk) => sets(sdk).map((options) => options.text);
    /** The indicator is on, and a task sentence was just sent to Zoom: the hold starts now. */
    async function taskSent(inputs = { ...ACTIVE, task: TASK }) {
      const zoomSdk = fakeSdk();
      const props = { zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' };
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      rerender({ ...props, inputs });
      await settle();
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', inputs.task ?? inputs.thinkingStep]);
      return { zoomSdk, props, rerender, unmount };
    }

    test('the time is a second and a half', () => {
      expect(MIN_TASK_MS).toBe(1500);
    });

    test('a task, then "did" 100 ms later: "did" is sent a second and a half after the task was, not before', async () => {
      const { zoomSdk, props, rerender } = await taskSent();
      await settle(100);
      rerender({ ...props, inputs: ACTIVE, did: { id: 'a-1', tool: 'mute_participant' } });
      await settle(MIN_TASK_MS - 100 - 1);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK]);
      await settle(1);
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo muted someone', ...INDICATOR_STYLES.did });
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      // and it is sent once: nothing more when the times have passed
      await settle(COALESCE_MS);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
    });

    test('a task, then paused or a sheet that waits: at once (after the usual coalescing)', async () => {
      for (const [inputs, said] of [
        [{ ...ACTIVE, phase: 'paused' }, 'Arlo is paused'],
        [{ ...ACTIVE, pausedOnServer: true, task: TASK }, 'Arlo is paused'],
        [{ ...ACTIVE, waiting: true, task: TASK }, 'Arlo needs your OK'],
      ]) {
        const { zoomSdk, props, rerender, unmount } = await taskSent();
        await settle(100);
        rerender({ ...props, inputs });
        await settle(COALESCE_MS);
        expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK, said]);
        // what comes after it is not held for the task that is no longer shown
        rerender({ ...props, inputs: ACTIVE });
        await settle(COALESCE_MS);
        expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK, said, 'Arlo is transcribing']);
        await settle(MIN_TASK_MS);
        expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(4);
        unmount();
      }
    });

    test('a task, then another task and a third state inside the hold: the task in between gets its turn, then the last state', async () => {
      const { zoomSdk, props, rerender } = await taskSent();
      await settle(200);
      rerender({ ...props, inputs: { ...ACTIVE, task: 'Opening an issue' } });
      await settle(400);
      rerender({ ...props, inputs: ACTIVE });
      await settle(MIN_TASK_MS - 600 - 1);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK]);
      await settle(1);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK, 'Opening an issue']);
      await settle(MIN_STEP_MS - 1);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      await settle(1);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK, 'Opening an issue', 'Arlo is transcribing']);
      await settle(MIN_TASK_MS * 2);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(4);
    });

    test('back to the same task before the hold ends: nothing is sent again', async () => {
      const { zoomSdk, props, rerender } = await taskSent();
      await settle(100);
      rerender({ ...props, inputs: ACTIVE });
      await settle(500);
      rerender({ ...props, inputs: { ...ACTIVE, task: TASK } });
      await settle(MIN_TASK_MS * 2);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK]);
    });

    test('a change in the hold\'s last moments still waits the coalescing time, and one that comes and goes is never sent', async () => {
      const { zoomSdk, props, rerender } = await taskSent();
      await settle(MIN_TASK_MS - 100);
      rerender({ ...props, inputs: ACTIVE });
      await settle(100);
      // the hold is over, the change is 100 ms old
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK]);
      rerender({ ...props, inputs: { ...ACTIVE, task: TASK } });
      await settle(COALESCE_MS * 2);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', TASK]);
    });

    test('a task that follows a task waits for the first one\'s time, and holds what follows it for a second', async () => {
      const { zoomSdk, props, rerender } = await taskSent();
      rerender({ ...props, inputs: { ...ACTIVE, task: 'Opening an issue' } });
      await settle(MIN_TASK_MS - 1);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      await settle(1);
      expect(texts(zoomSdk).at(-1)).toBe('Opening an issue');
      rerender({ ...props, inputs: ACTIVE });
      await settle(MIN_STEP_MS - 1);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      await settle(1);
      expect(texts(zoomSdk).at(-1)).toBe('Arlo is transcribing');
    });

    test('the step of a spoken request is a task sentence too', async () => {
      const { zoomSdk, props, rerender } = await taskSent({ ...ACTIVE, thinking: true, thinkingStep: 'Writing an answer' });
      rerender({ ...props, inputs: ACTIVE });
      await settle(MIN_TASK_MS - 1);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      await settle(1);
      expect(texts(zoomSdk).at(-1)).toBe('Arlo is transcribing');
    });

    test('a plain "Arlo is thinking…" is not held', async () => {
      const zoomSdk = fakeSdk();
      const props = { zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' };
      const { rerender } = mount({ zoomSdk });
      await settle();
      for (const inputs of [{ ...ACTIVE, thinking: true }, { ...ACTIVE, thinking: true, thinkingStep: 'Muting Ben' }]) {
        rerender({ ...props, inputs });
        await settle();
        expect(texts(zoomSdk).at(-1)).toBe('Arlo is thinking…');
        rerender({ ...props, inputs: ACTIVE });
        await settle(COALESCE_MS);
        expect(texts(zoomSdk).at(-1)).toBe('Arlo is transcribing');
      }
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(5);
    });

    test('the stream stops inside the hold: the indicator is taken down at once, and nothing is sent when the hold would have ended', async () => {
      const { zoomSdk, props, rerender } = await taskSent();
      await settle(100);
      rerender({ ...props, inputs: { ...ACTIVE, phase: 'stopped' } });
      await settle(COALESCE_MS);
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      await settle(MIN_TASK_MS * 2);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
    });

    test('the panel goes inside the hold: nothing is sent afterwards', async () => {
      const { zoomSdk, props, rerender, unmount } = await taskSent();
      rerender({ ...props, inputs: ACTIVE });
      await settle(100);
      unmount();
      await settle(MIN_TASK_MS * 2);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
    });

    test('whatever is given as a task or a step, only the fixed sentences are sent', async () => {
      const zoomSdk = fakeSdk();
      const props = { zoomSdk, supported: true, did: null, timer: null, meetingKey: 'm-1' };
      const { rerender } = mount({ zoomSdk });
      await settle();
      const given = [
        'Muting Danny Reyes', 'Opening issue #42', 'Buy now', { text: 'Danny' }, ['Muting someone'], 7, true, '__proto__',
        ...Object.keys(STEP_TEXT),
      ];
      for (const value of given) {
        rerender({ ...props, inputs: { ...ACTIVE, task: value, label: value, text: value } });
        await settle(MIN_TASK_MS + COALESCE_MS);
        rerender({ ...props, inputs: { ...ACTIVE, thinking: true, thinkingStep: value, task: value } });
        await settle(MIN_TASK_MS + COALESCE_MS);
      }
      // the indicator's own words for each step, never the step as it was given
      expect(new Set(texts(zoomSdk))).toEqual(new Set(['Arlo is transcribing', 'Arlo is thinking…', ...Object.values(STEP_TEXT)]));
      for (const options of sets(zoomSdk)) {
        expect(INDICATOR_STRINGS.has(options.text)).toBe(true);
        expect(JSON.stringify(options)).not.toMatch(/Danny|#42|Buy/);
      }
    });
  });
  describe('every task gets its turn', () => {
    const texts = (sdk) => sets(sdk).map((options) => options.text);
    // The steps as the server names them, and what the indicator says for each
    const WORKING = 'Working out what was asked';
    const OPENING = 'Opening the notes for everyone';
    const WORKING_SAID = 'Reading the request';
    const OPENING_SAID = 'Opening the notes';
    const thinking = (step) => ({ ...ACTIVE, thinking: true, thinkingStep: step });
    /** The calls to Zoom with the time of each, counted from the first task's send. */
    function timed(zoomSdk) {
      const calls = [];
      zoomSdk.setDynamicIndicator.mockImplementation(async (options) => {
        calls.push([options.text, Date.now()]);
        return { message: 'Success' };
      });
      return () => {
        const from = calls.find(([text]) => text !== 'Arlo is transcribing')?.[1] ?? 0;
        return calls.filter(([, at]) => at >= from).map(([text, at]) => [text, at - from]);
      };
    }
    async function started() {
      const zoomSdk = fakeSdk();
      const calls = timed(zoomSdk);
      const props = { zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' };
      const view = mount({ zoomSdk });
      await settle();
      view.rerender({ ...props, inputs: thinking(WORKING) });
      await settle();
      return { zoomSdk, calls, props, ...view };
    }

    test('a step of a second is the time between two tasks', () => {
      expect(MIN_STEP_MS).toBe(1000);
    });

    test('"Reading the request", a fast tool\'s step, and what Arlo did 50 ms later: each is shown, in order', async () => {
      const { calls, props, rerender } = await started();
      await settle(200);
      rerender({ ...props, inputs: thinking(OPENING) });
      await settle(50);
      rerender({ ...props, inputs: ACTIVE, did: { id: 'a-1', tool: 'open_notes_for_everyone' } });
      // in small steps, so that the end of the four seconds is rendered when it happens
      for (let passed = 0; passed < 10 * 1000; passed += 50) await settle(50);
      expect(calls()).toEqual([
        [WORKING_SAID, 0],
        [OPENING_SAID, MIN_TASK_MS],
        ['Arlo opened notes', MIN_TASK_MS + MIN_STEP_MS],
        // four seconds from when it was sent, not from when it arrived
        ['Arlo is transcribing', MIN_TASK_MS + MIN_STEP_MS + DID_MS + COALESCE_MS],
      ]);
    });

    test('the two most recent tasks that were not sent are kept, older ones are dropped', async () => {
      const { calls, props, rerender } = await started();
      for (const step of ['Muting someone', 'Opening an issue', 'Starting a timer', 'Muting everyone']) {
        await settle(100);
        rerender({ ...props, inputs: thinking(step) });
      }
      await settle(100);
      rerender({ ...props, inputs: ACTIVE });
      await settle(20 * 1000);
      expect(calls()).toEqual([
        [WORKING_SAID, 0],
        ['Starting a timer', MIN_TASK_MS],
        ['Muting everyone', MIN_TASK_MS + MIN_STEP_MS],
        ['Arlo is transcribing', MIN_TASK_MS + 2 * MIN_STEP_MS],
      ]);
    });

    test('never the same sentence twice in a row', async () => {
      const { calls, props, rerender } = await started();
      // the same step again, around a plain "thinking": queued once; and the one that is shown is not sent again
      for (const inputs of [thinking(OPENING), { ...ACTIVE, thinking: true }, thinking(OPENING), ACTIVE, thinking(WORKING), ACTIVE]) {
        await settle(50);
        rerender({ ...props, inputs });
      }
      await settle(20 * 1000);
      expect(calls()).toEqual([
        [WORKING_SAID, 0],
        [OPENING_SAID, MIN_TASK_MS],
        [WORKING_SAID, MIN_TASK_MS + MIN_STEP_MS],
        ['Arlo is transcribing', MIN_TASK_MS + 2 * MIN_STEP_MS],
      ]);
      const sameAsShown = await started();
      await settle(100);
      sameAsShown.rerender({ ...sameAsShown.props, inputs: ACTIVE });
      await settle(100);
      sameAsShown.rerender({ ...sameAsShown.props, inputs: thinking(WORKING) });
      await settle(100);
      sameAsShown.rerender({ ...sameAsShown.props, inputs: ACTIVE });
      await settle(20 * 1000);
      expect(sameAsShown.calls()).toEqual([[WORKING_SAID, 0], ['Arlo is transcribing', MIN_TASK_MS]]);
    });

    test('paused, a sheet that waits, and a stream that stopped clear what was queued: no task is shown after them', async () => {
      for (const [inputs, said] of [
        [{ ...ACTIVE, phase: 'paused' }, 'Arlo is paused'],
        [{ ...ACTIVE, waiting: true }, 'Arlo needs your OK'],
        [{ ...ACTIVE, phase: 'stopped' }, null],
      ]) {
        const { zoomSdk, calls, props, rerender, unmount } = await started();
        await settle(100);
        rerender({ ...props, inputs: thinking(OPENING) });
        await settle(50);
        rerender({ ...props, inputs: thinking('Muting someone') });
        await settle(50);
        rerender({ ...props, inputs });
        await settle(COALESCE_MS);
        expect(calls()).toEqual(said === null ? [[WORKING_SAID, 0]] : [[WORKING_SAID, 0], [said, 200 + COALESCE_MS]]);
        expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(said === null ? 1 : 0);
        rerender({ ...props, inputs: ACTIVE });
        await settle(20 * 1000);
        expect(texts(zoomSdk).slice(2).filter((text) => text === OPENING_SAID || text === 'Muting someone')).toEqual([]);
        unmount();
      }
    });

    test('with nothing held and nothing waiting, a task that comes and goes within the coalescing time is still never sent', async () => {
      const zoomSdk = fakeSdk();
      const props = { zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' };
      const { rerender } = mount({ zoomSdk });
      await settle();
      await settle(1000);
      rerender({ ...props, inputs: thinking(OPENING) });
      await settle(COALESCE_MS - 50);
      rerender({ ...props, inputs: ACTIVE });
      await settle(20 * 1000);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing']);
    });

    test('every sentence sent from the queue is one of the fixed sentences', async () => {
      const { zoomSdk, props, rerender } = await started();
      for (const step of ['Muting Danny Reyes', 'Opening issue #42', OPENING, '__proto__']) {
        await settle(60);
        rerender({ ...props, inputs: { ...thinking(step), task: step } });
      }
      rerender({ ...props, inputs: ACTIVE });
      await settle(20 * 1000);
      for (const options of sets(zoomSdk)) {
        expect(INDICATOR_STRINGS.has(options.text)).toBe(true);
        expect(JSON.stringify(options)).not.toMatch(/Danny|#42/);
      }
      expect(texts(zoomSdk)).toContain(OPENING_SAID);
      expect(texts(zoomSdk)).not.toContain(OPENING);
    });
  });

  describe('what Zoom refused is not taken as shown', () => {
    const texts = (sdk) => sets(sdk).map((options) => options.text);
    const refusal = (code = '10202') => Object.assign(new Error('refused'), { code });
    const props = (zoomSdk) => ({ zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' });

    test('a refused sentence is sent again when it is still the state, and not once another state took its place', async () => {
      const zoomSdk = fakeSdk();
      const { rerender } = mount({ zoomSdk });
      await settle();
      zoomSdk.setDynamicIndicator.mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal());
      rerender({ ...props(zoomSdk), inputs: { ...ACTIVE, waiting: true } });
      await settle();
      // the style and then the text alone, both refused
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Arlo needs your OK', 'Arlo needs your OK']);
      await settle(RETRY_MS - 1);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      await settle(1);
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo needs your OK', ...INDICATOR_STYLES.waiting });
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(4);
      await settle(RETRY_MS * 5);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(4);

      // refused, and the state before it is back: Zoom still shows that one, so nothing is sent and nothing retried
      zoomSdk.setDynamicIndicator.mockRejectedValue(refusal());
      rerender({ ...props(zoomSdk), inputs: { ...ACTIVE, phase: 'paused' } });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(6);
      zoomSdk.setDynamicIndicator.mockImplementation(async () => ({ message: 'Success' }));
      rerender({ ...props(zoomSdk), inputs: { ...ACTIVE, waiting: true } });
      await settle(RETRY_MS * 5);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(6);
    });

    test('a sentence Zoom refused does not stand as shown: the state after it is sent, also when it is what was asked before', async () => {
      const zoomSdk = fakeSdk();
      zoomSdk.setDynamicIndicator.mockRejectedValue(refusal());
      const { rerender } = mount({ zoomSdk });
      await settle();
      await settle(RETRY_MS * 5);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      zoomSdk.setDynamicIndicator.mockImplementation(async () => ({ message: 'Success' }));
      // a new object, the same state: given up, so nothing; the next state is sent, and then this one again
      rerender({ ...props(zoomSdk), inputs: { ...ACTIVE, phase: 'paused' } });
      await settle();
      rerender({ ...props(zoomSdk), inputs: ACTIVE });
      await settle();
      expect(texts(zoomSdk).slice(3)).toEqual(['Arlo is paused', 'Arlo is transcribing']);
    });

    test('a refused task holds nothing: what follows goes after the coalescing time', async () => {
      const zoomSdk = fakeSdk();
      const { rerender } = mount({ zoomSdk });
      await settle();
      zoomSdk.setDynamicIndicator.mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal());
      rerender({ ...props(zoomSdk), inputs: { ...ACTIVE, task: 'Muting someone' } });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      rerender({ ...props(zoomSdk), inputs: ACTIVE, did: { id: 'a-1', tool: 'mute_participant' } });
      await settle();
      expect(texts(zoomSdk).at(-1)).toBe('Arlo muted someone');
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(4);
    });

    test('a refusal of the style and of the text alone says nothing about styles: the next state is sent with its style', async () => {
      const zoomSdk = fakeSdk();
      zoomSdk.setDynamicIndicator.mockRejectedValue(refusal());
      const { rerender } = mount({ zoomSdk, inputs: { ...ACTIVE, thinking: true } });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      zoomSdk.setDynamicIndicator.mockImplementation(async () => ({ message: 'Success' }));
      rerender({ ...props(zoomSdk), inputs: { ...ACTIVE, waiting: true } });
      await settle();
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo needs your OK', ...INDICATOR_STYLES.waiting });
      // and the retry of the first one, had it stayed, would have carried its style too
      rerender({ ...props(zoomSdk), inputs: { ...ACTIVE, thinking: true } });
      await settle();
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo is thinking…', ...INDICATOR_STYLES.thinking });
    });

    test('a call Zoom never answers does not hold up the next one for good', async () => {
      const zoomSdk = fakeSdk();
      const report = vi.fn();
      const { rerender, unmount } = mount({ zoomSdk, report });
      await settle();
      let answer;
      zoomSdk.setDynamicIndicator.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }));
      rerender({ ...props(zoomSdk), report, inputs: { ...ACTIVE, thinking: true } });
      await settle();
      rerender({ ...props(zoomSdk), report, inputs: { ...ACTIVE, thinking: true, thinkingStep: 'Writing an answer' } });
      await settle(ANSWER_MS - 1);
      // one call at a time: the step waits for Zoom's answer
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Arlo is thinking…']);
      await settle(1);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Arlo is thinking…', 'Writing an answer']);
      expect(report.mock.calls.map((call) => call[0]).filter((event) => event.op === 'set').slice(1)).toEqual([
        { op: 'set', key: 'thinking', styled: true, ok: false, code: 'other', lateMs: 0 },
        { op: 'set', key: 'step', styled: true, ok: true, code: null, lateMs: 0 },
      ]);
      // the answer that comes after all is not taken for what Zoom shows now: something newer was accepted
      await act(async () => { answer({ message: 'Success' }); });
      rerender({ ...props(zoomSdk), report, inputs: { ...ACTIVE, thinking: true } });
      await settle(MIN_TASK_MS);
      expect(texts(zoomSdk).slice(3)).toEqual(['Arlo is thinking…']);

      // and when nothing newer was asked, what Zoom may show is not known: the state before it is sent again
      zoomSdk.setDynamicIndicator.mockImplementationOnce(() => new Promise(() => {}));
      rerender({ ...props(zoomSdk), report, inputs: { ...ACTIVE, waiting: true } });
      await settle();
      rerender({ ...props(zoomSdk), report, inputs: { ...ACTIVE, thinking: true } });
      await settle(ANSWER_MS);
      expect(texts(zoomSdk).slice(4)).toEqual(['Arlo needs your OK', 'Arlo is thinking…']);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('a refused removal is tried again', async () => {
      const zoomSdk = fakeSdk();
      const { rerender } = mount({ zoomSdk });
      await settle();
      zoomSdk.removeDynamicIndicator.mockRejectedValueOnce(refusal());
      rerender({ ...props(zoomSdk), inputs: { ...ACTIVE, phase: 'stopped' } });
      await settle();
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      await settle(RETRY_MS);
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(2);
      await settle(RETRY_MS * 5);
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(2);
    });
  });

  describe('what Arlo did waits for its turn and is shown for four seconds from when Zoom accepted it', () => {
    const texts = (sdk) => sets(sdk).map((options) => options.text);
    const thinking = (step) => ({ ...ACTIVE, thinking: true, thinkingStep: step });
    const refusal = () => Object.assign(new Error('refused'), { code: '10202' });
    const base = (zoomSdk) => ({ zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' });
    const MUTED = { id: 'a-1', tool: 'mute_everyone' };
    /** Zoom answers every call after `ms`; the calls with the time of each. */
    function slow(zoomSdk, ms) {
      const calls = [];
      zoomSdk.setDynamicIndicator.mockImplementation((options) => {
        calls.push([options.text, Date.now()]);
        return new Promise((resolve) => { setTimeout(() => resolve({ message: 'Success' }), ms); });
      });
      return (from) => calls.filter(([, at]) => at >= from).map(([text, at]) => [text, at - from]);
    }
    /** Three steps and what Arlo did within half a second, with Zoom answering each call after 400 ms. */
    async function fastRun() {
      const zoomSdk = fakeSdk();
      const calls = slow(zoomSdk, 400);
      const props = base(zoomSdk);
      const view = mount({ zoomSdk });
      await settle(1000);
      const from = Date.now();
      view.rerender({ ...props, inputs: thinking('Heard a request') });
      await settle(300);
      view.rerender({ ...props, inputs: thinking('Writing a summary') });
      await settle(100);
      view.rerender({ ...props, inputs: thinking('Muting everyone') });
      await settle(100);
      view.rerender({ ...props, inputs: ACTIVE, did: MUTED });
      return { zoomSdk, props, from, calls: () => calls(from), ...view };
    }

    test('the bound is fifteen seconds', () => {
      expect(MOMENT_MAX_MS).toBe(15000);
    });

    test('Zoom answers after 400 ms and two tasks are queued: what Arlo did is sent after them, for four seconds from its acceptance', async () => {
      const { calls, unmount } = await fastRun();
      for (let passed = 500; passed < 12 * 1000; passed += 50) await settle(50);
      const turn = MIN_TASK_MS + 400;
      const step = MIN_STEP_MS + 400;
      expect(calls()).toEqual([
        ['Heard a request', COALESCE_MS],
        ['Writing a summary', COALESCE_MS + turn],
        ['Muting everyone', COALESCE_MS + turn + step],
        ['Arlo muted everyone', COALESCE_MS + turn + 2 * step],
        ['Arlo is transcribing', COALESCE_MS + turn + 2 * step + 400 + DID_MS + COALESCE_MS],
      ]);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('a task call Zoom never answers, then what Arlo did: sent when the answer is no longer waited for', async () => {
      const zoomSdk = fakeSdk();
      const { rerender } = mount({ zoomSdk });
      await settle();
      zoomSdk.setDynamicIndicator.mockImplementationOnce(() => new Promise(() => {}));
      rerender({ ...base(zoomSdk), inputs: { ...ACTIVE, task: 'Muting everyone' } });
      await settle();
      rerender({ ...base(zoomSdk), did: MUTED });
      await settle(ANSWER_MS - 1);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Muting everyone']);
      await settle(1);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Muting everyone', 'Arlo muted everyone']);
      await settle(DID_MS - 1);
      await settle(COALESCE_MS);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      await settle(1);
      await settle();
      expect(texts(zoomSdk).at(-1)).toBe('Arlo is transcribing');
    });

    test('refused and then accepted: the four seconds count from the accepted call', async () => {
      const zoomSdk = fakeSdk();
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      // the style and then the text alone, both refused
      zoomSdk.setDynamicIndicator.mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal());
      rerender({ ...base(zoomSdk), did: MUTED });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      await settle(RETRY_MS);
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo muted everyone', ...INDICATOR_STYLES.did });
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(4);
      // four seconds after the refused call it is still shown
      await settle(DID_MS - RETRY_MS);
      await settle(COALESCE_MS);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(4);
      await settle(RETRY_MS - COALESCE_MS - 1);
      await settle(COALESCE_MS);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(4);
      await settle(1);
      await settle();
      expect(texts(zoomSdk).slice(4)).toEqual(['Arlo is transcribing']);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('Arlo is thinking again, or a sheet waits, more than four seconds after it arrived: it is dropped, not shown later', async () => {
      for (const inputs of [{ ...ACTIVE, thinking: true }, { ...ACTIVE, waiting: true }]) {
        const { zoomSdk, props, calls, rerender, unmount } = await fastRun();
        // behind the queue, 4.6 seconds after the run began
        for (let passed = 500; passed < 4600; passed += 50) await settle(50);
        rerender({ ...props, inputs, did: MUTED });
        await settle(3000);
        rerender({ ...props, inputs: ACTIVE, did: MUTED });
        await settle(20 * 1000);
        expect(calls().map(([text]) => text)).not.toContain('Arlo muted everyone');
        expect(texts(zoomSdk).at(-1)).toBe('Arlo is transcribing');
        unmount();
        expect(vi.getTimerCount()).toBe(0);
      }
    });

    test('one Zoom did not accept within fifteen seconds of arriving is dropped', async () => {
      const zoomSdk = fakeSdk();
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      // Zoom answers nothing: each call is waited for five seconds and tried again two seconds after that
      zoomSdk.setDynamicIndicator.mockImplementation(() => new Promise(() => {}));
      rerender({ ...base(zoomSdk), did: MUTED });
      for (let passed = 0; passed < MOMENT_MAX_MS - 50; passed += 50) await settle(50);
      // it waited for its turn all that time: sent 250, 7250 and 14250 ms after it arrived
      expect(texts(zoomSdk).slice(1)).toEqual(['Arlo muted everyone', 'Arlo muted everyone', 'Arlo muted everyone']);
      zoomSdk.setDynamicIndicator.mockImplementation(async () => ({ message: 'Success' }));
      // dropped at fifteen seconds; the state without it goes when the last call is no longer waited for
      for (let passed = 0; passed < 50 + ANSWER_MS; passed += 50) await settle(50);
      expect(texts(zoomSdk).slice(4)).toEqual(['Arlo is transcribing']);
      await act(async () => { window.dispatchEvent(new Event('pageshow')); });
      for (let passed = 0; passed < RETRY_MS * 5; passed += 50) await settle(50);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(5);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('the same sentence told again while it shows sends nothing, and ends four seconds after the second one arrived', async () => {
      const zoomSdk = fakeSdk();
      const { rerender } = mount({ zoomSdk });
      await settle();
      rerender({ ...base(zoomSdk), did: MUTED });
      await settle(1000);
      rerender({ ...base(zoomSdk), did: { id: 'a-2', tool: 'mute_everyone' } });
      await settle(DID_MS - 1);
      await settle(COALESCE_MS);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      await settle(1);
      await settle();
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Arlo muted everyone', 'Arlo is transcribing']);
    });
  });

  describe('a sentence Zoom refused three times', () => {
    test('gets its tries again when the state went back to what Zoom shows and then to that sentence', async () => {
      const zoomSdk = fakeSdk();
      const props = { zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' };
      const { rerender } = mount({ zoomSdk });
      await settle();
      zoomSdk.setDynamicIndicator.mockRejectedValue(Object.assign(new Error('refused'), { code: '10202' }));
      rerender({ ...props, inputs: { ...ACTIVE, waiting: true } });
      await settle();
      await settle(RETRY_MS * 5);
      // given up: three tries, each the style and then the text alone
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(7);
      // back to what Zoom shows: nothing to send
      rerender({ ...props, inputs: ACTIVE });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(7);
      // the same sentence again: all its tries
      rerender({ ...props, inputs: { ...ACTIVE, waiting: true } });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(9);
      await settle(RETRY_MS * 5);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(13);
      zoomSdk.setDynamicIndicator.mockImplementation(async () => ({ message: 'Success' }));
      rerender({ ...props, inputs: ACTIVE });
      await settle();
      rerender({ ...props, inputs: { ...ACTIVE, waiting: true } });
      await settle();
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo needs your OK', ...INDICATOR_STYLES.waiting });
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(14);
    });
  });

  describe('text only after a refused style is not for good', () => {
    const styleRefused = (zoomSdk) => zoomSdk.setDynamicIndicator.mockImplementation(async (options) => {
      if ('textColor' in options) throw Object.assign(new Error('invalid color'), { code: '10001' });
      return { message: 'Success' };
    });
    const PAUSED = { ...ACTIVE, phase: 'paused' };
    const WAITING = { ...ACTIVE, waiting: true };
    const THINKING = { ...ACTIVE, thinking: true };

    test('a minute later the next other sentence is sent with its style again, and when Zoom takes it so are the ones after it', async () => {
      const zoomSdk = fakeSdk();
      styleRefused(zoomSdk);
      const props = { zoomSdk, supported: true, did: null, timer: null, meetingKey: 'm-1' };
      const { rerender } = mount({ zoomSdk, inputs: THINKING });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      // within the minute: text only, one call each
      await settle(STYLE_RETRY_MS - 2 * COALESCE_MS);
      rerender({ ...props, inputs: PAUSED });
      await settle();
      expect(sets(zoomSdk).slice(2)).toEqual([{ text: 'Arlo is paused' }]);
      // the minute is over, and Zoom takes styles now
      zoomSdk.setDynamicIndicator.mockImplementation(async () => ({ message: 'Success' }));
      rerender({ ...props, inputs: WAITING });
      await settle();
      expect(sets(zoomSdk).slice(3)).toEqual([{ text: 'Arlo needs your OK', ...INDICATOR_STYLES.waiting }]);
      rerender({ ...props, inputs: PAUSED });
      await settle();
      expect(sets(zoomSdk).slice(4)).toEqual([{ text: 'Arlo is paused', ...INDICATOR_STYLES.paused }]);
      // what Zoom accepted with its style is not sent again
      await settle(STYLE_RETRY_MS * 2);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(5);
    });

    test('Zoom still refuses the style: one styled call per minute, and never for the sentence it was last refused for', async () => {
      const zoomSdk = fakeSdk();
      styleRefused(zoomSdk);
      const props = { zoomSdk, supported: true, did: null, timer: null, meetingKey: 'm-1' };
      const { rerender } = mount({ zoomSdk, inputs: THINKING });
      await settle();
      await settle(STYLE_RETRY_MS);
      rerender({ ...props, inputs: WAITING });
      await settle();
      expect(sets(zoomSdk).slice(2)).toEqual([
        { text: 'Arlo needs your OK', ...INDICATOR_STYLES.waiting },
        { text: 'Arlo needs your OK' },
      ]);
      // the next ones within the minute: text only
      rerender({ ...props, inputs: PAUSED });
      await settle();
      rerender({ ...props, inputs: THINKING });
      await settle();
      expect(sets(zoomSdk).slice(4)).toEqual([{ text: 'Arlo is paused' }, { text: 'Arlo is thinking…' }]);
      // a minute later, the sentence the style was last refused for: text only
      await settle(STYLE_RETRY_MS);
      rerender({ ...props, inputs: WAITING });
      await settle();
      expect(sets(zoomSdk).slice(6)).toEqual([{ text: 'Arlo needs your OK' }]);
      rerender({ ...props, inputs: PAUSED });
      await settle();
      expect(sets(zoomSdk).slice(7)).toEqual([{ text: 'Arlo is paused', ...INDICATOR_STYLES.paused }, { text: 'Arlo is paused' }]);
    });
  });

  describe('when the panel is seen again', () => {
    let visibility;
    const becomes = async (value, event = 'visibilitychange') => {
      visibility = value;
      await act(async () => { (event === 'pageshow' ? window : document).dispatchEvent(new Event(event)); });
    };
    beforeEach(() => {
      visibility = 'visible';
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
    });
    afterEach(() => { delete document.visibilityState; });

    test('the state of that moment is sent when it is not what Zoom last accepted', async () => {
      const zoomSdk = fakeSdk();
      const { rerender } = mount({ zoomSdk });
      await settle();
      // hidden, and Zoom refuses everything: given up
      await becomes('hidden');
      zoomSdk.setDynamicIndicator.mockRejectedValue(new Error('hidden'));
      rerender({ zoomSdk, supported: true, inputs: { ...ACTIVE, phase: 'paused' }, did: null, timer: null, meetingKey: 'm-1' });
      await settle();
      await settle(RETRY_MS * 5);
      const before = zoomSdk.setDynamicIndicator.mock.calls.length;
      zoomSdk.setDynamicIndicator.mockImplementation(async () => ({ message: 'Success' }));
      await becomes('hidden');
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(before);
      await becomes('visible');
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo is paused', ...INDICATOR_STYLES.paused });
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(before + 1);
      // what Zoom accepted is not sent again
      await becomes('hidden');
      await becomes('visible');
      await becomes('visible', 'pageshow');
      await settle(RETRY_MS * 5);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(before + 1);
    });

    test('a page shown again after it was hidden away sets the indicator again', async () => {
      const zoomSdk = fakeSdk();
      mount({ zoomSdk });
      await settle();
      await act(async () => { window.dispatchEvent(new Event('pagehide')); });
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      await becomes('visible', 'pageshow');
      expect(sets(zoomSdk)).toEqual([{ text: 'Arlo is transcribing' }, { text: 'Arlo is transcribing' }]);
    });

    test('nothing for a panel that holds no indicator, or without the API', async () => {
      const zoomSdk = fakeSdk();
      mount({ zoomSdk, inputs: { ...ACTIVE, startedHere: false } });
      const off = fakeSdk();
      mount({ zoomSdk: off, supported: false });
      await settle();
      await becomes('hidden');
      await becomes('visible');
      await becomes('visible', 'pageshow');
      for (const sdk of [zoomSdk, off]) {
        expect(sdk.setDynamicIndicator).not.toHaveBeenCalled();
        expect(sdk.removeDynamicIndicator).not.toHaveBeenCalled();
      }
    });
  });

  describe('what is reported of each call to Zoom', () => {
    const refusal = (code) => Object.assign(new Error('Danny Reyes said no'), { code });
    const withReport = (given = {}) => {
      const zoomSdk = fakeSdk();
      const report = vi.fn();
      const props = { zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1', report, ...given };
      const view = mount(props);
      const calls = (op) => report.mock.calls.map((call) => call[0]).filter((event) => event.op === op);
      return { zoomSdk, report, props, calls, ...view };
    };
    const SET = { op: 'set', styled: false, ok: true, code: null, lateMs: 0 };

    test('an accepted call, with and without a style, and which kind of sentence it was', async () => {
      const { props, rerender, calls } = withReport();
      await settle();
      expect(calls('set')).toEqual([{ ...SET, key: 'transcribing' }]);
      const states = [
        [{ ...ACTIVE, thinking: true }, null, 'thinking'],
        [{ ...ACTIVE, thinking: true, thinkingStep: 'Writing an answer' }, null, 'step'],
        [{ ...ACTIVE, task: 'Muting someone' }, null, 'step'],
        [{ ...ACTIVE, waiting: true }, null, 'waiting'],
        [{ ...ACTIVE, phase: 'paused' }, null, 'paused'],
        [ACTIVE, { id: 'a-1', tool: 'post_to_chat' }, 'did'],
      ];
      for (const [inputs, did, key] of states) {
        rerender({ ...props, inputs, did });
        await settle(MIN_TASK_MS + COALESCE_MS);
        expect(calls('set').at(-1)).toEqual({ ...SET, key, styled: true });
      }
      rerender({ ...props, inputs: ACTIVE, did: { id: 'a-1', tool: 'post_to_chat' }, unsure: { id: 'u-1' } });
      await settle();
      expect(calls('set').at(-1)).toEqual({ ...SET, key: 'unsure', styled: true });
    });

    test('a refused style and then the accepted text; a refusal of both; the error\'s code and never its words', async () => {
      const { zoomSdk, props, rerender, calls, report } = withReport({ inputs: { ...ACTIVE, waiting: true } });
      zoomSdk.setDynamicIndicator.mockImplementation(async (options) => {
        if ('textColor' in options) throw refusal(10202);
        return { message: 'Success' };
      });
      await settle();
      expect(calls('set')).toEqual([
        { ...SET, key: 'waiting', styled: true, ok: false, code: '10202' },
        { ...SET, key: 'waiting', styled: false },
      ]);

      const both = withReport({ inputs: { ...ACTIVE, waiting: true } });
      both.zoomSdk.setDynamicIndicator
        .mockRejectedValueOnce(refusal('80004'))
        .mockRejectedValueOnce(refusal('not a code'));
      await settle();
      expect(both.calls('set')).toEqual([
        { ...SET, key: 'waiting', styled: true, ok: false, code: '80004' },
        { ...SET, key: 'waiting', styled: false, ok: false, code: 'other' },
      ]);
      for (const code of [1234567, '12 34', undefined, { toString: () => '1' }, '١٢٣']) {
        both.zoomSdk.setDynamicIndicator.mockRejectedValueOnce(refusal(code)).mockRejectedValueOnce(refusal(code));
      }
      await settle(RETRY_MS * 5);
      rerender({ ...props, inputs: { ...ACTIVE, phase: 'paused' } });
      await settle();
      for (const event of [...report.mock.calls, ...both.report.mock.calls].map((call) => call[0])) {
        expect(JSON.stringify(event)).not.toMatch(/Danny|Arlo|said/);
        expect(event.code === null || event.code === 'other' || /^[0-9]{1,6}$/.test(event.code)).toBe(true);
      }
    });

    test('taking the indicator down, accepted and refused', async () => {
      const { zoomSdk, props, rerender, calls } = withReport();
      await settle();
      zoomSdk.removeDynamicIndicator.mockRejectedValueOnce(refusal('10099'));
      rerender({ ...props, inputs: { ...ACTIVE, phase: 'stopped' } });
      await settle();
      await settle(RETRY_MS);
      expect(calls('remove')).toEqual([
        { op: 'remove', key: 'none', styled: false, ok: false, code: '10099', lateMs: 0 },
        { op: 'remove', key: 'none', styled: false, ok: true, code: null, lateMs: 0 },
      ]);
    });

    test('"Timer" beside a countdown is its own kind', async () => {
      const timer = createIndicatorTimer();
      const { props, rerender, calls } = withReport({ timer, inputs: { ...ACTIVE, waiting: true } });
      await settle();
      timer.start(5);
      rerender({ ...props, timer, inputs: ACTIVE });
      await settle();
      expect(calls('set').at(-1)).toEqual({ ...SET, key: 'timer' });
      timer.end('closed');
    });

    test('how late the timer that sent it fired', async () => {
      const { props, rerender, calls } = withReport();
      await settle();
      rerender({ ...props, inputs: { ...ACTIVE, waiting: true } });
      // a hidden webview: the clock went on, the timer did not fire
      vi.setSystemTime(Date.now() + 42 * 1000);
      await settle();
      expect(calls('set').at(-1)).toEqual({ ...SET, key: 'waiting', styled: true, lateMs: 42 * 1000 });
      rerender({ ...props, inputs: ACTIVE });
      vi.setSystemTime(Date.now() + 3 * 60 * 60 * 1000);
      await settle();
      expect(calls('set').at(-1).lateMs).toBe(600000);
    });

    test('whether this panel holds the indicator, when that changes and not otherwise', async () => {
      const { props, rerender, calls } = withReport({ holder: 'here' });
      const HOLDER = { op: 'holder', key: 'none', styled: false, ok: true, code: null, lateMs: 0 };
      await settle();
      expect(calls('holder')).toEqual([{ ...HOLDER, holds: true, supported: true, phase: 'active', startedHere: 'here', guest: false }]);
      // what Arlo is doing changes nothing about who holds it
      rerender({ ...props, holder: 'here', inputs: { ...ACTIVE, thinking: true } });
      rerender({ ...props, holder: 'here', inputs: { ...ACTIVE } });
      await settle();
      expect(calls('holder')).toHaveLength(1);
      rerender({ ...props, holder: 'server', inputs: { ...ACTIVE, phase: 'paused' } });
      rerender({ ...props, holder: 'no', inputs: { ...ACTIVE, phase: 'Danny Reyes', startedHere: false, guest: true } });
      rerender({ ...props, holder: 'Danny Reyes', supported: false, inputs: { ...ACTIVE, phase: 'stopped', startedHere: false } });
      await settle();
      expect(calls('holder').slice(1)).toEqual([
        { ...HOLDER, holds: true, supported: true, phase: 'paused', startedHere: 'server', guest: false },
        { ...HOLDER, holds: false, supported: true, phase: 'other', startedHere: 'no', guest: true },
        { ...HOLDER, holds: false, supported: false, phase: 'stopped', startedHere: 'no', guest: false },
      ]);
    });

    test('a report that throws changes nothing, and none is needed', async () => {
      const zoomSdk = fakeSdk();
      mount({ zoomSdk, report: () => { throw new Error('no'); } });
      await settle();
      expect(sets(zoomSdk)).toEqual([{ text: 'Arlo is transcribing' }]);
    });
  });

  describe('calls that end late, out of order or not at all', () => {
    const texts = (sdk) => sets(sdk).map((options) => options.text);
    const base = (zoomSdk) => ({ zoomSdk, supported: true, inputs: ACTIVE, did: null, timer: null, meetingKey: 'm-1' });
    const refusal = () => Object.assign(new Error('refused'), { code: '10202' });
    const accepts = (zoomSdk) => zoomSdk.setDynamicIndicator.mockImplementation(async () => ({ message: 'Success' }));
    const MUTED = { id: 'a-1', tool: 'mute_everyone' };
    const THINKING = { ...ACTIVE, thinking: true };
    const PAUSED = { ...ACTIVE, phase: 'paused' };
    /** Zoom answers a call only when the test says so: one entry per call, in order. */
    function held(zoomSdk) {
      const answers = [];
      zoomSdk.setDynamicIndicator.mockImplementation(() => new Promise((resolve, reject) => {
        answers.push({ accept: () => resolve({ message: 'Success' }), refuse: () => reject(refusal()) });
      }));
      return answers;
    }
    /** Time passes in steps, so that what a timer changed is rendered before the next one fires. */
    const pass = async (ms) => { for (let passed = 0; passed < ms; passed += 50) await settle(Math.min(50, ms - passed)); };
    const answer = async (run) => { await act(async () => { run(); await vi.advanceTimersByTimeAsync(0); }); };
    const fire = async (target, event) => { await act(async () => { target.dispatchEvent(new Event(event)); }); };
    beforeEach(() => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    });
    afterEach(() => { delete document.visibilityState; });

    test('the page is hidden away while Zoom has not answered: the answer that comes later sets nothing, until the page is shown again', async () => {
      const zoomSdk = fakeSdk();
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      const answers = held(zoomSdk);
      rerender({ ...base(zoomSdk), inputs: THINKING });
      await settle();
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Arlo is thinking…']);
      await fire(window, 'pagehide');
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      await answer(answers[0].accept);
      await pass(RETRY_MS * 5);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      // seen again without a `pageshow`: still nothing
      await fire(document, 'visibilitychange');
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      accepts(zoomSdk);
      await fire(window, 'pageshow');
      expect(texts(zoomSdk).slice(2)).toEqual(['Arlo is thinking…']);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('the page is hidden away while what Arlo did shows: nothing is set when its four seconds end, until the page is shown again', async () => {
      const zoomSdk = fakeSdk();
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      rerender({ ...base(zoomSdk), did: MUTED });
      await pass(1500);
      await fire(window, 'pagehide');
      expect(zoomSdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
      await pass(DID_MS + RETRY_MS);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Arlo muted everyone']);
      await fire(window, 'pageshow');
      expect(texts(zoomSdk).slice(2)).toEqual(['Arlo is transcribing']);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('what Arlo did that Zoom refused three times is dropped once its first four seconds are over, and not sent when the panel is seen again', async () => {
      const zoomSdk = fakeSdk();
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      zoomSdk.setDynamicIndicator.mockRejectedValue(refusal());
      rerender({ ...base(zoomSdk), did: MUTED });
      // refused 250, 2250 and 4250 ms after it arrived, each time the style and then the text alone
      await pass(COALESCE_MS + 2 * RETRY_MS);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(7);
      accepts(zoomSdk);
      await pass(14000 - COALESCE_MS - 2 * RETRY_MS);
      await fire(document, 'visibilitychange');
      await pass(DID_MS);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(7);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('what Arlo did is not sent by a timer that fires after its time is over', async () => {
      const zoomSdk = fakeSdk();
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      rerender({ ...base(zoomSdk), did: MUTED });
      // a hidden webview: the clock went on 20 seconds, and the coalescing timer fires before the moment's own
      vi.setSystemTime(Date.now() + 20 * 1000);
      await settle();
      await pass(RETRY_MS);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing']);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('what Arlo did is not sent when the panel is seen again after its time is over', async () => {
      const zoomSdk = fakeSdk();
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      zoomSdk.setDynamicIndicator.mockRejectedValueOnce(refusal()).mockRejectedValueOnce(refusal());
      rerender({ ...base(zoomSdk), did: MUTED });
      await settle();
      // refused once, and the next try waits; the clock goes on 20 seconds before any timer fires
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      vi.setSystemTime(Date.now() + 20 * 1000);
      await fire(document, 'visibilitychange');
      await pass(RETRY_MS * 2);
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Arlo muted everyone', 'Arlo muted everyone']);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('what Arlo did, accepted by Zoom while Arlo was thinking again, is shown afterwards for the rest of its four seconds and not four more', async () => {
      const zoomSdk = fakeSdk();
      const { rerender, unmount } = mount({ zoomSdk });
      await settle();
      const from = Date.now();
      const calls = [];
      let accept;
      zoomSdk.setDynamicIndicator.mockImplementation((options) => {
        calls.push([options.text, Date.now() - from]);
        if (calls.length > 1) return Promise.resolve({ message: 'Success' });
        return new Promise((resolve) => { accept = () => resolve({ message: 'Success' }); });
      });
      rerender({ ...base(zoomSdk), did: MUTED });
      await pass(300);
      rerender({ ...base(zoomSdk), inputs: THINKING, did: MUTED });
      await pass(350);
      // Zoom accepts it 650 ms after it arrived: its four seconds count from here
      await answer(accept);
      await pass(2000 - 650);
      rerender({ ...base(zoomSdk), did: MUTED });
      await pass(6000);
      expect(calls).toEqual([
        ['Arlo muted everyone', COALESCE_MS],
        ['Arlo is thinking…', 650],
        ['Arlo muted everyone', 2000 + COALESCE_MS],
        ['Arlo is transcribing', 650 + DID_MS + COALESCE_MS],
      ]);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('Zoom answers every call after seven and a half seconds: the state is sent three times and then left', async () => {
      const zoomSdk = fakeSdk();
      zoomSdk.setDynamicIndicator.mockImplementation(() => new Promise((resolve) => {
        setTimeout(() => resolve({ message: 'Success' }), 7500);
      }));
      const report = vi.fn();
      const { unmount } = mount({ zoomSdk, report });
      await pass(60 * 1000);
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(3);
      // each call is reported twice: not answered after five seconds, and accepted when the answer came
      expect(report.mock.calls.map((call) => call[0]).filter((event) => event.op === 'set').map((event) => event.ok)).toEqual([
        false, true, false, true, false, true,
      ]);
      unmount();
      expect(vi.getTimerCount()).toBe(0);
    });

    test('a minute after a refused style Zoom refuses the style and the text too: still one styled call for that minute', async () => {
      const zoomSdk = fakeSdk();
      zoomSdk.setDynamicIndicator.mockImplementation(async (options) => {
        if ('textColor' in options) throw refusal();
        return { message: 'Success' };
      });
      const { rerender } = mount({ zoomSdk, inputs: THINKING });
      await settle();
      expect(zoomSdk.setDynamicIndicator).toHaveBeenCalledTimes(2);
      await pass(STYLE_RETRY_MS);
      zoomSdk.setDynamicIndicator.mockRejectedValue(refusal());
      rerender({ ...base(zoomSdk), inputs: { ...ACTIVE, waiting: true } });
      await settle();
      await pass(RETRY_MS * 5);
      // three tries: the first with the style and then the text alone, the two after it the text alone
      const tries = sets(zoomSdk).slice(2);
      expect(tries.filter((options) => 'textColor' in options)).toHaveLength(1);
      expect(tries).toHaveLength(4);
    });

    test('a call that was overtaken and is answered after the newer one says nothing of what Zoom shows: the state is sent again', async () => {
      const zoomSdk = fakeSdk();
      const { rerender } = mount({ zoomSdk });
      await settle();
      const answers = held(zoomSdk);
      rerender({ ...base(zoomSdk), did: MUTED });
      await settle();
      // "paused" does not wait for the answer
      rerender({ ...base(zoomSdk), inputs: PAUSED, did: MUTED });
      await settle();
      expect(texts(zoomSdk)).toEqual(['Arlo is transcribing', 'Arlo muted everyone', 'Arlo is paused']);
      await answer(answers[1].accept);
      // the stream runs again, and the older call is answered last
      rerender({ ...base(zoomSdk), did: MUTED });
      await pass(100);
      await answer(answers[0].accept);
      await settle();
      expect(texts(zoomSdk).slice(3)).toEqual(['Arlo muted everyone']);
    });

    test('the text alone of an older call, accepted after a newer call went through with its style, does not turn styles off', async () => {
      const zoomSdk = fakeSdk();
      const { rerender } = mount({ zoomSdk });
      await settle();
      const answers = held(zoomSdk);
      rerender({ ...base(zoomSdk), inputs: THINKING });
      await settle();
      // the style is refused: the text alone is under way
      await answer(answers[0].refuse);
      expect(sets(zoomSdk).slice(1)).toEqual([{ text: 'Arlo is thinking…', ...INDICATOR_STYLES.thinking }, { text: 'Arlo is thinking…' }]);
      rerender({ ...base(zoomSdk), inputs: PAUSED });
      await settle();
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo is paused', ...INDICATOR_STYLES.paused });
      await answer(answers[2].accept);
      accepts(zoomSdk);
      await answer(answers[1].accept);
      rerender({ ...base(zoomSdk), inputs: { ...ACTIVE, waiting: true } });
      await settle();
      expect(sets(zoomSdk).at(-1)).toEqual({ text: 'Arlo needs your OK', ...INDICATOR_STYLES.waiting });
      for (const options of sets(zoomSdk).slice(3)) expect('textColor' in options).toBe(true);
    });
  });
});
