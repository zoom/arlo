import { render, screen, waitFor, act, within } from '@testing-library/react';
import { vi } from 'vitest';
import App from '../App';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath,
  ARLO_ABSENT, MEETING, server, send, OWNER,
} from '../test/harness';

// "Arlo, when did we last meet about pricing?": the panel's part. What Zoom
// answered about the owner's past meetings, on the owner's notes screen
// (`arlo.result`), and the line about it in Settings. Driven through the real
// app in a fake meeting.

const ANSWER = 'You last met about pricing on November 25.\nBen sends the offer.';
const RESULT = {
  kind: 'zoom_meetings_answer',
  answer: ANSWER,
  sources: [
    { topic: 'Pricing sync', startedAt: '2026-11-25T16:00:00.000Z' },
    { topic: '<b>Weekly</b> https://evil.example', startedAt: '2026-11-20T10:00:00.000Z' },
  ],
};
const CHAT_MESSAGE = 'Arlo: You last met about pricing on November 25. Ben sends the offer.';
const DOC = { kind: 'zoom_doc_created', title: 'Meeting notes', url: 'https://us01docs.zoom.us/doc/AbC' };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'anyone', notesShared: true };
const NOTES = { summary: 'The beta moves to March 3.', decisions: [], actionItems: [], updatedAt: '2026-11-23T12:00:00.000Z', throughSeqNo: 9 };
const A1 = 'aaaaaaaa-1111-4111-8111-111111111111';

const result = (value) => ({ type: 'arlo.result', data: { meetingId: MEETING, actionId: A1, result: value } });
const card = () => screen.queryByRole('region', { name: 'From your Zoom meetings' });

async function open({ sdk = createZoomSdk(), guest = false, state = OWNER, routes = {} } = {}) {
  mockFetch({
    '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true, zoomDocs: { enabled: true } } }),
    [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }),
    ...routes,
  }, { signedIn: !guest });
  renderInMeeting({ sdk, guest });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.subscribed());
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  await send(serverMessage.notes(NOTES));
}

afterEach(() => {
  vi.restoreAllMocks();
  resetHarness();
});

describe('Arlo\'s answer from past meetings, on the owner\'s notes screen', () => {
  test('the answer in words with its lines, and the meetings it is from, as text', async () => {
    await open();
    await send(result(RESULT));
    const region = await screen.findByRole('region', { name: 'From your Zoom meetings' });
    expect(region.querySelector('.arlo-github-body').textContent).toBe(ANSWER);
    // Where it is from, in one line: how many meetings and their days, each day once
    const short = (iso) => new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    expect(within(region).getByText(`From 2 meetings: ${short(RESULT.sources[0].startedAt)}, ${short(RESULT.sources[1].startedAt)}`)).toBeInTheDocument();
    expect(region.querySelector('ul')).toBeNull();
    expect(region.textContent).not.toMatch(/evil\.example/);
    // Text only: nothing of Zoom's or a model's becomes markup or a link
    expect(region.querySelector('b, a')).toBeNull();
    expect(within(region).getByText('Only you see this.')).toBeInTheDocument();
    await act(async () => { within(region).getByRole('button', { name: 'Close' }).click(); });
    expect(card()).not.toBeInTheDocument();
  });

  test('while Arlo handles the next request the answer steps back, and comes forward when Arlo is done', async () => {
    await open();
    await send(result(RESULT));
    const region = await screen.findByRole('region', { name: 'From your Zoom meetings' });
    const wrapper = region.closest('.arlo-results');
    expect(wrapper).not.toBeNull();
    expect(wrapper).not.toHaveAttribute('data-stale');
    await send(serverMessage.thinking(true));
    await waitFor(() => expect(wrapper).toHaveAttribute('data-stale', 'true'));
    // The answer is still there to read
    expect(card()).toBeInTheDocument();
    await send(serverMessage.thinking(false));
    await waitFor(() => expect(wrapper).not.toHaveAttribute('data-stale'));
    expect(card()).toBeInTheDocument();
  });

  test('"Post to chat" shows the exact message first, and posts that and nothing else: never a meeting\'s topic', async () => {
    const sdk = createZoomSdk();
    await open({ sdk });
    await send(result(RESULT));
    const region = await screen.findByRole('region', { name: 'From your Zoom meetings' });
    await act(async () => { within(region).getByRole('button', { name: 'Post to chat' }).click(); });
    expect(sdk.sendMessageToChat).not.toHaveBeenCalled();
    expect(within(region).getByText(CHAT_MESSAGE)).toBeInTheDocument();
    await act(async () => { within(region).getByRole('button', { name: 'Post' }).click(); });
    await waitFor(() => expect(sdk.sendMessageToChat).toHaveBeenCalledTimes(1));
    expect(sdk.sendMessageToChat).toHaveBeenCalledWith({ message: CHAT_MESSAGE });
  });

  test('a typed question: the answer is on the screen once, as the result, not in the Ask box as well', async () => {
    const { default: userEvent } = await import('@testing-library/user-event');
    await open({
      routes: {
        [`POST ${arloPath('ask')}`]: () => json({
          answer: ANSWER, result: RESULT, action: { id: A1, tool: 'zoom_find_meetings', status: 'done', label: 'Answered from past meetings' },
        }),
      },
    });
    const user = userEvent.setup();
    await user.type(screen.getByRole('textbox'), 'when did we last meet about pricing{Enter}');
    const region = await screen.findByRole('region', { name: 'From your Zoom meetings' });
    expect(region.querySelector('.arlo-github-body').textContent).toBe(ANSWER);
    expect(screen.queryByRole('region', { name: 'Arlo\'s answer' })).not.toBeInTheDocument();
  });

  test('one result at a time: it takes the place of a Zoom Doc card, and a new one takes its place', async () => {
    await open();
    await send(result(DOC));
    expect(await screen.findByRole('region', { name: 'From Zoom Docs' })).toBeInTheDocument();
    await send(result(RESULT));
    expect(await screen.findByRole('region', { name: 'From your Zoom meetings' })).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'From Zoom Docs' })).not.toBeInTheDocument();
    await send(result({ ...RESULT, answer: 'Another answer.' }));
    await screen.findByText('Another answer.');
    expect(screen.getAllByRole('region', { name: 'From your Zoom meetings' })).toHaveLength(1);
    await send(result(DOC));
    await waitFor(() => expect(card()).not.toBeInTheDocument());
  });

  test('something that is not a result shows nothing and leaves the card that is there', async () => {
    await open();
    await send(result(RESULT));
    await screen.findByRole('region', { name: 'From your Zoom meetings' });
    await send(result({ kind: 'zoom_meetings_answer', answer: '' }));
    await send(result({ kind: 'zoom_meetings', meetings: [{ topic: 'x', startedAt: '2026-11-25T16:00:00.000Z' }] }));
    expect(card().querySelector('.arlo-github-body').textContent).toBe(ANSWER);
  });

  test('never for a participant', async () => {
    await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await send(result(RESULT));
    await screen.findByText(NOTES.summary);
    expect(card()).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Pricing sync|November 25/);
  });
});

describe('an answer to something the owner asked Arlo aloud', () => {
  test('on their notes screen, as text, with "Post to chat"; it takes the place of a past-meetings answer', async () => {
    const sdk = createZoomSdk();
    await open({ sdk });
    await send(result(RESULT));
    await screen.findByRole('region', { name: 'From your Zoom meetings' });
    await send(result({ kind: 'meeting_answer', answer: 'You ship on <b>Friday</b>.' }));
    const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
    expect(card()).not.toBeInTheDocument();
    expect(region.querySelector('.arlo-github-body').textContent).toBe('You ship on <b>Friday</b>.');
    expect(region.querySelector('b, a, ul')).toBeNull();
    expect(within(region).getByText('Only you see this.')).toBeInTheDocument();
    await act(async () => { within(region).getByRole('button', { name: 'Post to chat' }).click(); });
    await act(async () => { within(region).getByRole('button', { name: 'Post' }).click(); });
    await waitFor(() => expect(sdk.sendMessageToChat).toHaveBeenCalledWith({ message: 'Arlo: You ship on <b>Friday</b>.' }));
  });

  test('the card says what it is in words on the screen, not only to a screen reader', async () => {
    await open();
    await send(result({ kind: 'meeting_answer', answer: 'Ship on Friday.' }));
    const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
    expect(within(region).getByRole('heading', { level: 2, name: 'Arlo\'s answer' })).toBeInTheDocument();
    await send(result(RESULT));
    const past = await screen.findByRole('region', { name: 'From your Zoom meetings' });
    expect(within(past).getByRole('heading', { level: 2, name: 'From your Zoom meetings' })).toBeInTheDocument();
  });

  test('a typed answer is the same card, without "Post to chat"; one asked aloud then takes its place', async () => {
    await open({ routes: { [`POST ${arloPath('ask')}`]: () => json({ answer: 'Ben will confirm.' }) } });
    const { default: userEvent } = await import('@testing-library/user-event');
    await userEvent.type(screen.getByRole('textbox'), 'what did Ben say{Enter}');
    const typed = await screen.findByRole('region', { name: 'Arlo\'s answer' });
    expect(typed).toHaveClass('arlo-github');
    expect(within(typed).getByRole('heading', { level: 2, name: 'Arlo\'s answer' })).toBeInTheDocument();
    expect(typed.querySelector('.arlo-github-body').textContent).toBe('Ben will confirm.');
    expect(within(typed).getByText('Only you see this.')).toBeInTheDocument();
    expect(within(typed).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    expect(within(typed).queryByRole('button', { name: 'Post to chat' })).not.toBeInTheDocument();
    await send(result({ kind: 'meeting_answer', answer: 'You ship on Friday.' }));
    await screen.findByText('You ship on Friday.');
    expect(screen.getAllByRole('region', { name: 'Arlo\'s answer' })).toHaveLength(1);
    expect(screen.queryByText('Ben will confirm.')).not.toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Close' })).toHaveLength(1);
  });

  test('never for a participant', async () => {
    await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await send(result({ kind: 'meeting_answer', answer: 'You ship on Friday.' }));
    await screen.findByText(NOTES.summary);
    expect(screen.queryByRole('region', { name: 'Arlo\'s answer' })).not.toBeInTheDocument();
  });
});

describe('an answer to a general question the owner asked Arlo aloud', () => {
  const MARKER = 'Not from this meeting. May be wrong.';

  test('on their notes screen, as text, with the line that it is not from this meeting', async () => {
    const sdk = createZoomSdk();
    await open({ sdk });
    await send(result({ kind: 'general_answer', answer: 'January 1, <b>New Year\'s Day</b>.' }));
    const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
    expect(region.querySelector('.arlo-github-body').textContent).toBe('January 1, <b>New Year\'s Day</b>.');
    expect(region.querySelector('b, a, ul')).toBeNull();
    expect(within(region).getByText(MARKER)).toBeInTheDocument();
    expect(within(region).getByText('Only you see this.')).toBeInTheDocument();
    // What this owner posts themselves says where the answer is from, as the sheet's message does
    await act(async () => { within(region).getByRole('button', { name: 'Post to chat' }).click(); });
    await act(async () => { within(region).getByRole('button', { name: 'Post' }).click(); });
    await waitFor(() => expect(sdk.sendMessageToChat).toHaveBeenCalledWith({ message: 'Arlo: From general knowledge: January 1, <b>New Year\'s Day</b>.' }));
  });

  describe('written after a web search', () => {
    const WEB = 'From a web search. May be wrong.';

    test('says that instead, names the sites as text, and posts the answer without them', async () => {
      const sdk = createZoomSdk();
      await open({ sdk });
      await send(result({ kind: 'general_answer', answer: 'Sunny, <b>12 degrees</b>.', searched: true, sources: ['weather.gov', 'en.wikipedia.org'] }));
      const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
      expect(region.querySelector('.arlo-github-body').textContent).toBe('Sunny, <b>12 degrees</b>.');
      expect(within(region).getByText(WEB)).toBeInTheDocument();
      expect(within(region).queryByText(MARKER)).not.toBeInTheDocument();
      expect(within(region).getByText('Sources: weather.gov, en.wikipedia.org')).toBeInTheDocument();
      expect(region.querySelector('b, a, ul, [href], [role="link"]')).toBeNull();
      await act(async () => { within(region).getByRole('button', { name: 'Post to chat' }).click(); });
      // The message is read before it is posted: no site in it
      expect(region.querySelector('a')).toBeNull();
      await act(async () => { within(region).getByRole('button', { name: 'Post' }).click(); });
      await waitFor(() => expect(sdk.sendMessageToChat).toHaveBeenCalledWith({ message: 'Arlo: From a web search: Sunny, <b>12 degrees</b>.' }));
      expect(sdk.sendMessageToChat).toHaveBeenCalledTimes(1);
    });

    test('only host names are named: three at most, each once, anything else dropped', async () => {
      await open();
      const sources = ['Weather.gov', 'https://evil.example/x', 'weather.gov/denver', 'two words.com', `${'a'.repeat(97)}.com`, { host: 'x.com' }, 'a.com', 'a.com', 'b.org', 'c.net', 'd.io'];
      await send(result({ kind: 'general_answer', answer: 'Sunny.', searched: true, sources }));
      const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
      expect(within(region).getByText('Sources: a.com, b.org, c.net')).toBeInTheDocument();
      expect(region.textContent).not.toMatch(/evil|Weather|denver|two words|d\.io|x\.com/);
      expect(region.querySelector('a')).toBeNull();
    });

    test.each([
      ['no sources', { kind: 'general_answer', answer: 'Sunny.', searched: true }],
      ['sources that are not a list', { kind: 'general_answer', answer: 'Sunny.', searched: true, sources: { 0: 'weather.gov' } }],
      ['no source that is a host name', { kind: 'general_answer', answer: 'Sunny.', searched: true, sources: ['https://weather.gov/'] }],
    ])('%s: the line about the search alone', async (_name, value) => {
      await open();
      await send(result(value));
      const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
      expect(within(region).getByText(WEB)).toBeInTheDocument();
      expect(within(region).queryByText(/Sources/)).not.toBeInTheDocument();
    });

    test.each([
      ['"true" as text', 'true'],
      ['1', 1],
      ['false', false],
    ])('searched as %s is not a search: as an answer from what the model knows, without sources', async (_name, searched) => {
      const sdk = createZoomSdk();
      await open({ sdk });
      await send(result({ kind: 'general_answer', answer: 'January 1.', searched, sources: ['weather.gov'] }));
      const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
      expect(within(region).getByText(MARKER)).toBeInTheDocument();
      expect(region.textContent).not.toMatch(/web search|Sources|weather\.gov/);
      await act(async () => { within(region).getByRole('button', { name: 'Post to chat' }).click(); });
      await act(async () => { within(region).getByRole('button', { name: 'Post' }).click(); });
      await waitFor(() => expect(sdk.sendMessageToChat).toHaveBeenCalledWith({ message: 'Arlo: From general knowledge: January 1.' }));
    });

    test('an answer over the chat\'s limit with its prefix has no "Post to chat"', async () => {
      await open();
      await send(result({ kind: 'general_answer', answer: 'x'.repeat(3976), searched: true }));
      const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
      expect(within(region).getByText(WEB)).toBeInTheDocument();
      expect(within(region).queryByRole('button', { name: 'Post to chat' })).not.toBeInTheDocument();
    });

    test('an answer from the meeting is never marked as searched', async () => {
      await open();
      await send(result({ kind: 'meeting_answer', answer: 'You ship on Friday.', searched: true, sources: ['weather.gov'] }));
      const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
      expect(region.textContent).not.toMatch(/web search|Sources|weather\.gov|Not from this meeting/);
    });
  });

  test('an answer from the meeting or from past meetings has no such line', async () => {
    await open();
    await send(result({ kind: 'meeting_answer', answer: 'You ship on Friday.' }));
    await screen.findByRole('region', { name: 'Arlo\'s answer' });
    expect(screen.queryByText(MARKER)).not.toBeInTheDocument();
    await send(result(RESULT));
    await screen.findByRole('region', { name: 'From your Zoom meetings' });
    expect(screen.queryByText(MARKER)).not.toBeInTheDocument();
  });

  test.each([
    ['no answer', { kind: 'general_answer' }],
    ['an empty answer', { kind: 'general_answer', answer: '  ' }],
    ['an answer that is not text', { kind: 'general_answer', answer: { text: 'January 1.' } }],
    ['an answer longer than 4000 characters', { kind: 'general_answer', answer: 'x'.repeat(4001) }],
  ])('%s shows nothing', async (_name, value) => {
    await open();
    await send(result(value));
    await screen.findByText(NOTES.summary);
    expect(screen.queryByRole('region', { name: 'Arlo\'s answer' })).not.toBeInTheDocument();
    expect(screen.queryByText(MARKER)).not.toBeInTheDocument();
  });

  test('"Close" takes the answer and the line away', async () => {
    await open();
    await send(result({ kind: 'general_answer', answer: 'January 1.' }));
    const region = await screen.findByRole('region', { name: 'Arlo\'s answer' });
    await act(async () => { within(region).getByRole('button', { name: 'Close' }).click(); });
    expect(screen.queryByText(MARKER)).not.toBeInTheDocument();
    expect(screen.queryByText('January 1.')).not.toBeInTheDocument();
  });

  test('never for a participant', async () => {
    await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await send(result({ kind: 'general_answer', answer: 'January 1.' }));
    await screen.findByText(NOTES.summary);
    expect(screen.queryByText(MARKER)).not.toBeInTheDocument();
    expect(screen.queryByText('January 1.')).not.toBeInTheDocument();
  });
});

describe('Settings: "Act on my voice without asking first"', () => {
  const SWITCH = 'Act on my voice without asking first';
  async function openSettings({ preferences = {}, put, signedIn = true } = {}) {
    const puts = [];
    mockFetch({
      '/api/connectors': () => json({ github: { available: false, connected: false, login: null } }),
      [arloPath('state')]: () => json({ ...ARLO_ABSENT }),
      '/api/preferences': () => json(preferences),
      // Other settings are kept through the same route: only this one is looked at here
      'PUT /api/preferences': ({ body }) => {
        if (body === null || typeof body !== 'object' || !('actOnVoice' in body)) return json({ ...preferences, ...body });
        puts.push(body);
        return put ? put(body) : json({ ...preferences, ...body });
      },
    }, { signedIn });
    window.zoomSdk = createZoomSdk();
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    localStorage.setItem('arlo-vertical', 'notes');
    localStorage.setItem('arlo-auto-start', 'false');
    window.location.hash = '#/settings';
    render(<App />);
    await screen.findByRole('heading', { name: 'Settings' });
    return puts;
  }

  test('on unless the server says it was turned off; turning it off and on asks the server', async () => {
    const puts = await openSettings();
    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    expect(toggle).toBeChecked();
    expect(screen.getByText('When Arlo knows it is you speaking, or you writing “Arlo, …” in the meeting chat, it answers you and runs simple requests (a timer, sharing the notes, a reaction, pausing your Arlo) without asking you first. Posting to the chat, muting, admitting, inviting and creating things always ask first.')).toBeInTheDocument();
    await act(async () => { toggle.click(); });
    await waitFor(() => expect(puts).toEqual([{ actOnVoice: false }]));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: SWITCH })).not.toBeChecked());
    await act(async () => { screen.getByRole('checkbox', { name: SWITCH }).click(); });
    await waitFor(() => expect(puts).toEqual([{ actOnVoice: false }, { actOnVoice: true }]));
  });

  test('it shows what was stored: off only for exactly false', async () => {
    await openSettings({ preferences: { actOnVoice: false } });
    expect(await screen.findByRole('checkbox', { name: SWITCH })).not.toBeChecked();
  });

  test('a change the server did not take leaves it where it was and says so', async () => {
    await openSettings({ put: () => json({ error: 'Invalid request' }, 400) });
    const toggle = await screen.findByRole('checkbox', { name: SWITCH });
    await act(async () => { toggle.click(); });
    expect(await screen.findByText('Could not change that. Try again.')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: SWITCH })).toBeChecked();
  });
});

describe('Settings → Connectors → Zoom: past meetings', () => {
  async function openSettings(zoom) {
    mockFetch({
      '/api/connectors': () => json({ github: { available: false, connected: false, login: null }, zoom }),
      [arloPath('state')]: () => json({ ...ARLO_ABSENT }),
    });
    window.zoomSdk = createZoomSdk();
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    localStorage.setItem('arlo-vertical', 'notes');
    localStorage.setItem('arlo-auto-start', 'false');
    window.location.hash = '#/settings';
    render(<App />);
    await screen.findByRole('heading', { name: 'Connectors' });
  }
  const CAN = 'Arlo can look up your past Zoom meetings.';
  const CANNOT = 'Arlo doesn\'t have access to your past Zoom meetings yet.';

  test('with the access: it says so, and there is nothing to add', async () => {
    await openSettings({ available: true, docs: true, meetings: true });
    expect(await screen.findByText(CAN)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add access in your browser' })).not.toBeInTheDocument();
  });

  test('without it: it says so, with the one button that adds what is missing', async () => {
    await openSettings({ available: true, docs: true, meetings: false });
    expect(await screen.findByText(CANNOT)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add access in your browser' })).toHaveLength(1);
  });

  test('anything but exactly true is no access; a deployment without Zoom\'s MCP server shows no row', async () => {
    await openSettings({ available: true, docs: false, meetings: 'yes' });
    expect(await screen.findByText(CANNOT)).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Add access in your browser' })).toHaveLength(1);
    resetHarness();
    document.body.innerHTML = '';
  });
});
