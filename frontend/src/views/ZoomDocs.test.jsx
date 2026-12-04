import { render, screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import App from '../App';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, serverMessagesFor,
  arloPath, ARLO_ABSENT, MEETING,
} from '../test/harness';

// "Arlo, open the notes as a doc": the panel's part. The Zoom Doc Arlo saved
// the notes to, on the owner's notes screen (`arlo.result`); the hand that
// opens it and brings up Zoom's share dialog (`open_doc`); and the Zoom Docs
// row in Settings. Driven through the real app in a fake meeting.

const REPO = 'acme/arlo-app';
const DOC_URL = 'https://us01docs.zoom.us/doc/AbC-123_xyz';
const TITLE = 'Meeting notes, 2026-11-29';
const DOC = { kind: 'zoom_doc_created', title: TITLE, url: DOC_URL };
const CHAT_MESSAGE = `Arlo: Meeting notes as a Zoom Doc: ${DOC_URL}`;
const ACCESS_LINE = 'People can open it once you give them access in Zoom Docs.';
const OWNER = { present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'anyone', notesShared: true };
const NOTES = { summary: 'The beta moves to March 3.', decisions: [], actionItems: [], updatedAt: '2026-11-23T12:00:00.000Z', throughSeqNo: 9 };
const ISSUE = { kind: 'github_issue', repo: REPO, issue: { number: 12, title: 'Login fails on Safari', state: 'open', labels: [], body: 'Steps' } };
const A1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const A2 = 'aaaaaaaa-2222-4222-8222-222222222222';
const settingsWith = (features = {}) => ({
  '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true, ...features } }),
});
const DOCS_ON = settingsWith({ zoomDocs: { enabled: true } });

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
const result = (value, meetingId = MEETING) => ({ type: 'arlo.result', data: { meetingId, actionId: A1, result: value } });
const card = () => screen.queryByRole('region', { name: 'From Zoom Docs' });
const githubCard = () => screen.queryByRole('region', { name: 'From GitHub' });
const hands = () => server().sent.filter((message) => message.type === 'arlo.hands');
const lastHands = () => hands().at(-1)?.payload;
const results = (fetchMock) => fetchMock.mock.calls
  .filter(([url, init]) => String(url).startsWith(arloPath('actions/')) && init?.method === 'POST')
  .map(([, init]) => JSON.parse(init.body));

async function open({
  sdk = createZoomSdk(), guest = false, state = OWNER, routes = {}, page = null,
} = {}) {
  const fetchMock = mockFetch({
    ...settingsWith({ github: { repo: REPO }, zoomDocs: { enabled: true } }),
    [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }),
    ...routes,
  }, { signedIn: !guest });
  const rendered = renderInMeeting({ sdk, guest, page });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.subscribed());
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  await send(serverMessage.notes(NOTES));
  return { ...rendered, sdk, fetchMock };
}
async function openAsOwner(options = {}) {
  const opened = await open(options);
  await screen.findByText('Arlo is in the meeting');
  await screen.findByRole('textbox', { name: 'Ask Arlo' });
  return opened;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHarness();
});

describe('the saved document on the owner\'s notes screen', () => {
  test('from "arlo.result": the title, where it is, and that only the owner sees it', async () => {
    await openAsOwner();
    expect(card()).not.toBeInTheDocument();
    await send(result(DOC));

    const region = await screen.findByRole('region', { name: 'From Zoom Docs' });
    expect(within(region).getByRole('heading', { name: TITLE })).toBeInTheDocument();
    expect(within(region).getByText('Saved to your Zoom Docs')).toBeInTheDocument();
    expect(within(region).getByText('Only you see this.')).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Open' })).toBeEnabled();
    expect(within(region).getByRole('button', { name: 'Post link to chat' })).toBeEnabled();
    expect(within(region).getByRole('button', { name: 'Close' })).toBeEnabled();
    // The link is not on the page as a link, or as text, before it is asked for
    expect(region.querySelector('a')).toBeNull();
    expect(region.textContent).not.toContain(DOC_URL);
  });

  test('"Open" opens exactly the checked link, with Zoom', async () => {
    const { sdk } = await openAsOwner();
    await send(result(DOC));
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    await waitFor(() => expect(sdk.openUrl).toHaveBeenCalledTimes(1));
    expect(sdk.openUrl).toHaveBeenCalledWith({ url: DOC_URL });
    // Opening is the owner's own look at it: nothing is shared by it
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('Zoom refuses to open it: an error toast, and nothing of the link in it', async () => {
    const sdk = createZoomSdk();
    sdk.openUrl = vi.fn(async () => { throw new Error(`10015 ${DOC_URL}`); });
    const spies = ['log', 'info', 'warn', 'error', 'debug'].map((level) => vi.spyOn(console, level).mockImplementation(() => {}));
    await openAsOwner({ sdk });
    await send(result(DOC));
    await userEvent.click(await screen.findByRole('button', { name: 'Open' }));
    expect(await screen.findByText('Zoom could not open the browser.')).toBeInTheDocument();
    const logged = spies.flatMap((spy) => spy.mock.calls).map((args) => args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' ')).join('\n');
    expect(logged).not.toContain(DOC_URL);
    expect(logged).not.toContain(TITLE);
  });

  test('"Close" takes it away; a new one replaces it', async () => {
    await openAsOwner();
    await send(result(DOC));
    await screen.findByRole('heading', { name: TITLE });
    await send(result({ ...DOC, title: 'Planning notes' }));
    expect(await screen.findByRole('heading', { name: 'Planning notes' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: TITLE })).not.toBeInTheDocument();
    expect(screen.getAllByRole('region', { name: 'From Zoom Docs' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(card()).not.toBeInTheDocument();
  });

  test('one result at a time: a document takes the place of a GitHub result, and the other way round', async () => {
    await openAsOwner();
    await send(result(ISSUE));
    await screen.findByRole('region', { name: 'From GitHub' });
    await send(result(DOC));
    await screen.findByRole('region', { name: 'From Zoom Docs' });
    expect(githubCard()).not.toBeInTheDocument();
    await send(result(ISSUE));
    await screen.findByRole('region', { name: 'From GitHub' });
    expect(card()).not.toBeInTheDocument();
  });

  test('gone when the meeting ends: not on the "after the meeting" screen', async () => {
    await openAsOwner();
    await send(result(DOC));
    await screen.findByRole('heading', { name: TITLE });
    await act(async () => {
      server().serverSend(serverMessage.status('rtms_stopped', { meetingEnded: true }));
      server().serverSend(serverMessage.arloState({ present: false, role: 'participant', ownerName: null }));
    });
    expect(await screen.findByRole('button', { name: 'Copy notes' })).toBeInTheDocument();
    expect(card()).not.toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });

  test('gone when the panel moves to another meeting', async () => {
    const OTHER = 'MEETING-2==';
    const { sdk } = await openAsOwner({
      routes: { [arloPath('state', OTHER)]: () => json({ ...ARLO_ABSENT, ...OWNER }) },
    });
    await send(result(DOC));
    await screen.findByRole('heading', { name: TITLE });

    sdk.getMeetingUUID.mockImplementation(async () => ({ meetingUUID: OTHER }));
    await act(async () => { sdk.emit('onRunningContextChange', { runningContext: 'inMeeting' }); });
    await waitFor(() => expect(card()).not.toBeInTheDocument());
    await settle();
    const other = serverMessagesFor(OTHER);
    if (server()?.readyState === FakeWebSocket.OPEN) {
      await send(other.subscribed());
      await send(other.arloState(OWNER));
    }
    await settle();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
  });
});

describe('everything about the document is untrusted', () => {
  test('HTML and script in a title are rendered as text; invisible characters are gone', async () => {
    await openAsOwner();
    const title = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script>';
    await send(result({ ...DOC, title }));
    const region = await screen.findByRole('region', { name: 'From Zoom Docs' });
    expect(within(region).getByRole('heading', { name: title })).toBeInTheDocument();
    expect(region.querySelector('img, script, a')).toBeNull();
    expect(window.pwned).toBeUndefined();

    await send(result({ ...DOC, title: 'Fix\u0000 the\u202E login\u0007' }));
    expect(await within(region).findByRole('heading', { name: 'Fix the login' })).toBeInTheDocument();
  });

  test.each([
    ['a link to another site', { ...DOC, url: 'https://evil.example/doc/abc' }],
    ['a link to a host that only ends like zoom.us', { ...DOC, url: 'https://evilzoom.us/doc/abc' }],
    ['a link with a user name and password', { ...DOC, url: 'https://ana:secret@docs.zoom.us/doc/abc' }],
    ['a link over plain http', { ...DOC, url: 'http://us01docs.zoom.us/doc/abc' }],
    ['a javascript: link', { ...DOC, url: 'javascript:alert(1)' }],
    ['a link of more than 300 characters', { ...DOC, url: `${DOC_URL}/${'a'.repeat(300)}` }],
    ['no link', { kind: 'zoom_doc_created', title: TITLE }],
    ['no title', { kind: 'zoom_doc_created', url: DOC_URL }],
    ['a title of 121 characters', { ...DOC, title: 'a'.repeat(121) }],
    ['another kind', { ...DOC, kind: 'zoom_doc_shared' }],
    ['text', DOC_URL],
    ['nothing', null],
  ])('%s: no result is shown', async (_name, value) => {
    await openAsOwner();
    await send(result(value));
    await settle();
    expect(card()).not.toBeInTheDocument();
  });

  test('a result that is none leaves the one on screen', async () => {
    await openAsOwner();
    await send(result(DOC));
    await screen.findByRole('heading', { name: TITLE });
    await send(result({ ...DOC, title: 'Other', url: 'https://evil.example/' }));
    await settle();
    expect(screen.getByRole('heading', { name: TITLE })).toBeInTheDocument();
  });

  test('a result for another meeting is not this panel\'s', async () => {
    await openAsOwner();
    await send(result(DOC, 'OTHER-MEETING=='));
    await settle();
    expect(card()).not.toBeInTheDocument();
  });
});

describe('"Post link to chat"', () => {
  test('the first click only asks, showing the very string that is then sent, and who can open it', async () => {
    const { sdk } = await openAsOwner();
    await send(result(DOC));
    const region = await screen.findByRole('region', { name: 'From Zoom Docs' });
    expect(within(region).queryByRole('region', { name: 'What will be posted' })).not.toBeInTheDocument();
    expect(within(region).queryByText(ACCESS_LINE)).not.toBeInTheDocument();
    await userEvent.click(within(region).getByRole('button', { name: 'Post link to chat' }));

    expect(sdk.sendMessageToChat).not.toHaveBeenCalled();
    expect(within(region).getByRole('group', { name: 'Post this to everyone in the chat?' })).toBeInTheDocument();
    expect(within(region).getByRole('button', { name: 'Post' })).toHaveFocus();
    expect(within(region).getByText(ACCESS_LINE)).toBeInTheDocument();
    const box = within(region).getByRole('region', { name: 'What will be posted' });
    // One text node: the string itself, not markup built from it
    expect(box.childNodes).toHaveLength(1);
    expect(box.firstChild.nodeType).toBe(Node.TEXT_NODE);
    expect(box.textContent).toBe(CHAT_MESSAGE);

    await userEvent.click(within(region).getByRole('button', { name: 'Post' }));
    await screen.findByText('Posted to the chat');
    expect(sdk.sendMessageToChat).toHaveBeenCalledTimes(1);
    expect(sdk.sendMessageToChat).toHaveBeenCalledWith({ message: CHAT_MESSAGE });
    expect(within(region).getByText('Posted to chat just now')).toBeInTheDocument();
    expect(within(region).queryByRole('button', { name: 'Post link to chat' })).not.toBeInTheDocument();
    expect(within(region).queryByRole('region', { name: 'What will be posted' })).not.toBeInTheDocument();
    // The title is the owner's: never in the chat
    expect(sdk.sendMessageToChat.mock.calls[0][0].message).not.toContain(TITLE);
  });

  test('"Cancel" and Escape send nothing', async () => {
    const { sdk } = await openAsOwner();
    await send(result(DOC));
    await userEvent.click(await screen.findByRole('button', { name: 'Post link to chat' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await userEvent.click(screen.getByRole('button', { name: 'Post link to chat' }));
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('button', { name: 'Post link to chat' })).toBeInTheDocument();
    expect(sdk.sendMessageToChat).not.toHaveBeenCalled();
  });

  test('Zoom refuses: the error toast, and it can be tried again', async () => {
    const sdk = createZoomSdk();
    sdk.sendMessageToChat = vi.fn(async () => { throw new Error('Chat is disabled'); });
    await openAsOwner({ sdk });
    await send(result(DOC));
    await userEvent.click(await screen.findByRole('button', { name: 'Post link to chat' }));
    await userEvent.click(screen.getByRole('button', { name: 'Post' }));
    expect(await screen.findByText('Couldn\'t post to the chat. Try again.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Post link to chat' })).toBeEnabled();
  });

  test('not offered when the Zoom client has no sendMessageToChat', async () => {
    const sdk = createZoomSdk();
    delete sdk.sendMessageToChat;
    await openAsOwner({ sdk });
    await send(result(DOC));
    await screen.findByRole('heading', { name: TITLE });
    expect(screen.queryByRole('button', { name: 'Post link to chat' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open' })).toBeInTheDocument();
  });
});

describe('private to the owner', () => {
  const nothingOfIt = () => {
    expect(card()).not.toBeInTheDocument();
    expect(screen.queryByText(TITLE)).not.toBeInTheDocument();
    expect(screen.queryByText('Saved to your Zoom Docs')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain(DOC_URL);
  };

  test('never in the Collaborate view, which is on everyone\'s screen', async () => {
    const sdk = createZoomSdk({ runningContext: 'inCollaborate' });
    await open({ sdk, state: { ...OWNER, notesShared: true } });
    await screen.findByRole('heading', { name: 'Meeting notes' });
    await send(result(DOC));
    await settle();
    nothingOfIt();
  });

  test('a document on the notes screen is off the page when Collaborate starts', async () => {
    const { sdk } = await openAsOwner({ state: { ...OWNER, notesShared: true } });
    await send(result(DOC));
    await screen.findByRole('heading', { name: TITLE });
    await act(async () => {
      sdk.runningContext = 'inCollaborate';
      sdk.emit('onCollaborateChange', { action: 'x', timestamp: 1 });
    });
    await screen.findByRole('heading', { name: 'Meeting notes' });
    nothingOfIt();
  });

  test('never on the page that shows an issue to the meeting', async () => {
    const { sdk } = await openAsOwner();
    await send(result(ISSUE));
    await userEvent.click(await screen.findByRole('button', { name: 'Show to the meeting' }));
    await userEvent.click(screen.getByRole('button', { name: 'Show' }));
    await screen.findByRole('heading', { level: 1, name: '#12 Login fails on Safari' });
    await waitFor(() => expect(sdk.shareApp).toHaveBeenCalledTimes(1));

    await send(result(DOC));
    await settle();
    expect(screen.getByRole('heading', { level: 1, name: '#12 Login fails on Safari' })).toBeInTheDocument();
    nothingOfIt();
  });

  test('never in the participant view, for a guest, or in the meeting record', async () => {
    const participant = await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await screen.findByRole('textbox', { name: 'Ask Arlo' });
    await send(result(DOC));
    await settle();
    nothingOfIt();
    participant.unmount();
    resetHarness();

    const guest = await open({ sdk: createZoomSdk({ role: 'attendee', status: 'unauthenticated' }), guest: true, state: PARTICIPANT });
    await screen.findByRole('button', { name: 'Sign in to ask Arlo' });
    await send(result(DOC));
    await settle();
    nothingOfIt();
    guest.unmount();
    resetHarness();

    await open({ page: 'record' });
    await screen.findByRole('heading', { name: /record/i });
    await send(result(DOC));
    await settle();
    nothingOfIt();
  });
});

describe('the hand "open_doc"', () => {
  const ACTION = { url: DOC_URL, share: true };

  test('announced when the deployment has Zoom Docs on, after an issue and before the timers', async () => {
    await openAsOwner();
    await waitFor(() => expect(lastHands()).toEqual({
      zoomRole: 'host',
      can: [
        'post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'send_reaction', 'mute_participant', 'open_issue', 'open_doc',
        'set_timer', 'stop_timer', 'open_notes_for_everyone', 'close_notes_for_everyone', 'stop_screen_share',
        'unmute_participant', 'mute_everyone', 'extend_timer', 'create_breakout_rooms', 'close_breakout_rooms', 'pause_arlo', 'remove_arlo',
      ],
      state: { collaborate: false, sharingScreen: false, sharingArlo: false, timerRunning: false },
    }));
    // The most a panel announces at once: nineteen, of the twenty-four the server takes
    expect(lastHands().can).toHaveLength(19);
  });

  test('not announced when the settings do not say it is on, or the client cannot open URLs', async () => {
    const cases = [
      [settingsWith(), {}], [settingsWith({ zoomDocs: { enabled: false } }), {}], [settingsWith({ zoomDocs: { enabled: 'true' } }), {}],
      [settingsWith({ zoomDocs: true }), {}], [settingsWith({ zoomDocs: null }), {}], [DOCS_ON, { unsupportedApis: ['openUrl'] }],
    ];
    for (const [routes, sdkOptions] of cases) {
      const view = await openAsOwner({ sdk: createZoomSdk(sdkOptions), routes });
      await waitFor(() => expect(hands().length).toBeGreaterThan(0));
      await settle();
      expect(lastHands().can).not.toContain('open_doc');
      view.unmount();
      resetHarness();
    }
  });

  test('the document opens in the browser, then Zoom\'s share dialog, and the panel reports it', async () => {
    const { sdk, fetchMock } = await openAsOwner({ sdk: createZoomSdk({ role: 'attendee' }) });
    await waitFor(() => expect(lastHands()?.can).toContain('open_doc'));
    await send(serverMessage.action({ actionId: A1, tool: 'open_doc', args: ACTION }));
    await waitFor(() => expect(results(fetchMock)).toHaveLength(1));
    expect(sdk.openUrl).toHaveBeenCalledTimes(1);
    expect(sdk.openUrl).toHaveBeenCalledWith({ url: DOC_URL });
    expect(sdk.promptShareScreen).toHaveBeenCalledTimes(1);
    expect(sdk.promptShareScreen).toHaveBeenCalledWith();
    expect(results(fetchMock)[0]).toEqual({ ok: true });
  });

  test('a link that is not Zoom\'s is not opened; a share dialog that fails is reported as share_failed', async () => {
    const { sdk, fetchMock } = await openAsOwner();
    await waitFor(() => expect(lastHands()?.can).toContain('open_doc'));
    await send(serverMessage.action({ actionId: A1, tool: 'open_doc', args: { ...ACTION, url: 'https://docs.zoom.us.evil.example/doc/abc' } }));
    await waitFor(() => expect(results(fetchMock)).toHaveLength(1));
    expect(results(fetchMock)[0]).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.openUrl).not.toHaveBeenCalled();
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();

    sdk.promptShareScreen.mockRejectedValueOnce(new Error('Failed to prompt share screen'));
    await send(serverMessage.action({ actionId: A2, tool: 'open_doc', args: ACTION }));
    await waitFor(() => expect(results(fetchMock)).toHaveLength(2));
    expect(sdk.openUrl).toHaveBeenCalledTimes(1);
    expect(results(fetchMock)[1]).toEqual({ ok: false, code: 'share_failed' });
  });

  test('a deployment without Zoom Docs opens nothing, whatever the server sends', async () => {
    const { sdk, fetchMock } = await openAsOwner({ routes: settingsWith() });
    await send(serverMessage.action({ actionId: A1, tool: 'open_doc', args: ACTION }));
    await waitFor(() => expect(results(fetchMock)).toHaveLength(1));
    expect(results(fetchMock)[0]).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.openUrl).not.toHaveBeenCalled();
  });
});

describe('Settings → Connectors → Zoom Docs', () => {
  const GITHUB = { available: true, connected: false, login: null };
  const ACCESS_URL = `${window.location.origin}/api/auth/start`;
  const connectorReads = (fetchMock) => fetchMock.mock.calls.filter(([url, init]) => String(url) === '/api/connectors' && !init?.method).length;

  async function openSettings({ zoom, github = GITHUB, sdk = createZoomSdk() } = {}) {
    const fetchMock = mockFetch({
      '/api/connectors': () => json({ github, ...(zoom === undefined ? {} : { zoom }) }),
      [arloPath('state')]: () => json({ ...ARLO_ABSENT }),
    });
    window.zoomSdk = sdk;
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
    localStorage.setItem('arlo-vertical', 'notes');
    localStorage.setItem('arlo-auto-start', 'false');
    window.location.hash = '#/settings';
    const view = render(<App />);
    await screen.findByRole('heading', { name: 'Settings' });
    await screen.findByRole('heading', { name: 'Connectors' });
    return { sdk, fetchMock, unmount: view.unmount };
  }
  const row = () => screen.queryByText('Zoom Docs');

  test('with access: one sentence, and no button', async () => {
    await openSettings({ zoom: { available: true, docs: true, meetings: true } });
    expect(await screen.findByText('Zoom Docs')).toBeInTheDocument();
    expect(screen.getByText('Arlo can save notes to your Zoom Docs.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add access in your browser' })).not.toBeInTheDocument();
    expect(screen.queryByText('Then reopen Arlo.')).not.toBeInTheDocument();
    // Under the GitHub row
    const github = screen.getByText('GitHub');
    expect(github.compareDocumentPosition(row()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('without access: it says so, with the one button and what to do after', async () => {
    await openSettings({ zoom: { available: true, docs: false } });
    expect(await screen.findByText('Arlo doesn\'t have access to your Zoom Docs yet.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add access in your browser' })).toBeEnabled();
    expect(screen.getByText('Then reopen Arlo.')).toBeInTheDocument();
  });

  test('the button opens the server\'s web sign-in on this origin, with Zoom, and nothing is polled', async () => {
    const { sdk, fetchMock } = await openSettings({ zoom: { available: true, docs: false } });
    const before = connectorReads(fetchMock);
    await userEvent.click(await screen.findByRole('button', { name: 'Add access in your browser' }));
    await waitFor(() => expect(sdk.openUrl).toHaveBeenCalledTimes(1));
    expect(sdk.openUrl).toHaveBeenCalledWith({ url: ACCESS_URL });
    // No wait, no "Finish in your browser…": the row stays as it is
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 60); }); });
    expect(connectorReads(fetchMock)).toBe(before);
    expect(screen.getByRole('button', { name: 'Add access in your browser' })).toBeEnabled();
    expect(screen.queryByText('Finish in your browser…')).not.toBeInTheDocument();
    // The address is not on the page
    expect(document.body.textContent).not.toContain('/api/auth/start');
  });

  test('Zoom refuses to open the browser: it says so', async () => {
    const sdk = createZoomSdk();
    sdk.openUrl = vi.fn(async () => { throw Object.assign(new Error('not allowed'), { code: '10015' }); });
    await openSettings({ zoom: { available: true, docs: false }, sdk });
    await userEvent.click(await screen.findByRole('button', { name: 'Add access in your browser' }));
    expect(await screen.findByText('Zoom could not open the browser.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add access in your browser' })).toBeEnabled();
  });

  test.each([
    ['the deployment has Zoom Docs off', { available: false, docs: false }],
    ['off, whatever else it says', { available: false, docs: true }],
    ['an older server says nothing about Zoom', undefined],
    ['the answer is not in the known form', { available: 'yes', docs: true }],
    ['the answer is a list', [true, true]],
    ['the answer is null', null],
  ])('no row when %s', async (_name, zoom) => {
    await openSettings({ zoom });
    await screen.findByText('Not connected');
    expect(row()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add access in your browser' })).not.toBeInTheDocument();
  });

  test('"docs" counts only as exactly true', async () => {
    await openSettings({ zoom: { available: true, docs: 'true' } });
    expect(await screen.findByText('Arlo doesn\'t have access to your Zoom Docs yet.')).toBeInTheDocument();
  });

  test('the row is there also where GitHub is not set up', async () => {
    await openSettings({ github: { available: false, connected: false, login: null }, zoom: { available: true, docs: true } });
    expect(await screen.findByText('GitHub is not set up on this server.')).toBeInTheDocument();
    expect(screen.getByText('Arlo can save notes to your Zoom Docs.')).toBeInTheDocument();
  });
});
