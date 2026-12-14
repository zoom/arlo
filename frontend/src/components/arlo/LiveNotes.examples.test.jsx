import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { vi } from 'vitest';
import LiveNotes from './LiveNotes';

// The example requests with the real Ask box, through the notes screen: a
// press fills the box and nothing is sent to Arlo. The screen's other parts
// are stand-ins; each has tests of its own.
const ask = vi.fn();
vi.mock('../../contexts/ArloContext', () => ({
  useArlo: () => ({
    ask, asking: false, actions: [], githubResult: null, zoomDocResult: null, zoomMeetingsResult: null,
  }),
}));
vi.mock('./StatusLine', () => ({ default: () => <div data-testid="status-line" /> }));
vi.mock('./NotesDocument', () => ({ default: () => <div data-testid="notes-document" /> }));
vi.mock('./GithubResult', () => ({ default: () => null }));
vi.mock('./ZoomDocResult', () => ({ default: () => null }));
vi.mock('./ZoomMeetingsResult', () => ({ default: () => null }));
vi.mock('./PostNotesToChat', () => ({ default: () => null }));
vi.mock('./OpenNotesForEveryone', () => ({ default: () => null }));
vi.mock('./LastDid', () => ({ default: () => null }));

beforeEach(() => {
  ask.mockReset();
});

const show = () => render(
  <MemoryRouter>
    <LiveNotes notes={null} present paused={false} myStreamPaused={false} myStreamLive canControl recordPath="/meeting/M/record" />
  </MemoryRouter>,
);

test('pressing an example, with the pointer or with Enter, fills the Ask box and sends nothing', async () => {
  show();
  const input = screen.getByLabelText('Ask Arlo');
  await userEvent.click(screen.getByRole('button', { name: 'Summarize the meeting so far' }));
  expect(input).toHaveValue('Summarize the meeting so far');
  expect(input).toHaveFocus();
  screen.getByRole('button', { name: 'What did we decide?' }).focus();
  await userEvent.keyboard('{Enter}');
  expect(input).toHaveValue('What did we decide?');
  expect(input).toHaveFocus();
  expect(ask).not.toHaveBeenCalled();
});

test('the same example pressed again fills the box again after the owner emptied it', async () => {
  show();
  const input = screen.getByLabelText('Ask Arlo');
  const example = screen.getByRole('button', { name: 'Set a five-minute timer' });
  await userEvent.click(example);
  await userEvent.clear(input);
  expect(input).toHaveValue('');
  await userEvent.click(example);
  expect(input).toHaveValue('Set a five-minute timer');
  expect(ask).not.toHaveBeenCalled();
});

test('with no result card the place for them holds nothing at all, so it takes no room (CSS :empty)', () => {
  const { container } = show();
  expect(container.querySelector('.arlo-results').childNodes).toHaveLength(0);
});
