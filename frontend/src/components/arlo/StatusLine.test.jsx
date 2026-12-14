import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import StatusLine from './StatusLine';

// The status line on a page everyone sees (`quiet`): where Arlo is, without
// Pause and Remove Arlo. Resume stays: a paused Arlo hears no request to come back. The line alone, with the meeting's stream faked.

const meeting = {
  rtmsPhase: 'active', rtmsActive: true, rtmsPaused: false, rtmsLoading: false, rtmsError: null, rtmsWaitingLong: false,
  startRTMS: vi.fn(), stopRTMS: vi.fn(), pauseRTMS: vi.fn(), resumeRTMS: vi.fn(),
};
vi.mock('../../contexts/MeetingContext', () => ({ useMeeting: () => meeting }));
vi.mock('../../contexts/ZoomSdkContext', () => ({ useZoomSdk: () => ({ userContext: { role: 'host' } }) }));

const button = (name) => screen.queryByRole('button', { name });
const line = (props) => <StatusLine present paused={false} myStreamLive canControl {...props} />;

afterEach(() => {
  Object.assign(meeting, { rtmsPhase: 'active', rtmsActive: true, rtmsPaused: false });
  vi.clearAllMocks();
});

test('quiet: the label without Pause and Remove Arlo; without it both are there', () => {
  const { rerender } = render(line({ quiet: true }));
  expect(screen.getByText('Arlo is in the meeting')).toBeInTheDocument();
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  rerender(line({ quiet: false }));
  expect(button('Pause')).toBeInTheDocument();
  expect(button('Remove Arlo')).toBeInTheDocument();
});

test('quiet: a paused Arlo is said, with Resume and nothing else: a paused Arlo hears nothing, so the button is the way back', async () => {
  render(line({ quiet: true, myStreamPaused: true }));
  expect(screen.getByText('Arlo is paused')).toBeInTheDocument();
  expect(screen.getAllByRole('button').map((one) => one.textContent)).toEqual(['Resume']);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Resume' }));
  expect(meeting.resumeRTMS).toHaveBeenCalledTimes(1);
  expect(meeting.resumeRTMS).toHaveBeenCalledWith({ pausedOnServer: true });
  expect(meeting.pauseRTMS).not.toHaveBeenCalled();
  expect(meeting.stopRTMS).not.toHaveBeenCalled();
});

test('quiet: "Bring Arlo back" stays when Arlo has left', async () => {
  Object.assign(meeting, { rtmsPhase: 'idle', rtmsActive: false });
  render(line({ quiet: true, present: false, myStreamLive: false }));
  expect(screen.getByText('Arlo has left')).toBeInTheDocument();
  await userEvent.setup().click(screen.getByRole('button', { name: 'Bring Arlo back' }));
  expect(meeting.startRTMS).toHaveBeenCalledTimes(1);
});

test('an armed "Remove Arlo?" does not outlast the line going quiet: one click after it is back removes nothing', async () => {
  const user = userEvent.setup();
  const { rerender } = render(line({ quiet: false }));
  await user.click(screen.getByRole('button', { name: 'Remove Arlo' }));
  expect(button('Remove Arlo?')).toBeInTheDocument();
  rerender(line({ quiet: true }));
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  rerender(line({ quiet: false }));
  expect(button('Remove Arlo?')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Remove Arlo' }));
  expect(meeting.stopRTMS).not.toHaveBeenCalled();
  expect(button('Remove Arlo?')).toBeInTheDocument();
});
