import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, MEETING } from '../test/harness';

// The vertical is changed in Settings and nowhere else: nothing in the header
// sends a user to the chooser or resets their choice. On the meeting's own
// screen the header has the logo, not a back arrow.

const MEETING_HASH = `#/meeting/${encodeURIComponent(MEETING)}`;
const MODES = [{ id: 'general', label: 'General meeting' }, { id: 'sales', label: 'Sales call' }];
const withModes = { '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true, modes: MODES } }) };
const switcher = () => screen.queryByRole('radiogroup', { name: 'Experience' });

async function openMeetingScreen(routes) {
  mockFetch(routes);
  renderInMeeting();
  localStorage.setItem('arlo-vertical', 'notes');
  await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' });
  await waitFor(() => expect(FakeWebSocket.last?.readyState).toBe(FakeWebSocket.OPEN));
}

afterEach(() => { resetHarness(); localStorage.clear(); });

test('in demo mode without experiences the logo on the meeting screen is a picture named "Arlo", not a button: it leads nowhere and keeps the saved vertical', async () => {
  await openMeetingScreen();
  const header = screen.getByRole('banner');
  expect(screen.queryByRole('button', { name: /back/i })).not.toBeInTheDocument();
  // Pressing it would do nothing there, so it is no control: no button, no link, nothing to focus
  expect(screen.queryByRole('button', { name: 'Arlo' })).not.toBeInTheDocument();
  expect(within(header).getAllByRole('button')).toEqual([screen.getByRole('button', { name: 'Settings' })]);
  expect(within(header).queryByRole('link')).not.toBeInTheDocument();
  const logo = within(header).getByText('Arlo');
  expect(logo.closest('button, a, [role], [tabindex], [title], [aria-expanded], [aria-controls]')).toBeNull();
  expect(header.querySelectorAll('.arlo-logo')).toHaveLength(1);
  expect(header.querySelector('.arlo-logo')).toContainElement(logo);
  // Tab reaches Settings in the header and nothing before it
  act(() => { document.activeElement?.blur(); });
  expect(document.body).toHaveFocus();
  await userEvent.tab();
  expect(screen.getByRole('button', { name: 'Settings' })).toHaveFocus();

  await userEvent.click(logo);

  expect(window.location.hash).toBe(MEETING_HASH);
  expect(screen.getByRole('heading', { name: 'Bring Arlo into this meeting' })).toBeInTheDocument();
  expect(switcher()).not.toBeInTheDocument();
  expect(screen.queryByText('Welcome to Arlo')).not.toBeInTheDocument();
  expect(localStorage.getItem('arlo-vertical')).toBe('notes');
});

test('with demo mode off the logo on the meeting screen goes home, to the dashboard, and keeps the saved vertical', async () => {
  await openMeetingScreen({ '/api/auth/settings': () => json({ demoMode: false }) });
  expect(screen.queryByRole('button', { name: /back/i })).not.toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: 'Arlo' }));

  await waitFor(() => expect(window.location.hash).toBe('#/home'));
  // Home stays Home there: the dashboard, not a way straight back to the meeting
  expect(await screen.findByRole('heading', { name: 'Hi, Ana' })).toBeInTheDocument();
  expect(window.location.hash).toBe('#/home');
  expect(screen.queryByText('Welcome to Arlo')).not.toBeInTheDocument();
  expect(localStorage.getItem('arlo-vertical')).toBe('notes');
});

test('with experiences the logo on the meeting screen opens the switcher there, and says so', async () => {
  await openMeetingScreen(withModes);
  const logo = await screen.findByRole('button', { name: 'Switch experience' });
  expect(logo).toHaveAttribute('title', 'Switch experience');
  expect(logo).toHaveAttribute('aria-expanded', 'false');
  expect(switcher()).not.toBeInTheDocument();

  await userEvent.click(logo);
  expect(logo).toHaveAttribute('aria-expanded', 'true');
  expect(switcher().closest('[id]')).toHaveAttribute('id', logo.getAttribute('aria-controls'));
  expect(within(switcher()).getAllByRole('radio')).toHaveLength(MODES.length);
  expect(window.location.hash).toBe(MEETING_HASH);

  await userEvent.click(logo);
  expect(logo).toHaveAttribute('aria-expanded', 'false');
  expect(switcher()).not.toBeInTheDocument();
});

test('the switcher is closed when the page changes, and stays closed on the way back', async () => {
  await openMeetingScreen(withModes);
  await userEvent.click(await screen.findByRole('button', { name: 'Switch experience' }));
  expect(switcher()).toBeInTheDocument();

  await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
  await waitFor(() => expect(window.location.hash).toBe('#/settings'));
  expect(switcher()).not.toBeInTheDocument();
  // A page under the meeting's screen has the back arrow, not the logo
  expect(screen.queryByRole('button', { name: 'Switch experience' })).not.toBeInTheDocument();

  await act(async () => { window.location.hash = MEETING_HASH; });
  const logo = await screen.findByRole('button', { name: 'Switch experience' });
  expect(logo).toHaveAttribute('aria-expanded', 'false');
  expect(switcher()).not.toBeInTheDocument();
});

describe('Back from Settings with no page to go back to', () => {
  // jsdom's history is never empty: the length is stubbed, as in a panel opened straight on Settings
  const withEmptyHistory = () => {
    vi.spyOn(window.history, 'length', 'get').mockReturnValue(1);
    return vi.spyOn(window.history, 'pushState');
  };
  const pushedTo = (pushState) => pushState.mock.calls.map((call) => String(call[2]));
  afterEach(() => { vi.restoreAllMocks(); });

  test('in a meeting in demo mode it goes straight to the meeting\'s screen, never by way of Home', async () => {
    await openMeetingScreen();
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(window.location.hash).toBe('#/settings'));
    const pushState = withEmptyHistory();

    await userEvent.click(screen.getByRole('button', { name: 'Back' }));

    await waitFor(() => expect(window.location.hash).toBe(MEETING_HASH));
    expect(await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' })).toBeInTheDocument();
    expect(pushedTo(pushState)).toEqual([MEETING_HASH]);
  });

  test('with demo mode off it goes home, to the dashboard, as before', async () => {
    await openMeetingScreen({ '/api/auth/settings': () => json({ demoMode: false }) });
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect(window.location.hash).toBe('#/settings'));
    const pushState = withEmptyHistory();

    await userEvent.click(screen.getByRole('button', { name: 'Back' }));

    await waitFor(() => expect(window.location.hash).toBe('#/home'));
    expect(await screen.findByRole('heading', { name: 'Hi, Ana' })).toBeInTheDocument();
    expect(pushedTo(pushState)).toEqual(['#/home']);
  });
});
