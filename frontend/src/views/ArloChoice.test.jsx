import { screen, waitFor, act, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { INDICATOR_STYLES } from '../lib/dynamicIndicator';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, serverMessagesFor,
  arloPath, ARLO_ABSENT, pastSheetGuard,
} from '../test/harness';

// Arlo asks which of two or three things was meant ('agent_choice'): a sheet
// with the server's question, a button per option and "None of these".
// Pressing an option is the approval of exactly that action. Driven through
// the real app in a fake meeting.

const NOTES = {
  summary: 'The beta moves to March 3 so billing can finish first.', decisions: [], actionItems: [],
  updatedAt: '2026-11-23T12:00:00.000Z', throughSeqNo: 9,
};
const OWNER = { present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'anyone', notesShared: true };
const ID1 = '11111111-1111-4111-8111-111111111111';
const ID2 = '22222222-2222-4222-8222-222222222222';
const QUESTION = 'What should Arlo do?';
const STOP_SHARING = 'Stop sharing the notes';
const CLOSE_NOTES = 'Close the notes for everyone';
const STOP_SHARE = 'Stop the screen share';
const NONE = 'None of these';
const TWO = [{ id: '0', label: STOP_SHARING }, { id: '1', label: CLOSE_NOTES }];
const THREE = [...TWO, { id: '2', label: STOP_SHARE }];
const CHOICE = {
  id: ID1, kind: 'agent_choice', askedBy: 'Ben', askerVerified: true, channel: 'voice', question: QUESTION, options: TWO,
};
const OTHER = serverMessagesFor('OTHER-MEETING==');

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const wait = (ms) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms); }); });
const posted = (fetchMock, name) => fetchMock.mock.calls
  .filter(([url, init]) => String(url) === arloPath(name) && init?.method === 'POST')
  .map(([, init]) => JSON.parse(init.body));
const answers = (fetchMock) => fetchMock.mock.calls
  .filter(([url, init]) => String(url).startsWith(arloPath('approvals/')) && init?.method === 'POST');
const nothingShows = async () => {
  await wait(50);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
};
const buttonNames = (dialog) => within(dialog).getAllByRole('button').map((button) => button.textContent);
const lastIndicator = (sdk) => sdk.setDynamicIndicator.mock.calls.at(-1)?.[0]?.text;

async function open({ sdk = createZoomSdk(), guest = false, state = OWNER, routes = {} } = {}) {
  const fetchMock = mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }), ...routes }, { signedIn: !guest });
  const rendered = renderInMeeting({ sdk, guest });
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
  await screen.findByText(NOTES.summary);
  return opened;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHarness();
  localStorage.clear();
});

describe('the sheet', () => {
  test('the server\'s question, one button per option in the server\'s order, then "None of these", who asked and the seconds left', async () => {
    await openAsOwner();
    await send(serverMessage.approval(CHOICE));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    expect(within(dialog).getByRole('heading', { name: QUESTION })).toBeInTheDocument();
    expect(buttonNames(dialog)).toEqual([STOP_SHARING, CLOSE_NOTES, NONE]);
    expect(within(dialog).getByText('Ben asked Arlo to do this.')).toBeInTheDocument();
    expect(within(dialog).getByText(/^\d+s$/)).toBeInTheDocument();
    // no single button that agrees to "it", no text to post, and nothing to scroll first
    expect(within(dialog).queryByRole('button', { name: 'Do it' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('button', { name: 'Not now' })).not.toBeInTheDocument();
    expect(within(dialog).queryByRole('region')).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/Scroll to the end/)).not.toBeInTheDocument();
    within(dialog).getAllByRole('button').forEach((button) => expect(button).toBeEnabled());
    // The focus is on the sheet, never on a button
    expect(dialog).toHaveFocus();
  });

  test('the options weigh the same, stacked; "None of these" is the quiet one', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ ...CHOICE, options: THREE }));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    expect(buttonNames(dialog)).toEqual([STOP_SHARING, CLOSE_NOTES, STOP_SHARE, NONE]);
    const options = [STOP_SHARING, CLOSE_NOTES, STOP_SHARE].map((name) => within(dialog).getByRole('button', { name }));
    expect(new Set(options.map((button) => button.className)).size).toBe(1);
    expect(options[0]).toHaveClass('btn-outline');
    expect(within(dialog).getByRole('button', { name: NONE })).toHaveClass('btn-ghost');
    // one column: the options are the group's children, one after the other
    const group = options[0].parentElement;
    expect(group).toHaveClass('arlo-sheet-buttons');
    expect(options.every((button) => button.parentElement === group)).toBe(true);
  });

  test('what was asked is shown as context, and who asked only as far as the server knows it', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ ...CHOICE, askerVerified: false, request: 'stop the notes' }));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    expect(within(dialog).getByText('Someone shown as “Ben” asked by voice. Arlo can\'t confirm who spoke.')).toBeInTheDocument();
    expect(within(dialog).getByText('They asked: “stop the notes”')).toBeInTheDocument();
  });

  test('a request written in the chat says so, in both lines', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ ...CHOICE, askerVerified: false, channel: 'chat', request: 'stop the notes' }));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    expect(within(dialog).getByText('Someone shown as “Ben” wrote in the chat. Arlo can\'t confirm who wrote it.')).toBeInTheDocument();
    expect(within(dialog).getByText('They wrote in the chat: “stop the notes”')).toBeInTheDocument();
    expect(within(dialog).queryByText(/^They asked:/)).not.toBeInTheDocument();
  });

  test('a label is shown exactly as given, as text', async () => {
    await openAsOwner();
    const markup = '<img src=x onerror="window.pwned=1"> Close';
    const sixty = 'x'.repeat(60);
    await send(serverMessage.approval({ ...CHOICE, options: [{ id: '0', label: markup }, { id: '1', label: sixty }] }));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    expect(buttonNames(dialog)).toEqual([markup, sixty, NONE]);
    expect(dialog.querySelector('img')).toBeNull();
    expect(window.pwned).toBeUndefined();
  });

  test.each([
    ['one option', { options: [TWO[0]] }],
    ['four options', { options: [...THREE, { id: '3', label: 'Stop the timer' }] }],
    ['no options', { options: undefined }],
    ['the same id twice', { options: [{ id: '0', label: STOP_SHARING }, { id: '0', label: CLOSE_NOTES }] }],
    ['an id that is not one', { options: [{ id: '0', label: STOP_SHARING }, { id: 'close', label: CLOSE_NOTES }] }],
    ['a label that is not text', { options: [{ id: '0', label: STOP_SHARING }, { id: '1', label: { text: CLOSE_NOTES } }] }],
    ['an empty label', { options: [{ id: '0', label: STOP_SHARING }, { id: '1', label: '' }] }],
    ['a label of 61 characters', { options: [{ id: '0', label: STOP_SHARING }, { id: '1', label: 'x'.repeat(61) }] }],
    ['no question', { question: undefined }],
    ['a question longer than 200 characters', { question: 'x'.repeat(201) }],
  ])('%s: the whole approval is not shown, not announced and not answered', async (_name, extra) => {
    const { sdk, fetchMock } = await openAsOwner();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await send(serverMessage.approval({ ...CHOICE, ...extra }));
    await nothingShows();
    expect(sdk.showNotification).not.toHaveBeenCalled();
    expect(answers(fetchMock)).toHaveLength(0);
    // and the next request that is right shows
    await send(serverMessage.approval({ ...CHOICE, id: ID2 }));
    expect(await screen.findByRole('dialog', { name: QUESTION })).toBeInTheDocument();
  });

  test('not for a participant, a guest or another meeting', async () => {
    const first = await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: PARTICIPANT });
    await screen.findByText(NOTES.summary);
    await send(serverMessage.approval(CHOICE));
    await nothingShows();
    first.unmount();
    resetHarness();
    await openAsOwner();
    await send(OTHER.approval(CHOICE));
    await nothingShows();
  });
});

describe('answering', () => {
  test.each([
    ['the first option', STOP_SHARING, '0'],
    ['the second option', CLOSE_NOTES, '1'],
    ['the third option', STOP_SHARE, '2'],
  ])('pressing %s approves exactly that one, once, and the sheet goes', async (_name, label, option) => {
    const { fetchMock } = await openAsOwner();
    await send(serverMessage.approval({ ...CHOICE, options: THREE }));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    await pastSheetGuard();
    const button = within(dialog).getByRole('button', { name: label });
    await userEvent.click(button);
    fireEvent.click(button);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: true, option }]);
    expect(answers(fetchMock)[0][1].credentials).toBe('include');
  });

  test('ids go with their labels, whatever order the server lists them in', async () => {
    const { fetchMock } = await openAsOwner();
    await send(serverMessage.approval({ ...CHOICE, options: [{ id: '2', label: STOP_SHARE }, { id: '0', label: STOP_SHARING }] }));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    expect(buttonNames(dialog)).toEqual([STOP_SHARE, STOP_SHARING, NONE]);
    await pastSheetGuard();
    await userEvent.click(within(dialog).getByRole('button', { name: STOP_SHARE }));
    await waitFor(() => expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: true, option: '2' }]));
  });

  test('"None of these" declines: no option is sent, and nothing is said', async () => {
    const { fetchMock } = await openAsOwner();
    await send(serverMessage.approval(CHOICE));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    await pastSheetGuard();
    await userEvent.click(within(dialog).getByRole('button', { name: NONE }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: false }]);
    await wait(50);
    expect(document.querySelector('.toast')).toBeNull();
  });

  test('Escape is "None of these"; Enter and Space on the sheet choose nothing', async () => {
    const { fetchMock } = await openAsOwner();
    await send(serverMessage.approval(CHOICE));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    await pastSheetGuard();
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    await wait(50);
    expect(answers(fetchMock)).toHaveLength(0);
    expect(dialog).toBeInTheDocument();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: false }]);
  });

  test('for its first moment the sheet takes no answer: a click already on its way chooses nothing', async () => {
    const { fetchMock } = await openAsOwner();
    await send(serverMessage.approval(CHOICE));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    fireEvent.click(within(dialog).getByRole('button', { name: STOP_SHARING }));
    fireEvent.click(within(dialog).getByRole('button', { name: NONE }));
    await wait(50);
    expect(answers(fetchMock)).toHaveLength(0);
    expect(dialog).toBeInTheDocument();
  });

  test('Tab goes round the options and "None of these"', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ ...CHOICE, options: THREE }));
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    const names = [];
    for (let i = 0; i < 5; i += 1) {
      await userEvent.tab();
      names.push(document.activeElement.textContent);
    }
    expect(names).toEqual([STOP_SHARING, CLOSE_NOTES, STOP_SHARE, NONE, STOP_SHARING]);
    await userEvent.tab({ shift: true });
    expect(document.activeElement.textContent).toBe(NONE);
    expect(dialog).toContainElement(document.activeElement);
  });

  describe('what the owner is told after pressing an option', () => {
    async function chooseWith(answer) {
      const opened = await openAsOwner({ routes: { [`POST ${arloPath('approvals/')}`]: answer } });
      await send(serverMessage.approval(CHOICE));
      const dialog = await screen.findByRole('dialog');
      await pastSheetGuard();
      await userEvent.click(within(dialog).getByRole('button', { name: CLOSE_NOTES }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      return opened;
    }

    test('the server took the answer and could not do it: "Arlo couldn\'t do that."', async () => {
      await chooseWith(({ url }) => json({ id: url.split('/').pop(), outcome: 'failed' }));
      expect(await screen.findByText('Arlo couldn\'t do that.')).toBeInTheDocument();
    });

    test.each([
      ['the request never reaches the server', () => { throw new TypeError('Failed to fetch'); }],
      ['the server refuses the answer', () => json({ error: 'bad_request', message: 'server words' }, 400)],
    ])('%s: "Arlo didn\'t get your answer. Try again."', async (_name, answer) => {
      await chooseWith(answer);
      expect(await screen.findByText('Arlo didn\'t get your answer. Try again.')).toBeInTheDocument();
      expect(screen.queryByText('server words')).not.toBeInTheDocument();
    });

    test('done: nothing is said here, the server says how it ended', async () => {
      await chooseWith(({ url }) => json({ id: url.split('/').pop(), outcome: 'approved' }));
      await wait(50);
      expect(document.querySelector('.toast')).toBeNull();
    });
  });
});

describe('like every other sheet of Arlo\'s', () => {
  test('it goes when another owner answered, and when its time is up', async () => {
    await openAsOwner();
    await send(serverMessage.approval(CHOICE));
    await screen.findByRole('dialog', { name: QUESTION });
    await send(serverMessage.approvalClosed(ID1, 'approved'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    // once per id: told again, it does not come back
    await send(serverMessage.approval(CHOICE));
    await nothingShows();

    await send(serverMessage.approval({ ...CHOICE, id: ID2, expiresInMs: 300 }));
    await screen.findByRole('dialog', { name: QUESTION });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument(), { timeout: 2000 });
  });

  test('read from the server by a panel that opens late', async () => {
    await openAsOwner({ routes: { [arloPath('approvals')]: () => json({ approvals: [{ ...CHOICE, expiresAt: Date.now() + 30000 }] }) } });
    const dialog = await screen.findByRole('dialog', { name: QUESTION });
    expect(buttonNames(dialog)).toEqual([STOP_SHARING, CLOSE_NOTES, NONE]);
  });

  test('the panel is hidden: Zoom\'s notification, in the same fixed words, with nothing of the question or the options', async () => {
    const { sdk } = await openAsOwner();
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    await send(serverMessage.approval(CHOICE));
    await screen.findByRole('dialog', { name: QUESTION });
    expect(sdk.showNotification.mock.calls).toEqual([[{ type: 'info', title: 'Arlo', message: 'Arlo needs your OK' }]]);
  });

  test('Zoom\'s indicator says "Arlo needs confirmation" while it waits', async () => {
    const { sdk } = await openAsOwner();
    await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'));
    await send(serverMessage.approval(CHOICE));
    await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo needs confirmation'));
    expect(sdk.setDynamicIndicator).toHaveBeenLastCalledWith({ text: 'Arlo needs confirmation', ...INDICATOR_STYLES.waiting });
    await send(serverMessage.approvalClosed(ID1, 'declined'));
    await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'));
    // nothing of the question or an option ever reached it
    expect(JSON.stringify(sdk.setDynamicIndicator.mock.calls)).not.toMatch(/What should|Stop sharing|Close the notes/);
  });

  test('while the owner\'s view is on everyone\'s screen: the reduced sheet, with no question, no option, and no way to choose', async () => {
    const sdk = createZoomSdk();
    const { fetchMock } = await openAsOwner({ sdk, state: { ...OWNER, notesShared: true } });
    await act(async () => {
      sdk.runningContext = 'inCollaborate';
      sdk.emit('onCollaborateChange', { action: 'start', timestamp: 1 });
    });
    await screen.findByRole('heading', { name: 'Meeting notes' });
    await send(serverMessage.approval({ ...CHOICE, request: 'stop the notes' }));
    const reduced = await screen.findByRole('dialog', { name: 'Arlo needs your OK' });
    expect(buttonNames(reduced)).toEqual(['Close for everyone', 'Not now']);
    for (const text of [QUESTION, STOP_SHARING, CLOSE_NOTES, NONE, 'stop the notes', 'Ben']) {
      expect(reduced.textContent).not.toContain(text);
    }
    await pastSheetGuard();
    await userEvent.click(within(reduced).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: false }]);
  });
});

describe('what an answer may carry', () => {
  test('the sheet of one action never sends an option', async () => {
    const { fetchMock } = await openAsOwner();
    await send(serverMessage.approval({
      id: ID1, kind: 'agent_action', askedBy: 'Ben', question: 'Stop sharing your screen?', primaryLabel: 'Stop sharing', options: TWO,
    }));
    const dialog = await screen.findByRole('dialog', { name: 'Stop sharing your screen?' });
    expect(buttonNames(dialog)).toEqual(['Stop sharing', 'Not now']);
    await pastSheetGuard();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Stop sharing' }));
    await waitFor(() => expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: true }]));
  });
});
