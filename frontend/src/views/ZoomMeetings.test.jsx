import { render, screen, waitFor, act, within } from '@testing-library/react';
import { vi } from 'vitest';
import App from '../App';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath, ARLO_ABSENT, MEETING,
} from '../test/harness';

// "Arlo, when did we last meet about pricing?": the panel's part. What Zoom
// answered about the owner's past meetings, on the owner's notes screen
// (`arlo.result`), and the line about it in Settings. Driven through the real
// app in a fake meeting.

const DAY = (iso) => new Date(iso).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
const LIST = {
  kind: 'zoom_meetings',
  total: 2,
  meetings: [
    { topic: 'Pricing sync', startedAt: '2026-11-25T16:00:00.000Z', durationMinutes: 45, hasSummary: true },
    { topic: '<b>Weekly</b> https://evil.example', startedAt: '2026-11-20T10:00:00.000Z', durationMinutes: null, hasSummary: false },
  ],
};
const SUMMARY = {
  kind: 'zoom_meeting_summary',
  meeting: { topic: 'Pricing sync', startedAt: '2026-11-25T16:00:00.000Z' },
  summary: 'They agreed on the price.\nBen sends the offer.',
};
const DOC = { kind: 'zoom_doc_created', title: 'Meeting notes', url: 'https://us01docs.zoom.us/doc/AbC' };
const OWNER = { present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'anyone', notesShared: true };
const NOTES = { summary: 'The beta moves to March 3.', decisions: [], actionItems: [], updatedAt: '2026-11-23T12:00:00.000Z', throughSeqNo: 9 };
const A1 = 'aaaaaaaa-1111-4111-8111-111111111111';

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const result = (value) => ({ type: 'arlo.result', data: { meetingId: MEETING, actionId: A1, result: value } });
const card = () => screen.queryByRole('region', { name: 'From your Zoom meetings' });

async function open({ sdk = createZoomSdk(), guest = false, state = OWNER } = {}) {
  mockFetch({
    '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true, zoomDocs: { enabled: true } } }),
    [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }),
  }, { signedIn: !guest });
  renderInMeeting({ sdk, guest });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.subscribed());
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  await send(serverMessage.notes(NOTES));
}

afterEach(() => {
  vi.restoreAllMocks();
  resetHarness();
});

describe('what Zoom answered about past meetings, on the owner\'s notes screen', () => {
  test('a list: each meeting\'s topic as text, its day and length, and whether Zoom has a summary', async () => {
    await open();
    await send(result(LIST));
    const region = await screen.findByRole('region', { name: 'From your Zoom meetings' });
    expect(within(region).getByRole('heading', { name: 'Past meetings' })).toBeInTheDocument();
    const items = within(region).getAllByRole('listitem').map((item) => item.textContent);
    expect(items).toEqual([
      `Pricing sync${DAY(LIST.meetings[0].startedAt)} · 45 min · has a summary`,
      `<b>Weekly</b> https://evil.example${DAY(LIST.meetings[1].startedAt)}`,
    ]);
    // Text only: nothing of Zoom's becomes markup or a link
    expect(region.querySelector('b, a')).toBeNull();
    expect(within(region).getByText('Only you see this.')).toBeInTheDocument();
    // Other meetings' content is never posted from here
    expect(within(region).queryByRole('button', { name: /chat/i })).not.toBeInTheDocument();
    await act(async () => { within(region).getByRole('button', { name: 'Close' }).click(); });
    expect(card()).not.toBeInTheDocument();
  });

  test('a summary: the meeting, the day, and Zoom\'s words as plain text with their lines', async () => {
    await open();
    await send(result(SUMMARY));
    const region = await screen.findByRole('region', { name: 'From your Zoom meetings' });
    expect(within(region).getByRole('heading', { name: 'Pricing sync' })).toBeInTheDocument();
    expect(within(region).getByText(`${DAY(SUMMARY.meeting.startedAt)} · From Zoom's summary of that meeting`)).toBeInTheDocument();
    const body = region.querySelector('.arlo-github-body');
    expect(body.textContent).toBe(SUMMARY.summary);
    expect(within(region).queryByRole('button', { name: /chat/i })).not.toBeInTheDocument();
  });

  test('a meeting without a summary says so', async () => {
    await open();
    await send(result({ ...SUMMARY, summary: null }));
    const region = await screen.findByRole('region', { name: 'From your Zoom meetings' });
    expect(within(region).getByText('Zoom has no summary for that meeting.')).toBeInTheDocument();
  });

  test('one result at a time: it takes the place of a Zoom Doc card, and a new one takes its place', async () => {
    await open();
    await send(result(DOC));
    expect(await screen.findByRole('region', { name: 'From Zoom Docs' })).toBeInTheDocument();
    await send(result(LIST));
    expect(await screen.findByRole('region', { name: 'From your Zoom meetings' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'From Zoom Docs' })).not.toBeInTheDocument();
    await send(result(SUMMARY));
    await screen.findByRole('heading', { name: 'Pricing sync' });
    expect(screen.getAllByRole('region', { name: 'From your Zoom meetings' })).toHaveLength(1);
    await send(result(DOC));
    await waitFor(() => expect(card()).not.toBeInTheDocument());
  });

  test('something that is not a result shows nothing and leaves the card that is there', async () => {
    await open();
    await send(result(LIST));
    await screen.findByRole('region', { name: 'From your Zoom meetings' });
    await send(result({ kind: 'zoom_meetings', meetings: 'all of them' }));
    await send(result({ kind: 'zoom_meeting_summary', meeting: null, summary: 'x' }));
    expect(screen.getByRole('heading', { name: 'Past meetings' })).toBeInTheDocument();
  });

  test('never for a participant, a guest, or after the meeting', async () => {
    await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await send(result(LIST));
    await screen.findByText(NOTES.summary);
    expect(card()).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Pricing sync/);
  });
});

describe('Settings → Connectors → Zoom: past meetings', () => {
  async function openSettings(zoom) {
    mockFetch({
      '/api/connectors': () => json({ github: { available: false, connected: false, login: null }, zoom }),
      [arloPath('state')]: () => json({ ...ARLO_ABSENT }),
    });
    window.zoomSdk = createZoomSdk();
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    localStorage.setItem('arlo-vertical', 'notes');
    localStorage.setItem('arlo-auto-start', 'false');
    window.location.hash = '#/settings';
    render(<App />);
    await screen.findByRole('heading', { name: 'Connectors' });
  }
  const CAN = 'Arlo can look up your past Zoom meetings.';
  const CANNOT = 'Arlo doesn\'t have access to your past Zoom meetings yet.';

  test('with the access: it says so, and there is nothing to add', async () => {
    await openSettings({ available: true, docs: true, meetings: true });
    expect(await screen.findByText(CAN)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add access in your browser' })).not.toBeInTheDocument();
  });

  test('without it: it says so, with the one button that adds what is missing', async () => {
    await openSettings({ available: true, docs: true, meetings: false });
    expect(await screen.findByText(CANNOT)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add access in your browser' })).toHaveLength(1);
  });

  test('anything but exactly true is no access; a deployment without Zoom\'s MCP server shows no row', async () => {
    await openSettings({ available: true, docs: false, meetings: 'yes' });
    expect(await screen.findByText(CANNOT)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add access in your browser' })).toHaveLength(1);
    resetHarness();
    document.body.innerHTML = '';
  });
});
