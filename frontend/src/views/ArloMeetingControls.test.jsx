import { screen, waitFor, act } from '@testing-library/react';
import { vi } from 'vitest';
import { indicatorTimer } from '../lib/indicatorTimer';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath, ARLO_ABSENT,
} from '../test/harness';

// The meeting controls of 2026-12-04 through the real app in a fake meeting:
// what an owner's panel announces about its own stream as that changes, and
// each tool run from an `arlo.action` to the result the server is told. The
// tools one by one, with every refusal: lib/meetingControls.test.js.

const OWNER = { present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true };
const A1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const A2 = 'aaaaaaaa-2222-4222-8222-222222222222';
const A3 = 'aaaaaaaa-3333-4333-8333-333333333333';
const STREAM_TOOLS = ['pause_arlo', 'resume_arlo', 'remove_arlo'];

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const hands = () => server().sent.filter((message) => message.type === 'arlo.hands');
const lastHands = () => hands().at(-1)?.payload;
/** Of what the panel last announced, the tools that are about its own stream. */
const streamTools = () => (lastHands()?.can ?? []).filter((tool) => STREAM_TOOLS.includes(tool));
const results = (fetchMock) => fetchMock.mock.calls
  .filter(([url, init]) => String(url).startsWith(arloPath('actions/')) && init?.method === 'POST')
  .map(([url, init]) => ({ actionId: String(url).split('/').at(-2), body: JSON.parse(init.body) }));
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });

async function openAsOwner({ sdk, state = OWNER, routes = {}, started = true } = {}) {
  const fetchMock = mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }), ...routes });
  const result = renderInMeeting({ sdk });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.subscribed());
  if (started) await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  await waitFor(() => expect(hands().length).toBeGreaterThan(0));
  return { ...result, fetchMock };
}
/** Run one action on the panel and give back what it told the server. */
async function ran(fetchMock, actionId, tool, args, count = 1) {
  await send(serverMessage.action({ actionId, tool, args }));
  await waitFor(() => expect(results(fetchMock)).toHaveLength(count));
  return results(fetchMock).at(-1).body;
}

afterEach(() => {
  indicatorTimer.end('closed');
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHarness();
});

describe('what a panel announces about its own stream', () => {
  test('live and not paused: pause and remove; paused: resume and remove; resumed: pause again. Announced at each change', async () => {
    await openAsOwner();
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    const before = hands().length;

    await send(serverMessage.arloState({ ...OWNER, myStreamPaused: true }));
    await waitFor(() => expect(streamTools()).toEqual(['resume_arlo', 'remove_arlo']));
    expect(hands()).toHaveLength(before + 1);

    await send(serverMessage.arloState({ ...OWNER, myStreamPaused: false }));
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    expect(hands()).toHaveLength(before + 2);
    // Nothing else of the announcement moved with it
    expect(hands().at(-1).payload).toEqual({ ...hands().at(-3).payload });
  });

  test('another owner\'s pause, or the meeting\'s, is not this person\'s: their own stream is still theirs to pause', async () => {
    await openAsOwner({ state: { ...OWNER, paused: true, myStreamPaused: false } });
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
  });

  test('an owner whose own stream has stopped, while another person\'s keeps Arlo here: none of the three', async () => {
    await openAsOwner({ state: { ...OWNER, myStreamLive: false } });
    await waitFor(() => expect(lastHands()?.can).toContain('post_to_chat'));
    await settle();
    expect(streamTools()).toEqual([]);
  });

  test('the stream stops: the three go, and the rest of what the panel can do stays', async () => {
    await openAsOwner();
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    const rest = lastHands().can.filter((tool) => !STREAM_TOOLS.includes(tool));
    await send(serverMessage.status('rtms_stopped'));
    await send(serverMessage.arloState({ ...OWNER, present: false, myStreamLive: false }));
    await waitFor(() => expect(streamTools()).toEqual([]));
    expect(lastHands().can).toEqual(rest);
    expect(lastHands().zoomRole).toBe('host');
  });

  test('the stream has connection trouble: it can still be removed, not paused or resumed', async () => {
    await openAsOwner();
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    await send(serverMessage.status('rtms_interrupted'));
    await waitFor(() => expect(screen.getByText('Reconnecting…')).toBeInTheDocument());
    await waitFor(() => expect(streamTools()).toEqual(['remove_arlo']));
  });

  test('never more than twenty-four names, and what the status line offers is what is announced', async () => {
    await openAsOwner();
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    expect(lastHands().can.length).toBeLessThanOrEqual(24);
    expect(new Set(lastHands().can).size).toBe(lastHands().can.length);
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove Arlo' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
  });
});

describe('pause, resume and remove Arlo, asked by Arlo', () => {
  test('pause_arlo: Zoom\'s pauseRTMS for this stream, once, and done', async () => {
    const sdk = createZoomSdk();
    const { fetchMock } = await openAsOwner({ sdk });
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    expect(await ran(fetchMock, A1, 'pause_arlo', {})).toEqual({ ok: true });
    // "pauseRTMS(): Promise<GeneralMessageResponse>": no options
    expect(sdk.pauseRTMS.mock.calls).toEqual([[]]);
    expect(sdk.stopRTMS).not.toHaveBeenCalled();
    expect(sdk.resumeRTMS).not.toHaveBeenCalled();
  });

  test('resume_arlo while the server says this stream is paused: Zoom\'s resumeRTMS, once, and done', async () => {
    const sdk = createZoomSdk();
    const { fetchMock } = await openAsOwner({ sdk, state: { ...OWNER, myStreamPaused: true } });
    await waitFor(() => expect(streamTools()).toEqual(['resume_arlo', 'remove_arlo']));
    expect(await ran(fetchMock, A1, 'resume_arlo', {})).toEqual({ ok: true });
    expect(sdk.resumeRTMS.mock.calls).toEqual([[]]);
    expect(sdk.pauseRTMS).not.toHaveBeenCalled();
  });

  test('asked for what this stream is not in the state for: unsupported, and Zoom is not asked', async () => {
    const sdk = createZoomSdk();
    const { fetchMock } = await openAsOwner({ sdk });
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    expect(await ran(fetchMock, A1, 'resume_arlo', {})).toEqual({ ok: false, code: 'unsupported' });
    expect(await ran(fetchMock, A2, 'pause_arlo', { everyone: true }, 2)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.resumeRTMS).not.toHaveBeenCalled();
    expect(sdk.pauseRTMS).not.toHaveBeenCalled();
  });

  test('an owner with no stream of their own is asked to pause or remove Arlo: unsupported, nobody else\'s stream is touched', async () => {
    const sdk = createZoomSdk();
    const { fetchMock } = await openAsOwner({ sdk, state: { ...OWNER, myStreamLive: false } });
    expect(await ran(fetchMock, A1, 'pause_arlo', {})).toEqual({ ok: false, code: 'unsupported' });
    expect(await ran(fetchMock, A2, 'remove_arlo', {}, 2)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.pauseRTMS).not.toHaveBeenCalled();
    expect(sdk.stopRTMS).not.toHaveBeenCalled();
  });

  test('Zoom refuses the pause: sdk_error', async () => {
    const sdk = createZoomSdk();
    sdk.pauseRTMS.mockRejectedValue(Object.assign(new Error('no'), { code: '10001' }));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const { fetchMock } = await openAsOwner({ sdk });
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    expect(await ran(fetchMock, A1, 'pause_arlo', {})).toEqual({ ok: false, code: 'sdk_error' });
  });

  test('remove_arlo: Zoom\'s stopRTMS, once, without a second click; the answer is sent although the stream is gone', async () => {
    const sdk = createZoomSdk();
    const { fetchMock } = await openAsOwner({ sdk });
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    // The stream is gone, as the server tells it, before Zoom's call has answered
    let stopped;
    sdk.stopRTMS.mockImplementation(() => new Promise((resolve) => { stopped = () => resolve({ message: 'Success' }); }));
    await send(serverMessage.action({ actionId: A1, tool: 'remove_arlo', args: {} }));
    await waitFor(() => expect(sdk.stopRTMS).toHaveBeenCalledTimes(1));
    // "stopRTMS(): Promise<GeneralMessageResponse>": no options
    expect(sdk.stopRTMS.mock.calls).toEqual([[]]);
    await send(serverMessage.status('rtms_stopped'));
    await send(serverMessage.arloState({ ...OWNER, present: false, myStreamLive: false }));
    await waitFor(() => expect(streamTools()).toEqual([]));
    expect(results(fetchMock)).toHaveLength(0);
    await act(async () => { stopped(); });
    await waitFor(() => expect(results(fetchMock)).toHaveLength(1));
    expect(results(fetchMock)[0]).toEqual({ actionId: A1, body: { ok: true } });
    expect(sdk.stopRTMS).toHaveBeenCalledTimes(1);
  });

  test('remove_arlo whose answer the server did not take: sent again after the stream stopped, and Zoom is not asked again', async () => {
    const sdk = createZoomSdk();
    const answers = [503, 'network'];
    const { fetchMock } = await openAsOwner({
      sdk,
      routes: {
        [`POST ${arloPath('actions/')}`]: () => {
          const next = answers.shift();
          if (next === 'network') throw new TypeError('Failed to fetch');
          return next === undefined ? json({ received: true }) : json({ error: 'x' }, next);
        },
      },
    });
    await waitFor(() => expect(streamTools()).toEqual(['pause_arlo', 'remove_arlo']));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await send(serverMessage.action({ actionId: A1, tool: 'remove_arlo', args: {} }));
    await waitFor(() => expect(results(fetchMock)).toHaveLength(1));
    await send(serverMessage.status('rtms_stopped'));
    await send(serverMessage.arloState({ ...OWNER, present: false, myStreamLive: false }));
    await act(async () => { vi.advanceTimersByTime(1100); });
    await waitFor(() => expect(results(fetchMock)).toHaveLength(2));
    await act(async () => { vi.advanceTimersByTime(3100); });
    await waitFor(() => expect(results(fetchMock)).toHaveLength(3));
    expect(results(fetchMock).map((one) => one.body)).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(sdk.stopRTMS).toHaveBeenCalledTimes(1);
  });
});

describe('the other meeting controls, from the server\'s action to the result', () => {
  const PEOPLE = [
    { screenName: 'Danny Lee', participantUUID: 'u-1', role: 'attendee' },
    { screenName: 'Ana', participantUUID: 'PARTICIPANT-UUID-1', role: 'host' },
  ];

  test('unmute someone: that one person is asked, never this panel\'s own person; mute everyone: the empty list', async () => {
    const sdk = createZoomSdk({ participants: PEOPLE });
    const { fetchMock } = await openAsOwner({ sdk });
    expect(await ran(fetchMock, A1, 'unmute_participant', { name: 'danny lee' })).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio.mock.calls).toEqual([[{ participantUUIDs: ['u-1'], audio: true }]]);
    // The owner's own name: Zoom's call does not act on its caller
    expect(await ran(fetchMock, A2, 'unmute_participant', { name: 'Ana' }, 2)).toEqual({ ok: false, code: 'not_found' });
    expect(sdk.toggleParticipantMediaAudio).toHaveBeenCalledTimes(1);
    expect(await ran(fetchMock, A3, 'mute_everyone', {}, 3)).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio.mock.calls[1]).toEqual([{ participantUUIDs: [], audio: false }]);
  });

  test('an owner who is an attendee in Zoom: not_allowed for all four host tools, and Zoom is not asked', async () => {
    const sdk = createZoomSdk({ role: 'attendee', participants: PEOPLE });
    const { fetchMock } = await openAsOwner({ sdk });
    let count = 0;
    for (const [tool, args] of [
      ['unmute_participant', { name: 'Danny Lee' }], ['mute_everyone', {}], ['create_breakout_rooms', { count: 4 }], ['close_breakout_rooms', {}],
    ]) {
      count += 1;
      const actionId = `aaaaaaaa-${count}${count}${count}${count}-4111-8111-111111111111`;
      expect(await ran(fetchMock, actionId, tool, args, count), tool).toEqual({ ok: false, code: 'not_allowed' });
    }
    for (const method of ['getMeetingParticipants', 'toggleParticipantMediaAudio', 'createBreakoutRooms', 'openBreakoutRooms', 'closeBreakoutRooms']) {
      expect(sdk[method]).not.toHaveBeenCalled();
    }
    for (const tool of ['unmute_participant', 'mute_everyone', 'create_breakout_rooms', 'close_breakout_rooms']) {
      expect(lastHands().can).not.toContain(tool);
    }
  });

  test('breakout rooms: created and opened; created and not opened; closed; none open', async () => {
    const sdk = createZoomSdk();
    const { fetchMock } = await openAsOwner({ sdk });
    expect(await ran(fetchMock, A1, 'create_breakout_rooms', { count: 4 })).toEqual({ ok: true });
    expect(sdk.createBreakoutRooms.mock.calls).toEqual([[{ numberOfRooms: 4, assign: 'automatically' }]]);
    expect(sdk.openBreakoutRooms.mock.calls).toEqual([[]]);

    sdk.openBreakoutRooms.mockRejectedValueOnce(Object.assign(new Error('no'), { code: '10100' }));
    expect(await ran(fetchMock, A2, 'create_breakout_rooms', { count: 2 }, 2)).toEqual({ ok: false, code: 'not_opened' });

    expect(await ran(fetchMock, A3, 'close_breakout_rooms', {}, 3)).toEqual({ ok: true });
    expect(sdk.closeBreakoutRooms.mock.calls).toEqual([[]]);
    sdk.closeBreakoutRooms.mockRejectedValueOnce(Object.assign(new Error('Breakout Rooms are not open.'), { code: '10092' }));
    expect(await ran(fetchMock, 'aaaaaaaa-4444-4444-8444-444444444444', 'close_breakout_rooms', {}, 4)).toEqual({ ok: false, code: 'not_running' });
  });

  test('more time for a timer: not_running while this panel started none; after one, Zoom\'s countdown and the panel\'s record both get it', async () => {
    const sdk = createZoomSdk();
    const { fetchMock } = await openAsOwner({ sdk });
    expect(await ran(fetchMock, A1, 'extend_timer', { minutes: 5 })).toEqual({ ok: false, code: 'not_running' });
    expect(sdk.extendDynamicIndicator).not.toHaveBeenCalled();

    expect(await ran(fetchMock, A2, 'set_timer', { minutes: 10 }, 2)).toEqual({ ok: true });
    const before = indicatorTimer.remainingSeconds();
    expect(await ran(fetchMock, A3, 'extend_timer', { minutes: 5 }, 3)).toEqual({ ok: true });
    // In seconds, as the timer was started (a guess, in one place)
    expect(sdk.extendDynamicIndicator.mock.calls).toEqual([[{ extendDuration: 300 }]]);
    expect(indicatorTimer.remainingSeconds()).toBeGreaterThanOrEqual(before + 299);
    expect(indicatorTimer.remainingSeconds()).toBeLessThanOrEqual(before + 300);
    // The server is told that a timer still runs, as before
    expect(lastHands().state.timerRunning).toBe(true);
  });

  test('nothing of it is logged: no name, no number, no Zoom error text', async () => {
    const logged = [];
    for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
      vi.spyOn(console, level).mockImplementation((...parts) => { logged.push(parts.map((part) => (part instanceof Error ? part.message : JSON.stringify(part) ?? String(part))).join(' ')); });
    }
    const sdk = createZoomSdk({ participants: PEOPLE });
    const { fetchMock } = await openAsOwner({ sdk });
    await ran(fetchMock, A1, 'unmute_participant', { name: 'Danny Lee' });
    sdk.toggleParticipantMediaAudio.mockRejectedValue(new Error('Could not unmute Danny Lee (u-1)'));
    await ran(fetchMock, A2, 'unmute_participant', { name: 'Danny Lee' }, 2);
    await ran(fetchMock, A3, 'unmute_participant', { name: 'Priya Nobody' }, 3);
    const all = logged.join('\n');
    for (const secret of ['Danny', 'Priya', 'u-1', 'Could not unmute']) expect(all).not.toContain(secret);
  });
});
