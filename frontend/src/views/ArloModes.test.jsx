import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath,
  ARLO_ABSENT, openShare, server, send, OWNER, ANA_BROUGHT_ARLO,
} from '../test/harness';

// Modes: the kind of meeting the person who brings Arlo in chooses (demo mode
// only), and the notes written in that kind's sections. Driven through the
// real app in a fake meeting.

const SALES = {
  summary: 'A call about exports.', decisions: [], actionItems: [], updatedAt: '2026-12-10T12:00:00.000Z', throughSeqNo: 4,
  mode: 'sales', notice: 'A draft and reminders from the conversation. Not a record.',
  sections: [
    { key: 'summary', heading: 'Summary', kind: 'text', text: 'A call about exports.' },
    { key: 'needs', heading: 'What they need', kind: 'list', lines: ['Faster exports'] },
  ],
};

async function open({ sdk, guest = false, state = OWNER, notes = null, routes = {} } = {}) {
  const fetchMock = mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }), ...routes }, { signedIn: !guest });
  const result = renderInMeeting({ sdk, guest });
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  if (state.present) {
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.arloState(state));
  }
  if (notes) await send(serverMessage.notes(notes));
  return { ...result, fetchMock };
}

afterEach(() => {
  resetHarness();
  localStorage.removeItem('arlo-mode');
});

describe('notes written in a mode', () => {
  test('an owner sees the mode\'s sections, with its notice, and no empty section', async () => {
    await open({ notes: { ...SALES, sections: [...SALES.sections, { key: 'buying', heading: 'Budget, authority and timing', kind: 'list', lines: [] }] } });
    const notes = await screen.findByRole('article', { name: 'Notes' });
    expect(within(notes).getAllByRole('heading').map((one) => one.textContent)).toEqual(['Summary', 'What they need']);
    expect(within(notes).getByText('Faster exports')).toBeInTheDocument();
    expect(within(notes).getByText(SALES.notice)).toBeInTheDocument();
  });

  test('general notes after them are shown the old way, without a notice', async () => {
    await open({ notes: SALES });
    await screen.findByText('What they need');
    await send(serverMessage.notes({ summary: 'They ship Friday.', decisions: ['Ship Friday'], actionItems: [], throughSeqNo: 5, notice: SALES.notice }));
    const notes = await screen.findByRole('article', { name: 'Notes' });
    await waitFor(() => expect(within(notes).getAllByRole('heading').map((one) => one.textContent)).toEqual(['Summary', 'Decisions']));
    expect(screen.queryByText(SALES.notice)).not.toBeInTheDocument();
  });

  test('a line a model wrote is shown as text', async () => {
    const line = '<img src=x onerror=alert(1)> [x](http://y)';
    await open({ notes: { ...SALES, sections: [{ key: 'needs', heading: '<b>What</b>', kind: 'list', lines: [line] }] } });
    expect(await screen.findByText(line)).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: '<b>What</b>' })).toBeInTheDocument();
    expect(document.querySelector('.arlo-notes img, .arlo-notes a, .arlo-notes b')).toBeNull();
  });

  test('a guest sees shared notes in the same shape', async () => {
    await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), guest: true, state: { ...ANA_BROUGHT_ARLO, notesShared: true }, notes: SALES });
    const notes = await screen.findByRole('article', { name: 'Notes' });
    expect(within(notes).getAllByRole('heading').map((one) => one.textContent)).toEqual(['Summary', 'What they need']);
    expect(within(notes).getByText(SALES.notice)).toBeInTheDocument();
  });

  test('"Post notes to chat" carries the sections and the notice', async () => {
    const { sdk } = await open({ notes: SALES });
    await screen.findByText('What they need');
    await openShare();
    await userEvent.click(await screen.findByRole('button', { name: 'Post notes to chat' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Post' }));
    await waitFor(() => expect(sdk.sendMessageToChat).toHaveBeenCalledTimes(1));
    expect(sdk.sendMessageToChat.mock.calls[0][0].message).toBe(
      `Notes from Arlo\n\nSummary\nA call about exports.\n\nWhat they need\n- Faster exports\n\n${SALES.notice}`,
    );
  });
});
