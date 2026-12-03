import { render, screen, waitFor, act } from '@testing-library/react';
import { vi } from 'vitest';
import App from '../App';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage,
  arloPath, ARLO_ABSENT,
} from '../test/harness';

// On a deployment where Zoom AI Services write the notes (the server's
// settings say `features.ai.provider: 'zoom'`), one quiet line under the notes
// says so, wherever notes are read. On any other deployment nothing is added
// to any screen. Driven through the real app in a fake meeting.

const BY_ZOOM = 'Notes by Zoom AI Services';
const NOTES = {
  summary: 'The beta moves to March 3 so billing can finish first.',
  decisions: ['Beta launch moves to March 3'],
  actionItems: [{ text: 'Send the revised timeline', owner: 'Ana' }],
  updatedAt: '2026-11-23T12:00:00.000Z',
  throughSeqNo: 9,
};
const OWNER = { present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'owner' };
const SHARED = { ...PARTICIPANT, notesShared: true };
const ZOOM = { provider: 'zoom' };

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const settings = (ai) => () => json({ demoMode: true, features: { autoStart: true, ownStream: true, ...(ai === undefined ? {} : { ai }) } });

async function open({ ai, sdk, guest = false, state = OWNER, notes = NOTES } = {}) {
  mockFetch({
    '/api/auth/settings': settings(ai),
    [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }),
  }, { signedIn: !guest });
  const result = renderInMeeting({ sdk, guest });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  if (notes) await send(serverMessage.notes(notes));
  return result;
}
const attendee = () => createZoomSdk({ role: 'attendee', screenName: 'Ben' });
const endMeeting = () => act(async () => {
  server().serverSend(serverMessage.status('rtms_stopped', { meetingEnded: true }));
  server().serverSend(serverMessage.arloState({ present: false, role: 'participant', ownerName: null }));
});

afterEach(() => {
  vi.restoreAllMocks();
  resetHarness();
});

describe('where OpenRouter writes the notes, no screen says who wrote them', () => {
  test('the owner\'s notes screen', async () => {
    await open();
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(screen.queryByText(BY_ZOOM)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Zoom AI Services/);
  });

  test('also when the settings name OpenRouter, or something that is not a provider', async () => {
    for (const ai of [{ provider: 'openrouter' }, { provider: 'ZOOM' }, { provider: true }, { provider: { zoom: true } }, 'zoom', null]) {
      const { unmount } = await open({ ai });
      expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
      expect(document.body.textContent).not.toMatch(/Zoom AI Services/);
      unmount();
      resetHarness();
    }
  });

  test('a participant reading shared notes, the Collaborate page and the page after the meeting', async () => {
    const shared = await open({ sdk: attendee(), state: SHARED });
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Zoom AI Services/);
    await endMeeting();
    expect(await screen.findByRole('heading', { name: 'Notes from this meeting' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Zoom AI Services/);
    shared.unmount();
    resetHarness();

    await open({ sdk: createZoomSdk({ runningContext: 'inCollaborate' }), state: { ...OWNER, notesShared: true } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Meeting notes' })).toBeInTheDocument();
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Zoom AI Services/);
  });
});

describe('where Zoom AI Services write the notes, a quiet line under the notes says so', () => {
  test('the owner\'s notes screen: one line, after the notes, in the quiet style', async () => {
    await open({ ai: ZOOM });
    const line = await screen.findByText(BY_ZOOM);
    expect(screen.getAllByText(BY_ZOOM)).toHaveLength(1);
    expect(line.tagName).toBe('P');
    expect(line).toHaveClass('arlo-muted');
    // Under the notes: after the last section of the document
    const lastItem = screen.getByText('Send the revised timeline · Ana');
    expect(lastItem.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // It is not announced with the summary, and is no link or button
    expect(line.closest('[aria-live]')).toBeNull();
    expect(line.closest('a, button')).toBeNull();
  });

  test('not before there are notes', async () => {
    await open({ ai: ZOOM, notes: null });
    expect(await screen.findByText('Arlo is listening. Notes appear after the first minute or so.')).toBeInTheDocument();
    expect(screen.queryByText(BY_ZOOM)).not.toBeInTheDocument();
    await send(serverMessage.notes(NOTES));
    expect(await screen.findByText(BY_ZOOM)).toBeInTheDocument();
  });

  test('a participant sees it with the shared notes, a guest too, and not without them', async () => {
    const shared = await open({ ai: ZOOM, sdk: attendee(), state: SHARED });
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(await screen.findByText(BY_ZOOM)).toBeInTheDocument();
    await send(serverMessage.arloState(PARTICIPANT)); // sharing stopped
    await waitFor(() => expect(screen.queryByText(NOTES.summary)).not.toBeInTheDocument());
    expect(screen.queryByText(BY_ZOOM)).not.toBeInTheDocument();
    shared.unmount();
    resetHarness();

    await open({ ai: ZOOM, sdk: attendee(), guest: true, state: SHARED });
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(await screen.findByText(BY_ZOOM)).toBeInTheDocument();
  });

  test('the Collaborate page: under the notes, with the page\'s own lines as they were', async () => {
    await open({ ai: ZOOM, sdk: createZoomSdk({ runningContext: 'inCollaborate' }), state: { ...OWNER, notesShared: true } });
    expect(await screen.findByRole('heading', { level: 1, name: 'Meeting notes' })).toBeInTheDocument();
    expect(screen.getByText('Written by Arlo · updates as the meeting goes on')).toBeInTheDocument();
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(screen.getAllByText(BY_ZOOM)).toHaveLength(1);
    // Everything the page says, in order: nothing else was added to everyone's screen
    const page = document.querySelector('.arlo-collab-page');
    expect([...page.querySelectorAll('h1, h2, p, li')].map((one) => one.textContent)).toEqual([
      'Meeting notes',
      'Written by Arlo · updates as the meeting goes on',
      'Summary',
      NOTES.summary,
      'Decisions',
      'Beta launch moves to March 3',
      'Action items',
      'Send the revised timeline · Ana',
      BY_ZOOM,
    ]);
  });

  test('the Collaborate page while the notes are not shared says nothing of who writes them', async () => {
    await open({ ai: ZOOM, sdk: createZoomSdk({ runningContext: 'inCollaborate' }), state: { ...OWNER, notesShared: false } });
    expect(await screen.findByText('The notes are not shared right now.')).toBeInTheDocument();
    expect(screen.queryByText(BY_ZOOM)).not.toBeInTheDocument();
  });

  test('after the meeting, for the owner and for a participant who was reading shared notes', async () => {
    const owner = await open({ ai: ZOOM });
    await screen.findByText(NOTES.summary);
    await endMeeting();
    expect(await screen.findByRole('button', { name: 'Copy notes' })).toBeInTheDocument();
    expect(screen.getByText(NOTES.summary)).toBeInTheDocument();
    expect(screen.getAllByText(BY_ZOOM)).toHaveLength(1);
    owner.unmount();
    resetHarness();

    await open({ ai: ZOOM, sdk: attendee(), state: SHARED });
    await screen.findByText(NOTES.summary);
    await endMeeting();
    expect(await screen.findByRole('heading', { name: 'Notes from this meeting' })).toBeInTheDocument();
    expect(screen.getAllByText(BY_ZOOM)).toHaveLength(1);
  });
});

describe('where an owner chose OpenRouter for the meeting, the line follows the notes, not the deployment', () => {
  test('notes the model wrote carry no line; the next ones Zoom wrote do', async () => {
    await open({ ai: ZOOM, notes: { ...NOTES, by: 'openrouter' } });
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(screen.queryByText(BY_ZOOM)).not.toBeInTheDocument();
    await send(serverMessage.notes({ ...NOTES, by: 'zoom', throughSeqNo: 12 }));
    expect(await screen.findByText(BY_ZOOM)).toBeInTheDocument();
  });

  test('a writer named on a deployment without Zoom AI Services adds nothing', async () => {
    await open({ notes: { ...NOTES, by: 'zoom' } });
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Zoom AI Services/);
  });
});

describe('Settings: an owner chooses who writes this meeting\'s notes', () => {
  const SWITCH = 'Notes by Zoom AI Services';
  const WHO = 'Notes and summaries are written by Zoom AI Services. Questions to Arlo are answered through OpenRouter.';
  async function openSettingsInMeeting({ ai = ZOOM, state = OWNER, put } = {}) {
    const puts = [];
    mockFetch({
      '/api/auth/settings': settings(ai),
      '/api/connectors': () => json({ github: { available: false, connected: false, login: null } }),
      [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }),
      [`PUT ${arloPath('settings')}`]: ({ body }) => {
        puts.push(body);
        return put ? put(body) : json({ ...ARLO_ABSENT, ...state, notesBy: body?.notesBy });
      },
    });
    renderInMeeting();
    await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.arloState(state));
    await act(async () => { window.location.hash = '#/settings'; });
    await screen.findByRole('heading', { name: 'AI Configuration' });
    return puts;
  }

  test('on by default; turning it off asks the server for OpenRouter, and on again for Zoom', async () => {
    const puts = await openSettingsInMeeting();
    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    expect(toggle).toBeChecked();
    expect(screen.getByText('For this meeting. Off: OpenRouter writes the notes and summaries, from the next update on. Questions to Arlo are answered through OpenRouter either way.')).toBeInTheDocument();
    await act(async () => { toggle.click(); });
    await waitFor(() => expect(puts).toEqual([{ notesBy: 'openrouter' }]));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: SWITCH })).not.toBeChecked());
    await act(async () => { screen.getByRole('checkbox', { name: SWITCH }).click(); });
    await waitFor(() => expect(puts).toEqual([{ notesBy: 'openrouter' }, { notesBy: 'zoom' }]));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: SWITCH })).toBeChecked());
  });

  test('it shows what the meeting has: another owner\'s choice arrives over the socket', async () => {
    await openSettingsInMeeting({ state: { ...OWNER, notesBy: 'openrouter' } });
    expect(await screen.findByRole('checkbox', { name: SWITCH })).not.toBeChecked();
    await send(serverMessage.arloState({ ...OWNER, notesBy: 'zoom' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: SWITCH })).toBeChecked());
    // Something that is not one of the two writers is no choice
    await send(serverMessage.arloState({ ...OWNER, notesBy: 'anthropic' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: SWITCH })).toBeChecked());
  });

  test('a refusal leaves the switch where it was and says so', async () => {
    await openSettingsInMeeting({ put: () => json({ error: 'Forbidden' }, 403) });
    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    await act(async () => { toggle.click(); });
    expect(await screen.findByText('Could not change who writes the notes. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: SWITCH })).toBeChecked();
  });

  test('a participant has no switch, only the sentence', async () => {
    await openSettingsInMeeting({ state: PARTICIPANT });
    expect(await screen.findByText(WHO)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: SWITCH })).not.toBeInTheDocument();
  });

  test('no switch on a deployment without Zoom AI Services', async () => {
    await openSettingsInMeeting({ ai: { provider: 'openrouter' } });
    expect(screen.queryByRole('checkbox', { name: SWITCH })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Zoom AI Services/);
  });
});

describe('Settings says which provider writes the notes and which answers questions', () => {
  async function openSettings(ai) {
    mockFetch({ '/api/auth/settings': settings(ai), '/api/connectors': () => json({ github: { available: false, connected: false, login: null } }) });
    window.zoomSdk = createZoomSdk();
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    localStorage.setItem('arlo-vertical', 'notes');
    localStorage.setItem('arlo-auto-start', 'false');
    window.location.hash = '#/settings';
    const view = render(<App />);
    await screen.findByRole('heading', { name: 'Settings' });
    await screen.findByRole('heading', { name: 'AI Configuration' });
    return view;
  }
  const WHO = 'Notes and summaries are written by Zoom AI Services. Questions to Arlo are answered through OpenRouter.';

  test('in Zoom mode: one sentence in AI Configuration', async () => {
    await openSettings(ZOOM);
    expect(await screen.findByText(WHO)).toBeInTheDocument();
  });

  test('otherwise the section is as it was', async () => {
    await openSettings(undefined);
    expect(screen.getByText('Arlo\'s AI runs through OpenRouter. Which models it uses is set by whoever runs this deployment.')).toBeInTheDocument();
    // Nobody picks a model in the panel: that is the deployment's setting
    expect(screen.queryByRole('combobox', { name: 'Model' })).not.toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'AI Provider' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Zoom AI Services/);
  });
});
