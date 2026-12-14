import { render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import AskArlo from './AskArlo';

const ask = vi.fn();
vi.mock('../../contexts/ArloContext', () => ({
  useArlo: () => ({
    ask, asking: false, actions: [], githubResult: null, zoomDocResult: null, zoomMeetingsResult: null,
  }),
}));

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
