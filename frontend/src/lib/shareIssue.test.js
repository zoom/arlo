import { vi } from 'vitest';
import {
  SHARE_APP_GUESSES, SHARE_REFUSALS, shareRefusalMessage, startSharingApp, stopSharingApp, readShareAppEvent,
} from './shareIssue';

const refusal = (code) => Object.assign(new Error('Zoom says something that is never shown'), { code });

describe('startSharingApp', () => {
  test('asks Zoom to share the app, once, with the action and nothing else', async () => {
    const zoomSdk = { shareApp: vi.fn(async () => ({ message: 'Success' })) };
    expect(await startSharingApp(zoomSdk)).toEqual({ ok: true });
    expect(zoomSdk.shareApp).toHaveBeenCalledTimes(1);
    expect(zoomSdk.shareApp).toHaveBeenCalledWith({ action: 'start' });
  });

  test.each([
    [10023, SHARE_REFUSALS.disabled],
    ['10023', SHARE_REFUSALS.disabled],
    [10024, SHARE_REFUSALS.busy],
    [10059, SHARE_REFUSALS.busy],
    [10137, SHARE_REFUSALS.busy],
    ['10137', SHARE_REFUSALS.busy],
    [10018, SHARE_REFUSALS.other],
    [10025, SHARE_REFUSALS.other],
    [undefined, SHARE_REFUSALS.other],
    [{ toString: () => '10023' }, SHARE_REFUSALS.other],
  ])('Zoom refuses with code %s: the sentence for it, never Zoom\'s text', async (code, message) => {
    const zoomSdk = { shareApp: vi.fn(async () => { throw refusal(code); }) };
    expect(await startSharingApp(zoomSdk)).toEqual({ ok: false, message });
  });

  test('the sentences', () => {
    expect(SHARE_REFUSALS).toEqual({
      disabled: 'Screen sharing is turned off in this meeting.',
      busy: 'Stop the share that is running, then try again.',
      other: 'Zoom could not share Arlo.',
    });
  });

  test('a throw that is no error, and a client without the call: not shared', async () => {
    expect(await startSharingApp({ shareApp: vi.fn(async () => { throw 'no'; }) })).toEqual({ ok: false, message: SHARE_REFUSALS.other });
    expect(await startSharingApp({ shareApp: vi.fn(() => { throw null; }) })).toEqual({ ok: false, message: SHARE_REFUSALS.other });
    expect(await startSharingApp({})).toEqual({ ok: false, message: SHARE_REFUSALS.other });
    expect(await startSharingApp(undefined)).toEqual({ ok: false, message: SHARE_REFUSALS.other });
    expect(shareRefusalMessage(null)).toBe(SHARE_REFUSALS.other);
  });
});

describe('stopSharingApp', () => {
  afterEach(() => vi.useRealTimers());

  test('asks Zoom to stop, once', async () => {
    const zoomSdk = { shareApp: vi.fn(async () => ({ message: 'Success' })) };
    await stopSharingApp(zoomSdk);
    expect(zoomSdk.shareApp).toHaveBeenCalledTimes(1);
    expect(zoomSdk.shareApp).toHaveBeenCalledWith({ action: 'stop' });
  });

  test('a refusal, a throw and a client without the call are ignored', async () => {
    await expect(stopSharingApp({ shareApp: vi.fn(async () => { throw refusal(10025); }) })).resolves.toBeUndefined();
    await expect(stopSharingApp({ shareApp: vi.fn(() => { throw new Error('no'); }) })).resolves.toBeUndefined();
    await expect(stopSharingApp({})).resolves.toBeUndefined();
    await expect(stopSharingApp(null)).resolves.toBeUndefined();
  });

  test('a call that never answers does not hold the panel: it resolves when the wait is over', async () => {
    vi.useFakeTimers();
    const zoomSdk = { shareApp: vi.fn(() => new Promise(() => {})) };
    let done = false;
    stopSharingApp(zoomSdk).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(SHARE_APP_GUESSES.stopWaitMs - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(done).toBe(true);
  });
});

describe('readShareAppEvent: an undocumented payload, read as untrusted input', () => {
  test.each([
    [{ action: 'stop' }], [{ action: 'stopped' }], [{ action: 'end' }], [{ action: 'ended' }],
    [{ status: 'stop' }], [{ status: 'stopped' }], [{ status: 'end' }], [{ status: 'ended' }],
    [{ action: ' Stopped ' }], [{ action: 'STOP', timestamp: 1 }],
    // `action` is no text: `status` is read
    [{ action: 7, status: 'ended' }],
  ])('%j: the share stopped', (payload) => {
    expect(readShareAppEvent(payload)).toBe('stopped');
  });

  test.each([
    [{ action: 'start' }], [{ action: 'started' }], [{ status: 'sharing' }], [{ action: 'stopping soon' }], [{ action: '' }],
    // `action` is text and says something else: `status` is not asked
    [{ action: 'start', status: 'stopped' }],
    [{ action: null }], [{ action: ['stop'] }], [{ action: { toString: () => 'stop' } }], [{ state: 'stopped' }], [{}],
    ['stop'], [['stop']], [null], [undefined], [0], [true],
  ])('%j changes nothing', (payload) => {
    expect(readShareAppEvent(payload)).toBeNull();
  });
});

test('every assumption about shareApp is in one place', () => {
  expect(SHARE_APP_GUESSES).toMatchObject({
    start: 'start',
    stop: 'stop',
    disabledCodes: [10023],
    busyCodes: [10024, 10059, 10137],
    eventFields: ['action', 'status'],
    stoppedWords: ['stop', 'stopped', 'end', 'ended'],
  });
  expect(Object.isFrozen(SHARE_APP_GUESSES)).toBe(true);
});
