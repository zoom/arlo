import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import LiveNotes from './LiveNotes';

// What LiveNotes itself decides: which of its parts someone who cannot control
// Arlo gets. The parts are stand-ins; each has tests of its own.
vi.mock('./StatusLine', () => ({ default: ({ canControl }) => <div data-testid="status-line" data-can-control={String(canControl)} /> }));
vi.mock('./NotesDocument', () => ({ default: () => <div data-testid="notes-document" /> }));
vi.mock('./AskArlo', () => ({ default: ({ suggestion, stale }) => <div data-testid="ask-arlo" data-suggestion={suggestion?.text ?? ''} data-stale={String(stale === true)} /> }));
vi.mock('./GithubResult', () => ({ default: () => <div data-testid="github-result" /> }));
vi.mock('./ZoomDocResult', () => ({ default: () => <div data-testid="zoom-doc-result" /> }));
vi.mock('./ZoomMeetingsResult', () => ({ default: () => <div data-testid="zoom-meetings-result" /> }));
vi.mock('./PostNotesToChat', () => ({ default: () => <button type="button">Post notes to chat</button> }));
vi.mock('./OpenNotesForEveryone', () => ({ default: () => <button type="button">Open notes for everyone</button> }));
vi.mock('./LastDid', () => ({ default: () => <div data-testid="last-did" /> }));

const NOTES = { summary: 'The beta moves to March 3.', decisions: [], actionItems: [], updatedAt: '2026-11-23T12:00:00.000Z', throughSeqNo: 3 };

const show = (canControl, extra = {}) => render(
  <MemoryRouter>
    <LiveNotes
      {...extra}
      notes={NOTES}
      present
      paused={false}
      myStreamPaused={false}
      myStreamLive={canControl}
      canControl={canControl}
      recordPath="/meeting/M/record"
    />
  </MemoryRouter>,
);

describe('LiveNotes', () => {
  test('someone who can control Arlo gets one "Share" button that opens the ways of sharing the notes', async () => {
    show(true);
    // Closed at first: the notes, the record link, one button
    expect(screen.queryByRole('button', { name: 'Post notes to chat' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open notes for everyone' })).not.toBeInTheDocument();
    const share = screen.getByRole('button', { name: 'Share' });
    expect(share).toHaveAttribute('aria-expanded', 'false');
    await userEvent.click(share);
    expect(share).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('button', { name: 'Post notes to chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open notes for everyone' })).toBeInTheDocument();
    // "Who can ask" is in Settings, not here
    expect(screen.queryByText(/Who can ask/)).not.toBeInTheDocument();
    expect(screen.getByTestId('status-line')).toHaveAttribute('data-can-control', 'true');
  });

  test('someone who cannot (a guest, or not an owner) gets neither: posting to everyone is the owner\'s call', () => {
    show(false);
    expect(screen.queryByRole('button', { name: 'Post notes to chat' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Open notes for everyone' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Share' })).not.toBeInTheDocument();
    // the notes, the record link and the question input are still there
    expect(screen.getByTestId('notes-document')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Meeting record' })).toBeInTheDocument();
    expect(screen.getByTestId('ask-arlo')).toBeInTheDocument();
    expect(screen.getByTestId('status-line')).toHaveAttribute('data-can-control', 'false');
  });

  test('someone who can control Arlo shares the notes with everyone: one button, next to the record link', async () => {
    const onShareNotesChange = vi.fn(async () => true);
    show(true, { notesShared: false, onShareNotesChange });
    await userEvent.click(screen.getByRole('button', { name: 'Share' }));
    const share = screen.getByRole('button', { name: 'Share notes with everyone' });
    expect(share.closest('.arlo-notes-actions')).toContainElement(screen.getByRole('link', { name: 'Meeting record' }));
    expect(screen.queryByText('Shared with everyone in the meeting')).not.toBeInTheDocument();
    await userEvent.click(share);
    expect(onShareNotesChange).toHaveBeenCalledTimes(1);
    expect(onShareNotesChange).toHaveBeenCalledWith(true);
  });

  test('while they are shared it says so, and the button stops it', async () => {
    const onShareNotesChange = vi.fn(async () => true);
    show(true, { notesShared: true, onShareNotesChange });
    expect(screen.getByText('Shared with everyone in the meeting').closest('[role="status"]')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Share notes with everyone' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Stop sharing' }));
    expect(onShareNotesChange).toHaveBeenCalledWith(false);
    expect(screen.getByRole('button', { name: 'Post notes to chat' })).toBeInTheDocument();
  });

  test.each([false, true])('someone who cannot control Arlo has no sharing control (shared: %s)', (notesShared) => {
    show(false, { notesShared, onShareNotesChange: () => {} });
    expect(screen.queryByRole('button', { name: 'Share notes with everyone' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Stop sharing' })).not.toBeInTheDocument();
    expect(screen.queryByText('Shared with everyone in the meeting')).not.toBeInTheDocument();
  });

  test('the last thing Arlo did is shown to someone who can control Arlo', () => {
    show(true);
    expect(screen.getByTestId('last-did')).toBeInTheDocument();
  });

  test('and not to someone who cannot', () => {
    show(false);
    expect(screen.queryByTestId('last-did')).not.toBeInTheDocument();
  });

  test('while Arlo handles a request, what it answered before is marked as old', () => {
    show(true, { thinking: true });
    expect(screen.getByTestId('github-result').parentElement).toHaveAttribute('data-stale', 'true');
    expect(screen.getByTestId('zoom-doc-result').parentElement).toBe(screen.getByTestId('github-result').parentElement);
    expect(screen.getByTestId('zoom-meetings-result').parentElement).toBe(screen.getByTestId('github-result').parentElement);
    expect(screen.getByTestId('ask-arlo')).toHaveAttribute('data-stale', 'true');
  });

  test('and not otherwise', () => {
    show(true);
    expect(screen.getByTestId('github-result').parentElement).not.toHaveAttribute('data-stale');
    expect(screen.getByTestId('ask-arlo')).toHaveAttribute('data-stale', 'false');
  });

  const showWith = (props) => render(
    <MemoryRouter>
      <LiveNotes present paused={false} myStreamPaused={false} myStreamLive canControl recordPath="/meeting/M/record" {...props} />
    </MemoryRouter>,
  );

  test('before the first notes an owner is shown what to ask, and a press fills the input', async () => {
    showWith({ notes: null });
    await userEvent.click(screen.getByRole('button', { name: 'Summarize the meeting so far' }));
    expect(screen.getByTestId('ask-arlo')).toHaveAttribute('data-suggestion', 'Summarize the meeting so far');
  });

  test('no examples once there are notes, while Arlo is out, or for someone who cannot control Arlo', () => {
    showWith({ notes: NOTES }).unmount();
    expect(screen.queryByRole('button', { name: 'Summarize the meeting so far' })).not.toBeInTheDocument();
    showWith({ notes: null, present: false }).unmount();
    expect(screen.queryByRole('button', { name: 'Summarize the meeting so far' })).not.toBeInTheDocument();
    showWith({ notes: null, canControl: false });
    expect(screen.queryByRole('button', { name: 'Summarize the meeting so far' })).not.toBeInTheDocument();
  });

  test.each([
    ['their own stream is paused', { myStreamPaused: true }],
    ['every stream in the meeting is paused', { paused: true }],
  ])('no examples while Arlo is paused (%s): it hears nothing said after "Arlo, …"', (_, props) => {
    showWith({ notes: null, ...props });
    expect(screen.queryByText(/Try asking/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Summarize the meeting so far' })).not.toBeInTheDocument();
  });
});
