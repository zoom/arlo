import { screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { indicatorTimer } from '../lib/indicatorTimer';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage,
  arloPath, ARLO_ABSENT,
} from '../test/harness';

// What an owner's panel tells the server about the meeting with its tools
// (`arlo.hands` `state`: four booleans), so that Arlo can work out what "stop
// that" means; and the two things it can then end: this person's screen share
// and the notes that are open for everyone. Driven through the real app in a
// fake meeting.

const REPO = 'acme/arlo-app';
const OWNER = { present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'anyone' };
const NOTES = {
  summary: 'The beta moves to March 3 so billing can finish first.', decisions: [], actionItems: [],
  updatedAt: '2026-11-23T12:00:00.000Z', throughSeqNo: 9,
};
const ISSUE = {
  kind: 'github_issue', repo: REPO, issue: { number: 12, title: 'Login fails on Safari', state: 'open', labels: [], body: 'Steps' },
};
const ME = 'PARTICIPANT-UUID-1';
const A1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const A2 = 'aaaaaaaa-2222-4222-8222-222222222222';
const IDLE = { collaborate: false, sharingScreen: false, sharingArlo: false, timerRunning: false };

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const settle = (ms = 30) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms); }); });
const hands = () => server().sent.filter((message) => message.type === 'arlo.hands');
const lastHands = () => hands().at(-1)?.payload;
const share = (action, participantUUID = ME) => ({ participantUUID, timestamp: 1655142791, action, withSound: false });
const results = (fetchMock) => fetchMock.mock.calls
  .filter(([url, init]) => String(url).startsWith(arloPath('actions/')) && init?.method === 'POST')
  .map(([url, init]) => ({ actionId: String(url).split('/').at(-2), body: JSON.parse(init.body) }));
const result = (value) => ({ type: 'arlo.result', data: { meetingId: 'MEETING-1==', actionId: A1, result: value } });
const stops = (sdk) => sdk.shareApp.mock.calls.filter(([options]) => options?.action === 'stop');

async function open({ sdk = createZoomSdk(), state = OWNER, guest = false } = {}) {
  const fetchMock = mockFetch({
    '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true, github: { repo: REPO } } }),
    [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }),
  }, { signedIn: !guest });
  const rendered = renderInMeeting({ sdk, guest });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.subscribed());
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  await send(serverMessage.notes(NOTES));
  return { ...rendered, sdk, fetchMock };
}
async function openAsOwner(options = {}) {
  const opened = await open(options);
  await screen.findByText('Arlo is in the meeting');
  await waitFor(() => expect(hands().length).toBeGreaterThan(0));
  await waitFor(() => expect(lastHands().can).toContain('post_to_chat'));
  return opened;
}
/** The owner shows an issue to the meeting: Zoom shares Arlo's view. */
async function showIssue(sdk) {
  const user = userEvent.setup();
  await send(result(ISSUE));
  await user.click(await screen.findByRole('button', { name: 'Show to the meeting' }));
  await user.click(screen.getByRole('button', { name: 'Show' }));
  await screen.findByRole('heading', { level: 1, name: /^#12 / });
  await waitFor(() => expect(sdk.shareApp).toHaveBeenCalledTimes(1));
}

afterEach(() => {
  indicatorTimer.end('closed');
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHarness();
});

describe('the state an owner\'s panel announces with its tools', () => {
  test('exactly four booleans, all false when nothing of Arlo\'s is open, shared or running', async () => {
    await openAsOwner();
    const { state } = lastHands();
    expect(state).toEqual(IDLE);
    expect(Object.keys(state).sort()).toEqual(['collaborate', 'sharingArlo', 'sharingScreen', 'timerRunning']);
    Object.values(state).forEach((value) => expect(typeof value).toBe('boolean'));
    expect(Object.keys(lastHands()).sort()).toEqual(['can', 'state', 'zoomRole']);
  });

  test('this person shares their screen, and stops: announced again each time, with the same tools', async () => {
    const { sdk } = await openAsOwner();
    const { can } = lastHands();
    const before = hands().length;
    await act(async () => { sdk.emit('onShareScreen', share('start')); });
    await waitFor(() => expect(lastHands().state).toEqual({ ...IDLE, sharingScreen: true }));
    expect(lastHands().can).toEqual(can);
    expect(hands()).toHaveLength(before + 1);
    await act(async () => { sdk.emit('onShareScreen', share('stop')); });
    await waitFor(() => expect(lastHands().state).toEqual(IDLE));
    expect(hands()).toHaveLength(before + 2);
    // someone else's share is not this person's, and nothing is said about it
    await act(async () => { sdk.emit('onShareScreen', share('start', 'SOMEONE-ELSE')); });
    await settle();
    expect(hands()).toHaveLength(before + 2);
  });

  test('the notes are open for everyone (Collaborate), and closed again', async () => {
    const { sdk } = await openAsOwner({ state: { ...OWNER, notesShared: true } });
    await act(async () => {
      sdk.runningContext = 'inCollaborate';
      sdk.emit('onCollaborateChange', { action: 'start', timestamp: 1 });
    });
    await waitFor(() => expect(lastHands().state).toEqual({ ...IDLE, collaborate: true }));
    await act(async () => {
      sdk.runningContext = 'inMeeting';
      sdk.emit('onCollaborateChange', { action: 'end', timestamp: 2 });
    });
    await waitFor(() => expect(lastHands().state).toEqual(IDLE));
  });

  test('a timer this panel started runs, and is stopped', async () => {
    const { fetchMock } = await openAsOwner();
    await send(serverMessage.action({ actionId: A1, tool: 'set_timer', args: { minutes: 5 } }));
    await waitFor(() => expect(results(fetchMock)).toHaveLength(1));
    await waitFor(() => expect(lastHands().state).toEqual({ ...IDLE, timerRunning: true }));
    await send(serverMessage.action({ actionId: A2, tool: 'stop_timer', args: {} }));
    await waitFor(() => expect(lastHands().state).toEqual(IDLE));
  });

  test('Arlo\'s own view is shared by this panel (an issue shown to the meeting), and stopped', async () => {
    const { sdk } = await openAsOwner();
    await showIssue(sdk);
    await waitFor(() => expect(lastHands().state).toEqual({ ...IDLE, sharingArlo: true }));
    await userEvent.click(screen.getByRole('button', { name: 'Stop showing' }));
    await waitFor(() => expect(lastHands().state).toEqual(IDLE));
  });

  test('someone who is not an owner says nothing about the meeting; one who stops being an owner clears the tools without a state', async () => {
    const { sdk } = await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await screen.findByRole('heading', { name: /Arlo/ });
    await act(async () => { sdk.emit('onShareScreen', share('start')); });
    await settle();
    expect(hands()).toHaveLength(0);

    await send(serverMessage.arloState(OWNER));
    await waitFor(() => expect(lastHands()?.state).toEqual({ ...IDLE, sharingScreen: true }));
    await send(serverMessage.arloState(PARTICIPANT));
    await waitFor(() => expect(lastHands()).toEqual({ zoomRole: 'attendee', can: [] }));
    // and what changes afterwards is not told
    const told = hands().length;
    await act(async () => { sdk.emit('onShareScreen', share('stop')); });
    await settle();
    expect(hands()).toHaveLength(told);
  });

  test('nothing but the four booleans ever goes with it: no id, no name, no title', async () => {
    const { sdk } = await openAsOwner();
    await act(async () => { sdk.emit('onShareScreen', share('start')); });
    await showIssue(sdk);
    await waitFor(() => expect(lastHands().state.sharingArlo).toBe(true));
    const said = JSON.stringify(hands());
    for (const word of [ME, 'Login', 'Safari', REPO, 'Ana', 'MEETING-1']) expect(said).not.toContain(word);
  });
});

describe('stop_screen_share', () => {
  test('announced, and run: Zoom is asked once to stop this person\'s share, and the panel knows it is over', async () => {
    const { sdk, fetchMock } = await openAsOwner();
    expect(lastHands().can).toContain('stop_screen_share');
    await act(async () => { sdk.emit('onShareScreen', share('start')); });
    await waitFor(() => expect(lastHands().state.sharingScreen).toBe(true));
    await send(serverMessage.action({ actionId: A1, tool: 'stop_screen_share', args: {} }));
    await waitFor(() => expect(results(fetchMock)).toEqual([{ actionId: A1, body: { ok: true } }]));
    expect(sdk.stopShareScreen.mock.calls).toEqual([[]]);
    // without waiting for Zoom's own word about it
    await waitFor(() => expect(lastHands().state).toEqual(IDLE));
  });

  test('Zoom refuses (no share by this user): sdk_error, and what the panel knew stays', async () => {
    const { sdk, fetchMock } = await openAsOwner();
    await act(async () => { sdk.emit('onShareScreen', share('start')); });
    await waitFor(() => expect(lastHands().state.sharingScreen).toBe(true));
    sdk.stopShareScreen.mockRejectedValue(Object.assign(new Error('There is no ongoing screen share by this user.'), { code: 10189 }));
    await send(serverMessage.action({ actionId: A1, tool: 'stop_screen_share', args: {} }));
    await waitFor(() => expect(results(fetchMock)).toEqual([{ actionId: A1, body: { ok: false, code: 'sdk_error' } }]));
    await settle();
    expect(lastHands().state.sharingScreen).toBe(true);
  });

  test('while Arlo\'s own view is shared: that share is stopped, the page goes, and stopShareScreen is not called', async () => {
    const { sdk, fetchMock } = await openAsOwner();
    await showIssue(sdk);
    await waitFor(() => expect(lastHands().state.sharingArlo).toBe(true));
    await send(serverMessage.action({ actionId: A1, tool: 'stop_screen_share', args: {} }));
    await waitFor(() => expect(results(fetchMock)).toEqual([{ actionId: A1, body: { ok: true } }]));
    expect(stops(sdk)).toHaveLength(1);
    expect(sdk.stopShareScreen).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('heading', { level: 1, name: /^#12 / })).not.toBeInTheDocument());
    await waitFor(() => expect(lastHands().state).toEqual(IDLE));
  });

  test('a client that did not take stopShareScreen does not announce it, and does not run it', async () => {
    const { sdk, fetchMock } = await openAsOwner({ sdk: createZoomSdk({ unsupportedApis: ['stopShareScreen'] }) });
    await settle();
    expect(lastHands().can).not.toContain('stop_screen_share');
    delete sdk.stopShareScreen;
    await send(serverMessage.action({ actionId: A1, tool: 'stop_screen_share', args: {} }));
    await waitFor(() => expect(results(fetchMock)).toEqual([{ actionId: A1, body: { ok: false, code: 'unsupported' } }]));
  });

  test('not run by a panel that is not an owner\'s', async () => {
    const { sdk, fetchMock } = await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await screen.findByRole('heading', { name: /Arlo/ });
    await send(serverMessage.action({ actionId: A1, tool: 'stop_screen_share', args: {} }));
    await settle();
    expect(sdk.stopShareScreen).not.toHaveBeenCalled();
    expect(results(fetchMock)).toHaveLength(0);
  });
});

describe('close_notes_for_everyone', () => {
  test('announced, and run: Collaborate is ended once; sharing the notes in Arlo is not touched', async () => {
    const { sdk, fetchMock } = await openAsOwner({ state: { ...OWNER, notesShared: true } });
    expect(lastHands().can).toContain('close_notes_for_everyone');
    await send(serverMessage.action({ actionId: A1, tool: 'close_notes_for_everyone', args: {} }));
    await waitFor(() => expect(results(fetchMock)).toEqual([{ actionId: A1, body: { ok: true } }]));
    expect(sdk.endCollaborate.mock.calls).toEqual([[]]);
    const settings = fetchMock.mock.calls.filter(([url, init]) => String(url) === arloPath('settings') && init?.method === 'PUT');
    expect(settings.filter(([, init]) => 'shareNotes' in JSON.parse(init.body))).toHaveLength(0);
  });

  test('Zoom refuses: sdk_error', async () => {
    const { sdk, fetchMock } = await openAsOwner();
    sdk.endCollaborate.mockRejectedValue(Object.assign(new Error('The app isn\'t in collaborate mode.'), { code: 10085 }));
    await send(serverMessage.action({ actionId: A1, tool: 'close_notes_for_everyone', args: {} }));
    await waitFor(() => expect(results(fetchMock)).toEqual([{ actionId: A1, body: { ok: false, code: 'sdk_error' } }]));
  });

  test('a client that did not take endCollaborate does not announce it; opening the notes is still announced', async () => {
    await openAsOwner({ sdk: createZoomSdk({ unsupportedApis: ['endCollaborate'] }) });
    await settle();
    expect(lastHands().can).not.toContain('close_notes_for_everyone');
    expect(lastHands().can).toContain('open_notes_for_everyone');
  });
});
