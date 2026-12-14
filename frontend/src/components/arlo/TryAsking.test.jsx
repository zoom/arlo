import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import TryAsking, { EXAMPLES } from './TryAsking';

test('three fixed examples; pressing one hands its words over and does nothing else', async () => {
  const onPick = vi.fn();
  render(<TryAsking onPick={onPick} />);
  expect(screen.getByText('Try asking, or say it aloud after “Arlo, …”')).toBeInTheDocument();
  expect(EXAMPLES).toHaveLength(3);
  for (const text of EXAMPLES) expect(screen.getByRole('button', { name: text })).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: EXAMPLES[1] }));
  expect(onPick).toHaveBeenCalledTimes(1);
  expect(onPick).toHaveBeenCalledWith(EXAMPLES[1]);
});
