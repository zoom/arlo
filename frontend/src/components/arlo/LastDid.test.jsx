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

test('names what finished last, not what was asked last', () => {
  // The post is asked first and waits for the owner; a timer is asked and done meanwhile
  actions = [action('post', 'Posted the notes to chat', 'waiting_approval', 1), action('timer', 'Set a timer', 'done', 2)];
  const { rerender } = render(<LastDid />);
  expect(screen.getByText('Arlo did: Set a timer')).toBeInTheDocument();

  // The owner agrees: the post is done, with the time it was asked
  actions = [action('post', 'Posted the notes to chat', 'done', 1), action('timer', 'Set a timer', 'done', 2)];
  rerender(<LastDid />);
  expect(screen.getByText('Arlo did: Posted the notes to chat')).toBeInTheDocument();
  expect(screen.queryByText('Arlo did: Set a timer')).not.toBeInTheDocument();
});

test('the line stays until something new is done', () => {
  actions = [action('post', 'Posted the notes to chat', 'waiting_approval', 1), action('timer', 'Set a timer', 'done', 2)];
  const { rerender } = render(<LastDid />);
  actions = [action('post', 'Posted the notes to chat', 'done', 1), action('timer', 'Set a timer', 'done', 2)];
  rerender(<LastDid />);

  // The same actions again, as a new array
  actions = actions.map((one) => ({ ...one }));
  rerender(<LastDid />);
  expect(screen.getByText('Arlo did: Posted the notes to chat')).toBeInTheDocument();

  // Something asked later that was not done changes nothing
  actions = [...actions, action('mute', 'Muted everyone', 'declined', 3), action('doc', 'Saved the notes', 'waiting_approval', 4)];
  rerender(<LastDid />);
  expect(screen.getByText('Arlo did: Posted the notes to chat')).toBeInTheDocument();
});

test('of several that are new at once, the one asked last', () => {
  actions = [action('a', 'Set a timer', 'done', 5)];
  const { rerender } = render(<LastDid />);
  actions = [action('b', 'Shared the notes', 'done', 3), action('c', 'Opened the notes for everyone', 'done', 4), action('a', 'Set a timer', 'done', 5)];
  rerender(<LastDid />);
  expect(screen.getByText('Arlo did: Opened the notes for everyone')).toBeInTheDocument();
});

test('when the action it named is gone, the newest that is left, or nothing', () => {
  actions = [action('a', 'Set a timer', 'done', 1), action('b', 'Found an issue', 'done', 2)];
  const { rerender, container } = render(<LastDid />);
  expect(screen.getByText('Arlo did: Found an issue')).toBeInTheDocument();
  actions = [action('a', 'Set a timer', 'done', 1)];
  rerender(<LastDid />);
  expect(screen.getByText('Arlo did: Set a timer')).toBeInTheDocument();
  actions = [];
  rerender(<LastDid />);
  expect(container).toBeEmptyDOMElement();
});
