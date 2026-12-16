import { screen, waitFor, act } from '@testing-library/react';
import {
  FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath, ARLO_ABSENT, server, send,
  OWNER, NOTES,
} from '../test/harness';

// The session ends while the panel is open in a meeting. The next API call is
// refused; the app must notice, sign in again without a click (Zoom still
// reports the user as authorized), and come back to the meeting's screen.

afterEach(resetHarness);

test('a session that expires mid-meeting is renewed silently, and the owner is back on the notes', async () => {
  let sessionValid = true;
  const user = { id: 'user-1', displayName: 'Ana' };
  mockFetch({
    '/api/auth/me': () => (sessionValid ? json({ user }) : json({ error: 'Unauthorized' }, 401)),
    '/api/auth/authorize': () => json({ codeChallenge: 'challenge', state: 'state-1' }),
    'POST /api/auth/callback': () => { sessionValid = true; return json({ user }); },
    '/api/preferences': () => (sessionValid ? json({}) : json({ error: 'Unauthorized' }, 401)),
    [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...OWNER }),
    [arloPath('notes')]: () => json({ notes: NOTES }),
  });
  const { sdk } = renderInMeeting();
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.status('rtms_started'));
  await screen.findByText('Arlo is in the meeting');
  await screen.findByText(NOTES.summary);

  // The session ends; the next API call is refused
  sessionValid = false;
  await act(async () => { await fetch('/api/preferences', { credentials: 'include' }); });

  // The app notices and signs in again without asking
  expect(await screen.findByText('Signing you in…')).toBeInTheDocument();
  await waitFor(() => expect(sdk.authorize).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole('button', { name: /Connect with Zoom/ })).not.toBeInTheDocument();

  // Zoom answers the non-interactive authorize; the app returns to the meeting
  await act(async () => { sdk.emit('onAuthorized', { code: 'auth-code', result: true }); });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.status('rtms_started'));
  expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
  expect(screen.getByText('Arlo is in the meeting')).toBeInTheDocument();
});
