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
  const fetchMock = mockFetch({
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
  return { ...view, fetchMock };
}

const asked = (fetchMock, path) => fetchMock.mock.calls.filter(([url]) => String(url).startsWith(path));
const headings = () => screen.getAllByRole('heading', { level: 2 }).map((one) => one.textContent);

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

test('demo mode has no auto-open: nothing is stored to open a meeting from', async () => {
  const { fetchMock } = await openSettings();
  await screen.findByRole('heading', { name: 'Settings' });
  expect(screen.queryByLabelText('Auto-open in meetings')).not.toBeInTheDocument();
  expect(document.body.textContent).not.toMatch(/auto-open|You can choose which meetings below/i);
  expect(screen.getByText('How Arlo works for you')).toBeInTheDocument();
  expect(screen.queryByText(/AI provider/)).not.toBeInTheDocument();
  const section = screen.getByRole('heading', { name: 'Starting Arlo' }).closest('section');
  expect(screen.queryByRole('heading', { name: 'Transcription Preferences' })).not.toBeInTheDocument();
  // What is left in the section is the one row, with no line above it
  expect(section.querySelectorAll('input[type="checkbox"]')).toHaveLength(1);
  expect(screen.getByLabelText('Start transcription when you open this app')).toBeInTheDocument();
  expect(section.querySelector('hr')).toBeNull();
  // The hidden setting does nothing: no list of meetings is asked for
  expect(asked(fetchMock, '/api/zoom-meetings')).toEqual([]);
});

test('demo mode on a deployment without auto-start: no empty "Starting Arlo" section', async () => {
  await openSettings({ features: { autoStart: false, ownStream: true } });
  expect(screen.queryByRole('heading', { name: 'Starting Arlo' })).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Auto-open in meetings')).not.toBeInTheDocument();
  expect(screen.queryByLabelText('Start transcription when you open this app')).not.toBeInTheDocument();
  // No card without a row in it anywhere on the page
  expect(headings()).toContain('AI Configuration');
  for (const inner of document.querySelectorAll('.settings-card-inner')) expect(inner).not.toBeEmptyDOMElement();
});

test.each([
  ['with auto-start', true],
  ['without auto-start', false],
])('with demo mode off the auto-open row is there as before, %s', async (_name, autoStart) => {
  const { fetchMock } = await openSettings({ demoMode: false, features: { autoStart, ownStream: true } });
  const section = (await screen.findByRole('heading', { name: 'Starting Arlo' })).closest('section');
  const autoOpen = await screen.findByLabelText('Auto-open in meetings');
  expect(section).toContainElement(autoOpen);
  expect(autoOpen).toBeChecked();
  expect(screen.getByText('Arlo will automatically open when your meetings start. You can choose which meetings below.')).toBeInTheDocument();
  await waitFor(() => expect(asked(fetchMock, '/api/zoom-meetings')).toHaveLength(1));
  const start = screen.queryByLabelText('Start transcription when you open this app');
  if (autoStart) {
    expect(section).toContainElement(start);
    expect(screen.getByText('With auto-open enabled, transcription starts as soon as you join.')).toBeInTheDocument();
    expect(section.querySelectorAll('hr')).toHaveLength(1);
    // Auto-open first, the line, then the start row
    expect(autoOpen.compareDocumentPosition(start) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  } else {
    expect(start).not.toBeInTheDocument();
    expect(section.querySelector('hr')).toBeNull();
  }
});
