import { render, screen } from '@testing-library/react';
import { vi } from 'vitest';
import LastDid from './LastDid';

let actions = [];
vi.mock('../../contexts/ArloContext', () => ({ useArlo: () => ({ actions }) }));

const action = (id, label, status = 'done', at = 1) => ({ id, at, tool: 't', label, status, askedBy: 'Ana', channel: 'voice', public: true, heard: null });

test('nothing while Arlo has done nothing', () => {
  actions = [action('a', 'Set a timer', 'failed')];
  const { container } = render(<LastDid />);
  expect(container).toBeEmptyDOMElement();
});

test('the newest thing that was done, as text, without who asked', () => {
  actions = [action('a', 'Set a timer', 'done', 1), action('b', 'Opened the notes for everyone', 'done', 2), action('c', 'Muted everyone', 'declined', 3)];
  render(<LastDid />);
  expect(screen.getByText('Arlo did: Opened the notes for everyone')).toBeInTheDocument();
  expect(screen.queryByText(/Ana/)).not.toBeInTheDocument();
});

test('a label that looks like markup stays text', () => {
  actions = [action('a', '<img src=x onerror=alert(1)>')];
  const { container } = render(<LastDid />);
  expect(screen.getByText('Arlo did: <img src=x onerror=alert(1)>')).toBeInTheDocument();
  expect(container.querySelector('img')).toBeNull();
});
