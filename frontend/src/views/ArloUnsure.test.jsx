import { screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { INDICATOR_STYLES, INDICATOR_STRINGS } from '../lib/dynamicIndicator';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, serverMessagesFor,
  arloPath, arloAction, ARLO_ABSENT,
} from '../test/harness';

// A request said aloud that Arlo could do nothing with: everyone reads "Arlo
// isn't sure what to do" on Zoom's indicator for a few seconds (the person
// who spoke may have no panel), and the owner's panel says "Arlo isn't sure
// what was asked." Never what was heard. Driven through the real app in a
// fake meeting.

const OWNER = { present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'anyone', notesShared: true };
const NOTES = {
  summary: 'The beta moves to March 3 so billing can finish first.', decisions: [], actionItems: [],
  updatedAt: '2026-11-23T12:00:00.000Z', throughSeqNo: 9,
};
const UNSURE = 'Arlo isn\'t sure what to do';
const NOTICE = 'Arlo isn\'t sure what was asked.';
const HEARD = 'share the nodes with every one';
const OTHER = serverMessagesFor('OTHER-MEETING==');

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const wait = (ms) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms); }); });
const lastIndicator = (sdk) => sdk.setDynamicIndicator.mock.calls.at(-1)?.[0]?.text;
const indicatorTexts = (sdk) => sdk.setDynamicIndicator.mock.calls.map((call) => call[0]?.text);
/** A spoken request no tool fits, as the server tells an owner: private, failed, with what was heard. */
const notUnderstood = (id = 'act-1', extra = {}) => ({
  ...arloAction({
    id, tool: 'none', label: 'Could not understand a request', askedBy: 'Ben', channel: 'voice', status: 'failed', isPublic: false,
  }),
  heard: HEARD,
  ...extra,
});
const notices = () => screen.queryAllByText(NOTICE);

async function open({ sdk = createZoomSdk(), guest = false, state = OWNER, routes = {} } = {}) {
  const fetchMock = mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }), ...routes }, { signedIn: !guest });
  const rendered = renderInMeeting({ sdk, guest });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.subscribed());
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  await send(serverMessage.notes(NOTES));
  return { ...rendered, sdk, fetchMock };
}
/** An owner whose own stream runs: this panel owns Zoom's indicator. */
async function openAsOwner(options = {}) {
  const opened = await open(options);
  await screen.findByText('Arlo is in the meeting');
  await screen.findByText(NOTES.summary);
  await waitFor(() => expect(lastIndicator(opened.sdk)).toBe('Arlo is transcribing'));
  return opened;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHarness();
});

describe('Zoom\'s indicator', () => {
  test('"Arlo isn\'t sure what to do", muted, for four seconds, then transcribing again', async () => {
    const { sdk } = await openAsOwner();
    await send(serverMessage.did(notUnderstood()));
    await waitFor(() => expect(lastIndicator(sdk)).toBe(UNSURE));
    expect(sdk.setDynamicIndicator).toHaveBeenLastCalledWith({ text: UNSURE, ...INDICATOR_STYLES.unsure });
    await wait(3000);
    expect(lastIndicator(sdk)).toBe(UNSURE);
    await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'), { timeout: 3000 });
    // nothing of the request ever reached it
    indicatorTexts(sdk).forEach((text) => expect(INDICATOR_STRINGS).toContain(text));
    expect(JSON.stringify(sdk.setDynamicIndicator.mock.calls)).not.toMatch(/nodes|Ben|understand/);
  }, 10000);

  test('a request written in the meeting chat that Arlo could do nothing with: the same sentence, and the same notice', async () => {
    const { sdk } = await openAsOwner();
    await send(serverMessage.did(notUnderstood('act-chat', { channel: 'chat' })));
    await waitFor(() => expect(lastIndicator(sdk)).toBe(UNSURE));
    expect(sdk.setDynamicIndicator).toHaveBeenLastCalledWith({ text: UNSURE, ...INDICATOR_STYLES.unsure });
    expect(notices()).toHaveLength(1);
    expect(screen.getByText(NOTICE).closest('.toast').textContent).not.toContain(HEARD);
    indicatorTexts(sdk).forEach((text) => expect(INDICATOR_STRINGS).toContain(text));
    expect(JSON.stringify(sdk.setDynamicIndicator.mock.calls)).not.toMatch(/nodes|Ben|understand|chat/);
  });

  test('once per request: the same one told again says nothing again', async () => {
    const { sdk } = await openAsOwner();
    await send(serverMessage.did(notUnderstood()));
    await waitFor(() => expect(lastIndicator(sdk)).toBe(UNSURE));
    await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'), { timeout: 6000 });
    const calls = sdk.setDynamicIndicator.mock.calls.length;
    await send(serverMessage.did(notUnderstood()));
    await wait(400);
    expect(sdk.setDynamicIndicator).toHaveBeenCalledTimes(calls);
  }, 10000);

  test.each([
    ['a request Arlo understood and could not do', { tool: 'mute_participant' }],
    ['a public action', { public: true }],
    ['a typed request', { channel: 'panel' }],
    ['a channel that is not one', { channel: 'radio' }],
    ['one that was declined', { status: 'declined' }],
    ['one that ran out', { status: 'expired' }],
    ['one that was done', { status: 'done' }],
  ])('not for %s', async (_name, extra) => {
    const { sdk } = await openAsOwner();
    await send(serverMessage.did(notUnderstood('act-x', extra)));
    await wait(400);
    expect(indicatorTexts(sdk)).not.toContain(UNSURE);
    expect(notices()).toHaveLength(0);
  });

  test('not for one read from GET …/actions, and not for another meeting\'s', async () => {
    const { sdk } = await openAsOwner({ routes: { [arloPath('actions')]: () => json({ actions: [notUnderstood('act-old')] }) } });
    await send(OTHER.did(notUnderstood('act-other')));
    await wait(400);
    expect(indicatorTexts(sdk)).not.toContain(UNSURE);
    expect(notices()).toHaveLength(0);
  });

  test('a sheet that waits is said before it', async () => {
    const { sdk } = await openAsOwner();
    await send(serverMessage.approval({
      id: '11111111-1111-4111-8111-111111111111', kind: 'agent_action', askedBy: 'Ben', question: 'Admit James from the waiting room?',
    }));
    await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo needs confirmation'));
    await send(serverMessage.did(notUnderstood()));
    await wait(400);
    expect(lastIndicator(sdk)).toBe('Arlo needs confirmation');
  });

  test('a panel that does not own the indicator sets nothing', async () => {
    const opened = await open({ state: { ...OWNER, myStreamLive: false } });
    await screen.findByText(NOTES.summary);
    await send(serverMessage.did(notUnderstood()));
    await wait(400);
    expect(opened.sdk.setDynamicIndicator).not.toHaveBeenCalled();
    // the owner is still told
    expect(notices()).toHaveLength(1);
  });
});

describe('the owner\'s panel', () => {
  test('a short notice in fixed words, once, beside the line with what was heard; gone by itself', async () => {
    await openAsOwner();
    await send(serverMessage.did(notUnderstood()));
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
    expect(notices()).toHaveLength(1);
    // a toast: it says nothing of the request, and what was heard stays where it was
    const toast = screen.getByText(NOTICE).closest('.toast');
    expect(toast).not.toBeNull();
    expect(toast.textContent).not.toContain(HEARD);
    expect(document.querySelector('.arlo-spoken-failure')).toHaveTextContent(`Arlo heard: “${HEARD}”`);
    // told again: no second notice
    await send(serverMessage.did(notUnderstood()));
    await wait(50);
    expect(notices()).toHaveLength(1);
    await waitFor(() => expect(notices()).toHaveLength(0), { timeout: 6000 });
  }, 10000);

  test('the next request that is not understood is told too', async () => {
    await openAsOwner();
    await send(serverMessage.did(notUnderstood('act-1')));
    await screen.findByText(NOTICE);
    await send(serverMessage.did(notUnderstood('act-2')));
    await waitFor(() => expect(notices()).toHaveLength(2));
  });

  test('on whatever screen the owner is on', async () => {
    await openAsOwner();
    await userEvent.click(screen.getByRole('button', { name: /settings/i }));
    await waitFor(() => expect(window.location.hash).toContain('settings'));
    await send(serverMessage.did(notUnderstood()));
    expect(await screen.findByText(NOTICE)).toBeInTheDocument();
  });

  test('not on a view that everyone sees (the notes open for everyone)', async () => {
    const sdk = createZoomSdk();
    await openAsOwner({ sdk, state: { ...OWNER, notesShared: true } });
    await act(async () => {
      sdk.runningContext = 'inCollaborate';
      sdk.emit('onCollaborateChange', { action: 'start', timestamp: 1 });
    });
    await screen.findByRole('heading', { name: 'Meeting notes' });
    await send(serverMessage.did(notUnderstood()));
    await wait(100);
    expect(notices()).toHaveLength(0);
  });

  test.each([
    ['a participant', { sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT }],
    ['a guest', { guest: true, sdk: createZoomSdk({ role: 'attendee', screenName: 'Gus' }), state: PARTICIPANT }],
  ])('%s is told nothing, whatever their panel is handed', async (_name, options) => {
    const { sdk } = await open(options);
    await screen.findByText(NOTES.summary);
    await send(serverMessage.did(notUnderstood()));
    await wait(400);
    expect(notices()).toHaveLength(0);
    expect(sdk.setDynamicIndicator).not.toHaveBeenCalled();
  });
});
