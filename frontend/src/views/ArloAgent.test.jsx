import { screen, waitFor, act, within, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';
import { INDICATOR_STYLES, INDICATOR_STRINGS } from '../lib/dynamicIndicator';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, serverMessagesFor,
  arloPath, arloAction, ARLO_ABSENT, pastSheetGuard, server, send, OWNER, NOTES, ID1,
} from '../test/harness';

// Arlo does what it is asked: the owner approves what other people ask for in
// a sheet, sees that Arlo is working on something, and reads what Arlo did at
// the end of the notes. Driven through the real app in a fake meeting.

const ANA_BROUGHT_ARLO = { present: true, role: 'participant', ownerName: 'Ana', whoCanAsk: 'owner' };
const SHARED = { ...ANA_BROUGHT_ARLO, notesShared: true };
const ID2 = '22222222-2222-4222-8222-222222222222';
const OTHER = serverMessagesFor('OTHER-MEETING==');
const MEETING_2 = 'MEETING-2==';
const ADMIT = { id: ID1, kind: 'agent_action', askedBy: 'Ben', question: 'Admit James from the waiting room?', primaryLabel: 'Admit James' };
const ANSWER = 'Arlo: The beta moves to March 3 so billing can finish first.';
const POST = {
  id: ID1, kind: 'agent_action', askedBy: 'Ben', channel: 'voice', question: 'Post Arlo\'s answer in the meeting chat?', primaryLabel: 'Post it',
  request: 'tell everyone when the beta is', body: ANSWER,
};
const UNVERIFIED_BEN = 'Someone shown as “Ben” asked by voice. Arlo can\'t confirm who spoke.';
const nothingShows = async () => {
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
};
/** The box of the text that will be posted is `box` px high and its text `text` px (jsdom lays nothing out). */
function layOutBody({ box, text }) {
  const isBody = (node) => node.classList.contains('arlo-sheet-body');
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function clientHeight() { return isBody(this) ? box : 0; });
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function scrollHeight() { return isBody(this) ? text : 0; });
}
const THINKING = 'Arlo is thinking…';
const WAITING = 'Waiting for approval…';
const NO_ANSWER = 'No answer to that request.';
const PLACEHOLDER = 'Ask Arlo, or say “Arlo, …”';

const attendee = (extra = {}) => createZoomSdk({ role: 'attendee', screenName: 'Ben', ...extra });
const posted = (fetchMock, name) => fetchMock.mock.calls
  .filter(([url, init]) => String(url) === arloPath(name) && init?.method === 'POST')
  .map(([, init]) => JSON.parse(init.body));
const callsTo = (fetchMock, name) => fetchMock.mock.calls
  .filter(([url, init]) => String(url) === arloPath(name) && (init?.method || 'GET') === 'GET');
const statusLine = () => within(screen.getByRole('region', { name: 'Arlo' })).getByRole('status');
const arloDid = () => screen.queryByRole('heading', { name: 'Arlo did' });
const didLines = () => [...arloDid().parentElement.querySelectorAll('li')].map((node) => node.textContent);
const lastIndicator = (sdk) => sdk.setDynamicIndicator.mock.calls.at(-1)?.[0]?.text;
const leaveMeeting = (sdk) => act(async () => {
  sdk.emit('onRunningContextChange', { runningContext: 'inMainClient' });
});
const joinMeeting = (sdk, meetingUUID) => act(async () => {
  sdk.getMeetingUUID.mockResolvedValue({ meetingUUID });
  sdk.emit('onRunningContextChange', { runningContext: 'inMeeting' });
});

async function open({ sdk, guest = false, state = OWNER, notes = NOTES, routes = {} } = {}) {
  const fetchMock = mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }), ...routes }, { signedIn: !guest });
  const result = renderInMeeting({ sdk, guest });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(state));
  if (notes) await send(serverMessage.notes(notes));
  return { ...result, fetchMock };
}
async function openAsOwner(options = {}) {
  const result = await open(options);
  await screen.findByText('Arlo is in the meeting');
  if (options.notes !== null) await screen.findByText((options.notes || NOTES).summary);
  return result;
}
async function openAsParticipant({ sdk = attendee(), state = ANA_BROUGHT_ARLO, ...options } = {}) {
  const result = await open({ sdk, state, notes: null, ...options });
  await screen.findByRole('heading', { name: /Arlo/ });
  return result;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetHarness();
  localStorage.clear();
});

describe('the sheet for something Arlo was asked to do', () => {
  test('the server\'s question, who asked, the server\'s button, "Not now" and the seconds left', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ ...ADMIT, askerVerified: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Admit James from the waiting room?' });
    expect(within(dialog).getByRole('heading', { name: 'Admit James from the waiting room?' })).toBeInTheDocument();
    expect(within(dialog).getByText('Ben asked Arlo to do this.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Admit James' })).toBeEnabled();
    expect(within(dialog).getByRole('button', { name: 'Not now' })).toBeInTheDocument();
    expect(within(dialog).getByText(/^Expires in \d+s$/)).toBeInTheDocument();
    // Nothing is posted: no box for a text, and no line about a request that was not given
    expect(within(dialog).queryByRole('region')).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/^Asked:/)).not.toBeInTheDocument();
    // The focus is on the sheet, never on a button
    expect(dialog).toHaveFocus();
  });

  test.each([
    ['muting someone', { question: 'Mute Danny Lee?', primaryLabel: 'Mute' }],
    ['a reaction', { question: 'Send a 👍 reaction as you?', primaryLabel: 'Send 👍' }],
    ['a heart, which is two code points', { question: 'Send a ❤️ reaction as you?', primaryLabel: 'Send ❤️' }],
    ['inviting everyone', { question: 'Invite everyone in the meeting to open Arlo?', primaryLabel: 'Invite everyone' }],
  ])('the sheet for %s shows the server\'s texts whole, emoji included, and posts nothing', async (_name, texts) => {
    await openAsOwner();
    await send(serverMessage.approval({ id: ID1, kind: 'agent_action', askedBy: 'Ben', askerVerified: true, channel: 'panel', ...texts }));
    const dialog = await screen.findByRole('dialog', { name: texts.question });
    expect(within(dialog).getByRole('heading', { name: texts.question }).textContent).toBe(texts.question);
    expect(within(dialog).getByRole('button', { name: texts.primaryLabel }).textContent).toBe(texts.primaryLabel);
    expect(within(dialog).getByRole('button', { name: texts.primaryLabel })).toBeEnabled();
    expect(within(dialog).queryByRole('region')).not.toBeInTheDocument();
  });

  describe('a notification when a sheet arrives and the panel is not on screen', () => {
    const NOTICE = { type: 'info', title: 'Arlo', message: 'Arlo needs your OK' };
    const notices = (sdk) => sdk.showNotification.mock.calls.filter(([options]) => options?.message === NOTICE.message);
    const panelIs = (state) => vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);

    test('the panel is visible: none', async () => {
      const { sdk } = await openAsOwner();
      await send(serverMessage.approval({ ...POST, askedBy: 'Danny Lee' }));
      await screen.findByRole('dialog');
      expect(notices(sdk)).toHaveLength(0);
    });

    test('the panel is hidden: one, with fixed words and nothing of the request; the same approval again, or another one right after, adds none', async () => {
      const { sdk } = await openAsOwner();
      panelIs('hidden');
      await send(serverMessage.approval({ ...POST, askedBy: 'Danny Lee' }));
      await screen.findByRole('dialog');
      expect(notices(sdk)).toHaveLength(1);
      expect(notices(sdk)[0]).toEqual([NOTICE]);
      await send(serverMessage.approval({ ...POST, askedBy: 'Danny Lee' }));
      // at most one in 30 seconds per panel (lib/approvalNotice.js), whatever the approval
      await send(serverMessage.approval({ id: ID2, kind: 'share_notes', askedBy: 'Ben' }));
      expect(notices(sdk)).toHaveLength(1);
    });

    test('nothing for a request this panel does not show: not an owner, another meeting, a kind it does not know, texts it may not show', async () => {
      const { sdk } = await openAsOwner();
      panelIs('hidden');
      await send(OTHER.approval(POST));
      await send(serverMessage.approval({ id: ID1, kind: 'something_new' }));
      await send(serverMessage.approval({ ...POST, id: ID2, question: 'x'.repeat(201) }));
      await nothingShows();
      expect(notices(sdk)).toHaveLength(0);
    });

    test('a participant\'s panel shows none', async () => {
      const { sdk } = await openAsParticipant();
      panelIs('hidden');
      await send(serverMessage.approval(POST));
      await nothingShows();
      expect(notices(sdk)).toHaveLength(0);
    });

    test('Zoom refuses the notification: the sheet is there all the same and nothing is logged', async () => {
      const sdk = createZoomSdk();
      sdk.showNotification = vi.fn(async () => { throw new Error('10042 Danny Lee'); });
      const error = vi.spyOn(console, 'error');
      const warn = vi.spyOn(console, 'warn');
      await openAsOwner({ sdk });
      panelIs('hidden');
      await send(serverMessage.approval(POST));
      await screen.findByRole('dialog');
      expect(sdk.showNotification).toHaveBeenCalledWith(NOTICE);
      const said = [...error.mock.calls, ...warn.mock.calls].flat().map(String).join(' ');
      expect(said).not.toMatch(/10042|Danny/);
    });
  });

  test('no button text from the server: "Do it"', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ id: ID1, kind: 'agent_action', question: 'Post this in the meeting chat?' }));
    const dialog = await screen.findByRole('dialog', { name: 'Post this in the meeting chat?' });
    expect(within(dialog).getByRole('button', { name: 'Do it' })).toBeInTheDocument();
  });

  describe('who asked is said only as far as the server knows it', () => {
    test.each([
      ['a name the server verified', { askedBy: 'Ben', askerVerified: true, channel: 'panel' }, 'Ben asked Arlo to do this.'],
      ['a spoken request with a display name', { askedBy: 'Ben', askerVerified: false, channel: 'voice' }, UNVERIFIED_BEN],
      ['a name and no word on whether it is verified, spoken', { askedBy: 'Ben', channel: 'voice' }, UNVERIFIED_BEN],
      ['"verified" that is not exactly true', { askedBy: 'Ben', askerVerified: 'true', channel: 'voice' }, UNVERIFIED_BEN],
      // No word on how they asked: nobody is said to have spoken
      ['a name and no channel', { askedBy: 'Ben' }, 'Someone shown as “Ben” asked. Arlo can\'t confirm who.'],
      ['a name and a channel that is not known', { askedBy: 'Ben', askerVerified: 'true', channel: 'radio' }, 'Someone shown as “Ben” asked. Arlo can\'t confirm who.'],
      ['no name and no channel', { askedBy: undefined }, 'Someone in the meeting asked.'],
      ['a spoken request with no name', { askedBy: undefined, channel: 'voice' }, 'Someone in the meeting asked by voice.'],
      ['a name that would show as a blank', { askedBy: '\u202e\u200b', channel: 'voice' }, 'Someone in the meeting asked by voice.'],
      ['a request written in the chat with a display name', { askedBy: 'Ben', askerVerified: false, channel: 'chat' }, 'Someone shown as “Ben” wrote in the chat. Arlo can\'t confirm who wrote it.'],
      ['a request written in the chat with no name', { askedBy: undefined, channel: 'chat' }, 'Someone in the meeting wrote in the chat.'],
      ['a request written in the chat by someone the server verified', { askedBy: 'Ben', askerVerified: true, channel: 'chat' }, 'Ben asked Arlo to do this.'],
      ['a typed request the server did not verify', { askedBy: 'Ben', channel: 'panel' }, 'Someone in the meeting asked.'],
      ['a typed request with no name', { askedBy: undefined, channel: 'panel' }, 'Someone in the meeting asked.'],
    ])('%s', async (_name, extra, detail) => {
      await openAsOwner();
      await send(serverMessage.approval({ ...ADMIT, ...extra }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(detail)).toBeInTheDocument();
      expect(dialog).toHaveAccessibleDescription(detail);
    });
  });

  test.each([
    [
      'Create 4 breakout rooms and open them? Any rooms that exist are replaced. People are assigned automatically.',
      'Create 4 breakout rooms and open them?', 'Any rooms that exist are replaced. People are assigned automatically.',
    ],
    ['Pause your Arlo? It stops listening until you resume. Resume later?', 'Pause your Arlo?', 'It stops listening until you resume. Resume later?'],
  ])('a question with more to it: its first sentence is the heading, the rest a line under it, and the sheet is named by all of it (%s)', async (question, first, rest) => {
    await openAsOwner();
    await send(serverMessage.approval({ ...ADMIT, question, askerVerified: true }));
    // The dialog's name is the whole question, word for word
    const dialog = await screen.findByRole('dialog', { name: question });
    const heading = within(dialog).getByRole('heading');
    expect(heading.textContent).toBe(first);
    const line = within(dialog).getByText(rest);
    expect(line.tagName).toBe('P');
    expect(heading.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(within(dialog).getByText('Ben asked Arlo to do this.')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // Every character of the question is on the sheet, once
    expect(`${heading.textContent} ${line.textContent}`).toBe(question);
    expect(dialog.textContent.split(rest)).toHaveLength(2);
  });

  test('a question that is one sentence has no line under it', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ ...ADMIT, askerVerified: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Admit James from the waiting room?' });
    expect(dialog.querySelector('.arlo-sheet-consequence')).toBeNull();
    expect(within(dialog).getByText(/^Expires in \d+s$/)).toBeInTheDocument();
  });

  describe('what will be posted is shown whole', () => {
    test('the question, the text in its own box, who asked, what they asked, the buttons, the seconds: in that order', async () => {
      await openAsOwner();
      await send(serverMessage.approval(POST));
      const dialog = await screen.findByRole('dialog', { name: 'Post Arlo\'s answer in the meeting chat?' });
      const box = within(dialog).getByRole('region', { name: 'What will be posted' });
      expect(box.textContent).toBe(ANSWER);
      const order = [
        within(dialog).getByRole('heading', { name: 'Post Arlo\'s answer in the meeting chat?' }),
        box,
        within(dialog).getByText(UNVERIFIED_BEN),
        within(dialog).getByText('Asked: “tell everyone when the beta is”'),
        within(dialog).getByRole('button', { name: 'Post it' }),
        within(dialog).getByRole('button', { name: 'Not now' }),
        within(dialog).getByText(/^Expires in \d+s$/),
      ];
      order.slice(1).forEach((node, index) => {
        expect(order[index].compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      });
      // All of it fits its box: it has been on screen, so it can be approved
      expect(within(dialog).getByRole('button', { name: 'Post it' })).toBeEnabled();
    });

    test('every character the server sends is on the sheet: 500 of text, 200 of question and request, 40 of button', async () => {
      const body = `Line one\n\n  indented ${'x'.repeat(471)} THE-END`;
      expect(body).toHaveLength(500);
      const question = `${'q'.repeat(196)}TAIL`;
      const request = `${'r'.repeat(196)}TAIL`;
      const primaryLabel = `${'b'.repeat(36)}TAIL`;
      await openAsOwner();
      await send(serverMessage.approval({ ...POST, body, question, request, primaryLabel }));
      const dialog = await screen.findByRole('dialog', { name: question });
      // Exactly the text, line breaks and spaces included
      expect(within(dialog).getByRole('region', { name: 'What will be posted' }).textContent).toBe(body);
      expect(within(dialog).getByRole('button', { name: primaryLabel })).toBeInTheDocument();
      expect(within(dialog).getByText(`Asked: “${request}”`)).toBeInTheDocument();
    });

    test.each([
      ['a question over 200 characters', { question: 'q'.repeat(201) }],
      ['a button text over 40 characters', { primaryLabel: 'b'.repeat(41) }],
      ['a text to post over 500 characters', { body: 'x'.repeat(501) }],
      ['a request over 200 characters', { request: 'r'.repeat(201) }],
      ['a name over 60 characters', { askedBy: 'n'.repeat(61) }],
      ['a button text that is not text', { primaryLabel: 7 }],
      ['a text to post that is not text', { body: ['Arlo: hello'] }],
      ['a text to post that is blank', { body: '  \n ' }],
      ['a request that is not text', { request: { text: 'post it' } }],
      ['a name that is not text', { askedBy: 42 }],
    ])('%s: the request is not shown at all, never a shortened one', async (_name, extra) => {
      const { fetchMock } = await openAsOwner();
      await send(serverMessage.approval({ ...POST, ...extra }));
      await nothingShows();
      // Left to run out on the server: not answered for the owner
      expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([]);
    });

    test('one that cannot be shown does not hold up one that can, read from the server or announced', async () => {
      await openAsOwner({
        routes: {
          [arloPath('approvals')]: () => json({
            approvals: [
              { ...POST, body: 'x'.repeat(501), expiresAt: Date.now() + 50000 },
              { ...ADMIT, id: ID2, expiresAt: Date.now() + 60000 },
            ],
          }),
        },
      });
      expect(await screen.findByRole('dialog', { name: 'Admit James from the waiting room?' })).toBeInTheDocument();
      expect(screen.getAllByRole('dialog')).toHaveLength(1);
    });

    test('a text taller than its box: it cannot be approved before its end has been scrolled into view', async () => {
      const { fetchMock } = await openAsOwner();
      layOutBody({ box: 120, text: 400 });
      await send(serverMessage.approval(POST));
      const dialog = await screen.findByRole('dialog');
      const box = within(dialog).getByRole('region', { name: 'What will be posted' });
      const post = within(dialog).getByRole('button', { name: 'Post it' });
      expect(post).toBeDisabled();
      expect(within(dialog).getByText('Scroll to the end of the message to continue.')).toBeInTheDocument();
      await pastSheetGuard();
      // Still not: the wait at the start is not what holds it
      expect(post).toBeDisabled();
      await userEvent.click(post);
      fireEvent.scroll(box, { target: { scrollTop: 150 } });
      expect(post).toBeDisabled();
      // "Not now" never waits for the text
      expect(within(dialog).getByRole('button', { name: 'Not now' })).toBeEnabled();
      expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([]);

      fireEvent.scroll(box, { target: { scrollTop: 280 } });
      expect(post).toBeEnabled();
      expect(within(dialog).queryByText('Scroll to the end of the message to continue.')).not.toBeInTheDocument();
      // Scrolling back up does not take it away again
      fireEvent.scroll(box, { target: { scrollTop: 0 } });
      expect(post).toBeEnabled();
      await userEvent.click(post);
      await waitFor(() => expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: true }]));
    });

    test('scrolling to the end does not answer early: the first 700 ms still take no answer', async () => {
      const { fetchMock } = await openAsOwner();
      layOutBody({ box: 120, text: 400 });
      await send(serverMessage.approval(POST));
      const dialog = await screen.findByRole('dialog');
      fireEvent.scroll(within(dialog).getByRole('region'), { target: { scrollTop: 280 } });
      await userEvent.click(within(dialog).getByRole('button', { name: 'Post it' }));
      expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([]);
      expect(screen.getByRole('dialog')).toBeInTheDocument();
    });

    test('the next sheet starts over: its own text must be seen', async () => {
      await openAsOwner();
      layOutBody({ box: 120, text: 400 });
      await send(serverMessage.approval({ ...POST, expiresAt: Date.now() + 50000 }));
      await send(serverMessage.approval({ ...POST, id: ID2, body: 'Arlo: A second answer.', expiresAt: Date.now() + 60000 }));
      const first = await screen.findByRole('dialog');
      fireEvent.scroll(within(first).getByRole('region'), { target: { scrollTop: 280 } });
      expect(within(first).getByRole('button', { name: 'Post it' })).toBeEnabled();
      await send(serverMessage.approvalClosed(ID1, 'declined'));
      await screen.findByText('Arlo: A second answer.');
      expect(screen.getByRole('button', { name: 'Post it' })).toBeDisabled();
    });

    test('Tab reaches the text first, so it can be scrolled with the keys, then the buttons', async () => {
      await openAsOwner();
      await send(serverMessage.approval(POST));
      const dialog = await screen.findByRole('dialog');
      await pastSheetGuard();
      await userEvent.tab();
      expect(within(dialog).getByRole('region', { name: 'What will be posted' })).toHaveFocus();
      await userEvent.tab();
      expect(within(dialog).getByRole('button', { name: 'Post it' })).toHaveFocus();
      await userEvent.tab();
      expect(within(dialog).getByRole('button', { name: 'Not now' })).toHaveFocus();
      await userEvent.tab();
      expect(within(dialog).getByRole('region', { name: 'What will be posted' })).toHaveFocus();
    });

    test('a request written in the chat: "They wrote in the chat", with the written text as text', async () => {
      await openAsOwner();
      await send(serverMessage.approval({ ...POST, channel: 'chat', askerVerified: false, request: '<b>post</b> it' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText('Someone shown as “Ben” wrote in the chat. Arlo can\'t confirm who wrote it.')).toBeInTheDocument();
      expect(within(dialog).getByText('They wrote in the chat: “<b>post</b> it”')).toBeInTheDocument();
      expect(within(dialog).queryByText(/^Asked:/)).not.toBeInTheDocument();
      expect(dialog.querySelector('b')).toBeNull();
    });

    test('markup in the text to post and in the request is shown as text', async () => {
      await openAsOwner();
      await send(serverMessage.approval({ ...POST, body: 'Arlo: <img src=x onerror=alert(1)> done', request: '<b>post</b> it' }));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByRole('region').textContent).toBe('Arlo: <img src=x onerror=alert(1)> done');
      expect(within(dialog).getByText('Asked: “<b>post</b> it”')).toBeInTheDocument();
      expect(dialog.querySelector('img, b')).toBeNull();
    });
  });

  test('approving reports { approve: true } and nothing else: the panel itself does nothing', async () => {
    const { sdk, fetchMock } = await openAsOwner();
    await send(serverMessage.approval(ADMIT));
    const dialog = await screen.findByRole('dialog');
    // For its first moments the sheet takes no answer
    await userEvent.click(within(dialog).getByRole('button', { name: 'Admit James' }));
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([]);
    await pastSheetGuard();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Admit James' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: true }]);
    expect(sdk.sendMessageToChat).not.toHaveBeenCalled();
    expect(sdk.getWaitingRoomParticipants).not.toHaveBeenCalled();
    expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
    expect(screen.queryByText('Notes are now shared with everyone')).not.toBeInTheDocument();
  });

  test('"Not now" reports { approve: false }; so does Escape', async () => {
    const { fetchMock } = await openAsOwner();
    await send(serverMessage.approval(ADMIT));
    await screen.findByRole('dialog');
    await pastSheetGuard();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: false }]);

    await send(serverMessage.approval({ ...ADMIT, id: ID2 }));
    await screen.findByRole('dialog');
    await pastSheetGuard();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID2}`)).toEqual([{ approve: false }]);
  });

  test.each([
    ['no question', { question: undefined }],
    ['an empty question', { question: '   ' }],
    ['a question that is not text', { question: { text: 'Admit James?' } }],
  ])('one with %s is ignored', async (_name, extra) => {
    await openAsOwner();
    await send(serverMessage.approval({ ...ADMIT, ...extra }));
    await nothingShows();
  });

  test('markup in the server\'s texts is shown as text', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ ...ADMIT, question: 'Admit <img src=x onerror=alert(1)> James?', primaryLabel: '<b>Admit</b>' }));
    const dialog = await screen.findByRole('dialog', { name: 'Admit <img src=x onerror=alert(1)> James?' });
    expect(dialog.querySelector('img, b')).toBeNull();
  });

  test('one read from the server when the panel opens is shown too; another owner\'s answer closes it', async () => {
    await openAsOwner({
      routes: { [arloPath('approvals')]: () => json({ approvals: [{ ...ADMIT, expiresAt: Date.now() + 60000 }] }) },
    });
    await screen.findByRole('dialog', { name: 'Admit James from the waiting room?' });
    await send(serverMessage.approvalClosed(ID1, 'approved'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  test('it waits behind a request for the notes that came first', async () => {
    await openAsOwner();
    await send(serverMessage.approval({ id: ID2, askedBy: 'Bo', expiresAt: Date.now() + 50000 }));
    await send(serverMessage.approval({ ...ADMIT, expiresAt: Date.now() + 60000 }));
    await screen.findByRole('dialog', { name: 'Share the notes with everyone in the meeting?' });
    await send(serverMessage.approvalClosed(ID2, 'declined'));
    expect(await screen.findByRole('dialog', { name: 'Admit James from the waiting room?' })).toBeInTheDocument();
  });

  describe('what the owner is told after pressing the primary button', () => {
    const NOT_DONE = 'Arlo couldn\'t do that.';
    const NOT_SENT = 'Arlo didn\'t get your answer. Try again.';
    async function agreeWith(answer) {
      const opened = await openAsOwner({ routes: { [`POST ${arloPath('approvals/')}`]: answer } });
      await send(serverMessage.approval(ADMIT));
      const dialog = await screen.findByRole('dialog');
      await pastSheetGuard();
      await userEvent.click(within(dialog).getByRole('button', { name: 'Admit James' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      return opened;
    }

    test('the server took the answer and could not do it: "Arlo couldn\'t do that."', async () => {
      await agreeWith(({ url }) => json({ id: url.split('/').pop(), outcome: 'failed' }));
      expect(await screen.findByText(NOT_DONE)).toBeInTheDocument();
      expect(screen.queryByText(/didn't get your answer/)).not.toBeInTheDocument();
    });

    test.each([
      ['the request never reaches the server', () => { throw new TypeError('Failed to fetch'); }],
      ['the server refuses the answer', () => json({ error: 'not_found', message: 'server words' }, 404)],
      ['the server fails', () => json({ error: 'boom' }, 500)],
    ])('%s: "Arlo didn\'t get your answer. Try again."', async (_name, answer) => {
      await agreeWith(answer);
      expect(await screen.findByText(NOT_SENT)).toBeInTheDocument();
      expect(screen.queryByText(NOT_DONE)).not.toBeInTheDocument();
      expect(screen.queryByText('server words')).not.toBeInTheDocument();
    });

    test('done: nothing is said here, the server says how it ended', async () => {
      await agreeWith(({ url }) => json({ id: url.split('/').pop(), outcome: 'approved' }));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
      expect(screen.queryByText(NOT_DONE)).not.toBeInTheDocument();
      expect(screen.queryByText(NOT_SENT)).not.toBeInTheDocument();
    });

    test('"Not now" that does not reach the server says nothing', async () => {
      await openAsOwner({ routes: { [`POST ${arloPath('approvals/')}`]: () => { throw new TypeError('Failed to fetch'); } } });
      await send(serverMessage.approval(ADMIT));
      await screen.findByRole('dialog');
      await pastSheetGuard();
      await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
      await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
      expect(screen.queryByText(NOT_SENT)).not.toBeInTheDocument();
      expect(screen.queryByText(NOT_DONE)).not.toBeInTheDocument();
    });
  });

  test('after two sheets in a row the focus is back where it was before the first', async () => {
    await openAsOwner();
    const input = screen.getByRole('textbox', { name: 'Ask Arlo' });
    input.focus();
    await send(serverMessage.approval({ ...ADMIT, expiresAt: Date.now() + 50000 }));
    await send(serverMessage.approval({ ...POST, id: ID2, expiresAt: Date.now() + 60000 }));
    await screen.findByRole('dialog', { name: 'Admit James from the waiting room?' });
    await pastSheetGuard();
    await userEvent.click(screen.getByRole('button', { name: 'Not now' }));
    const second = await screen.findByRole('dialog', { name: 'Post Arlo\'s answer in the meeting chat?' });
    expect(second).toHaveFocus();
    await pastSheetGuard();
    await userEvent.click(within(second).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: 'Ask Arlo' })).toHaveFocus();
  });

  test('when what had the focus is gone, the focus goes to the heading of the screen', async () => {
    await openAsOwner();
    const clear = document.createElement('button');
    screen.getByRole('textbox', { name: 'Ask Arlo' }).after(clear);
    clear.focus();
    await send(serverMessage.approval(ADMIT));
    await screen.findByRole('dialog');
    clear.remove();
    await send(serverMessage.approvalClosed(ID1, 'approved'));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('heading', { name: 'Your notes' })).toHaveFocus();
  });

  test('a participant is never shown one, and one for another meeting is ignored', async () => {
    await openAsParticipant();
    await send(serverMessage.approval(ADMIT));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    resetHarness();

    await openAsOwner();
    await send(OTHER.approval(ADMIT));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});

describe('the owner is asked on whatever screen they are on', () => {
  const ownerRoutes = { [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...OWNER }) };
  /** The panel knows this person is an owner once it has read the open requests. */
  const knowsOwner = (fetchMock) => waitFor(() => expect(callsTo(fetchMock, 'approvals')).not.toHaveLength(0));

  test('on the meeting record: the sheet shows, the record waits behind it, and the answer is reported', async () => {
    const fetchMock = mockFetch(ownerRoutes);
    renderInMeeting({ page: 'record' });
    const heading = await screen.findByRole('heading', { name: 'Meeting record' });
    await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
    await knowsOwner(fetchMock);
    await send(serverMessage.approval(POST));

    const dialog = await screen.findByRole('dialog', { name: 'Post Arlo\'s answer in the meeting chat?' });
    expect(dialog).toHaveFocus();
    expect(within(dialog).getByRole('region', { name: 'What will be posted' }).textContent).toBe(ANSWER);
    expect(heading.closest('[inert]')).not.toBeNull();
    expect(heading.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(heading.closest('[inert]')).not.toContainElement(dialog);
    expect(screen.queryByRole('heading', { name: 'Meeting record' })).not.toBeInTheDocument();

    await pastSheetGuard();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Post it' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: true }]);
    // The record is in reach again; nothing had the focus, so its heading takes it
    expect(heading.closest('[inert]')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Meeting record' })).toHaveFocus();
  });

  test('in Settings: a request for the notes shows there too, and "Not now" declines it', async () => {
    const { fetchMock } = await openAsOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings' });
    expect(screen.queryByText(NOTES.summary)).not.toBeInTheDocument();
    await send(serverMessage.approval({ id: ID1, askedBy: 'Ben Okafor' }));

    const dialog = await screen.findByRole('dialog', { name: 'Share the notes with everyone in the meeting?' });
    expect(within(dialog).getByText('Ben Okafor asked to see them.')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Settings' })).not.toBeInTheDocument();
    await pastSheetGuard();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: false }]);
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/settings');
  });

  test('in Settings: something Arlo was asked to do shows, and agreeing reports it', async () => {
    const { fetchMock } = await openAsOwner();
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    await screen.findByRole('heading', { name: 'Settings' });
    await send(serverMessage.approval({ ...ADMIT, askerVerified: true }));
    const dialog = await screen.findByRole('dialog', { name: 'Admit James from the waiting room?' });
    await pastSheetGuard();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Admit James' }));
    await waitFor(() => expect(posted(fetchMock, `approvals/${ID1}`)).toEqual([{ approve: true }]));
  });

  test('a guest on the meeting record is never asked, whatever their panel is told', async () => {
    mockFetch(ownerRoutes, { signedIn: false });
    renderInMeeting({ page: 'record', guest: true, sdk: attendee({ status: 'unauthenticated' }) });
    await screen.findByRole('heading', { name: 'Meeting record' });
    await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
    await send(serverMessage.arloState(OWNER));
    await send(serverMessage.approval(ADMIT));
    await nothingShows();
  });
});

describe('Arlo is thinking', () => {
  test('the status line says so while it is on, and its usual text when it is off', async () => {
    await openAsOwner();
    expect(statusLine()).toHaveTextContent('Arlo is in the meeting');
    await send(serverMessage.thinking(true));
    await waitFor(() => expect(statusLine()).toHaveTextContent(THINKING));
    expect(screen.queryByText('Arlo is in the meeting')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    await send(serverMessage.thinking(false));
    await waitFor(() => expect(statusLine()).toHaveTextContent('Arlo is in the meeting'));
  });

  test('without an "off" it ends by itself after 30 seconds, counted from the last "on"', async () => {
    await openAsOwner();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await send(serverMessage.thinking(true));
    await waitFor(() => expect(statusLine()).toHaveTextContent(THINKING));
    await act(async () => { vi.advanceTimersByTime(20000); });
    await send(serverMessage.thinking(true));
    await act(async () => { vi.advanceTimersByTime(20000); });
    expect(statusLine()).toHaveTextContent(THINKING);
    await act(async () => { vi.advanceTimersByTime(11000); });
    expect(statusLine()).toHaveTextContent('Arlo is in the meeting');
  });

  test('another meeting\'s thinking, and anything but true, is not this panel\'s', async () => {
    await openAsOwner();
    await send(OTHER.thinking(true));
    await send(serverMessage.thinking('yes'));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(statusLine()).toHaveTextContent('Arlo is in the meeting');
  });

  test('a participant\'s panel shows nothing of it', async () => {
    await openAsParticipant();
    await send(serverMessage.thinking(true));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    expect(screen.queryByText(THINKING)).not.toBeInTheDocument();
  });

  describe('what Arlo is doing', () => {
    const region = () => screen.getByRole('region', { name: 'Arlo' });
    const step = (text, channel = 'panel') => serverMessage.thinking(true, undefined, { step: text, channel });

    test('the step is shown in place of "Arlo is thinking…", and each new one replaces the last', async () => {
      await openAsOwner();
      await send(step('Reading the request'));
      await waitFor(() => expect(statusLine()).toHaveTextContent('Reading the request'));
      expect(statusLine()).not.toHaveTextContent(THINKING);
      expect(statusLine()).toHaveAttribute('aria-live', 'polite');
      await send(step('Admitting James from the waiting room'));
      await waitFor(() => expect(statusLine()).toHaveTextContent('Admitting James from the waiting room'));
      expect(statusLine()).not.toHaveTextContent('Reading the request');
      // the actions stay those of the status
      expect(screen.getByRole('button', { name: 'Pause' })).toBeInTheDocument();
    });

    test('a step that is not a short sentence is ignored: the line falls back to "Arlo is thinking…"', async () => {
      await openAsOwner();
      for (const bad of [7, { text: 'x' }, ['Writing'], '', '   ', '\u0000\u0001', 'x'.repeat(121)]) {
        await send(step('Writing an answer'));
        await waitFor(() => expect(statusLine()).toHaveTextContent('Writing an answer'));
        await send(step(bad));
        await waitFor(() => expect(statusLine()).toHaveTextContent(THINKING));
        expect(statusLine()).not.toHaveTextContent('Writing an answer');
      }
    });

    test('a step is text: control characters are removed and markup is not rendered', async () => {
      await openAsOwner();
      await send(step('Admitting <img src=x onerror=alert(1)>\u0000 <b>J</b>'));
      await waitFor(() => expect(statusLine()).toHaveTextContent('Admitting <img src=x onerror=alert(1)> <b>J</b>'));
      expect(statusLine().querySelector('img, b')).toBeNull();
    });

    test('"off" clears the step: the next "on" without one says "Arlo is thinking…"', async () => {
      await openAsOwner();
      await send(step('Posting to the meeting chat'));
      await waitFor(() => expect(statusLine()).toHaveTextContent('Posting to the meeting chat'));
      await send(serverMessage.thinking(false, undefined, { step: 'Writing an answer', channel: 'voice' }));
      await waitFor(() => expect(statusLine()).toHaveTextContent('Arlo is in the meeting'));
      await send(serverMessage.thinking(true));
      await waitFor(() => expect(statusLine()).toHaveTextContent(THINKING));
      expect(statusLine()).not.toHaveTextContent('Posting to the meeting chat');
    });

    test('the status line is marked while Arlo thinks, and as heard for a spoken request only', async () => {
      await openAsOwner();
      expect(region()).not.toHaveAttribute('data-thinking');
      expect(region()).not.toHaveAttribute('data-heard');
      await send(step('Heard a request', 'voice'));
      await waitFor(() => expect(region()).toHaveAttribute('data-thinking', 'true'));
      expect(region()).toHaveAttribute('data-heard', 'true');
      // the mark stays through the steps of one request: the pulse does not start again
      await send(step('Reading the request', 'voice'));
      await waitFor(() => expect(statusLine()).toHaveTextContent('Reading the request'));
      expect(region()).toHaveAttribute('data-heard', 'true');
      await send(serverMessage.thinking(false));
      await waitFor(() => expect(region()).not.toHaveAttribute('data-thinking'));
      expect(region()).not.toHaveAttribute('data-heard');

      for (const channel of ['panel', 'radio', 7, undefined]) {
        await send(step('Reading the request', channel));
        await waitFor(() => expect(region()).toHaveAttribute('data-thinking', 'true'));
        expect(region()).not.toHaveAttribute('data-heard');
        await send(serverMessage.thinking(false));
        await waitFor(() => expect(region()).not.toHaveAttribute('data-thinking'));
      }
    });

    test('a request written in the meeting chat is marked like a spoken one', async () => {
      await openAsOwner();
      await send(step('Heard a request', 'chat'));
      await waitFor(() => expect(region()).toHaveAttribute('data-thinking', 'true'));
      expect(region()).toHaveAttribute('data-heard', 'true');
      expect(statusLine()).toHaveTextContent('Heard a request');
      await send(serverMessage.thinking(false));
      await waitFor(() => expect(region()).not.toHaveAttribute('data-thinking'));
      expect(region()).not.toHaveAttribute('data-heard');
    });

    test('a participant\'s panel shows no step', async () => {
      await openAsParticipant();
      await send(step('Admitting James from the waiting room', 'voice'));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
      expect(screen.queryByText(/Admitting James/)).not.toBeInTheDocument();
    });
  });

  describe('in Zoom\'s indicator', () => {
    /** This panel brought Arlo in, and the stream is confirmed: it owns the indicator. */
    async function broughtInHere() {
      const fetchMock = mockFetch();
      const result = renderInMeeting();
      await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
      await userEvent.click(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' }));
      await send(serverMessage.status('rtms_started'));
      await send(serverMessage.arloState(OWNER));
      await screen.findByText('Arlo is in the meeting');
      await waitFor(() => expect(lastIndicator(result.sdk)).toBe('Arlo is transcribing'));
      return { ...result, fetchMock };
    }

    test('the panel that owns the indicator says what Arlo is doing for a spoken request, step by step, and goes back to transcribing', async () => {
      const { sdk } = await broughtInHere();
      await send(serverMessage.thinking(true, undefined, { step: 'Heard a request', channel: 'voice' }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Heard a request'));
      await send(serverMessage.thinking(true, undefined, { step: 'Writing an answer', channel: 'voice' }));
      // each step stays long enough to read (MIN_TASK_MS) before the next one takes its place
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Writing an answer'), { timeout: 3000 });
      // Without a step, or with one that is not a fixed sentence of the indicator's own: "Arlo is thinking…"
      await send(serverMessage.thinking(true, undefined, { channel: 'voice' }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe(THINKING), { timeout: 3000 });
      await send(serverMessage.thinking(false));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'));
    });

    test('a request written in the meeting chat is on the indicator like a spoken one: the same steps, and never a name', async () => {
      const { sdk } = await broughtInHere();
      await send(serverMessage.thinking(true, undefined, { step: 'Heard a request', channel: 'chat' }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Heard a request'));
      await send(serverMessage.thinking(true, undefined, { step: 'Muting Ben', publicStep: 'Muting someone', channel: 'chat' }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Muting someone'), { timeout: 3000 });
      expect(sdk.setDynamicIndicator).toHaveBeenLastCalledWith({ text: 'Muting someone', ...INDICATOR_STYLES.thinking });
      await waitFor(() => expect(statusLine()).toHaveTextContent('Muting Ben'));
      await send(serverMessage.thinking(true, undefined, { step: 'Admitting James from the waiting room', channel: 'chat' }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe(THINKING), { timeout: 3000 });
      await send(serverMessage.thinking(false));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'));
      const texts = sdk.setDynamicIndicator.mock.calls.map((call) => call[0]?.text);
      expect(texts.filter((text) => !INDICATOR_STRINGS.has(text))).toEqual([]);
      expect(JSON.stringify(sdk.setDynamicIndicator.mock.calls)).not.toMatch(/Ben|James/);
    }, 15000);

    test('an owner\'s own typed question is not on the indicator, which everyone reads; their status line says it', async () => {
      const { sdk } = await broughtInHere();
      const before = sdk.setDynamicIndicator.mock.calls.length;
      for (const detail of [{ step: 'Writing an answer', channel: 'panel' }, {}, { channel: 'radio' }, { channel: 'Chat' }]) {
        await send(serverMessage.thinking(true, undefined, detail));
        await waitFor(() => expect(statusLine()).toHaveTextContent(detail.step ?? THINKING));
        await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 400); }); });
        await send(serverMessage.thinking(false));
        await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 400); }); });
      }
      expect(sdk.setDynamicIndicator).toHaveBeenCalledTimes(before);
      expect(sdk.setDynamicIndicator.mock.calls.some((call) => call[0]?.text === THINKING)).toBe(false);
      expect(sdk.setDynamicIndicator.mock.calls.some((call) => call[0]?.text === 'Writing an answer')).toBe(false);
    });

    test('the indicator, which everyone sees, never carries a step that has a name in it', async () => {
      const { sdk } = await broughtInHere();
      await send(serverMessage.thinking(true, undefined, { step: 'Admitting James from the waiting room', channel: 'voice' }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe(THINKING));
      await waitFor(() => expect(statusLine()).toHaveTextContent('Admitting James from the waiting room'));
      const texts = sdk.setDynamicIndicator.mock.calls.map((call) => String(call[0]?.text));
      expect(texts.some((text) => /James|Admitting/.test(text))).toBe(false);
    });

    test('a spoken step with a name in it: the indicator says the step without the name, the owner\'s status line the step as it is', async () => {
      const { sdk } = await broughtInHere();
      await send(serverMessage.thinking(true, undefined, { step: 'Muting Ben', publicStep: 'Muting someone', channel: 'voice' }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Muting someone'));
      expect(sdk.setDynamicIndicator).toHaveBeenLastCalledWith({ text: 'Muting someone', ...INDICATOR_STYLES.thinking });
      await waitFor(() => expect(statusLine()).toHaveTextContent('Muting Ben'));
      expect(statusLine()).not.toHaveTextContent('Muting someone');
      // a public step that is not a fixed sentence is not shown, whatever it says
      await send(serverMessage.thinking(true, undefined, { step: 'Admitting James from the waiting room', publicStep: 'Admitting James', channel: 'voice' }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe(THINKING), { timeout: 3000 });
      await send(serverMessage.thinking(false));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'));
      const texts = sdk.setDynamicIndicator.mock.calls.map((call) => call[0]?.text);
      expect(texts.filter((text) => !INDICATOR_STRINGS.has(text))).toEqual([]);
      expect(JSON.stringify(sdk.setDynamicIndicator.mock.calls)).not.toMatch(/Ben|James/);
    });

    test('a typed request that changes the meeting: its task is on the indicator and nowhere on the panel, and stays long enough to read', async () => {
      const { sdk, container } = await broughtInHere();
      const before = container.textContent;
      await send(serverMessage.indicator(true, 'Sharing the notes with everyone', undefined, { label: 'Asked by Danny Reyes', channel: 'panel' }));
      // the indicator's own, shorter words for that step
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Sharing the notes'));
      expect(sdk.setDynamicIndicator).toHaveBeenLastCalledWith({ text: 'Sharing the notes', ...INDICATOR_STYLES.thinking });
      // the status line and everything else on the panel are as they were
      expect(statusLine()).toHaveTextContent('Arlo is in the meeting');
      expect(screen.getByRole('region', { name: 'Arlo' })).not.toHaveAttribute('data-thinking');
      expect(container.textContent).toBe(before);
      await send(serverMessage.indicator(false));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'), { timeout: 3000 });
      expect(container.textContent).toBe(before);
      expect(JSON.stringify(sdk.setDynamicIndicator.mock.calls)).not.toMatch(/Danny|Asked/);
    });

    test('a task that is not this meeting\'s, not a fixed sentence, or not plainly on: the indicator is left as it is', async () => {
      const { sdk } = await broughtInHere();
      const before = sdk.setDynamicIndicator.mock.calls.length;
      await send(OTHER.indicator(true, 'Muting someone'));
      await send(serverMessage.indicator(true, 'Muting Danny Reyes'));
      await send(serverMessage.indicator(true));
      await send(serverMessage.indicator('true', 'Muting someone'));
      await send(serverMessage.indicator(1, 'Muting someone'));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 400); }); });
      expect(sdk.setDynamicIndicator).toHaveBeenCalledTimes(before);
      expect(lastIndicator(sdk)).toBe('Arlo is transcribing');
    });

    test('a sheet that waits is said at once, over a task', async () => {
      const { sdk } = await broughtInHere();
      await send(serverMessage.indicator(true, 'Muting someone'));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Muting someone'));
      await send(serverMessage.approval(ADMIT));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo needs your OK'));
    });

    test('paused wins over thinking', async () => {
      const { sdk } = await broughtInHere();
      await send(serverMessage.status('rtms_paused'));
      await send(serverMessage.arloState({ ...OWNER, paused: true, myStreamPaused: true }));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is paused'));
      await send(serverMessage.thinking(true));
      await waitFor(() => expect(statusLine()).toHaveTextContent(THINKING));
      expect(lastIndicator(sdk)).toBe('Arlo is paused');
    });

    test('a sheet of Arlo\'s is open: "Arlo needs your OK", in bold; answered: transcribing again', async () => {
      const { sdk } = await broughtInHere();
      await send(serverMessage.approval(ADMIT));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo needs your OK'));
      expect(sdk.setDynamicIndicator).toHaveBeenLastCalledWith({ text: 'Arlo needs your OK', ...INDICATOR_STYLES.waiting });
      // waiting is said before thinking
      await send(serverMessage.thinking(true));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 350); }); });
      expect(lastIndicator(sdk)).toBe('Arlo needs your OK');
      await send(serverMessage.thinking(false));
      await send(serverMessage.approvalClosed(ID1, 'declined'));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'));
    });

    test('a request for the notes is not Arlo waiting', async () => {
      const { sdk } = await broughtInHere();
      await send(serverMessage.approval({ id: ID2, kind: 'share_notes', askedBy: 'Ben' }));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 350); }); });
      expect(lastIndicator(sdk)).toBe('Arlo is transcribing');
    });

    test('an action that ends as done while the panel is open: a fixed sentence without the name, then transcribing again', async () => {
      const { sdk } = await broughtInHere();
      const admitted = arloAction({ id: ID1, at: 1000, label: 'Admitted James from the waiting room', askedBy: 'Ben', tool: 'admit_from_waiting_room' });
      await send(serverMessage.did({ ...admitted, status: 'waiting_approval' }));
      await send(serverMessage.did(admitted));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo let someone in'));
      expect(sdk.setDynamicIndicator).toHaveBeenLastCalledWith({ text: 'Arlo let someone in', ...INDICATOR_STYLES.did });
      // not done: nothing is said
      await send(serverMessage.did(arloAction({ id: ID2, at: 2000, label: 'Asked to mute Danny', tool: 'mute_participant', status: 'failed' })));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'), { timeout: 6000 });
      const texts = sdk.setDynamicIndicator.mock.calls.map((call) => call[0]?.text);
      expect(texts.filter((text) => !INDICATOR_STRINGS.has(text))).toEqual([]);
      expect(JSON.stringify(sdk.setDynamicIndicator.mock.calls)).not.toMatch(/James|Ben|Danny|Admitted|muted a/);
    }, 10000);

    test('what was done before the panel opened is not said again', async () => {
      const before = arloAction({ id: ID1, at: 1000, label: 'Admitted James from the waiting room', askedBy: 'Ben', tool: 'admit_from_waiting_room' });
      mockFetch({ [arloPath('actions')]: () => json({ actions: [before] }) });
      const { sdk } = renderInMeeting();
      await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
      await userEvent.click(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' }));
      await send(serverMessage.status('rtms_started'));
      await send(serverMessage.arloState(OWNER));
      await waitFor(() => expect(lastIndicator(sdk)).toBe('Arlo is transcribing'));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 400); }); });
      expect(sdk.setDynamicIndicator.mock.calls.map((call) => call[0].text)).toEqual(['Arlo is transcribing']);
    });

    test('an owner\'s panel that did not start the stream sets no indicator', async () => {
      const { sdk } = await openAsOwner();
      await send(serverMessage.thinking(true));
      await waitFor(() => expect(statusLine()).toHaveTextContent(THINKING));
      expect(sdk.setDynamicIndicator).not.toHaveBeenCalled();
    });

    test('nor for a task, and its panel shows nothing of it', async () => {
      const { sdk, container } = await openAsOwner({ state: { ...OWNER, myStreamLive: false } });
      const before = container.textContent;
      await send(serverMessage.indicator(true, 'Muting someone'));
      await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 400); }); });
      expect(sdk.setDynamicIndicator).not.toHaveBeenCalled();
      expect(container.textContent).toBe(before);
      expect(statusLine()).toHaveTextContent('Arlo is in the meeting');
    });
  });
});

// The owner's own notes screen does not list what Arlo did (it is in the
// meeting record); shared notes, and the notes after the meeting, do
describe('"Arlo did" at the end of the notes', () => {
  const done = arloAction({ id: ID1, at: 1000, label: 'Admitted James from the waiting room', askedBy: 'Ben', tool: 'admit_from_waiting_room' });
  const own = arloAction({ id: ID2, at: 2000, label: 'Summarized the meeting so far', tool: 'summarize_so_far', channel: 'panel', isPublic: false });

  test('nothing done: no such section', async () => {
    const { fetchMock } = await openAsOwner();
    await waitFor(() => expect(callsTo(fetchMock, 'actions')).not.toHaveLength(0));
    expect(callsTo(fetchMock, 'actions')[0][1]).toEqual({ credentials: 'include' });
    expect(arloDid()).not.toBeInTheDocument();
  });

  test('the owner\'s notes screen is the notes: what Arlo did is in the meeting record, one link away', async () => {
    const { fetchMock } = await openAsOwner({ routes: { [arloPath('actions')]: () => json({ actions: [own, done] }) } });
    await waitFor(() => expect(callsTo(fetchMock, 'actions')).not.toHaveLength(0));
    await send(serverMessage.did(arloAction({ id: '33333333-3333-4333-8333-333333333333', at: 3000, label: 'Posted to the chat' })));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
    const headings = within(screen.getByRole('article', { name: 'Notes' })).getAllByRole('heading').map((node) => node.textContent);
    expect(headings).toEqual(['Summary', 'Decisions', 'Action items']);
    expect(arloDid()).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Meeting record' })).toBeInTheDocument();
  });

  test('after the meeting, what was done when the panel opened is listed oldest first, after the action items', async () => {
    const { sdk, fetchMock } = await openAsOwner({ routes: { [arloPath('actions')]: () => json({ actions: [own, done] }) } });
    await waitFor(() => expect(callsTo(fetchMock, 'actions')).not.toHaveLength(0));
    await leaveMeeting(sdk);
    await screen.findByRole('button', { name: 'Copy notes' });
    await waitFor(() => expect(arloDid()).toBeInTheDocument());
    expect(didLines()).toEqual(['Admitted James from the waiting room · Ben asked', 'Summarized the meeting so far']);
  });

  test('an action that ends while the panel is open is added; the same one again is not added twice', async () => {
    await openAsParticipant({ state: SHARED });
    await send(serverMessage.notes(NOTES));
    await screen.findByText(NOTES.summary);
    await send(serverMessage.did({ ...done, status: 'waiting_approval' }));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
    expect(arloDid()).not.toBeInTheDocument();

    await send(serverMessage.did(done));
    await waitFor(() => expect(arloDid()).toBeInTheDocument());
    await send(serverMessage.did(done));
    // An earlier word that arrives late does not take it back
    await send(serverMessage.did({ ...done, status: 'waiting_approval' }));
    expect(didLines()).toEqual(['Admitted James from the waiting room · Ben asked']);
  });

  test('what was declined, ran out or failed is not in the notes', async () => {
    await openAsOwner();
    await send(serverMessage.did(arloAction({ id: ID1, label: 'Admit James from the waiting room', status: 'declined' })));
    await send(serverMessage.did(arloAction({ id: ID2, label: 'Post to the chat', status: 'failed' })));
    await send(serverMessage.did(arloAction({ id: '33333333-3333-4333-8333-333333333333', label: 'Post again', status: 'expired' })));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
    expect(arloDid()).not.toBeInTheDocument();
  });

  test('another meeting\'s action, and one that is not an action, are not shown; markup is text', async () => {
    await openAsParticipant({ state: SHARED });
    await send(serverMessage.notes(NOTES));
    await screen.findByText(NOTES.summary);
    await send(OTHER.did(done));
    await send(serverMessage.did({ id: ID2, label: 'No status or time' }));
    await send(serverMessage.did(arloAction({ id: ID1, label: '<img src=x> Posted', askedBy: '<b>Ben</b>' })));
    await waitFor(() => expect(arloDid()).toBeInTheDocument());
    expect(didLines()).toEqual(['<img src=x> Posted · <b>Ben</b> asked']);
    expect(arloDid().parentElement.querySelector('img, b')).toBeNull();
  });

  test('someone reading shared notes sees the public ones, and never a private one', async () => {
    await openAsParticipant({ state: SHARED, routes: { [arloPath('actions')]: () => json({ actions: [done] }) } });
    await send(serverMessage.notes(NOTES));
    await screen.findByText(NOTES.summary);
    await waitFor(() => expect(arloDid()).toBeInTheDocument());
    // A private one that reaches this panel anyway is not kept
    await send(serverMessage.did(own));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
    expect(didLines()).toEqual(['Admitted James from the waiting room · Ben asked']);
  });

  test('a guest reading shared notes sees the public ones too', async () => {
    await open({
      guest: true,
      sdk: createZoomSdk({ status: 'authenticated', role: 'attendee', screenName: 'Guest' }),
      state: SHARED,
      routes: { [arloPath('actions')]: () => json({ actions: [done] }) },
    });
    await screen.findByText(NOTES.summary);
    await waitFor(() => expect(arloDid()).toBeInTheDocument());
    expect(didLines()).toEqual(['Admitted James from the waiting room · Ben asked']);
  });

  test('an owner who is no longer one keeps no private action', async () => {
    const { fetchMock } = await openAsOwner({ routes: { [arloPath('actions')]: () => json({ actions: [own, done] }) } });
    await waitFor(() => expect(callsTo(fetchMock, 'actions')).not.toHaveLength(0));
    await send(serverMessage.arloState(SHARED));
    await screen.findByRole('heading', { name: 'Ana is sharing Arlo\'s notes' });
    await waitFor(() => expect(didLines()).toEqual(['Admitted James from the waiting room · Ben asked']));
  });

  test('after the meeting the owner\'s notes keep it; the next meeting shows none of it', async () => {
    const { sdk, fetchMock } = await openAsOwner({
      routes: {
        [arloPath('actions')]: () => json({ actions: [done] }),
        [arloPath('state', MEETING_2)]: () => json({ ...ARLO_ABSENT, ...OWNER }),
        [arloPath('notes', MEETING_2)]: () => json({ notes: { ...NOTES, summary: 'Notes of the second meeting.' } }),
      },
    });
    await waitFor(() => expect(callsTo(fetchMock, 'actions')).not.toHaveLength(0));
    await send(serverMessage.thinking(true));
    await leaveMeeting(sdk);
    await screen.findByRole('button', { name: 'Copy notes' });
    expect(didLines()).toEqual(['Admitted James from the waiting room · Ben asked']);

    await joinMeeting(sdk, MEETING_2);
    expect(await screen.findByText('Notes of the second meeting.')).toBeInTheDocument();
    expect(arloDid()).not.toBeInTheDocument();
    expect(screen.queryByText(THINKING)).not.toBeInTheDocument();
  });

  test('a participant who holds no notes keeps nothing of it once out of the meeting', async () => {
    mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...ANA_BROUGHT_ARLO }) });
    const { sdk } = renderInMeeting({ sdk: attendee(), page: 'record' });
    await screen.findByRole('heading', { name: 'Meeting record' });
    await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
    await send(serverMessage.did(done));
    expect(await screen.findByText(/Admitted James from the waiting room/)).toBeInTheDocument();

    await leaveMeeting(sdk);
    // Nothing is left to show: the record gives way to Home
    await waitFor(() => expect(window.location.hash).toBe('#/home'));
    expect(screen.queryByText(/Admitted James from the waiting room/)).not.toBeInTheDocument();
  });

  test('when the session ends, what Arlo did is gone with the notes', async () => {
    let sessionValid = true;
    const { sdk, fetchMock } = await openAsOwner({
      routes: {
        [arloPath('actions')]: () => json({ actions: [done] }),
        '/api/auth/me': () => (sessionValid
          ? json({ user: { id: 'user-1', displayName: 'Ana' } })
          : json({ error: 'Not authenticated' }, 401)),
        '/api/preferences': () => (sessionValid ? json({}) : json({ error: 'Unauthorized' }, 401)),
      },
    });
    await waitFor(() => expect(callsTo(fetchMock, 'actions')).not.toHaveLength(0));
    await leaveMeeting(sdk);
    await screen.findByRole('button', { name: 'Copy notes' });
    await waitFor(() => expect(arloDid()).toBeInTheDocument());

    sessionValid = false;
    await act(async () => { await fetch('/api/preferences', { credentials: 'include' }); });
    await waitFor(() => expect(screen.queryByText(NOTES.summary)).not.toBeInTheDocument());
    expect(arloDid()).not.toBeInTheDocument();
    expect(screen.queryByText('Admitted James from the waiting room · Ben asked')).not.toBeInTheDocument();
  });
});

describe('asking Arlo to do something', () => {
  const askWith = (answer) => ({ [`POST ${arloPath('ask')}`]: () => answer });
  const type = (text) => userEvent.type(screen.getByRole('textbox', { name: 'Ask Arlo' }), `${text}{Enter}`);

  test('the input says that Arlo can be asked aloud too', async () => {
    await openAsOwner();
    expect(screen.getByRole('textbox', { name: 'Ask Arlo' })).toHaveAttribute('placeholder', PLACEHOLDER);
  });

  test('something done at once: the server\'s sentence, and no waiting', async () => {
    await openAsOwner({
      routes: askWith(json({ answer: 'Done: posted to the chat.', action: { id: ID1, tool: 'post_to_chat', status: 'done', label: 'Posted to the chat' } })),
    });
    await type('post the date to the chat');
    expect(await screen.findByText('Done: posted to the chat.')).toBeInTheDocument();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
  });

  test('something that needs approval: "Waiting for approval…" until that request ends', async () => {
    await openAsParticipant({
      state: { ...ANA_BROUGHT_ARLO, whoCanAsk: 'anyone' },
      routes: askWith(json({
        answer: 'I asked Ana to approve that.',
        action: { id: ID1, tool: 'admit_from_waiting_room', status: 'waiting_approval', label: 'Admit James from the waiting room' },
      })),
    });
    await type('let James in');
    expect(await screen.findByText('I asked Ana to approve that.')).toBeInTheDocument();
    expect(screen.getByText(WAITING)).toHaveAttribute('role', 'status');

    // Someone else's request for the same thing ending says nothing about this one
    await send(serverMessage.did(arloAction({ id: ID2, tool: 'admit_from_waiting_room', label: 'Admitted Noor from the waiting room' })));
    await send(serverMessage.did(arloAction({ id: '33333333-3333-4333-8333-333333333333', tool: 'admit_from_waiting_room', status: 'declined' })));
    // Nor does this one's own word that it is still waiting
    await send(serverMessage.did(arloAction({ id: ID1, tool: 'admit_from_waiting_room', status: 'waiting_approval' })));
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });
    expect(screen.getByText(WAITING)).toBeInTheDocument();

    await send(serverMessage.did(arloAction({ id: ID1, tool: 'admit_from_waiting_room', status: 'declined' })));
    await waitFor(() => expect(screen.queryByText(WAITING)).not.toBeInTheDocument());
    expect(screen.getByText('I asked Ana to approve that.')).toBeInTheDocument();
    expect(screen.queryByText(NO_ANSWER)).not.toBeInTheDocument();
  });

  test('a request that had already ended when the answer arrived does not wait', async () => {
    await openAsOwner({
      routes: askWith(json({ answer: 'I asked for approval.', action: { id: ID1, tool: 'post_to_chat', status: 'waiting_approval', label: 'Post' } })),
    });
    await send(serverMessage.did(arloAction({ id: ID1, tool: 'post_to_chat', status: 'done' })));
    await type('post it');
    expect(await screen.findByText('I asked for approval.')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(WAITING)).not.toBeInTheDocument());
  });

  test('with no word of how it ended, after 70 seconds it says "No answer to that request."', async () => {
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await openAsOwner({
      routes: askWith(json({ answer: 'I asked for approval.', action: { id: ID1, tool: 'post_to_chat', status: 'waiting_approval', label: 'Post to the chat' } })),
    });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await user.type(screen.getByRole('textbox', { name: 'Ask Arlo' }), 'post it{Enter}');
    await screen.findByText(WAITING);
    expect(screen.queryByText(NO_ANSWER)).not.toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(69000); });
    expect(screen.getByText(WAITING)).toBeInTheDocument();
    await act(async () => { vi.advanceTimersByTime(1500); });
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
    expect(screen.getByText(NO_ANSWER)).toHaveAttribute('role', 'status');
    // It stays until the answer is cleared
    await act(async () => { vi.advanceTimersByTime(60000); });
    expect(screen.getByText(NO_ANSWER)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(NO_ANSWER)).not.toBeInTheDocument();
  });

  test('Close takes the waiting line away with the answer', async () => {
    await openAsOwner({
      routes: askWith(json({ answer: 'I asked for approval.', action: { id: ID1, tool: 'post_to_chat', status: 'waiting_approval', label: 'Post' } })),
    });
    await type('post it');
    await screen.findByText(WAITING);
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
  });

  test('an action the panel does not know the shape of is an answer like any other', async () => {
    await openAsOwner({ routes: askWith(json({ answer: 'Ben will confirm.', action: { tool: 7, status: 'waiting_approval' } })) });
    await type('what did Ben say');
    expect(await screen.findByText('Ben will confirm.')).toBeInTheDocument();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
  });

  test('an action without an id cannot be followed: no waiting line', async () => {
    await openAsOwner({ routes: askWith(json({ answer: 'I asked for approval.', action: { tool: 'post_to_chat', status: 'waiting_approval' } })) });
    await type('post it');
    expect(await screen.findByText('I asked for approval.')).toBeInTheDocument();
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument();
  });

  describe('an answer that is not from this meeting', () => {
    const MARKER = 'Not from this meeting. May be wrong.';

    test('says so under the answer, until the answer is cleared', async () => {
      await openAsOwner({ routes: askWith(json({ answer: 'January 1, <b>New Year\'s Day</b>.', general: true })) });
      await type('when is the next holiday');
      const answer = await screen.findByText('January 1, <b>New Year\'s Day</b>.');
      const box = answer.closest('section[aria-label="Arlo\'s answer"]');
      expect(box.querySelector('b, a')).toBeNull();
      expect(within(box).getByText(MARKER)).toBeInTheDocument();
      await userEvent.click(within(box).getByRole('button', { name: 'Close' }));
      expect(screen.queryByText(MARKER)).not.toBeInTheDocument();
    });

    test.each([
      ['an answer from the meeting', { answer: 'Ben will confirm.' }],
      ['"true" as text', { answer: 'Ben will confirm.', general: 'true' }],
      ['false', { answer: 'Ben will confirm.', general: false }],
    ])('%s has no such line', async (_name, answered) => {
      await openAsOwner({ routes: askWith(json(answered)) });
      await type('what did Ben say');
      expect(await screen.findByText('Ben will confirm.')).toBeInTheDocument();
      expect(screen.queryByText(MARKER)).not.toBeInTheDocument();
    });

    describe('written after a web search', () => {
      const WEB = 'From a web search. May be wrong.';

      test('says that instead, and names the sites as text that is not a link', async () => {
        await openAsOwner({ routes: askWith(json({ answer: 'Sunny, 12 degrees.', general: true, searched: true, sources: ['weather.gov', 'en.wikipedia.org'] })) });
        await type('what is the weather in Denver');
        const box = (await screen.findByText('Sunny, 12 degrees.')).closest('section[aria-label="Arlo\'s answer"]');
        expect(within(box).getByText(WEB)).toBeInTheDocument();
        expect(within(box).queryByText(MARKER)).not.toBeInTheDocument();
        expect(within(box).getByText('Sources: weather.gov, en.wikipedia.org')).toBeInTheDocument();
        expect(box.querySelector('a, [href], [role="link"]')).toBeNull();
        await userEvent.click(within(box).getByRole('button', { name: 'Close' }));
        expect(screen.queryByText(WEB)).not.toBeInTheDocument();
        expect(screen.queryByText(/^Sources:/)).not.toBeInTheDocument();
      });

      test('only host names are named: three at most, each once, anything else dropped', async () => {
        const sources = ['Weather.gov', 'https://evil.example/x', 'weather.gov/denver', 'two words.com', `${'a'.repeat(97)}.com`, 7, 'a.com', 'a.com', 'b.org', 'c.net', 'd.io'];
        await openAsOwner({ routes: askWith(json({ answer: 'Sunny.', general: true, searched: true, sources })) });
        await type('what is the weather in Denver');
        const box = (await screen.findByText('Sunny.')).closest('section[aria-label="Arlo\'s answer"]');
        expect(within(box).getByText('Sources: a.com, b.org, c.net')).toBeInTheDocument();
        expect(box.textContent).not.toMatch(/evil|Weather|denver|two words|d\.io/);
        expect(box.querySelector('a')).toBeNull();
      });

      test.each([
        ['no sources', { answer: 'Sunny.', general: true, searched: true }],
        ['sources that are not a list', { answer: 'Sunny.', general: true, searched: true, sources: 'weather.gov' }],
        ['no source that is a host name', { answer: 'Sunny.', general: true, searched: true, sources: ['https://weather.gov/'] }],
      ])('%s: the line about the search alone', async (_name, answered) => {
        await openAsOwner({ routes: askWith(json(answered)) });
        await type('what is the weather in Denver');
        const box = (await screen.findByText('Sunny.')).closest('section[aria-label="Arlo\'s answer"]');
        expect(within(box).getByText(WEB)).toBeInTheDocument();
        expect(within(box).queryByText(/Sources/)).not.toBeInTheDocument();
      });

      test.each([
        ['"true" as text', { answer: 'January 1.', general: true, searched: 'true', sources: ['weather.gov'] }],
        ['1', { answer: 'January 1.', general: true, searched: 1, sources: ['weather.gov'] }],
        ['false', { answer: 'January 1.', general: true, searched: false, sources: ['weather.gov'] }],
      ])('searched as %s is not a search: the answer looks as one from what the model knows, without sources', async (_name, answered) => {
        await openAsOwner({ routes: askWith(json(answered)) });
        await type('when is the next holiday');
        const box = (await screen.findByText('January 1.')).closest('section[aria-label="Arlo\'s answer"]');
        expect(within(box).getByText(MARKER)).toBeInTheDocument();
        expect(within(box).queryByText(WEB)).not.toBeInTheDocument();
        expect(box.textContent).not.toMatch(/Sources|weather\.gov/);
      });

      test('an answer from the meeting is never marked as searched', async () => {
        await openAsOwner({ routes: askWith(json({ answer: 'Ben will confirm.', searched: true, sources: ['weather.gov'] })) });
        await type('what did Ben say');
        const box = (await screen.findByText('Ben will confirm.')).closest('section[aria-label="Arlo\'s answer"]');
        expect(box.textContent).not.toMatch(/web search|Sources|weather\.gov|Not from this meeting/);
      });
    });

    test('the next answer, from the meeting, takes the line with it', async () => {
      const answers = [{ answer: 'January 1.', general: true }, { answer: 'Ben will confirm.' }];
      await openAsOwner({ routes: { [`POST ${arloPath('ask')}`]: () => json(answers.shift()) } });
      await type('when is the next holiday');
      expect(await screen.findByText(MARKER)).toBeInTheDocument();
      await type('what did Ben say');
      expect(await screen.findByText('Ben will confirm.')).toBeInTheDocument();
      expect(screen.queryByText(MARKER)).not.toBeInTheDocument();
    });
  });

  test('429: "Arlo is busy. Try again in a moment."', async () => {
    await openAsOwner({ routes: askWith(json({ error: 'Arlo is busy with other requests.' }, 429)) });
    await type('summarize');
    expect(await screen.findByRole('alert')).toHaveTextContent('Arlo is busy. Try again in a moment.');
  });
});

test('the participant view still says who can ask', async () => {
  await openAsParticipant();
  expect(screen.getByText('Only people using Arlo can ask in this meeting.')).toBeInTheDocument();
});
