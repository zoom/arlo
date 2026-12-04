import { screen, waitFor, act } from '@testing-library/react';
import { vi } from 'vitest';
import { INDICATOR_STRINGS } from '../lib/dynamicIndicator';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, serverMessagesFor,
  arloPath, arloAction, ARLO_ABSENT,
} from '../test/harness';

// A request said aloud that Arlo could not do: the owner's notes screen says
// so under the status line for a moment, with what Arlo heard. On that screen
// only. Driven through the real app in a fake meeting.

const NOTES = {
  summary: 'The beta moves to March 3 so billing can finish first.',
  decisions: [],
  actionItems: [],
  updatedAt: '2026-11-23T12:00:00.000Z',
  throughSeqNo: 9,
};
const OWNER = { present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'anyone', notesShared: true };
const LABEL = 'Could not understand a request';
const HEARD = 'share the nodes with every one';
const OTHER = serverMessagesFor('OTHER-MEETING==');

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
/** A spoken request no tool fits, as the server tells an owner: private, failed, with what was heard. */
const notUnderstood = (id = 'act-1', extra = {}) => ({
  ...arloAction({
    id, tool: 'none', label: LABEL, askedBy: 'Ben', channel: 'voice', status: 'failed', isPublic: false,
  }),
  heard: HEARD,
  ...extra,
});
const notice = () => document.querySelector('.arlo-spoken-failure');
const nothingOfIt = () => {
  expect(document.body.textContent).not.toContain('Arlo heard');
  expect(document.body.textContent).not.toContain(HEARD);
  expect(document.body.textContent).not.toContain(LABEL);
};

async function open({ sdk = createZoomSdk(), guest = false, state = OWNER, notes = NOTES, routes = {}, page = null } = {}) {
  const fetchMock = mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }), ...routes }, { signedIn: !guest });
  const result = renderInMeeting({ sdk, guest, page });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.subscribed());
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  if (notes) await send(serverMessage.notes(notes));
  return { ...result, sdk, fetchMock };
}
async function openAsOwner(options = {}) {
  const result = await open(options);
  await screen.findByText('Arlo is in the meeting');
  await screen.findByText(NOTES.summary);
  return result;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHarness();
});

describe('on the owner\'s notes screen', () => {
  test('a spoken request no tool fits: the server\'s sentence and what Arlo heard, under the status line, as a polite status', async () => {
    await openAsOwner();
    // the region is there before there is anything to say, and empty
    expect(notice()).toHaveAttribute('role', 'status');
    expect(notice()).toBeEmptyDOMElement();
    await send(serverMessage.did(notUnderstood()));
    await waitFor(() => expect(notice()).toHaveTextContent(LABEL));
    const lines = [...notice().children].map((node) => node.textContent);
    expect(lines).toEqual([LABEL, `Arlo heard: “${HEARD}”`]);
    // directly under the status line, on the notes screen
    expect(notice().previousElementSibling).toBe(screen.getByRole('region', { name: 'Arlo' }));
    expect(notice().closest('.arlo-screen')).not.toBeNull();
    // no button, and it is no alert and no toast
    expect(notice().querySelector('button, a')).toBeNull();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('a request written in the meeting chat no tool fits: the same line, with what was written', async () => {
    await openAsOwner();
    await send(serverMessage.did(notUnderstood('act-chat', { channel: 'chat', heard: '<b>share</b> the nodes' })));
    await waitFor(() => expect(notice()).toHaveTextContent(LABEL));
    const lines = [...notice().children].map((node) => node.textContent);
    expect(lines).toEqual([LABEL, 'Written in the chat: “<b>share</b> the nodes”']);
    expect(notice().querySelector('b')).toBeNull();
    expect(document.body.textContent).not.toContain('Arlo heard');
  });

  test('without what was heard: the label alone (a spoken request that failed after approval)', async () => {
    await openAsOwner();
    await send(serverMessage.did(arloAction({
      id: 'act-2', tool: 'zoom_save_notes', label: 'Saved the notes to Zoom Docs. Couldn\'t open it.', askedBy: 'Ben', status: 'failed',
    })));
    await waitFor(() => expect(notice()).toHaveTextContent('Saved the notes to Zoom Docs. Couldn\'t open it.'));
    expect(notice().children).toHaveLength(1);
    expect(document.body.textContent).not.toContain('Arlo heard');
  });

  test('a public action never shows what was heard, whatever the server sent with it', async () => {
    await openAsOwner();
    await send(serverMessage.did({ ...arloAction({ id: 'act-3', label: 'Asked to mute someone', status: 'failed' }), heard: HEARD }));
    await waitFor(() => expect(notice()).toHaveTextContent('Asked to mute someone'));
    expect(document.body.textContent).not.toContain(HEARD);
  });

  test('what was heard is text: markup is not rendered and invisible characters are removed', async () => {
    await openAsOwner();
    await send(serverMessage.did(notUnderstood('act-4', { heard: '<img src=x onerror=alert(1)>‮ share\u0000' })));
    await waitFor(() => expect(notice()).toHaveTextContent('Arlo heard: “<img src=x onerror=alert(1)> share”'));
    expect(notice().querySelector('img')).toBeNull();
  });

  test('it goes away by itself after 10 seconds', async () => {
    await openAsOwner();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await send(serverMessage.did(notUnderstood()));
    await waitFor(() => expect(notice()).toHaveTextContent(LABEL));
    await act(async () => { vi.advanceTimersByTime(9900); });
    expect(notice()).toHaveTextContent(`Arlo heard: “${HEARD}”`);
    await act(async () => { vi.advanceTimersByTime(200); });
    expect(notice()).toBeEmptyDOMElement();
    nothingOfIt();
  });

  test('one at a time: the next one takes its place and starts the 10 seconds again', async () => {
    await openAsOwner();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await send(serverMessage.did(notUnderstood('act-1')));
    await waitFor(() => expect(notice()).toHaveTextContent(HEARD));
    await act(async () => { vi.advanceTimersByTime(8000); });
    await send(serverMessage.did(notUnderstood('act-2', { heard: 'something else entirely' })));
    await waitFor(() => expect(notice()).toHaveTextContent('Arlo heard: “something else entirely”'));
    expect(notice().children).toHaveLength(2);
    expect(document.body.textContent).not.toContain(HEARD);
    await act(async () => { vi.advanceTimersByTime(8000); });
    expect(notice()).toHaveTextContent('something else entirely');
    await act(async () => { vi.advanceTimersByTime(2100); });
    expect(notice()).toBeEmptyDOMElement();
  });

  test('not for one read from GET …/actions: only what is told while the panel is open', async () => {
    await openAsOwner({ routes: { [arloPath('actions')]: () => json({ actions: [notUnderstood('act-old')] }) } });
    await settle();
    expect(notice()).toBeEmptyDOMElement();
    nothingOfIt();
  });

  test('not for declined, expired, done or still open, and not for a typed request', async () => {
    await openAsOwner();
    for (const status of ['declined', 'expired', 'done', 'pending', 'waiting_approval']) {
      await send(serverMessage.did(notUnderstood(`act-${status}`, { status })));
    }
    await send(serverMessage.did(notUnderstood('act-typed', { channel: 'panel' })));
    await send(serverMessage.did(notUnderstood('act-nochannel', { channel: undefined })));
    await send(serverMessage.did(notUnderstood('act-radio', { channel: 'radio' })));
    await settle();
    expect(notice()).toBeEmptyDOMElement();
    expect(document.body.textContent).not.toContain('Arlo heard');
    expect(document.body.textContent).not.toContain('Written in the chat');
  });

  test('not for another meeting\'s, and gone when the meeting ends', async () => {
    await openAsOwner();
    await send(OTHER.did(notUnderstood()));
    await settle();
    expect(notice()).toBeEmptyDOMElement();
    await send(serverMessage.did(notUnderstood()));
    await waitFor(() => expect(notice()).toHaveTextContent(HEARD));
    await send(serverMessage.status('rtms_stopped', { meetingEnded: true }));
    await waitFor(() => expect(document.body.textContent).not.toContain(HEARD));
    nothingOfIt();
  });

  test('gone when this person is no longer an owner', async () => {
    await openAsOwner();
    await send(serverMessage.did(notUnderstood()));
    await waitFor(() => expect(notice()).toHaveTextContent(HEARD));
    await send(serverMessage.arloState(PARTICIPANT));
    await waitFor(() => expect(document.body.textContent).not.toContain(HEARD));
    expect(document.body.textContent).not.toContain('Arlo heard');
  });

  test('nothing of it reaches Zoom\'s indicator or a notification', async () => {
    const { sdk } = await openAsOwner();
    await send(serverMessage.did(notUnderstood()));
    await waitFor(() => expect(notice()).toHaveTextContent(HEARD));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 350); }); });
    const said = JSON.stringify([sdk.setDynamicIndicator.mock.calls, sdk.showNotification?.mock?.calls ?? []]);
    expect(said).not.toContain('nodes');
    expect(said).not.toContain('understand');
    sdk.setDynamicIndicator.mock.calls.forEach(([options]) => expect(INDICATOR_STRINGS).toContain(options.text));
  });
});

describe('nowhere else', () => {
  test('a participant\'s panel shows nothing, also when it is told (the server tells owners only)', async () => {
    await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await screen.findByText(NOTES.summary);
    await send(serverMessage.did(notUnderstood()));
    await settle();
    expect(notice()).toBeNull();
    nothingOfIt();
  });

  test('a guest\'s panel shows nothing', async () => {
    await open({ guest: true, sdk: createZoomSdk({ role: 'attendee', screenName: 'Gus' }), state: PARTICIPANT });
    await screen.findByText(NOTES.summary);
    await send(serverMessage.did(notUnderstood()));
    await settle();
    expect(notice()).toBeNull();
    nothingOfIt();
  });

  test('the Collaborate page, which others see, shows nothing of it: not when it arrives there, and not one that was showing', async () => {
    const sdk = createZoomSdk();
    await openAsOwner({ sdk, state: { ...OWNER, notesShared: true } });
    await send(serverMessage.did(notUnderstood()));
    await waitFor(() => expect(notice()).toHaveTextContent(HEARD));
    await act(async () => {
      sdk.runningContext = 'inCollaborate';
      sdk.emit('onCollaborateChange', { action: 'x', timestamp: 1 });
    });
    await screen.findByRole('heading', { name: 'Meeting notes' });
    expect(notice()).toBeNull();
    nothingOfIt();
    await send(serverMessage.did(notUnderstood('act-2')));
    await settle();
    expect(notice()).toBeNull();
    nothingOfIt();
  });
});

describe('the meeting record', () => {
  const stored = { [arloPath('actions')]: () => json({ actions: [notUnderstood('act-old')] }) };
  const entries = () => [...screen.getByRole('log').children].map((node) => node.textContent);

  test('an owner reads what Arlo heard after the label', async () => {
    await open({ page: 'record', routes: stored, notes: null });
    await screen.findByText(/Could not understand a request/);
    expect(entries().some((line) => line.includes(`${LABEL} · heard “${HEARD}” · Ben asked · couldn't do it`))).toBe(true);
    // the record is no place for the notice
    expect(notice()).toBeNull();
  });

  test('a participant has no such line, whatever their panel is handed', async () => {
    await open({ page: 'record', routes: stored, notes: null, sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await screen.findByRole('heading', { name: 'Meeting record' });
    await send(serverMessage.did(notUnderstood('act-live')));
    await settle();
    nothingOfIt();
  });
});
