import { screen, waitFor, within, act } from '@testing-library/react';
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

const MODES = [
  { id: 'general', label: 'General meeting' },
  { id: 'sales', label: 'Sales call' },
  { id: 'healthcare', label: 'Clinical visit' },
  { id: 'interviewing', label: 'Interview' },
  { id: 'support', label: 'Support call' },
  { id: 'legal', label: 'Legal meeting' },
];
const HOST_BEFORE = { ...ARLO_ABSENT, modes: MODES }; // the host, before Arlo is in: a participant to the server
const OWNER_WITH_MODES = { ...OWNER, mode: 'general', modes: MODES };
const ZOOM_HINT = /Zoom AI Services write this meeting's notes, in their usual shape/;
const picker = () => screen.queryByRole('radiogroup', { name: 'Kind of meeting' });
const checked = () => within(picker()).getAllByRole('radio').filter((one) => one.checked).map((one) => one.closest('label').textContent);
const settingsBodies = (fetchMock) => fetchMock.mock.calls
  .filter(([url, init]) => String(url) === arloPath('settings') && init?.method === 'PUT')
  .map(([, init]) => JSON.parse(init.body));
const goToSettings = async () => {
  await act(async () => { window.location.hash = '#/settings'; });
  await screen.findByRole('heading', { name: 'This meeting' });
};
const zoomDeployment = { '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true, ai: { provider: 'zoom' } } }) };

describe('choosing the kind of meeting', () => {
  test('on a deployment without modes there is no picker, before or after Arlo is brought in', async () => {
    await open({ state: ARLO_ABSENT });
    await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });
    expect(picker()).not.toBeInTheDocument();
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.arloState(OWNER));
    await screen.findByText('Arlo is in the meeting');
    await goToSettings();
    expect(picker()).not.toBeInTheDocument();
  });

  test('the host picks a kind before bringing Arlo in, and it is saved once they are the owner', async () => {
    const { fetchMock } = await open({
      state: HOST_BEFORE,
      routes: { [`PUT ${arloPath('settings')}`]: ({ body }) => json({ ...ARLO_ABSENT, ...OWNER_WITH_MODES, ...body }) },
    });
    await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });
    expect(within(picker()).getAllByRole('radio').map((one) => one.closest('label').textContent)).toEqual(MODES.map((one) => one.label));
    expect(checked()).toEqual(['General meeting']);

    await userEvent.click(within(picker()).getByRole('radio', { name: 'Sales call' }));
    expect(checked()).toEqual(['Sales call']);
    expect(localStorage.getItem('arlo-mode')).toBe('sales');
    expect(settingsBodies(fetchMock)).toEqual([]); // nothing is sent before the click, and nobody but an owner may set it

    await userEvent.click(screen.getByRole('button', { name: 'Bring Arlo into this meeting' }));
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.arloState(OWNER_WITH_MODES));
    await waitFor(() => expect(settingsBodies(fetchMock)).toEqual([{ mode: 'sales' }]));
    await send(serverMessage.arloState({ ...OWNER_WITH_MODES, mode: 'sales' }));
    expect(settingsBodies(fetchMock)).toEqual([{ mode: 'sales' }]);
  });

  test('a general meeting sends nothing', async () => {
    const { fetchMock } = await open({ state: HOST_BEFORE });
    await userEvent.click(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' }));
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.arloState(OWNER_WITH_MODES));
    await screen.findByText('Arlo is in the meeting');
    expect(settingsBodies(fetchMock)).toEqual([]);
  });

  test('the last choice on this device is preselected, when the deployment still offers it', async () => {
    localStorage.setItem('arlo-mode', 'legal');
    const first = await open({ state: HOST_BEFORE });
    await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });
    expect(checked()).toEqual(['Legal meeting']);
    first.unmount();
    resetHarness();

    for (const stored of ['nonsense', '<b>', 'recruiting']) {
      localStorage.setItem('arlo-mode', stored);
      const again = await open({ state: HOST_BEFORE });
      await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });
      expect(checked()).toEqual(['General meeting']);
      again.unmount();
      resetHarness();
    }
  });

  test('a choice that could not be saved is said', async () => {
    await open({ state: HOST_BEFORE, routes: { [`PUT ${arloPath('settings')}`]: () => json({ error: 'x' }, 500) } });
    await userEvent.click(within(await screen.findByRole('radiogroup', { name: 'Kind of meeting' })).getByRole('radio', { name: 'Interview' }));
    await userEvent.click(screen.getByRole('button', { name: 'Bring Arlo into this meeting' }));
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.arloState(OWNER_WITH_MODES));
    expect(await screen.findByText('Couldn\'t set the kind of meeting. Try again in Settings.')).toBeInTheDocument();
  });

  test('an owner changes the kind in Settings, and it is remembered on this device', async () => {
    const { fetchMock } = await open({
      state: OWNER_WITH_MODES,
      routes: { [`PUT ${arloPath('settings')}`]: ({ body }) => json({ ...ARLO_ABSENT, ...OWNER_WITH_MODES, ...body }) },
    });
    await screen.findByText('Arlo is in the meeting');
    await goToSettings();
    expect(checked()).toEqual(['General meeting']);
    await userEvent.click(within(picker()).getByRole('radio', { name: 'Clinical visit' }));
    await waitFor(() => expect(checked()).toEqual(['Clinical visit']));
    expect(settingsBodies(fetchMock)).toEqual([{ mode: 'healthcare' }]);
    expect(localStorage.getItem('arlo-mode')).toBe('healthcare');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test('a change in Settings that fails says so and shows what is in force', async () => {
    await open({ state: { ...OWNER_WITH_MODES, mode: 'support' }, routes: { [`PUT ${arloPath('settings')}`]: () => json({ error: 'x' }, 500) } });
    await screen.findByText('Arlo is in the meeting');
    await goToSettings();
    await userEvent.click(within(picker()).getByRole('radio', { name: 'Legal meeting' }));
    expect(await screen.findByText('Could not change the kind of meeting. Try again.')).toHaveAttribute('role', 'alert');
    expect(checked()).toEqual(['Support call']);
    expect(localStorage.getItem('arlo-mode')).toBeNull();
  });

  test('a participant and a guest never see the picker, whatever their panel is told', async () => {
    const told = { ...ANA_BROUGHT_ARLO, mode: 'sales', modes: MODES };
    const participant = await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), state: told });
    await screen.findAllByText(/Ana/);
    expect(picker()).not.toBeInTheDocument();
    await act(async () => { window.location.hash = '#/settings'; });
    await screen.findByRole('heading', { name: 'Settings' });
    expect(picker()).not.toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'This meeting' })).not.toBeInTheDocument();
    participant.unmount();
    resetHarness();

    await open({ sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), guest: true, state: told });
    await screen.findAllByText(/Ana/);
    expect(picker()).not.toBeInTheDocument();
  });

  test('while Zoom AI Services write the notes, another kind than general says that the notes keep their usual shape', async () => {
    const zoom = await open({ state: { ...OWNER_WITH_MODES, mode: 'sales' }, routes: zoomDeployment });
    await screen.findByText('Arlo is in the meeting');
    await goToSettings();
    expect(screen.getByText(ZOOM_HINT)).toBeInTheDocument();
    await send(serverMessage.arloState({ ...OWNER_WITH_MODES, mode: 'sales', notesBy: 'openrouter' }));
    await waitFor(() => expect(screen.queryByText(ZOOM_HINT)).not.toBeInTheDocument());
    await send(serverMessage.arloState({ ...OWNER_WITH_MODES, mode: 'general' }));
    await waitFor(() => expect(checked()).toEqual(['General meeting']));
    expect(screen.queryByText(ZOOM_HINT)).not.toBeInTheDocument();
    zoom.unmount();
    resetHarness();

    await open({ state: { ...OWNER_WITH_MODES, mode: 'sales' } });
    await screen.findByText('Arlo is in the meeting');
    await goToSettings();
    expect(checked()).toEqual(['Sales call']);
    expect(screen.queryByText(ZOOM_HINT)).not.toBeInTheDocument();
  });

  test('a list of modes that is not one is ignored', async () => {
    for (const modes of [
      [{ id: '<b>', label: 'x' }, { id: 'sales', label: 'Sales call' }],
      [{ id: 'general', label: 'General meeting' }, 7],
      [{ id: 'sales' }],
      [{ id: 'sales', label: 'x'.repeat(41) }],
      [{ id: 'sales', label: 'A' }, { id: 'sales', label: 'B' }],
      'sales', {}, [...Array(13)].map((_, i) => ({ id: `m${'a'.repeat(i)}`, label: 'M' })),
    ]) {
      const one = await open({ state: { ...ARLO_ABSENT, modes } });
      await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });
      expect(picker()).not.toBeInTheDocument();
      one.unmount();
      resetHarness();
    }
    // A mode that is not in the list is no mode: Settings shows no picker for it
    await open({ state: { ...OWNER_WITH_MODES, mode: 'evil' } });
    await screen.findByText('Arlo is in the meeting');
    await goToSettings();
    expect(picker()).not.toBeInTheDocument();
  });
});
