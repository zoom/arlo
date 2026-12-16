import { vi } from 'vitest';
import { SCREEN_SHARE_GUESSES, readShareScreenEvent, sharingScreenAfter, stopOwnScreenShare } from './screenShare';

// Whether this person shares their screen, as far as Zoom's onShareScreen
// event tells this panel, and the call that ends their share.

const ME = 'PARTICIPANT-UUID-1';
const event = (extra = {}) => ({ participantUUID: ME, timestamp: 1655142791, action: 'start', withSound: false, ...extra });

describe('readShareScreenEvent: Zoom\'s event, read as untrusted input', () => {
  test('this person started or stopped sharing', () => {
    expect(readShareScreenEvent(event(), ME)).toBe('mine_started');
    expect(readShareScreenEvent(event({ action: 'stop' }), ME)).toBe('mine_stopped');
  });

  test('someone else started or stopped sharing', () => {
    expect(readShareScreenEvent(event({ participantUUID: 'SOMEONE-ELSE' }), ME)).toBe('other_started');
    expect(readShareScreenEvent(event({ participantUUID: 'SOMEONE-ELSE', action: 'stop' }), ME)).toBe('other_stopped');
  });

  test('without this person\'s own id nobody\'s share is taken to be theirs', () => {
    for (const self of [null, undefined, '', 7, {}]) {
      expect(readShareScreenEvent(event(), self)).toBe('other_started');
      expect(readShareScreenEvent(event({ action: 'stop' }), self)).toBe('other_stopped');
    }
  });

  test.each([
    [null], [undefined], ['start'], [7], [true], [[event()]], [{}],
    [{ action: 'start' }], [event({ participantUUID: '' })], [event({ participantUUID: 7 })], [event({ participantUUID: null })],
    [event({ action: 'started' })], [event({ action: ' start' })], [event({ action: 'START' })], [event({ action: null })],
    [event({ action: ['stop'] })], [event({ action: { toString: () => 'stop' } })],
  ])('%j says nothing', (payload) => {
    expect(readShareScreenEvent(payload, ME)).toBeNull();
  });
});

describe('sharingScreenAfter: what the panel knows after an event', () => {
  test('this person\'s own start is a share; their own stop ends it', () => {
    expect(sharingScreenAfter(false, event(), ME)).toBe(true);
    expect(sharingScreenAfter(true, event(), ME)).toBe(true);
    expect(sharingScreenAfter(true, event({ action: 'stop' }), ME)).toBe(false);
    expect(sharingScreenAfter(false, event({ action: 'stop' }), ME)).toBe(false);
  });

  test('someone else starting to share is taken to end this person\'s share; their stop changes nothing', () => {
    expect(sharingScreenAfter(true, event({ participantUUID: 'SOMEONE-ELSE' }), ME)).toBe(false);
    expect(sharingScreenAfter(false, event({ participantUUID: 'SOMEONE-ELSE' }), ME)).toBe(false);
    expect(sharingScreenAfter(true, event({ participantUUID: 'SOMEONE-ELSE', action: 'stop' }), ME)).toBe(true);
    expect(sharingScreenAfter(false, event({ participantUUID: 'SOMEONE-ELSE', action: 'stop' }), ME)).toBe(false);
  });

  test('an event that says nothing changes nothing, and the answer is always a boolean', () => {
    expect(sharingScreenAfter(true, { action: 'stop' }, ME)).toBe(true);
    expect(sharingScreenAfter(false, null, ME)).toBe(false);
    expect(sharingScreenAfter('yes', null, ME)).toBe(false);
    expect(sharingScreenAfter(undefined, 'start', ME)).toBe(false);
  });
});

describe('stopOwnScreenShare', () => {
  test('calls stopShareScreen without arguments', async () => {
    const sdk = { stopShareScreen: vi.fn(async () => ({ message: 'Success' })) };
    await stopOwnScreenShare(sdk);
    expect(sdk.stopShareScreen.mock.calls).toEqual([[]]);
  });

  test('Zoom\'s refusal is the caller\'s to read: it rejects as Zoom did', async () => {
    const refusal = Object.assign(new Error('There is no ongoing screen share by this user.'), { code: 10189 });
    const sdk = { stopShareScreen: vi.fn(async () => { throw refusal; }) };
    await expect(stopOwnScreenShare(sdk)).rejects.toBe(refusal);
  });
});

test('every assumption about the share event is in one place', () => {
  expect(SCREEN_SHARE_GUESSES).toMatchObject({ otherStartEndsMine: true, resolvedIsStopped: true });
  expect(Object.isFrozen(SCREEN_SHARE_GUESSES)).toBe(true);
});
