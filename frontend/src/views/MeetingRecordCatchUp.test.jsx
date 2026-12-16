import { screen, waitFor, act } from '@testing-library/react';
import {
  FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, MEETING, server, send,
} from '../test/harness';

// The meeting record of a panel that lost its connection, was subscribed late
// or was left and opened again: it catches up from the server, asks only after
// the server placed it in the meeting, and shows nothing twice.

const stored = (seqNo, text) => ({
  seqNo, text, speakerId: '1', speakerLabel: 'Ana', tStartMs: 1000 * seqNo, tEndMs: 1000 * seqNo,
});
const transcriptPath = `/api/meetings/by-zoom-id/${encodeURIComponent(MEETING)}/transcript`;
const openRecord = (options = {}) => renderInMeeting({ ...options, page: 'record' });

afterEach(resetHarness);

test('after the connection drops and returns, the missed lines are fetched', async () => {
  let segments = [stored(1, 'First line.')];
  const fetchMock = mockFetch({ [transcriptPath]: () => json({ segments }) });
  openRecord();
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.status('rtms_started'));
  expect(await screen.findByText('First line.')).toBeInTheDocument();

  const first = server();
  segments = [stored(1, 'First line.'), stored(2, 'Said while I was disconnected.')];
  await act(async () => { first.close(1006); });

  // The panel reconnects by itself after 5 seconds
  await waitFor(() => {
    expect(server()).not.toBe(first);
    expect(server().readyState).toBe(FakeWebSocket.OPEN);
  }, { timeout: 8000 });
  await send(serverMessage.status('rtms_started'));

  expect(await screen.findByText('Said while I was disconnected.')).toBeInTheDocument();
  expect(screen.getAllByText('First line.')).toHaveLength(1);
  const transcriptCalls = fetchMock.mock.calls.filter(([url]) => String(url).startsWith(transcriptPath));
  expect(transcriptCalls.length).toBeGreaterThanOrEqual(2);
}, 15000);

test('history is loaded again when the server confirms the subscription, closing the gap before live lines', async () => {
  let segments = [stored(1, 'First line.')];
  const fetchMock = mockFetch({ [transcriptPath]: () => json({ segments }) });
  openRecord();
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  const callsBefore = fetchMock.mock.calls.filter(([url]) => String(url).startsWith(transcriptPath)).length;

  // A line is stored after the first load but before this socket is subscribed
  segments = [stored(1, 'First line.'), stored(2, 'Said in the gap.')];
  await send({ type: 'subscribed', data: { meetingId: MEETING } });
  await send(serverMessage.status('rtms_started'));

  expect(await screen.findByText('Said in the gap.')).toBeInTheDocument();
  const callsAfter = fetchMock.mock.calls.filter(([url]) => String(url).startsWith(transcriptPath)).length;
  expect(callsAfter).toBe(callsBefore + 1);
});

test('a timeline event that arrives both in history and live is shown once', async () => {
  const eventsPath = `/api/meetings/by-zoom-id/${encodeURIComponent(MEETING)}/participant-events`;
  const joined = { id: 'event-1', eventType: 'joined', participantName: 'Bo', participantId: '12', timestamp: Date.now() };
  mockFetch({
    [transcriptPath]: () => json({ segments: [stored(1, 'Hello.')] }),
    [eventsPath]: () => json({ events: [joined] }),
  });
  openRecord();
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.status('rtms_started'));
  expect(await screen.findByText('Hello.')).toBeInTheDocument();

  const before = screen.queryAllByText(/Bo/).length;
  expect(before).toBeGreaterThan(0);
  await send({ type: 'participant.event', data: { meetingId: MEETING, event: joined } });
  await send({ type: 'participant.event', data: { meetingId: MEETING, event: joined } });
  expect(screen.queryAllByText(/Bo/)).toHaveLength(before);
});

test('what was said survives leaving the record and coming back', async () => {
  mockFetch();
  openRecord();
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.segment(1, 'Said before navigating.'));
  expect(await screen.findByText('Said before navigating.')).toBeInTheDocument();

  await act(async () => { window.location.hash = '#/settings'; });
  await waitFor(() => expect(screen.queryByText('Said before navigating.')).not.toBeInTheDocument());
  await send(serverMessage.segment(2, 'Said while away.'));

  await act(async () => { window.location.hash = `#/meeting/${encodeURIComponent(MEETING)}/record`; });
  expect(await screen.findByText('Said before navigating.')).toBeInTheDocument();
  expect(screen.getByText('Said while away.')).toBeInTheDocument();
});

test('the stored transcript is asked for only after the server placed this panel in the meeting', async () => {
  const calls = [];
  const fetchMock = mockFetch({
    '/api/meetings/by-zoom-id/': ({ url }) => {
      calls.push(url);
      return url.endsWith('/transcript') ? json({ segments: [stored(1, 'Stored earlier.')] }) : json({});
    },
  });
  openRecord();
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await waitFor(() => expect(calls.some((url) => url.endsWith('/transcript'))).toBe(true));

  const order = fetchMock.mock.calls.map(([url]) => String(url));
  const verified = order.findIndex((url) => url.includes('/api/auth/meeting-access'));
  const firstScoped = order.findIndex((url) => url.includes('/api/meetings/by-zoom-id/'));
  expect(verified).toBeGreaterThanOrEqual(0);
  expect(firstScoped).toBeGreaterThan(verified);

  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.segment(2, 'Said live.'));
  expect(await screen.findByText('Stored earlier.')).toBeInTheDocument();
  expect(screen.getByText('Said live.')).toBeInTheDocument();
});
