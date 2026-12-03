import { render, screen, waitFor, act } from '@testing-library/react';
import { vi } from 'vitest';
import App from '../App';
import { createZoomSdk, FakeWebSocket, json, mockFetch, resetHarness } from '../test/harness';

// On a deployment where a general question may be looked up on the web (the
// server's settings say `webSearch: true`), Settings says so in one quiet
// line. On any other deployment nothing is added. Driven through the real app.

const LINE = 'Web search is on. A general question may be sent to a search engine.';

async function openSettings(extra) {
  let answered = 0;
  mockFetch({
    '/api/auth/settings': () => { answered += 1; return json({ demoMode: true, features: { autoStart: true, ownStream: true }, ...extra }); },
    '/api/connectors': () => json({ github: { available: false, connected: false, login: null } }),
  });
  window.zoomSdk = createZoomSdk();
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  localStorage.setItem('arlo-vertical', 'notes');
  localStorage.setItem('arlo-auto-start', 'false');
  window.location.hash = '#/settings';
  const view = render(<App />);
  await screen.findByRole('heading', { name: 'Settings' });
  await screen.findByRole('heading', { name: 'AI Configuration' });
  // The settings were answered and taken before anything is looked for
  await waitFor(() => expect(answered).toBeGreaterThan(0));
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 0); }); });
  return view;
}

afterEach(() => {
  vi.restoreAllMocks();
  resetHarness();
});

test('web search on: one line in AI Configuration, as text', async () => {
  await openSettings({ webSearch: true });
  const line = await screen.findByText(LINE);
  expect(line.closest('section')).toHaveTextContent('AI Configuration');
  expect(line.querySelector('a, button, input')).toBeNull();
});

test.each([
  ['off', { webSearch: false }],
  ['not said', {}],
  ['"true" as text', { webSearch: 'true' }],
  ['1', { webSearch: 1 }],
  ['an object', { webSearch: { enabled: true } }],
  ['said among the features only', { features: { autoStart: true, ownStream: true, webSearch: true } }],
])('web search %s: nothing is added', async (_name, extra) => {
  const { unmount } = await openSettings(extra);
  expect(screen.queryByText(LINE)).not.toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/search engine|Web search/);
  unmount();
});

test('the settings could not be read: nothing is added', async () => {
  mockFetch({
    '/api/auth/settings': () => json({ error: 'no' }, 500),
    '/api/connectors': () => json({ github: { available: false, connected: false, login: null } }),
  });
  window.zoomSdk = createZoomSdk();
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  localStorage.setItem('arlo-vertical', 'notes');
  window.location.hash = '#/settings';
  render(<App />);
  await screen.findByRole('heading', { name: 'AI Configuration' });
  expect(document.body.textContent).not.toMatch(/search engine|Web search/);
});
