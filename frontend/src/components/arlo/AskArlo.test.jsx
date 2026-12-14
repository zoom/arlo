import { act, fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import AskArlo from './AskArlo';

const ask = vi.fn();
vi.mock('../../contexts/ArloContext', () => ({
  useArlo: () => ({
    ask, asking: false, actions: [], githubResult: null, zoomDocResult: null, zoomMeetingsResult: null,
  }),
}));

beforeEach(() => {
  ask.mockReset();
  ask.mockResolvedValue({ answer: 'March 3.' });
});

test('an example request fills the box and takes the focus there; nothing is sent', () => {
  const { rerender } = render(<AskArlo />);
  const input = screen.getByLabelText('Ask Arlo');
  expect(input).toHaveValue('');
  rerender(<AskArlo suggestion={{ text: 'What did we decide?', n: 1 }} />);
  expect(input).toHaveValue('What did we decide?');
  expect(input).toHaveFocus();
  expect(ask).not.toHaveBeenCalled();
});

test('an example longer than the box takes is cut to what the box takes', () => {
  render(<AskArlo suggestion={{ text: 'a'.repeat(600), n: 1 }} />);
  expect(screen.getByLabelText('Ask Arlo')).toHaveValue('a'.repeat(500));
});

test('what the owner types after an example stays when the component renders again', async () => {
  const suggestion = { text: 'What did we decide?', n: 1 };
  const { rerender } = render(<AskArlo suggestion={suggestion} />);
  const input = screen.getByLabelText('Ask Arlo');
  await userEvent.type(input, ' About the beta');
  rerender(<AskArlo suggestion={suggestion} />);
  expect(input).toHaveValue('What did we decide? About the beta');
  expect(ask).not.toHaveBeenCalled();
});

test('Enter sends the question; an Enter that repeats because the key is held does not', async () => {
  render(<AskArlo suggestion={{ text: 'What did we decide?', n: 1 }} />);
  const input = screen.getByLabelText('Ask Arlo');
  // The key that pressed the example is still down: the browser repeats it into the box.
  // fireEvent answers false when the default (sending the form) was prevented
  expect(fireEvent.keyDown(input, { key: 'Enter', repeat: true })).toBe(false);
  expect(ask).not.toHaveBeenCalled();
  expect(fireEvent.keyDown(input, { key: 'a', repeat: true })).toBe(true);
  expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(true);
  await userEvent.type(input, '{Enter}');
  expect(ask).toHaveBeenCalledTimes(1);
  expect(ask).toHaveBeenCalledWith('What did we decide?');
  expect(input).toHaveValue('');
});

test('an example pressed while Arlo answers is still in the box when the answer arrives', async () => {
  let answerNow;
  ask.mockReturnValue(new Promise((resolve) => { answerNow = resolve; }));
  const { rerender } = render(<AskArlo />);
  const input = screen.getByLabelText('Ask Arlo');
  await userEvent.type(input, 'When is the beta?{Enter}');
  expect(ask).toHaveBeenCalledWith('When is the beta?');
  rerender(<AskArlo suggestion={{ text: 'Set a five-minute timer', n: 1 }} />);
  expect(input).toHaveValue('Set a five-minute timer');
  await act(async () => { answerNow({ answer: 'March 3.' }); });
  expect(screen.getByText('March 3.')).toBeInTheDocument();
  expect(input).toHaveValue('Set a five-minute timer');
  expect(ask).toHaveBeenCalledTimes(1);
});

test('the answer is a card that says what it is, announced when it comes, and "Close" takes it away', async () => {
  ask.mockResolvedValue({ answer: 'March 3.\nBen confirms.' });
  render(<AskArlo />);
  await userEvent.type(screen.getByLabelText('Ask Arlo'), 'When is the beta?{Enter}');
  const card = await screen.findByRole('region', { name: 'Arlo\'s answer' });
  expect(within(card).getByRole('heading', { level: 2, name: 'Arlo\'s answer' })).toBeVisible();
  const text = within(card).getByText(/March 3\./);
  expect(text.textContent).toBe('March 3.\nBen confirms.');
  expect(text.closest('[aria-live="polite"]')).not.toBeNull();
  expect(card).not.toHaveAttribute('data-stale');
  expect(within(card).queryByRole('button', { name: 'Post to chat' })).not.toBeInTheDocument();
  await userEvent.click(within(card).getByRole('button', { name: 'Close' }));
  expect(screen.queryByRole('region', { name: 'Arlo\'s answer' })).not.toBeInTheDocument();
});

test('`stale` marks the answer\'s card', async () => {
  const { rerender } = render(<AskArlo />);
  await userEvent.type(screen.getByLabelText('Ask Arlo'), 'When is the beta?{Enter}');
  const card = await screen.findByRole('region', { name: 'Arlo\'s answer' });
  rerender(<AskArlo stale />);
  expect(card).toHaveAttribute('data-stale', 'true');
});
