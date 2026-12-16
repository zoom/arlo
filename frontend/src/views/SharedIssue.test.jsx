import { screen, waitFor, act, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, serverMessagesFor,
  arloPath, ARLO_ABSENT, arloAction, pastSheetGuard, server, send, settle, OWNER, NOTES,
} from '../test/harness';

// A GitHub issue shown to the meeting from inside Zoom: "Show to the meeting"
// on the owner's result card, the issue as a page in Arlo's own view, and
// Zoom screen-sharing that view (shareApp). Driven through the real app in a
// fake meeting.

const REPO = 'acme/arlo-app';
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'anyone', notesShared: true };
const BODY = 'Steps:\n1. Open the page\n2. Click "Sign in"';
const ISSUE = {
  kind: 'github_issue', repo: REPO, issue: { number: 12, title: 'Login fails on Safari', state: 'open', labels: ['bug', 'p1'], body: BODY },
};
const LIST = { kind: 'github_issues', repo: REPO, total: 1, issues: [{ number: 12, title: 'Login fails on Safari', labels: ['bug'] }] };
const CREATED = { kind: 'github_issue_created', repo: REPO, number: 31, title: 'Write the release notes' };
const A1 = 'aaaaaaaa-1111-4111-8111-111111111111';
const SHOW = 'Show to the meeting';
const WARNING = 'Everyone in the meeting will see this issue on your screen.';
const STOP = 'Stop showing';
const PAGE_TITLE = '#12 Login fails on Safari';

const result = (value) => ({ type: 'arlo.result', data: { meetingId: 'MEETING-1==', actionId: A1, result: value } });
const button = (name) => screen.queryByRole('button', { name });
// The header's logo: a picture in demo mode without experiences, where pressing it would do nothing
const logo = () => document.querySelector('.app-header .arlo-logo');
const card = () => screen.queryByRole('region', { name: 'From GitHub' });
const page = () => screen.queryByRole('heading', { level: 1, name: PAGE_TITLE });
const calls = (fetchMock, path, method = 'POST') => fetchMock.mock.calls
  .filter(([url, init]) => String(url).startsWith(arloPath(path)) && (init?.method || 'GET') === method);
const refusal = (code) => Object.assign(new Error('Zoom\'s own words about the refusal'), { code });
const meetingHash = `#/meeting/${encodeURIComponent('MEETING-1==')}`;

async function open({
  sdk = createZoomSdk(), guest = false, state = OWNER, routes = {}, issue = ISSUE,
} = {}) {
  const fetchMock = mockFetch({
    '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true, github: { repo: REPO } } }),
    [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }),
    ...routes,
  }, { signedIn: !guest });
  const rendered = renderInMeeting({ sdk, guest });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.subscribed());
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  await send(serverMessage.notes(NOTES));
  if (issue) await send(result(issue));
  return { ...rendered, sdk, fetchMock };
}
/** The owner's notes screen with the issue's card on it. */
async function withCard(options = {}) {
  const opened = await open(options);
  await screen.findByRole('region', { name: 'From GitHub' });
  return opened;
}
/** The owner confirmed "Show": the page is up and Zoom shares the view. */
async function showing(options = {}) {
  const user = userEvent.setup();
  const opened = await withCard(options);
  await user.click(await screen.findByRole('button', { name: SHOW }));
  await user.click(screen.getByRole('button', { name: 'Show' }));
  await screen.findByRole('heading', { level: 1, name: /^#\d+ / });
  await waitFor(() => expect(opened.sdk.shareApp).toHaveBeenCalledTimes(1));
  await settle();
  return { ...opened, user };
}
const starts = (sdk) => sdk.shareApp.mock.calls.filter(([options]) => options?.action === 'start');
const stops = (sdk) => sdk.shareApp.mock.calls.filter(([options]) => options?.action === 'stop');

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHarness();
  delete window.pwned;
});

describe('"Show to the meeting" on the card of one issue', () => {
  test('offered to an owner in a live meeting, next to "Post to chat"', async () => {
    await withCard();
    const actions = card().querySelector('.arlo-github-actions');
    expect(within(actions).getByRole('button', { name: 'Post to chat' })).toBeInTheDocument();
    expect(within(actions).getByRole('button', { name: SHOW })).toBeInTheDocument();
  });

  test('not for a list of issues or a created issue', async () => {
    await withCard({ issue: LIST });
    expect(button(SHOW)).not.toBeInTheDocument();
    await send(result(CREATED));
    await screen.findByText('Created issue');
    expect(button(SHOW)).not.toBeInTheDocument();
  });

  test.each([
    ['Zoom lists shareApp as unsupported', { unsupportedApis: ['shareApp'] }],
    ['config refuses shareApp', { refusedApis: ['shareApp'] }],
  ])('not offered when %s; everything else on the card stays', async (_name, options) => {
    await withCard({ sdk: createZoomSdk(options) });
    await settle();
    expect(button(SHOW)).not.toBeInTheDocument();
    expect(button('Post to chat')).toBeInTheDocument();
  });

  test('still offered when config refuses only the event: the view can be shared, the panel is only not told when Zoom stops it', async () => {
    await withCard({ sdk: createZoomSdk({ refusedApis: ['onShareApp'] }) });
    await settle();
    expect(button(SHOW)).toBeInTheDocument();
  });

  test('not offered when the client object has no shareApp', async () => {
    const sdk = createZoomSdk();
    delete sdk.shareApp;
    await withCard({ sdk });
    await settle();
    expect(button(SHOW)).not.toBeInTheDocument();
  });

  test('never in Collaborate, where the card is not shown at all', async () => {
    await open({ sdk: createZoomSdk({ runningContext: 'inCollaborate' }), state: { ...OWNER, notesShared: true } });
    await screen.findByRole('heading', { level: 1, name: 'Meeting notes' });
    await settle();
    expect(button(SHOW)).not.toBeInTheDocument();
    expect(card()).not.toBeInTheDocument();
  });

  test('never for someone who is not an owner, or a guest', async () => {
    const first = await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await screen.findByText(NOTES.summary);
    await settle();
    expect(button(SHOW)).not.toBeInTheDocument();
    first.unmount();
    resetHarness();
    await open({ sdk: createZoomSdk({ role: 'attendee', status: 'unauthenticated' }), guest: true, state: PARTICIPANT });
    await screen.findByText(NOTES.summary);
    await settle();
    expect(button(SHOW)).not.toBeInTheDocument();
  });

  test('the first click only asks; "Cancel" and Escape share nothing', async () => {
    const user = userEvent.setup();
    const { sdk } = await withCard();
    await user.click(screen.getByRole('button', { name: SHOW }));
    expect(screen.getByText(WARNING)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Show' })).toHaveFocus();
    expect(sdk.shareApp).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: SHOW }));
    await user.keyboard('{Escape}');
    expect(screen.queryByText(WARNING)).not.toBeInTheDocument();
    expect(button(SHOW)).toBeInTheDocument();
    await settle();
    expect(sdk.shareApp).not.toHaveBeenCalled();
    expect(page()).not.toBeInTheDocument();
  });
});

describe('"Show": the issue as a page, and Zoom shares Arlo\'s view', () => {
  test('the page replaces the notes screen, and shareApp is called exactly once, to start, without sound', async () => {
    const { sdk } = await showing();
    expect(page()).toBeInTheDocument();
    expect(screen.getByText('Open')).toBeInTheDocument();
    expect(screen.getByText('bug · p1')).toBeInTheDocument();
    const body = document.querySelector('.arlo-issue-body');
    expect(body.textContent).toBe(BODY);
    expect(body.childNodes).toHaveLength(1);
    expect(screen.getByText('acme/arlo-app on GitHub · shown by Arlo')).toBeInTheDocument();
    expect(document.querySelector('[data-screen="issue"]')).not.toBeNull();
    expect(sdk.shareApp).toHaveBeenCalledTimes(1);
    expect(sdk.shareApp).toHaveBeenCalledWith({ action: 'start' });
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
    expect(sdk.openUrl).not.toHaveBeenCalled();
    expect(sdk.startCollaborate).not.toHaveBeenCalled();
  });

  test('while Zoom has not answered: the page shows and the bar says "Starting…"; a second start is never sent', async () => {
    const user = userEvent.setup();
    let release;
    const sdk = createZoomSdk();
    sdk.shareApp.mockImplementation(({ action }) => (action === 'start'
      ? new Promise((resolve) => { release = () => resolve({ message: 'Success' }); })
      : Promise.resolve({ message: 'Success' })));
    await withCard({ sdk });
    await user.click(screen.getByRole('button', { name: SHOW }));
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByRole('heading', { level: 1, name: PAGE_TITLE })).toBeInTheDocument();
    expect(screen.getByText('Starting…')).toBeInTheDocument();
    expect(card()).not.toBeInTheDocument();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByText('Starting…')).not.toBeInTheDocument());
    expect(page()).toBeInTheDocument();
    expect(starts(sdk)).toHaveLength(1);
    expect(stops(sdk)).toHaveLength(0);
  });

  test('an issue without a state, labels or a body: its title and where it is from', async () => {
    await showing({ issue: { ...ISSUE, issue: { number: 12, title: 'Login fails on Safari', state: null, body: null } } });
    expect(page()).toBeInTheDocument();
    expect(screen.queryByText('Open')).not.toBeInTheDocument();
    expect(document.querySelector('.arlo-issue-labels, .arlo-issue-body, .arlo-issue-state')).toBeNull();
  });

  test('a closed issue says "Closed"', async () => {
    await showing({ issue: { ...ISSUE, issue: { ...ISSUE.issue, state: 'closed' } } });
    expect(screen.getByText('Closed')).toBeInTheDocument();
  });

  test('a result that arrives meanwhile does not change what is on everyone\'s screen', async () => {
    await showing();
    await send(result({ ...ISSUE, issue: { ...ISSUE.issue, number: 99, title: 'Salaries 2027' } }));
    await settle();
    expect(page()).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Salaries/);
  });

  test.each([
    [10023, 'Screen sharing is turned off in this meeting.'],
    [10024, 'Stop the share that is running, then try again.'],
    [10059, 'Stop the share that is running, then try again.'],
    [10137, 'Stop the share that is running, then try again.'],
    ['10137', 'Stop the share that is running, then try again.'],
    [10018, 'Zoom could not share Arlo.'],
    [10025, 'Zoom could not share Arlo.'],
    [undefined, 'Zoom could not share Arlo.'],
  ])('Zoom refuses with %s: back to the notes screen, with "%s"', async (code, message) => {
    const user = userEvent.setup();
    const sdk = createZoomSdk();
    sdk.shareApp.mockImplementation(async () => { throw refusal(code); });
    await withCard({ sdk });
    await user.click(screen.getByRole('button', { name: SHOW }));
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByText(message)).toBeInTheDocument();
    await waitFor(() => expect(page()).not.toBeInTheDocument());
    // the notes screen as it was: the card, Ask Arlo, the header
    expect(card()).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Ask Arlo' })).toBeInTheDocument();
    expect(button('Settings')).toBeInTheDocument();
    expect(button(SHOW)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/own words/);
    // one call, and no stop for a share that never started
    expect(sdk.shareApp).toHaveBeenCalledTimes(1);
    expect(sdk.shareApp).toHaveBeenCalledWith({ action: 'start' });
  });
});

describe('the page is on everyone\'s screen: nothing private is on it', () => {
  const PRIVATE = arloAction({ id: 'act-private', tool: 'answer_from_meeting', label: 'Answered a question', channel: 'panel', isPublic: false });
  const PUBLIC = arloAction({ id: 'act-public', tool: 'post_to_chat', label: 'Posted to chat' });

  test('no notes, no Ask Arlo, no card, no settings, no sharing or chat actions, no way out but "Stop showing"', async () => {
    const { fetchMock } = await showing({
      state: { ...OWNER, notesShared: true },
      routes: {
        [arloPath('actions')]: () => json({ actions: [PRIVATE, PUBLIC] }),
        '/api/connectors': () => json({ github: { available: true, connected: true, login: 'octo-ana' } }),
      },
    });
    expect(page()).toBeInTheDocument();
    expect(screen.getByText('Arlo is in the meeting')).toBeInTheDocument();
    expect(button(STOP)).toBeInTheDocument();
    // the same list the Collaborate view is held to
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/who can ask/i)).not.toBeInTheDocument();
    for (const name of ['Leave', 'Stop sharing', 'Share notes with everyone', 'Post notes to chat', 'Open notes for everyone', 'Change', 'Ask', 'Close for everyone']) {
      expect(button(name)).not.toBeInTheDocument();
    }
    expect(screen.queryByRole('link', { name: 'Meeting record' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(calls(fetchMock, 'ask')).toHaveLength(0);
    // and of this screen's own: the notes, what Arlo did, the card and its actions, the GitHub login
    expect(screen.queryByText(NOTES.summary)).not.toBeInTheDocument();
    expect(screen.queryByText('Beta launch moves to March 3')).not.toBeInTheDocument();
    expect(screen.queryByText('Answered a question')).not.toBeInTheDocument();
    expect(screen.queryByText('Posted to chat')).not.toBeInTheDocument();
    expect(card()).not.toBeInTheDocument();
    expect(screen.queryByText('Only you see this.')).not.toBeInTheDocument();
    for (const name of ['Post to chat', SHOW, 'Close', 'Show']) expect(button(name)).not.toBeInTheDocument();
    expect(document.body.textContent).not.toContain('octo-ana');
    // the bar's one button is the way back: the stream's controls are not on everyone's screen
    const names = screen.getAllByRole('button').map((one) => one.textContent);
    expect(names).toEqual([STOP]);
    for (const name of ['Pause', 'Resume', 'Remove Arlo']) expect(button(name)).not.toBeInTheDocument();
  });

  test('a paused Arlo on the page: said, with Resume, which works; no Pause or Remove Arlo', async () => {
    const { sdk, user } = await showing({ state: { ...OWNER, myStreamPaused: true, paused: true } });
    expect(page()).toBeInTheDocument();
    expect(await screen.findByText('Arlo is paused')).toBeInTheDocument();
    for (const name of ['Pause', 'Remove Arlo']) expect(button(name)).not.toBeInTheDocument();
    // A paused Arlo hears nothing: the button is the only way back short of ending the share
    await user.click(await screen.findByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(sdk.resumeRTMS).toHaveBeenCalledTimes(1));
    expect(sdk.pauseRTMS).not.toHaveBeenCalled();
    expect(sdk.stopRTMS).not.toHaveBeenCalled();
    expect(button(STOP)).toBeInTheDocument();
    expect(page()).toBeInTheDocument();
  });

  test('the shell has no back arrow, logo, search or settings, and no live-meeting banner; it is back after', async () => {
    const { user } = await showing();
    for (const name of [/back/i, 'Settings', 'Search', 'Arlo', 'Switch experience']) expect(button(name)).not.toBeInTheDocument();
    expect(screen.queryByTitle('Switch experience')).not.toBeInTheDocument();
    expect(document.querySelector('.app-header')).toBeNull();
    expect(logo()).toBeNull();
    expect(screen.queryByText('Live meeting in progress')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: STOP }));
    await waitFor(() => expect(button('Settings')).toBeInTheDocument());
    // The meeting's screen has the logo in the header, not a back arrow
    expect(logo()).toHaveTextContent('Arlo');
    expect(button('Arlo')).not.toBeInTheDocument();
  });

  test.each([
    ['Settings', '#/settings'], ['Home', '#/home'], ['the meeting record', `${meetingHash}/record`],
    ['a page that is gone', '#/search?q=x'], ['an address that is no route', '#/nowhere'],
  ])('%s goes back to the meeting\'s screen while the page is up', async (_name, hash) => {
    await showing();
    await act(async () => { window.location.hash = hash; });
    await waitFor(() => expect(window.location.hash).toBe(meetingHash));
    expect(await screen.findByRole('heading', { level: 1, name: PAGE_TITLE })).toBeInTheDocument();
  });

  test('with no issue shown nothing is redirected', async () => {
    await withCard();
    await act(async () => { window.location.hash = '#/settings'; });
    await settle();
    expect(window.location.hash).toBe('#/settings');
  });

  test('Arlo thinking: only for a spoken request, and never the step', async () => {
    await showing();
    await send(serverMessage.thinking(true, undefined, { step: 'Muting Danny Reyes', channel: 'voice' }));
    expect(await screen.findByText('Arlo is thinking…')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Danny|Muting/);
    await send(serverMessage.thinking(false));
    // written in the meeting chat: public like a spoken one
    await waitFor(() => expect(screen.queryByText('Arlo is thinking…')).not.toBeInTheDocument());
    await send(serverMessage.thinking(true, undefined, { step: 'Muting Danny Reyes', channel: 'chat' }));
    expect(await screen.findByText('Arlo is thinking…')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Danny|Muting/);
    await send(serverMessage.thinking(false));
    await waitFor(() => expect(screen.queryByText('Arlo is thinking…')).not.toBeInTheDocument());
    await send(serverMessage.thinking(true, undefined, { step: 'Writing an answer', channel: 'panel' }));
    await settle();
    expect(screen.queryByText('Arlo is thinking…')).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Writing an answer/);
  });

  test('Zoom\'s Dynamic Indicator is told nothing of the issue', async () => {
    const { sdk } = await showing();
    await settle();
    for (const [options] of sdk.setDynamicIndicator.mock.calls) {
      expect(JSON.stringify(options)).not.toMatch(/Login|Safari|issue|#12|acme/i);
    }
  });
});

describe('everything from GitHub on the page is text, and capped', () => {
  test('HTML and script in the title, a label and the body are rendered as text', async () => {
    const title = '<img src=x onerror="window.pwned=1"><script>window.pwned=2</script>';
    const body = '<script>window.pwned=3</script><a href="https://evil.example">x</a>\n<iframe src="https://evil.example"></iframe>';
    await showing({ issue: { ...ISSUE, issue: { number: 5, title, state: 'open', labels: ['<b>bold</b>', '<style>*{display:none}</style>'], body } } });
    expect(screen.getByRole('heading', { level: 1, name: `#5 ${title}` })).toBeInTheDocument();
    expect(screen.getByText('<b>bold</b> · <style>*{display:none}</style>')).toBeInTheDocument();
    expect(document.querySelector('.arlo-issue-body').textContent).toBe(body);
    expect(document.querySelector('.arlo-issue').querySelector('img, script, a, iframe, b, style')).toBeNull();
    expect(window.pwned).toBeUndefined();
  });

  test('control and invisible characters are gone; title 200, label 50, 10 labels, body 4000', async () => {
    const labels = Array.from({ length: 15 }, (_, index) => (index === 0 ? 'x'.repeat(500) : `l${index}`));
    await showing({
      issue: {
        ...ISSUE,
        issue: {
          number: 5, title: `Fix\u0000 the‮ login\u0007 ${'a'.repeat(10000)}`, state: 'open', labels, body: `One\u0000‮\r\nTwo\n${'c'.repeat(9000)}`,
        },
      },
    });
    const heading = screen.getByRole('heading', { level: 1 });
    expect(heading.textContent.startsWith('#5 Fix the login aaa')).toBe(true);
    expect(Array.from(heading.textContent)).toHaveLength(3 + 200);
    expect(heading.textContent.endsWith('…')).toBe(true);
    const shownLabels = document.querySelector('.arlo-issue-labels').textContent.split(' · ');
    expect(shownLabels).toHaveLength(10);
    expect(shownLabels[0]).toBe(`${'x'.repeat(49)}…`);
    const body = document.querySelector('.arlo-issue-body').textContent;
    expect(body.startsWith('One\nTwo\nccc')).toBe(true);
    expect(Array.from(body)).toHaveLength(4000);
    expect(body.endsWith('…')).toBe(true);
    // eslint-disable-next-line no-control-regex
    expect(document.querySelector('.arlo-issue').textContent).not.toMatch(/[\u0000\u0007‮]/);
  });

  test('the card on the notes screen shows the first 1000 characters of the same body', async () => {
    await withCard({ issue: { ...ISSUE, issue: { ...ISSUE.issue, body: 'c'.repeat(3000) } } });
    expect(card().querySelector('.arlo-github-body').textContent).toBe(`${'c'.repeat(999)}…`);
  });
});

describe('"Stop showing"', () => {
  test('asks Zoom to stop, once, and the notes screen is back', async () => {
    const { sdk, user } = await showing();
    await user.click(screen.getByRole('button', { name: STOP }));
    await waitFor(() => expect(page()).not.toBeInTheDocument());
    expect(sdk.shareApp).toHaveBeenCalledTimes(2);
    expect(sdk.shareApp).toHaveBeenLastCalledWith({ action: 'stop' });
    expect(await screen.findByText(NOTES.summary)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Ask Arlo' })).toBeInTheDocument();
    // the card is where it was, and the issue can be shown again
    expect(card()).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: SHOW }));
    await user.click(screen.getByRole('button', { name: 'Show' }));
    expect(await screen.findByRole('heading', { level: 1, name: PAGE_TITLE })).toBeInTheDocument();
    await waitFor(() => expect(starts(sdk)).toHaveLength(2));
  });

  test('Zoom refuses the stop: ignored, no toast, and the notes screen is back all the same', async () => {
    const { sdk, user } = await showing();
    sdk.shareApp.mockImplementation(async () => { throw refusal(10025); });
    await user.click(screen.getByRole('button', { name: STOP }));
    await waitFor(() => expect(page()).not.toBeInTheDocument());
    await settle();
    expect(document.querySelector('.toast')).toBeNull();
    expect(screen.getByText(NOTES.summary)).toBeInTheDocument();
  });

  test('the notes are not back before Zoom answered; the button is disabled meanwhile and asks once', async () => {
    const { sdk, user } = await showing();
    let release;
    sdk.shareApp.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ message: 'Success' }); }));
    await user.click(screen.getByRole('button', { name: STOP }));
    await settle();
    expect(page()).toBeInTheDocument();
    expect(screen.queryByText(NOTES.summary)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: STOP })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: STOP }));
    await act(async () => { release(); });
    await waitFor(() => expect(page()).not.toBeInTheDocument());
    expect(stops(sdk)).toHaveLength(1);
  });
});

describe('following Zoom: onShareApp', () => {
  test.each([
    [{ action: 'stop' }], [{ action: 'stopped' }], [{ action: 'end' }], [{ action: 'ended' }],
    [{ status: 'stop' }], [{ status: 'stopped' }], [{ status: 'end' }], [{ status: 'ended' }],
  ])('%j: the page is left, and no stop is sent', async (payload) => {
    const { sdk } = await showing();
    await act(async () => { sdk.emit('onShareApp', payload); });
    await waitFor(() => expect(page()).not.toBeInTheDocument());
    expect(screen.getByText(NOTES.summary)).toBeInTheDocument();
    await settle();
    expect(sdk.shareApp).toHaveBeenCalledTimes(1);
    expect(stops(sdk)).toHaveLength(0);
  });

  test.each([
    [{ action: 'start' }], [{ status: 'sharing' }], [{ action: 7 }], [{ action: ['stop'] }], [{ state: 'stopped' }], [{}],
    ['stop'], [null], [undefined], [42], [['stopped']],
  ])('%j is ignored: the page stays', async (payload) => {
    const { sdk } = await showing();
    await act(async () => { sdk.emit('onShareApp', payload); });
    await settle();
    expect(page()).toBeInTheDocument();
    expect(sdk.shareApp).toHaveBeenCalledTimes(1);
  });

  test('with no page up an event changes nothing and calls nothing', async () => {
    const { sdk } = await withCard();
    await act(async () => { sdk.emit('onShareApp', { action: 'stopped' }); sdk.emit('onShareApp', { action: 'start' }); });
    await settle();
    expect(card()).toBeInTheDocument();
    expect(page()).not.toBeInTheDocument();
    expect(sdk.shareApp).not.toHaveBeenCalled();
  });

  test('a "stopped" that arrives while the start is pending is about another share: the start\'s own answer decides', async () => {
    const user = userEvent.setup();
    let release;
    const sdk = createZoomSdk();
    sdk.shareApp.mockImplementation(() => new Promise((resolve) => { release = () => resolve({ message: 'Success' }); }));
    await withCard({ sdk });
    await user.click(screen.getByRole('button', { name: SHOW }));
    await user.click(screen.getByRole('button', { name: 'Show' }));
    await screen.findByText('Starting…');
    await act(async () => { sdk.emit('onShareApp', { action: 'stopped' }); });
    await settle();
    expect(page()).toBeInTheDocument();
    await act(async () => { release(); });
    await waitFor(() => expect(screen.queryByText('Starting…')).not.toBeInTheDocument());
    expect(page()).toBeInTheDocument();
  });

  test('nothing is called when the panel mounts: a reload forgets the page', async () => {
    const { sdk } = await withCard();
    await settle();
    expect(sdk.shareApp).not.toHaveBeenCalled();
    expect(page()).not.toBeInTheDocument();
  });
});

describe('the page is left when it is no longer this owner\'s to show', () => {
  test('the meeting ends: the "after the meeting" screen, without the issue', async () => {
    await showing();
    await act(async () => {
      server().serverSend(serverMessage.status('rtms_stopped', { meetingEnded: true }));
      server().serverSend(serverMessage.arloState({ present: false, role: 'participant', ownerName: null }));
    });
    expect(await screen.findByRole('button', { name: 'Copy notes' })).toBeInTheDocument();
    expect(page()).not.toBeInTheDocument();
    expect(screen.queryByText(/Login fails on Safari/)).not.toBeInTheDocument();
    expect(button(STOP)).not.toBeInTheDocument();
  });

  test('the panel stops being an owner\'s: the participant view, and Zoom is asked to stop sharing it', async () => {
    const { sdk } = await showing();
    await send(serverMessage.arloState(PARTICIPANT));
    await waitFor(() => expect(page()).not.toBeInTheDocument());
    expect(screen.queryByText(/Login fails on Safari/)).not.toBeInTheDocument();
    await waitFor(() => expect(stops(sdk)).toHaveLength(1));
    // an owner again: the page does not come back by itself
    await send(serverMessage.arloState(OWNER));
    await settle();
    expect(page()).not.toBeInTheDocument();
    expect(starts(sdk)).toHaveLength(1);
  });

  test('Arlo\'s view enters Collaborate: the notes document, and nothing is asked of shareApp', async () => {
    const { sdk } = await showing({ state: { ...OWNER, notesShared: true } });
    await act(async () => {
      sdk.runningContext = 'inCollaborate';
      sdk.emit('onCollaborateChange', { action: 'x', timestamp: 1 });
    });
    expect(await screen.findByRole('heading', { level: 1, name: 'Meeting notes' })).toBeInTheDocument();
    expect(page()).not.toBeInTheDocument();
    expect(screen.queryByText(/Login fails on Safari/)).not.toBeInTheDocument();
    await settle();
    expect(sdk.shareApp).toHaveBeenCalledTimes(1);
    // and out of Collaborate again: the notes screen, not the page
    await act(async () => {
      sdk.runningContext = 'inMeeting';
      sdk.emit('onCollaborateChange', { action: 'x', timestamp: 2 });
    });
    await screen.findByRole('textbox', { name: 'Ask Arlo' });
    expect(page()).not.toBeInTheDocument();
  });

  test('the panel moves to another meeting: nothing of the issue there', async () => {
    const OTHER = 'MEETING-2==';
    const { sdk } = await showing({ routes: { [arloPath('state', OTHER)]: () => json({ ...ARLO_ABSENT, ...OWNER }) } });
    sdk.getMeetingUUID.mockImplementation(async () => ({ meetingUUID: OTHER }));
    await act(async () => { sdk.emit('onRunningContextChange', { runningContext: 'inMeeting' }); });
    await waitFor(() => expect(page()).not.toBeInTheDocument());
    await settle();
    const other = serverMessagesFor(OTHER);
    if (server()?.readyState === FakeWebSocket.OPEN) {
      await send(other.subscribed());
      await send(other.arloState(OWNER));
    }
    await settle();
    expect(screen.queryByText(/Login fails on Safari/)).not.toBeInTheDocument();
  });

  test('left while Zoom was still starting the share: when it starts after all, it is stopped', async () => {
    const user = userEvent.setup();
    let release;
    const sdk = createZoomSdk();
    sdk.shareApp.mockImplementation(({ action }) => (action === 'start'
      ? new Promise((resolve) => { release = () => resolve({ message: 'Success' }); })
      : Promise.resolve({ message: 'Success' })));
    await withCard({ sdk });
    await user.click(screen.getByRole('button', { name: SHOW }));
    await user.click(screen.getByRole('button', { name: 'Show' }));
    await screen.findByText('Starting…');
    await send(serverMessage.arloState(PARTICIPANT));
    await waitFor(() => expect(page()).not.toBeInTheDocument());
    expect(stops(sdk)).toHaveLength(0);
    await act(async () => { release(); });
    await waitFor(() => expect(stops(sdk)).toHaveLength(1));
    expect(page()).not.toBeInTheDocument();
  });
});

describe('a request for the owner\'s approval while the page is up', () => {
  const REQUEST = {
    id: A1, kind: 'agent_action', askedBy: 'Ben Okafor', askerVerified: false, channel: 'voice',
    question: 'Admit James Carter from the waiting room?', primaryLabel: 'Admit James Carter',
    body: 'The offer to Dana is 140k.', request: 'let James Carter in and post the offer',
  };
  const NOTHING_OF_IT = /Ben|Okafor|James|Carter|Admit|waiting room|offer|Dana|140k|Asked:|Post/;

  test('a sheet that says nothing of it and cannot be agreed to', async () => {
    const { fetchMock, user } = await showing();
    await send(serverMessage.approval(REQUEST));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByRole('heading', { name: 'Arlo needs your OK' })).toBeInTheDocument();
    expect(within(sheet).getByText('Stop showing the issue to see this request.')).toBeInTheDocument();
    expect(within(sheet).queryByText(/shared notes/)).not.toBeInTheDocument();
    expect(within(sheet).getByText(/^Expires in \d+s$/)).toBeInTheDocument();
    expect(sheet.textContent).not.toMatch(NOTHING_OF_IT);
    expect(document.body.textContent).not.toMatch(NOTHING_OF_IT);
    expect(within(sheet).queryByRole('region')).not.toBeInTheDocument();
    expect(within(sheet).getAllByRole('button').map((one) => one.textContent)).toEqual([STOP, 'Not now']);
    // nothing agrees: not a key, not a click
    await pastSheetGuard();
    await user.keyboard('{Enter}');
    await user.keyboard(' ');
    await settle();
    expect(calls(fetchMock, `approvals/${A1}`)).toHaveLength(0);
    // "Not now" declines
    await user.click(within(sheet).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(calls(fetchMock, `approvals/${A1}`)).toHaveLength(1));
    expect(JSON.parse(calls(fetchMock, `approvals/${A1}`)[0][1].body)).toEqual({ approve: false });
    expect(page()).toBeInTheDocument();
  });

  test('"Stop showing" on that sheet stops the share; the full sheet follows, as one that has just opened', async () => {
    const { sdk, fetchMock, user } = await showing();
    await send(serverMessage.approval(REQUEST));
    const reduced = await screen.findByRole('dialog');
    await pastSheetGuard();
    await user.click(within(reduced).getByRole('button', { name: STOP }));
    await waitFor(() => expect(stops(sdk)).toHaveLength(1));
    // the request is not answered by that
    expect(calls(fetchMock, `approvals/${A1}`)).toHaveLength(0);

    const full = await screen.findByRole('dialog');
    expect(await within(full).findByText('Admit James Carter from the waiting room?')).toBeInTheDocument();
    expect(within(full).getByText('The offer to Dana is 140k.')).toBeInTheDocument();
    expect(within(full).queryByText('Arlo needs your OK')).not.toBeInTheDocument();
    expect(page()).not.toBeInTheDocument();
    // its guard runs again
    await user.click(within(full).getByRole('button', { name: 'Admit James Carter' }));
    await settle();
    expect(calls(fetchMock, `approvals/${A1}`)).toHaveLength(0);
    await pastSheetGuard();
    await user.click(within(full).getByRole('button', { name: 'Admit James Carter' }));
    await waitFor(() => expect(calls(fetchMock, `approvals/${A1}`)).toHaveLength(1));
    expect(JSON.parse(calls(fetchMock, `approvals/${A1}`)[0][1].body)).toEqual({ approve: true });
  });

  test('Zoom stops the share itself: the full sheet follows too', async () => {
    const { sdk } = await showing();
    await send(serverMessage.approval(REQUEST));
    await screen.findByText('Stop showing the issue to see this request.');
    await act(async () => { sdk.emit('onShareApp', { action: 'stopped' }); });
    expect(await screen.findByText('Admit James Carter from the waiting room?')).toBeInTheDocument();
    expect(stops(sdk)).toHaveLength(0);
  });

  test('a participant\'s request for the notes is reduced the same way', async () => {
    await showing();
    await send(serverMessage.approval({ id: A1, kind: 'share_notes', askedBy: 'Ben Okafor' }));
    const sheet = await screen.findByRole('dialog');
    expect(within(sheet).getByText('Stop showing the issue to see this request.')).toBeInTheDocument();
    expect(sheet.textContent).not.toMatch(/Ben|Okafor|Share/);
  });
});
