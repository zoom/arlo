import { act, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import {
  FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath,
  ARLO_ABSENT, server, send, settle, OWNER, ANA_BROUGHT_ARLO, NOTES,
} from '../test/harness';

// When the server says the last run to write the notes failed, the notes
// screen says so in fixed words, and stops saying it when notes arrive.
const BEHIND_EMPTY = 'Arlo couldn\'t write the notes yet. It will try again.';
const BEHIND = 'These notes are behind. Arlo will try again.';
// After Arlo has left nothing is tried: only what is true is said
const BEHIND_LEFT = 'These notes are behind.';
const LISTENING = 'Arlo is listening. Notes appear after the first minute or so.';
const SHARED = { ...ANA_BROUGHT_ARLO, notesShared: true };

afterEach(() => {
  vi.restoreAllMocks();
  resetHarness();
});

async function open(state = OWNER, routes = {}) {
  mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }), ...routes });
  renderInMeeting();
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
}

test('before any notes: the empty line gives way to the failure line, and back', async () => {
  await open();
  expect(await screen.findByText(LISTENING)).toBeInTheDocument();
  await send(serverMessage.notesStatus(true));
  expect(await screen.findByText(BEHIND_EMPTY)).toBeInTheDocument();
  expect(screen.queryByText(LISTENING)).not.toBeInTheDocument();
  await send(serverMessage.notes(NOTES));
  expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND_EMPTY)).not.toBeInTheDocument();
  expect(screen.queryByText(BEHIND)).not.toBeInTheDocument();
});

test('with notes on screen: one quiet line under them', async () => {
  await open();
  await send(serverMessage.notes(NOTES));
  await screen.findByText(NOTES.summary);
  await send(serverMessage.notesStatus(true));
  expect(await screen.findByText(BEHIND)).toBeInTheDocument();
});

test('with notes on screen after Arlo has left: behind, without a promise to try again', async () => {
  await open();
  await send(serverMessage.notes(NOTES));
  await screen.findByText(NOTES.summary);
  await send(serverMessage.notesStatus(true));
  expect(await screen.findByText(BEHIND)).toBeInTheDocument();
  await send(serverMessage.status('rtms_stopped'));
  await send(serverMessage.arloState({ ...OWNER, present: false, myStreamLive: false }));
  expect(await screen.findByText(BEHIND_LEFT)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND)).not.toBeInTheDocument();
  expect(screen.getByText(NOTES.summary)).toBeInTheDocument();
});

test('anything but the server\'s own true is not a failure', async () => {
  await open();
  await send(serverMessage.notesStatus('yes'));
  expect(await screen.findByText(LISTENING)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND_EMPTY)).not.toBeInTheDocument();
});

test('a panel that opens after the failure reads it with the notes', async () => {
  await open(OWNER, { [arloPath('notes')]: () => json({ notes: NOTES, stalled: true }) });
  expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
  expect(await screen.findByText(BEHIND)).toBeInTheDocument();
});

test('a status for another meeting is not this meeting\'s', async () => {
  await open();
  await send(serverMessage.notesStatus(true, 'ANOTHER-MEETING=='));
  await settle();
  expect(screen.getByText(LISTENING)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND_EMPTY)).not.toBeInTheDocument();
});

test('someone reading shared notes is told too', async () => {
  await open(SHARED);
  await send(serverMessage.notes(NOTES));
  await screen.findByText(NOTES.summary);
  await send(serverMessage.notesStatus(true));
  expect(await screen.findByText(BEHIND)).toBeInTheDocument();
});

test('a participant the notes are not shared with never holds the status', async () => {
  await open(ANA_BROUGHT_ARLO);
  await send(serverMessage.notesStatus(true));
  await settle();
  expect(screen.queryByText(BEHIND)).not.toBeInTheDocument();
  expect(screen.queryByText(BEHIND_EMPTY)).not.toBeInTheDocument();
  // Shared later, with notes that are current: nothing of the earlier status shows
  await send(serverMessage.arloState(SHARED));
  await send(serverMessage.notes(NOTES));
  expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND)).not.toBeInTheDocument();
});

test('when sharing stops the status goes with the notes', async () => {
  // The notes route never answers with a failure: only the socket's word could show one
  await open(SHARED, { [arloPath('notes')]: () => json({ notes: NOTES, stalled: false }) });
  await screen.findByText(NOTES.summary);
  await send(serverMessage.notesStatus(true));
  expect(await screen.findByText(BEHIND)).toBeInTheDocument();
  await send(serverMessage.arloState(ANA_BROUGHT_ARLO));
  await waitFor(() => expect(screen.queryByText(NOTES.summary)).not.toBeInTheDocument());
  expect(screen.queryByText(BEHIND)).not.toBeInTheDocument();
  await send(serverMessage.arloState(SHARED));
  expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND)).not.toBeInTheDocument();
});

/** A route whose answer the test gives later: `route` for mockFetch, `answer(response)` to give it. */
function heldBack() {
  let give;
  const answered = new Promise((resolve) => { give = resolve; });
  const route = vi.fn(() => answered);
  return { route, answer: (response) => act(async () => { give(response); await answered; }) };
}

test('a read that answers after newer notes arrived does not call them behind', async () => {
  const notesRoute = heldBack();
  await open(OWNER, { [arloPath('notes')]: notesRoute.route });
  await waitFor(() => expect(notesRoute.route).toHaveBeenCalled());
  // The run that failed was tried again and succeeded while the read was on its way
  const newer = { ...NOTES, summary: 'The beta moves to March 10.', throughSeqNo: NOTES.throughSeqNo + 5 };
  await send(serverMessage.notes(newer));
  await notesRoute.answer(json({ notes: NOTES, stalled: true }));
  await settle();
  expect(screen.getByText(newer.summary)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND)).not.toBeInTheDocument();
});

test('a read that answers after the socket said the notes are behind does not take that back', async () => {
  const notesRoute = heldBack();
  await open(OWNER, { [arloPath('notes')]: notesRoute.route });
  await waitFor(() => expect(notesRoute.route).toHaveBeenCalled());
  await send(serverMessage.notesStatus(true));
  await notesRoute.answer(json({ notes: NOTES, stalled: false }));
  expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
  expect(screen.getByText(BEHIND)).toBeInTheDocument();
});

test('shared notes the server refuses to read again take the status with them', async () => {
  const notesRoute = heldBack();
  await open(SHARED, { [arloPath('notes')]: notesRoute.route });
  await waitFor(() => expect(notesRoute.route).toHaveBeenCalled());
  await send(serverMessage.notesStatus(true));
  await notesRoute.answer(json({}, 403));
  await settle();
  // This person then brings Arlo in themselves: nothing of the earlier status shows
  await send(serverMessage.arloState({ ...OWNER, notesShared: true }));
  expect(await screen.findByText(LISTENING)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND_EMPTY)).not.toBeInTheDocument();
});

test('a status sent to a participant the notes are not shared with is not held for when they become an owner', async () => {
  // The notes route says nothing: only a status held from before could show
  await open(ANA_BROUGHT_ARLO, { [arloPath('notes')]: () => json({}, 500) });
  await send(serverMessage.notesStatus(true));
  await send(serverMessage.arloState(OWNER));
  expect(await screen.findByText(LISTENING)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND_EMPTY)).not.toBeInTheDocument();
});

test('a status held while the notes were shared is gone when sharing stops, also for a later owner', async () => {
  await open(SHARED, { [arloPath('notes')]: () => json({}, 500) });
  await send(serverMessage.notesStatus(true));
  await send(serverMessage.arloState(ANA_BROUGHT_ARLO));
  await send(serverMessage.arloState(OWNER));
  expect(await screen.findByText(LISTENING)).toBeInTheDocument();
  expect(screen.queryByText(BEHIND_EMPTY)).not.toBeInTheDocument();
});
