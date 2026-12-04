import { vi } from 'vitest';
import { runArloAction, handsFor, HAND_TOOLS } from './arloActions';
import { MEETING_CONTROL_GUESSES, isRoomCount, zoomErrorCode } from './meetingControls';
import { createIndicatorTimer } from './indicatorTimer';
import { INDICATOR_GUESSES } from './dynamicIndicator';

// The rest of the meeting controls, as the panel runs them. Every call is held
// to Zoom's reference as read on 2026-12-04 (@zoom/appssdk v0.16.43); the
// quote each expectation rests on is beside it.

const yes = () => true;
const no = () => false;
const person = (screenName, participantUUID, role = 'attendee') => ({ screenName, participantUUID, participantId: '1', role });
const zoomError = (code) => Object.assign(new Error('Zoom said no'), { code });
const audioSdk = (participants = []) => ({
  getMeetingParticipants: vi.fn(async () => ({ participants })),
  toggleParticipantMediaAudio: vi.fn(async () => ({ message: 'Success' })),
});
const run = (sdk, tool, args, options = {}) => runArloAction(sdk, { tool, args }, { zoomRole: 'host', stillAllowed: yes, ...options });
// Whatever the server might send where nothing is asked with a tool
const NOT_EMPTY = [{ everyone: true }, { name: 'Ben' }, { participantUUIDs: ['u-1'] }, { audio: true }, [], [1], 'all', 5, true];

describe('the tools and their names', () => {
  test('the eight names, exactly as the server knows them', () => {
    expect(HAND_TOOLS).toMatchObject({
      unmute: 'unmute_participant',
      muteEveryone: 'mute_everyone',
      extendTimer: 'extend_timer',
      pauseArlo: 'pause_arlo',
      resumeArlo: 'resume_arlo',
      removeArlo: 'remove_arlo',
      createRooms: 'create_breakout_rooms',
      closeRooms: 'close_breakout_rooms',
    });
  });

  test('what is guessed about Zoom\'s API is in one place, and cannot be changed from elsewhere', () => {
    expect(Object.isFrozen(MEETING_CONTROL_GUESSES)).toBe(true);
    expect(MEETING_CONTROL_GUESSES.extendDurationPerMinute).toBe(INDICATOR_GUESSES.timerStartPerMinute);
  });

  test('a tool nobody knows: unsupported, and Zoom is not asked anything', async () => {
    const sdk = new Proxy({}, { get: (_target, name) => (name === 'then' ? undefined : vi.fn(() => { throw new Error(`called ${String(name)}`); })) });
    for (const tool of ['unmute_everyone', 'open_breakout_rooms', 'mute_all', 'toString', '__proto__', '', null, 5]) {
      expect(await run(sdk, tool, {})).toEqual({ ok: false, code: 'unsupported' });
    }
  });
});

describe('unmute_participant', () => {
  const unmute = (sdk, args, options) => run(sdk, 'unmute_participant', args, options);

  // "ToggleParticipantMediaAudioOptions: { audio: boolean; participants?: string[]; participantUUIDs?: string[] }",
  // "true = unmute, false = mute"
  test('the one person by that whole name is asked to unmute: their UUID alone, audio true', async () => {
    const sdk = audioSdk([person('Danny Lee', 'u-1'), person('Danny Park', 'u-2'), person('Ana', 'u-me', 'host')]);
    expect(await unmute(sdk, { name: '  danny   LEE ' }, { selfParticipantUUID: 'u-me' })).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio.mock.calls).toEqual([[{ participantUUIDs: ['u-1'], audio: true }]]);
    expect(await unmute(audioSdk([person('Bo Lee', 'u-2')]), { name: 'Bo Lee' }, { zoomRole: 'coHost' })).toEqual({ ok: true });
  });

  test('whatever is asked, the call is only ever "unmute" for exactly one person, and never for the caller', async () => {
    const people = [person('Danny Lee', 'u-1'), person('Danny Park', 'u-2'), person('Bo', 'u-3'), person('Bo', 'u-4'), person('Cy', ''), person('Ana', 'u-me', 'host')];
    const sdk = audioSdk(people);
    const asks = [
      { name: 'Danny Lee' }, { name: 'Danny' }, { name: 'Bo' }, { name: 'Cy' }, { name: 'Nobody' }, { name: '' }, { name: 'Ana' },
      { name: 'Danny Lee', audio: false }, { name: 'Danny Park', everyone: true, participantUUIDs: [] },
      { name: 'Danny Lee', participantUUIDs: ['u-2', 'u-3'] }, { name: ['Danny Lee', 'Danny Park'] }, { name: { toString: () => 'Danny Lee' } },
      { name: 5 }, { name: null }, { name: 'x'.repeat(101) }, {}, null, undefined, 'Danny Lee', ['Danny Lee'],
    ];
    for (const args of asks) await unmute(sdk, args, { selfParticipantUUID: 'u-me' });
    expect(sdk.toggleParticipantMediaAudio.mock.calls.length).toBeGreaterThan(0);
    sdk.toggleParticipantMediaAudio.mock.calls.forEach((call) => {
      expect(call).toHaveLength(1);
      expect(Object.keys(call[0]).sort()).toEqual(['audio', 'participantUUIDs']);
      expect(call[0].audio).toBe(true);
      expect(call[0].participantUUIDs).toEqual(['u-1']);
    });
  });

  test('arguments that are not exactly a name: unsupported, and the list of people is not read', async () => {
    const sdk = audioSdk([person('Danny Lee', 'u-1')]);
    for (const args of [
      { name: 'Danny Lee', audio: false }, { name: 'Danny Lee', participantUUIDs: [] }, { name: '' }, { name: '   ' }, { name: 5 },
      { name: ['Danny Lee'] }, { name: null }, { name: 'x'.repeat(101) }, {}, null, undefined, 'Danny Lee',
    ]) {
      expect(await unmute(sdk, args), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(sdk.getMeetingParticipants).not.toHaveBeenCalled();
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  // "Supported roles: Host, Co-Host"
  test('someone who is not the host or a co-host: not_allowed, the participants are not read', async () => {
    const sdk = audioSdk([person('Danny Lee', 'u-1')]);
    for (const zoomRole of ['attendee', 'panelist', 'cohost', 'Host', null, undefined]) {
      expect(await unmute(sdk, { name: 'Danny Lee' }, { zoomRole })).toEqual({ ok: false, code: 'not_allowed' });
    }
    expect(sdk.getMeetingParticipants).not.toHaveBeenCalled();
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('nobody by that name: not_found; a name that could be several people: several_match; nobody is asked', async () => {
    const sdk = audioSdk([person('Danny Lee', 'u-1'), person('Bo', 'u-3'), person('Bo', 'u-4')]);
    expect(await unmute(sdk, { name: 'Priya' })).toEqual({ ok: false, code: 'not_found' });
    expect(await unmute(sdk, { name: 'Lee' })).toEqual({ ok: false, code: 'not_found' });
    expect(await unmute(sdk, { name: 'Bo' })).toEqual({ ok: false, code: 'several_match' });
    expect(await unmute(sdk, { name: 'Danny' })).toEqual({ ok: false, code: 'several_match' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  // "The action doesn't affect the person initiating the request."; "10108 — Self participant is not allowed to include."
  test('the person whose panel this is: fails as not found, and Zoom is not asked', async () => {
    const sdk = audioSdk([person('Ana', 'u-me', 'host'), person('Danny Lee', 'u-1')]);
    expect(await unmute(sdk, { name: 'Ana' }, { selfParticipantUUID: 'u-me' })).toEqual({ ok: false, code: 'not_found' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('this panel may no longer act for Arlo once the list is there: not_allowed, nobody is asked', async () => {
    const sdk = audioSdk([person('Danny Lee', 'u-1')]);
    expect(await unmute(sdk, { name: 'Danny Lee' }, { stillAllowed: no })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await unmute(sdk, { name: 'Danny Lee' }, { stillAllowed: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('a client without the APIs: unsupported; Zoom refusing either call, or a list that is not one: sdk_error', async () => {
    expect(await unmute({ getMeetingParticipants: vi.fn() }, { name: 'Danny Lee' })).toEqual({ ok: false, code: 'unsupported' });
    expect(await unmute({ toggleParticipantMediaAudio: vi.fn() }, { name: 'Danny Lee' })).toEqual({ ok: false, code: 'unsupported' });
    const refused = audioSdk([person('Danny Lee', 'u-1')]);
    // "10109 — This participant didn't join audio."
    refused.toggleParticipantMediaAudio.mockRejectedValue(zoomError('10109'));
    expect(await unmute(refused, { name: 'Danny Lee' })).toEqual({ ok: false, code: 'sdk_error' });
    const noList = audioSdk();
    noList.getMeetingParticipants.mockRejectedValue(zoomError('10001'));
    expect(await unmute(noList, { name: 'Danny Lee' })).toEqual({ ok: false, code: 'sdk_error' });
    const odd = audioSdk();
    odd.getMeetingParticipants.mockResolvedValue({ participants: 'Danny Lee' });
    expect(await unmute(odd, { name: 'Danny Lee' })).toEqual({ ok: false, code: 'sdk_error' });
    expect(odd.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('nothing is logged: not the name asked for, not anyone\'s in the meeting, not Zoom\'s error', async () => {
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    const sdk = audioSdk([person('Danny Lee', 'u-1'), person('Bo', 'u-3'), person('Bo', 'u-4')]);
    await unmute(sdk, { name: 'Danny Lee' });
    await unmute(sdk, { name: 'Bo' });
    await unmute(sdk, { name: 'Priya Nobody' });
    sdk.toggleParticipantMediaAudio.mockRejectedValue(new Error('Could not unmute Danny Lee'));
    await unmute(sdk, { name: 'Danny Lee' });
    await run(sdk, 'mute_everyone', {});
    spies.forEach((spy) => expect(spy).not.toHaveBeenCalled());
    vi.restoreAllMocks();
  });
});

describe('mute_everyone', () => {
  const muteAll = (sdk, args = {}, options = {}) => run(sdk, 'mute_everyone', args, options);

  // "Target participants with specified participantUUIDs. If list is empty, all participants are muted or
  // unmuted based on the action specified." and "true = unmute, false = mute"
  test('the empty list and audio false, once; the list of people is not read', async () => {
    const sdk = audioSdk([person('Danny Lee', 'u-1')]);
    expect(await muteAll(sdk)).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio.mock.calls).toEqual([[{ participantUUIDs: [], audio: false }]]);
    expect(sdk.getMeetingParticipants).not.toHaveBeenCalled();
    expect(MEETING_CONTROL_GUESSES.everyoneIsTheEmptyList).toBe(true);
    for (const args of [undefined, null]) expect(await muteAll(audioSdk(), args)).toEqual({ ok: true });
    expect(await muteAll(audioSdk(), {}, { zoomRole: 'coHost' })).toEqual({ ok: true });
  });

  test('anything asked with it is something nobody approved: unsupported, Zoom is not asked', async () => {
    const sdk = audioSdk();
    for (const args of NOT_EMPTY) expect(await muteAll(sdk, args), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('never an unmute, whatever comes with the request', async () => {
    const sdk = audioSdk();
    for (const args of [{}, { audio: true }, { unmute: true }, null]) await muteAll(sdk, args);
    sdk.toggleParticipantMediaAudio.mock.calls.forEach((call) => expect(call).toEqual([{ participantUUIDs: [], audio: false }]));
  });

  test('not the host or a co-host, or no longer Arlo\'s panel: not_allowed; no API: unsupported; Zoom refuses: sdk_error', async () => {
    const sdk = audioSdk();
    expect(await muteAll(sdk, {}, { zoomRole: 'attendee' })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await muteAll(sdk, {}, { zoomRole: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await muteAll(sdk, {}, { stillAllowed: no })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await muteAll(sdk, {}, { stillAllowed: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
    expect(await muteAll({})).toEqual({ ok: false, code: 'unsupported' });
    // "10105 — Fail to mute or unmute all participants."
    sdk.toggleParticipantMediaAudio.mockRejectedValue(zoomError('10105'));
    expect(await muteAll(sdk)).toEqual({ ok: false, code: 'sdk_error' });
  });
});

describe('extend_timer', () => {
  const sdkWithExtend = () => ({
    setDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
    extendDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
  });
  const extend = (sdk, args, options = {}) => run(sdk, 'extend_timer', args, { indicatorTimer: createIndicatorTimer(), ...options });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // "extendDynamicIndicator(options: { extendDuration: number }): Promise<GeneralMessageResponse>"; the unit is
  // not on the page: the one the timer was started in (INDICATOR_GUESSES.timerStartPerMinute)
  test('adds the minutes to Zoom\'s countdown in the unit it was started in, and to the panel\'s own record', async () => {
    const sdk = sdkWithExtend();
    const indicatorTimer = createIndicatorTimer();
    indicatorTimer.start(5);
    vi.advanceTimersByTime(60 * 1000);
    expect(indicatorTimer.remainingSeconds()).toBe(240);
    expect(await extend(sdk, { minutes: 2 }, { indicatorTimer })).toEqual({ ok: true });
    expect(sdk.extendDynamicIndicator.mock.calls).toEqual([[{ extendDuration: 2 * INDICATOR_GUESSES.timerStartPerMinute }]]);
    expect(sdk.extendDynamicIndicator.mock.calls[0][0].extendDuration).toBe(120);
    // The end time and the countdown the panel sends with a status moved by the same two minutes
    expect(indicatorTimer.remainingSeconds()).toBe(360);
    vi.advanceTimersByTime(4 * 60 * 1000 + 30 * 1000);
    expect(indicatorTimer.running()).toBe(true);
    expect(indicatorTimer.remainingSeconds()).toBe(90);
    vi.advanceTimersByTime(90 * 1000 + INDICATOR_GUESSES.timerEndGraceMs);
    expect(indicatorTimer.running()).toBe(false);
    // Not started again: a countdown that is extended keeps running
    expect(sdk.setDynamicIndicator).not.toHaveBeenCalled();
  });

  test('no timer of this panel runs: not_running, and Zoom is not asked', async () => {
    const sdk = sdkWithExtend();
    const indicatorTimer = createIndicatorTimer();
    expect(await extend(sdk, { minutes: 5 }, { indicatorTimer })).toEqual({ ok: false, code: 'not_running' });
    indicatorTimer.start(1);
    vi.advanceTimersByTime(60 * 1000 + INDICATOR_GUESSES.timerEndGraceMs);
    expect(await extend(sdk, { minutes: 5 }, { indicatorTimer })).toEqual({ ok: false, code: 'not_running' });
    indicatorTimer.start(1);
    indicatorTimer.end('stopped');
    expect(await extend(sdk, { minutes: 5 }, { indicatorTimer })).toEqual({ ok: false, code: 'not_running' });
    expect(sdk.extendDynamicIndicator).not.toHaveBeenCalled();
    expect(indicatorTimer.running()).toBe(false);
  });

  test('the arguments are exactly { minutes }, a whole number from 1 to 60', async () => {
    const sdk = sdkWithExtend();
    const indicatorTimer = createIndicatorTimer();
    indicatorTimer.start(5);
    const refused = [
      {}, null, undefined, [], [5], 'minutes', 5,
      { minutes: 0 }, { minutes: -5 }, { minutes: 61 }, { minutes: 120 }, { minutes: 5.5 }, { minutes: '5' }, { minutes: 'five' }, { minutes: NaN },
      { minutes: Infinity }, { minutes: null }, { minutes: true }, { minutes: [5] }, { minutes: 1e21 },
      { minutes: 5, extendDuration: 9999 }, { minutes: 5, text: 'Buy now' }, { extendDuration: 300 }, { seconds: 300 },
    ];
    for (const args of refused) {
      expect(await extend(sdk, args, { indicatorTimer }), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(sdk.extendDynamicIndicator).not.toHaveBeenCalled();
    expect(indicatorTimer.remainingSeconds()).toBe(300);
    for (const minutes of [1, 60]) expect(await extend(sdk, { minutes }, { indicatorTimer })).toEqual({ ok: true });
    expect(sdk.extendDynamicIndicator.mock.calls.map((call) => call[0])).toEqual([{ extendDuration: 60 }, { extendDuration: 3600 }]);
    expect(indicatorTimer.remainingSeconds()).toBe(300 + 61 * 60);
  });

  test('Zoom refuses: sdk_error, and the panel\'s record is as it was', async () => {
    const sdk = sdkWithExtend();
    const indicatorTimer = createIndicatorTimer();
    const ended = vi.fn();
    indicatorTimer.onEnd(ended);
    indicatorTimer.start(5);
    sdk.extendDynamicIndicator.mockRejectedValue(zoomError('10001'));
    expect(await extend(sdk, { minutes: 10 }, { indicatorTimer })).toEqual({ ok: false, code: 'sdk_error' });
    expect(indicatorTimer.running()).toBe(true);
    expect(indicatorTimer.remainingSeconds()).toBe(300);
    expect(ended).not.toHaveBeenCalled();
    vi.advanceTimersByTime(5 * 60 * 1000 + INDICATOR_GUESSES.timerEndGraceMs);
    expect(ended.mock.calls).toEqual([['expired']]);
  });

  test('Zoom refuses after another timer was started meanwhile: the new timer is not made shorter', async () => {
    const sdk = sdkWithExtend();
    const indicatorTimer = createIndicatorTimer();
    indicatorTimer.start(5);
    sdk.extendDynamicIndicator.mockImplementation(async () => {
      // While Zoom answers, someone starts a timer again on this panel
      indicatorTimer.start(10);
      throw zoomError('10001');
    });
    expect(await extend(sdk, { minutes: 3 }, { indicatorTimer })).toEqual({ ok: false, code: 'sdk_error' });
    expect(indicatorTimer.running()).toBe(true);
    expect(indicatorTimer.remainingSeconds()).toBe(600);
  });

  test('the record is moved before Zoom is asked, so no status sent meanwhile cuts the countdown short', async () => {
    const sdk = sdkWithExtend();
    const indicatorTimer = createIndicatorTimer();
    indicatorTimer.start(5);
    sdk.extendDynamicIndicator.mockImplementation(async () => {
      expect(indicatorTimer.remainingSeconds()).toBe(600);
      return { message: 'Success' };
    });
    expect(await extend(sdk, { minutes: 5 }, { indicatorTimer })).toEqual({ ok: true });
    expect(sdk.extendDynamicIndicator).toHaveBeenCalledTimes(1);
  });

  test('not without the API or the panel\'s record, and not once this panel may no longer act for Arlo', async () => {
    const sdk = sdkWithExtend();
    const running = () => {
      const timer = createIndicatorTimer();
      timer.start(5);
      return timer;
    };
    expect(await extend({}, { minutes: 5 }, { indicatorTimer: running() })).toEqual({ ok: false, code: 'unsupported' });
    expect(await extend(sdk, { minutes: 5 }, { indicatorTimer: null })).toEqual({ ok: false, code: 'unsupported' });
    expect(await extend(sdk, { minutes: 5 }, { indicatorTimer: { start: () => true, end: () => {} } })).toEqual({ ok: false, code: 'unsupported' });
    const indicatorTimer = running();
    expect(await extend(sdk, { minutes: 5 }, { indicatorTimer, stillAllowed: no })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await extend(sdk, { minutes: 5 }, { indicatorTimer, stillAllowed: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(indicatorTimer.remainingSeconds()).toBe(300);
    expect(sdk.extendDynamicIndicator).not.toHaveBeenCalled();
  });

  test('anyone may: the timer is not the host\'s', async () => {
    const indicatorTimer = createIndicatorTimer();
    indicatorTimer.start(5);
    expect(await extend(sdkWithExtend(), { minutes: 5 }, { indicatorTimer, zoomRole: 'attendee' })).toEqual({ ok: true });
  });
});

describe('pause_arlo, resume_arlo and remove_arlo', () => {
  // `answered`: what the status line's code answers; true (Zoom took the request) unless given
  const stream = (status, ...answered) => {
    const answer = answered.length > 0 ? answered[0] : true;
    return {
      status: vi.fn(() => status),
      pause: vi.fn(async () => answer),
      resume: vi.fn(async () => answer),
      remove: vi.fn(async () => answer),
    };
  };
  const called = (arloStream) => ['pause', 'resume', 'remove'].filter((name) => arloStream[name].mock.calls.length > 0);

  test.each([
    ['pause_arlo', 'live', 'pause'],
    ['resume_arlo', 'paused', 'resume'],
    ['remove_arlo', 'live', 'remove'],
    ['remove_arlo', 'paused', 'remove'],
    ['remove_arlo', 'reconnecting', 'remove'],
  ])('%s while this panel\'s own stream is %s: the status line\'s own "%s", once, with nothing', async (tool, status, method) => {
    const arloStream = stream(status);
    expect(await run({}, tool, {}, { arloStream, zoomRole: 'attendee' })).toEqual({ ok: true });
    expect(called(arloStream)).toEqual([method]);
    expect(arloStream[method].mock.calls).toEqual([[]]);
  });

  test.each([
    ['pause_arlo', ['paused', 'reconnecting', null, 'others', 'left', undefined, true]],
    ['resume_arlo', ['live', 'reconnecting', null, 'others', 'left', undefined, true]],
    ['remove_arlo', [null, 'others', 'left', 'asking', 'returning', undefined, true]],
  ])('%s when this panel\'s stream is not in the state for it: unsupported, nothing is asked of Zoom', async (tool, statuses) => {
    for (const status of statuses) {
      const arloStream = stream(status);
      expect(await run({}, tool, {}, { arloStream }), String(status)).toEqual({ ok: false, code: 'unsupported' });
      expect(called(arloStream)).toEqual([]);
    }
  });

  test.each(['pause_arlo', 'resume_arlo', 'remove_arlo'])('%s: anything asked with it, or a panel that says nothing of its stream: unsupported', async (tool) => {
    const arloStream = stream(tool === 'resume_arlo' ? 'paused' : 'live');
    for (const args of NOT_EMPTY) expect(await run({}, tool, args, { arloStream }), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    expect(called(arloStream)).toEqual([]);
    for (const none of [null, undefined, {}, { status: () => 'live' }, 'live']) {
      expect(await run({}, tool, {}, { arloStream: none })).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(await run({}, tool, {})).toEqual({ ok: false, code: 'unsupported' });
  });

  test.each(['pause_arlo', 'resume_arlo', 'remove_arlo'])('%s: no longer Arlo\'s panel: not_allowed; Zoom did not take the request: sdk_error', async (tool) => {
    const status = tool === 'resume_arlo' ? 'paused' : 'live';
    const arloStream = stream(status);
    expect(await run({}, tool, {}, { arloStream, stillAllowed: no })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await run({}, tool, {}, { arloStream, stillAllowed: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(called(arloStream)).toEqual([]);
    for (const answer of [false, undefined, null, 'ok', 1]) {
      expect(await run({}, tool, {}, { arloStream: stream(status, answer) })).toEqual({ ok: false, code: 'sdk_error' });
    }
    const throwing = stream(status);
    ['pause', 'resume', 'remove'].forEach((name) => throwing[name].mockRejectedValue(new Error('no')));
    expect(await run({}, tool, {}, { arloStream: throwing })).toEqual({ ok: false, code: 'sdk_error' });
  });
});

describe('create_breakout_rooms', () => {
  const roomsSdk = () => ({
    createBreakoutRooms: vi.fn(async () => ({ rooms: [], state: 'closed' })),
    openBreakoutRooms: vi.fn(async () => ({ message: 'Success' })),
    closeBreakoutRooms: vi.fn(async () => ({ message: 'Success' })),
  });
  const create = (sdk, args, options) => run(sdk, 'create_breakout_rooms', args, options);

  // "CreateBreakoutRoomsOptions: { numberOfRooms: number; assign: BreakoutRoomAssignmentMethods; names?: string[] }",
  // "BreakoutRoomAssignmentMethods: "automatically" | "manually" | "participantsChoose"",
  // "openBreakoutRooms(): Promise<GeneralMessageResponse>"
  test('creates that many rooms, people assigned automatically, then opens them: in that order, with nothing else', async () => {
    const sdk = roomsSdk();
    const order = [];
    sdk.createBreakoutRooms.mockImplementation(async () => { order.push('create'); return { rooms: [] }; });
    sdk.openBreakoutRooms.mockImplementation(async () => { order.push('open'); return { message: 'Success' }; });
    expect(await create(sdk, { count: 4 })).toEqual({ ok: true });
    expect(sdk.createBreakoutRooms.mock.calls).toEqual([[{ numberOfRooms: 4, assign: 'automatically' }]]);
    expect(sdk.openBreakoutRooms.mock.calls).toEqual([[]]);
    expect(order).toEqual(['create', 'open']);
    expect(await create(roomsSdk(), { count: 1 }, { zoomRole: 'coHost' })).toEqual({ ok: true });
  });

  // "Amount of breakout rooms to create. Between 1 and 50."
  test('the arguments are exactly { count }, a whole number from 1 to 50', async () => {
    for (const count of [1, 2, 50]) expect(isRoomCount(count)).toBe(true);
    for (const count of [0, -1, 51, 4.5, '4', NaN, Infinity, null, undefined, true, [4], 1e21]) expect(isRoomCount(count)).toBe(false);
    const sdk = roomsSdk();
    const refused = [
      {}, null, undefined, [], [4], 'count', 4,
      { count: 0 }, { count: -1 }, { count: 51 }, { count: 4.5 }, { count: '4' }, { count: 'four' }, { count: NaN }, { count: Infinity },
      { count: null }, { count: true }, { count: [4] }, { count: 1e21 },
      { count: 4, names: ['Buy now'] }, { count: 4, assign: 'manually' }, { count: 4, numberOfRooms: 50 }, { numberOfRooms: 4 },
    ];
    for (const args of refused) {
      expect(await create(sdk, args), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(sdk.createBreakoutRooms).not.toHaveBeenCalled();
    expect(sdk.openBreakoutRooms).not.toHaveBeenCalled();
    await create(sdk, { count: 50 });
    expect(sdk.createBreakoutRooms).toHaveBeenCalledWith({ numberOfRooms: 50, assign: 'automatically' });
  });

  // "Supported roles: Host, Co-Host"
  test('not the host or a co-host, or no longer Arlo\'s panel: not_allowed; a client without both APIs: unsupported', async () => {
    const sdk = roomsSdk();
    expect(await create(sdk, { count: 4 }, { zoomRole: 'attendee' })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await create(sdk, { count: 4 }, { zoomRole: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await create(sdk, { count: 4 }, { stillAllowed: no })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await create(sdk, { count: 4 }, { stillAllowed: null })).toEqual({ ok: false, code: 'not_allowed' });
    const { openBreakoutRooms, ...cannotOpen } = roomsSdk();
    expect(typeof openBreakoutRooms).toBe('function');
    expect(await create(cannotOpen, { count: 4 })).toEqual({ ok: false, code: 'unsupported' });
    expect(cannotOpen.createBreakoutRooms).not.toHaveBeenCalled();
    expect(await create({ openBreakoutRooms: vi.fn() }, { count: 4 })).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.createBreakoutRooms).not.toHaveBeenCalled();
  });

  // "10095 — The count is over the max count.", "10097 — Create Breakout Room failed."
  test('Zoom does not create them: sdk_error, and nothing is opened', async () => {
    for (const code of ['10095', '10096', '10097', '10122', undefined]) {
      const sdk = roomsSdk();
      sdk.createBreakoutRooms.mockRejectedValue(zoomError(code));
      expect(await create(sdk, { count: 4 })).toEqual({ ok: false, code: 'sdk_error' });
      expect(sdk.openBreakoutRooms).not.toHaveBeenCalled();
    }
  });

  // "10100 — Start Breakout Rooms failed."
  test('created but not opened: not_opened, and the rooms are not created a second time', async () => {
    for (const failure of [zoomError('10100'), zoomError(undefined), new Error('no'), 'no', null]) {
      const sdk = roomsSdk();
      sdk.openBreakoutRooms.mockRejectedValue(failure);
      expect(await create(sdk, { count: 4 })).toEqual({ ok: false, code: 'not_opened' });
      expect(sdk.createBreakoutRooms).toHaveBeenCalledTimes(1);
      expect(sdk.openBreakoutRooms).toHaveBeenCalledTimes(1);
    }
  });

  test('this panel stopped being Arlo\'s while Zoom created them: they are not opened, not_opened', async () => {
    const sdk = roomsSdk();
    let allowed = true;
    sdk.createBreakoutRooms.mockImplementation(async () => { allowed = false; return { rooms: [] }; });
    expect(await create(sdk, { count: 4 }, { stillAllowed: () => allowed })).toEqual({ ok: false, code: 'not_opened' });
    expect(sdk.openBreakoutRooms).not.toHaveBeenCalled();
  });

  // "10121 — Breakout Rooms are already open."
  test('Zoom says the rooms are already open: they are open, so it is done (a guess, in MEETING_CONTROL_GUESSES)', async () => {
    const sdk = roomsSdk();
    sdk.openBreakoutRooms.mockRejectedValue(zoomError(10121));
    expect(MEETING_CONTROL_GUESSES.alreadyOpenIsOpened).toBe(true);
    expect(await create(sdk, { count: 4 })).toEqual({ ok: true });
  });
});

describe('close_breakout_rooms', () => {
  const roomsSdk = () => ({ closeBreakoutRooms: vi.fn(async () => ({ message: 'Success' })) });
  const close = (sdk, args = {}, options = {}) => run(sdk, 'close_breakout_rooms', args, options);

  // "closeBreakoutRooms(): Promise<GeneralMessageResponse>"
  test('Zoom\'s closeBreakoutRooms, once, with nothing', async () => {
    const sdk = roomsSdk();
    expect(await close(sdk)).toEqual({ ok: true });
    expect(sdk.closeBreakoutRooms.mock.calls).toEqual([[]]);
    expect(await close(roomsSdk(), null, { zoomRole: 'coHost' })).toEqual({ ok: true });
  });

  // "10092 — Breakout Rooms are not open."
  test('Zoom\'s error 10092, as a number or as text: not_running', async () => {
    for (const code of [10092, '10092']) {
      const sdk = roomsSdk();
      sdk.closeBreakoutRooms.mockRejectedValue(zoomError(code));
      expect(await close(sdk)).toEqual({ ok: false, code: 'not_running' });
    }
  });

  // "10101 — End Breakout Rooms failed."
  test('any other refusal: sdk_error', async () => {
    for (const failure of [zoomError('10101'), zoomError('100920'), zoomError(undefined), zoomError({ toString: () => '10092' }), new Error('10092'), '10092', null]) {
      const sdk = roomsSdk();
      sdk.closeBreakoutRooms.mockRejectedValue(failure);
      expect(await close(sdk)).toEqual({ ok: false, code: 'sdk_error' });
    }
  });

  test('anything asked with it: unsupported; not the host or a co-host, or no longer Arlo\'s panel: not_allowed; no API: unsupported', async () => {
    const sdk = roomsSdk();
    for (const args of NOT_EMPTY) expect(await close(sdk, args), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    expect(await close(sdk, {}, { zoomRole: 'attendee' })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await close(sdk, {}, { zoomRole: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await close(sdk, {}, { stillAllowed: no })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await close(sdk, {}, { stillAllowed: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await close({})).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.closeBreakoutRooms).not.toHaveBeenCalled();
  });
});

describe('Zoom\'s error code', () => {
  test('a number or digits as text, read as text; anything else is no code', () => {
    expect(zoomErrorCode({ code: 10092 })).toBe('10092');
    expect(zoomErrorCode({ code: '10121' })).toBe('10121');
    for (const value of [null, undefined, 'x', 5, {}, { code: null }, { code: {} }, { code: '10092 ' }, { code: 1.5 }, { code: -1 }, { code: 'abc' }, { code: '1'.repeat(11) }]) {
      expect(zoomErrorCode(value)).toBeNull();
    }
  });
});

describe('handsFor: the meeting controls a panel announces', () => {
  const audio = { muteSupported: true, muteEveryoneSupported: true };
  const rooms = { createRoomsSupported: true, closeRoomsSupported: true };

  test('unmuting and muting everyone: a host or co-host whose client has the APIs, nobody else', () => {
    expect(handsFor({ ...audio, zoomRole: 'host' })).toEqual(['mute_participant', 'unmute_participant', 'mute_everyone']);
    expect(handsFor({ ...audio, zoomRole: 'coHost' })).toEqual(['mute_participant', 'unmute_participant', 'mute_everyone']);
    for (const zoomRole of ['attendee', 'panelist', 'cohost', null, undefined]) expect(handsFor({ ...audio, zoomRole })).toEqual([]);
    // Muting everyone needs no list of people; unmuting one person does
    expect(handsFor({ muteEveryoneSupported: true, zoomRole: 'host' })).toEqual(['mute_everyone']);
    expect(handsFor({ muteSupported: true, zoomRole: 'host' })).toEqual(['mute_participant', 'unmute_participant']);
    for (const value of [false, undefined, 'yes', 1]) expect(handsFor({ muteEveryoneSupported: value, zoomRole: 'host' })).toEqual([]);
  });

  test('adding time to a timer: like stopping one, for anyone, when the client also took extendDynamicIndicator', () => {
    expect(handsFor({ indicatorSupported: true, extendTimerSupported: true, zoomRole: 'attendee' })).toEqual(['set_timer', 'stop_timer', 'extend_timer']);
    expect(handsFor({ indicatorSupported: true, extendTimerSupported: true, zoomRole: 'host' })).toEqual(['set_timer', 'stop_timer', 'extend_timer']);
    expect(handsFor({ indicatorSupported: true, zoomRole: 'host' })).toEqual(['set_timer', 'stop_timer']);
    expect(handsFor({ extendTimerSupported: true, zoomRole: 'host' })).toEqual([]);
    for (const value of [false, undefined, 'yes', 1]) {
      expect(handsFor({ indicatorSupported: true, extendTimerSupported: value, zoomRole: 'host' })).toEqual(['set_timer', 'stop_timer']);
    }
  });

  test('breakout rooms: a host or co-host, each tool with its own capability', () => {
    expect(handsFor({ ...rooms, zoomRole: 'host' })).toEqual(['create_breakout_rooms', 'close_breakout_rooms']);
    expect(handsFor({ ...rooms, zoomRole: 'coHost' })).toEqual(['create_breakout_rooms', 'close_breakout_rooms']);
    for (const zoomRole of ['attendee', 'panelist', null, undefined]) expect(handsFor({ ...rooms, zoomRole })).toEqual([]);
    expect(handsFor({ createRoomsSupported: true, zoomRole: 'host' })).toEqual(['create_breakout_rooms']);
    expect(handsFor({ closeRoomsSupported: true, zoomRole: 'host' })).toEqual(['close_breakout_rooms']);
    for (const value of [false, undefined, 'yes', 1]) {
      expect(handsFor({ createRoomsSupported: value, closeRoomsSupported: value, zoomRole: 'host' })).toEqual([]);
    }
  });

  test('pausing, resuming and removing Arlo: by what this panel\'s own stream does now, whatever the Zoom role', () => {
    for (const zoomRole of ['host', 'coHost', 'attendee', null]) {
      expect(handsFor({ ownStream: 'live', zoomRole })).toEqual(['pause_arlo', 'remove_arlo']);
      expect(handsFor({ ownStream: 'paused', zoomRole })).toEqual(['resume_arlo', 'remove_arlo']);
      expect(handsFor({ ownStream: 'reconnecting', zoomRole })).toEqual(['remove_arlo']);
      for (const ownStream of [null, undefined, 'others', 'left', 'asking', 'returning', true, 'LIVE']) {
        expect(handsFor({ ownStream, zoomRole })).toEqual([]);
      }
    }
  });

  test('a host whose client has everything, with a stream of their own: nineteen names, under the twenty-four the server takes', () => {
    const all = {
      chatSupported: true, waitingRoomSupported: true, invitationSupported: true, reactionSupported: true, muteSupported: true,
      openUrlSupported: true, githubRepo: 'acme/arlo-app', zoomDocsEnabled: true, indicatorSupported: true, collaborateSupported: true,
      endCollaborateSupported: true, stopShareSupported: true, muteEveryoneSupported: true, extendTimerSupported: true,
      createRoomsSupported: true, closeRoomsSupported: true,
    };
    const first = [
      'post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'send_reaction', 'mute_participant', 'open_issue', 'open_doc',
      'set_timer', 'stop_timer', 'open_notes_for_everyone', 'close_notes_for_everyone', 'stop_screen_share',
      'unmute_participant', 'mute_everyone', 'extend_timer', 'create_breakout_rooms', 'close_breakout_rooms',
    ];
    expect(handsFor({ ...all, ownStream: 'live', zoomRole: 'host' })).toEqual([...first, 'pause_arlo', 'remove_arlo']);
    expect(handsFor({ ...all, ownStream: 'paused', zoomRole: 'host' })).toEqual([...first, 'resume_arlo', 'remove_arlo']);
    expect(handsFor({ ...all, ownStream: null, zoomRole: 'host' })).toEqual(first);
    // Every tool there is: twenty names, and pausing and resuming are never announced together
    expect(new Set(Object.values(HAND_TOOLS)).size).toBe(20);
    expect(Object.values(HAND_TOOLS).length).toBeLessThanOrEqual(24);
    expect(handsFor({ ...all, ownStream: 'live', zoomRole: 'attendee' })).toEqual([
      'post_to_chat', 'invite_everyone', 'send_reaction', 'open_issue', 'open_doc', 'set_timer', 'stop_timer',
      'open_notes_for_everyone', 'close_notes_for_everyone', 'stop_screen_share', 'extend_timer', 'pause_arlo', 'remove_arlo',
    ]);
  });
});
