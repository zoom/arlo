import { screen, waitFor, within, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath,
  ARLO_ABSENT, openShare, server, send, OWNER, ANA_BROUGHT_ARLO, MEETING,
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

test('in Settings, what matters in a meeting comes first: "This meeting", then "Voice", above everything else', async () => {
  await open({ state: OWNER_WITH_MODES });
  await goToSettings();
  await screen.findByRole('heading', { name: 'Voice' });
  const names = screen.getAllByRole('heading', { level: 2 }).map((one) => one.textContent);
  expect(names.slice(0, 2)).toEqual(['This meeting', 'Voice']);
  expect(names).toEqual(expect.arrayContaining(['Starting Arlo', 'AI Configuration', 'Chat Notifications']));
  expect(new Set(names).size).toBe(names.length);
});

test('chat notifications are off until the person turns them on: opening Settings does not start them', async () => {
  localStorage.removeItem('arlo-chat-notices');
  try {
    await open({ state: OWNER_WITH_MODES });
    await goToSettings();
    expect(screen.getByRole('checkbox', { name: 'Enable Chat Notifications' })).not.toBeChecked();
    expect(screen.queryByText('Notify when transcription:')).toBeNull();
    expect(JSON.parse(localStorage.getItem('arlo-chat-notices')).enabled).toBe(false);
  } finally {
    localStorage.removeItem('arlo-chat-notices');
  }
});

describe('choosing the kind of meeting', () => {
  test('on a deployment without modes there is no picker anywhere', async () => {
    await open({ state: ARLO_ABSENT });
    await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });
    expect(picker()).not.toBeInTheDocument();
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.arloState(OWNER));
    await screen.findByText('Arlo is in the meeting');
    await goToSettings();
    expect(picker()).not.toBeInTheDocument();
  });

  test('"Bring Arlo in" has no picker; the experience chosen on this device is saved once they are the owner', async () => {
    localStorage.setItem('arlo-mode', 'sales');
    const { fetchMock } = await open({
      state: HOST_BEFORE,
      routes: { [`PUT ${arloPath('settings')}`]: ({ body }) => json({ ...ARLO_ABSENT, ...OWNER_WITH_MODES, ...body }) },
    });
    await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });
    expect(picker()).not.toBeInTheDocument();
    expect(screen.queryByText('Sales call')).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: 'Bring Arlo into this meeting' }));
    expect(settingsBodies(fetchMock)).toEqual([]); // nobody but an owner may set it
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.arloState(OWNER_WITH_MODES));
    await waitFor(() => expect(settingsBodies(fetchMock)).toEqual([{ mode: 'sales' }]));
    await send(serverMessage.arloState({ ...OWNER_WITH_MODES, mode: 'sales' }));
    expect(settingsBodies(fetchMock)).toEqual([{ mode: 'sales' }]);
  });

  test('a general meeting sends nothing, and neither does a stored choice the deployment does not offer', async () => {
    for (const stored of [null, 'general', 'nonsense', '<b>', 'recruiting']) {
      if (stored === null) localStorage.removeItem('arlo-mode');
      else localStorage.setItem('arlo-mode', stored);
      const one = await open({ state: HOST_BEFORE });
      await userEvent.click(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' }));
      await send(serverMessage.status('rtms_started'));
      await send(serverMessage.arloState(OWNER_WITH_MODES));
      await screen.findByText('Arlo is in the meeting');
      expect(settingsBodies(one.fetchMock)).toEqual([]);
      one.unmount();
      resetHarness();
    }
  });

  test('a choice that could not be saved is said', async () => {
    localStorage.setItem('arlo-mode', 'interviewing');
    await open({ state: HOST_BEFORE, routes: { [`PUT ${arloPath('settings')}`]: () => json({ error: 'x' }, 500) } });
    await userEvent.click(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' }));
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

  test('the notes screen has no picker: the kind is changed at home or in Settings', async () => {
    await open({ state: { ...OWNER_WITH_MODES, mode: 'interviewing' } });
    await screen.findByText('Arlo is in the meeting');
    expect(picker()).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Change/ })).not.toBeInTheDocument();
    expect(screen.queryByText('Interview')).not.toBeInTheDocument();
  });
});

describe('the example record of a kind of meeting', () => {
  const IN = (mode) => ({ ...OWNER_WITH_MODES, mode });

  test('an owner in a clinical visit has two tabs: the notes first, and the example patient', async () => {
    const { fetchMock } = await open({ state: IN('healthcare'), notes: SALES });
    expect((await screen.findAllByRole('tab')).map((one) => one.textContent)).toEqual(['Notes', 'Patient']);
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('article', { name: 'Notes' })).toBeInTheDocument();
    const requests = fetchMock.mock.calls.length;
    await userEvent.click(screen.getByRole('tab', { name: 'Patient' }));
    const record = await screen.findByRole('article', { name: 'Patient' });
    expect(within(record).getByRole('heading', { level: 2 })).toHaveTextContent('Robert Martinez');
    expect(within(record).getByText('Example record. Nothing here is real.')).toBeInTheDocument();
    expect(within(record).getAllByRole('heading', { level: 3 }).map((one) => one.textContent)).toEqual(['Alerts', 'Medications', 'Past visits', 'Recent labs']);
    expect(record.querySelector('a, button, input')).toBeNull();
    expect(fetchMock.mock.calls.length).toBe(requests);
    // The input and the record link stay under either tab
    expect(screen.getByRole('link', { name: 'Meeting record' })).toBeInTheDocument();
    await userEvent.click(screen.getByRole('tab', { name: 'Notes' }));
    expect(await screen.findByRole('article', { name: 'Notes' })).toBeInTheDocument();
  });

  test.each([
    ['sales', 'Account', 'Acme Corporation'],
    ['legal', 'Matter', 'Thompson v. Nexus Technologies'],
    ['interviewing', 'Candidate', 'Maya Okafor'],
    ['support', 'Customer', 'DataFlow Inc'],
  ])('%s has its own record', async (mode, tab, title) => {
    await open({ state: IN(mode) });
    await userEvent.click(await screen.findByRole('tab', { name: tab }));
    const record = await screen.findByRole('article', { name: tab });
    expect(within(record).getByRole('heading', { level: 2 })).toHaveTextContent(title);
    expect(within(record).getByText('Example record. Nothing here is real.')).toBeInTheDocument();
  });

  test('a change of kind brings another record and returns to the notes; general has no tabs', async () => {
    await open({ state: IN('sales'), notes: SALES });
    await userEvent.click(await screen.findByRole('tab', { name: 'Account' }));
    await screen.findByRole('article', { name: 'Account' });
    await send(serverMessage.arloState(IN('legal')));
    await waitFor(() => expect(screen.getAllByRole('tab').map((one) => one.textContent)).toEqual(['Notes', 'Matter']));
    expect(screen.getByRole('tab', { name: 'Notes' })).toHaveAttribute('aria-selected', 'true');
    await send(serverMessage.arloState(IN('general')));
    await waitFor(() => expect(screen.queryByRole('tab')).not.toBeInTheDocument());
    expect(screen.getByRole('article', { name: 'Notes' })).toBeInTheDocument();
  });

  test('without modes, or for someone reading shared notes, there is no record', async () => {
    const plain = await open({ state: OWNER });
    await screen.findByText('Arlo is in the meeting');
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    plain.unmount();
    resetHarness();
    await open({
      sdk: createZoomSdk({ role: 'attendee', screenName: 'Ben' }), guest: true,
      state: { ...ANA_BROUGHT_ARLO, notesShared: true, mode: 'healthcare', modes: MODES }, notes: SALES,
    });
    await screen.findByRole('article', { name: 'Notes' });
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(screen.queryByText('Robert Martinez')).not.toBeInTheDocument();
  });
});

describe('the experience switcher behind the logo, in demo mode', () => {
  const withModes = { '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true, modes: MODES } }) };
  const MEETING_HASH = `#/meeting/${encodeURIComponent(MEETING)}`;
  /** The home page, where it is a page: the app open outside a meeting. */
  const openHomeOutsideMeeting = async (routes = withModes) => {
    const fetchMock = mockFetch(routes);
    const result = renderInMeeting({ sdk: createZoomSdk({ runningContext: 'inMainClient' }) });
    await screen.findByRole('heading', { name: 'Arlo' });
    expect(window.location.hash).toBe('#/home');
    return { ...result, fetchMock };
  };
  const logo = () => screen.getByTitle('Switch experience');
  const switcher = () => screen.queryByRole('radiogroup', { name: 'Experience' });
  const chosen = () => within(switcher()).getAllByRole('radio').filter((one) => one.checked).map((one) => one.closest('label').textContent);

  test('on the home page the logo opens the six experiences; a choice is remembered, named on the page and closes the list', async () => {
    const { fetchMock } = await openHomeOutsideMeeting();
    expect(await screen.findByText('Experience: General meeting. Click the Arlo icon to switch.')).toBeInTheDocument();
    expect(switcher()).not.toBeInTheDocument();
    expect(logo()).toHaveAttribute('aria-expanded', 'false');

    await userEvent.click(logo());
    expect(logo()).toHaveAttribute('aria-expanded', 'true');
    expect(within(switcher()).getAllByRole('radio').map((one) => one.closest('label').textContent)).toEqual(MODES.map((one) => one.label));
    expect(chosen()).toEqual(['General meeting']);

    await userEvent.click(within(switcher()).getByRole('radio', { name: 'Sales call' }));
    await waitFor(() => expect(switcher()).not.toBeInTheDocument());
    expect(screen.getByText('Experience: Sales call. Click the Arlo icon to switch.')).toBeInTheDocument();
    expect(localStorage.getItem('arlo-mode')).toBe('sales');
    // Not an owner of anything: nothing is sent to the server
    expect(settingsBodies(fetchMock)).toEqual([]);
  });

  test('on the meeting\'s screen, before Arlo is brought in, the logo opens the same list; a choice is remembered and closes it', async () => {
    const { fetchMock } = await open({ state: ARLO_ABSENT, routes: withModes });
    await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' });
    await waitFor(() => expect(logo()).toHaveAttribute('aria-expanded', 'false'));
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();

    await userEvent.click(logo());
    expect(within(switcher()).getAllByRole('radio').map((one) => one.closest('label').textContent)).toEqual(MODES.map((one) => one.label));
    await userEvent.click(within(switcher()).getByRole('radio', { name: 'Sales call' }));
    await waitFor(() => expect(switcher()).not.toBeInTheDocument());
    expect(localStorage.getItem('arlo-mode')).toBe('sales');
    // Still on the meeting's screen, and nothing was sent: this person owns nothing yet
    expect(window.location.hash).toBe(MEETING_HASH);
    expect(screen.getByRole('heading', { name: 'Bring Arlo into this meeting' })).toBeInTheDocument();
    expect(settingsBodies(fetchMock)).toEqual([]);
  });

  test('Arlo brought in without the first screen takes the experience chosen on this device, once', async () => {
    localStorage.setItem('arlo-mode', 'support');
    let current = { ...ARLO_ABSENT, ...OWNER_WITH_MODES };
    const { fetchMock } = await open({
      state: OWNER_WITH_MODES,
      routes: { ...withModes, [`PUT ${arloPath('settings')}`]: ({ body }) => { current = { ...current, ...body }; return json(current); } },
    });
    await screen.findByText('Arlo is in the meeting');
    await waitFor(() => expect(settingsBodies(fetchMock)).toEqual([{ mode: 'support' }]));
    await send(serverMessage.arloState({ ...OWNER_WITH_MODES, mode: 'support' })); // the server tells every panel
    expect(await screen.findByRole('tab', { name: 'Customer' })).toBeInTheDocument();
    // The meeting goes back to general (in Settings): the device's choice is not applied a second time
    await send(serverMessage.arloState({ ...OWNER_WITH_MODES, mode: 'general' }));
    await waitFor(() => expect(screen.queryByRole('tab')).not.toBeInTheDocument());
    expect(settingsBodies(fetchMock)).toEqual([{ mode: 'support' }]);
  });

  test('a meeting that already has another kind is left as it is', async () => {
    localStorage.setItem('arlo-mode', 'support');
    const { fetchMock } = await open({ state: { ...OWNER_WITH_MODES, mode: 'legal' }, routes: withModes });
    await screen.findByText('Arlo is in the meeting');
    expect(await screen.findByRole('tab', { name: 'Matter' })).toBeInTheDocument();
    expect(settingsBodies(fetchMock)).toEqual([]);
  });

  test('an owner in a meeting switches the meeting too; a refusal says so and changes nothing', async () => {
    let fail = false;
    let current = { ...ARLO_ABSENT, ...OWNER_WITH_MODES };
    const { fetchMock } = await open({
      state: OWNER_WITH_MODES,
      routes: {
        ...withModes,
        [`PUT ${arloPath('settings')}`]: ({ body }) => {
          if (fail) return json({ error: 'x' }, 500);
          current = { ...current, ...body };
          return json(current);
        },
      },
    });
    await screen.findByText('Arlo is in the meeting');
    // On the meeting's own screen: there is no Home to go to inside a meeting
    await userEvent.click(logo());
    await userEvent.click(within(switcher()).getByRole('radio', { name: 'Clinical visit' }));
    await waitFor(() => expect(settingsBodies(fetchMock)).toEqual([{ mode: 'healthcare' }]));
    await waitFor(() => expect(switcher()).not.toBeInTheDocument());
    expect(window.location.hash).toBe(MEETING_HASH);
    await userEvent.click(logo());
    expect(chosen()).toEqual(['Clinical visit']);
    await userEvent.click(logo());

    fail = true;
    await userEvent.click(logo());
    await userEvent.click(within(switcher()).getByRole('radio', { name: 'Legal meeting' }));
    expect(await screen.findByText('Couldn\'t switch the experience. Try again.')).toBeInTheDocument();
    expect(chosen()).toEqual(['Clinical visit']);
    expect(localStorage.getItem('arlo-mode')).toBe('healthcare');
  });

  test('on the notes held after the meeting a choice is kept on the device only: nothing is asked of the server', async () => {
    const { sdk, fetchMock } = await open({
      state: OWNER_WITH_MODES,
      notes: { summary: 'They ship Friday.', decisions: [], actionItems: [], throughSeqNo: 1 },
      routes: { ...withModes, [`PUT ${arloPath('settings')}`]: () => json({ error: 'x' }, 500) },
    });
    await screen.findByText('They ship Friday.');
    // This person leaves the meeting: the notes stay on the meeting's screen
    await act(async () => { sdk.emit('onRunningContextChange', { runningContext: 'inMainClient' }); });
    await screen.findByRole('button', { name: 'Copy notes' });
    expect(window.location.hash).toBe(MEETING_HASH);

    await userEvent.click(logo());
    expect(chosen()).toEqual(['General meeting']);
    await userEvent.click(within(switcher()).getByRole('radio', { name: 'Clinical visit' }));
    await waitFor(() => expect(switcher()).not.toBeInTheDocument());
    expect(localStorage.getItem('arlo-mode')).toBe('healthcare');
    expect(settingsBodies(fetchMock)).toEqual([]);
    expect(screen.queryByText('Couldn\'t switch the experience. Try again.')).not.toBeInTheDocument();
    // What the switcher shows is the choice that was kept
    await userEvent.click(logo());
    expect(chosen()).toEqual(['Clinical visit']);
    expect(screen.getByText('They ship Friday.')).toBeInTheDocument();
  });

  test('the switcher is closed when the notes are opened for everyone, and is still closed afterwards', async () => {
    const { sdk } = await open({ state: { ...OWNER_WITH_MODES, notesShared: true }, routes: withModes });
    await screen.findByText('Arlo is in the meeting');
    await userEvent.click(logo());
    expect(switcher()).toBeInTheDocument();

    await act(async () => {
      sdk.runningContext = 'inCollaborate';
      sdk.emit('onCollaborateChange', { action: 'start', timestamp: 1 });
    });
    await waitFor(() => expect(screen.queryByRole('banner')).not.toBeInTheDocument());
    expect(switcher()).not.toBeInTheDocument();

    await act(async () => {
      sdk.runningContext = 'inMeeting';
      sdk.emit('onCollaborateChange', { action: 'end', timestamp: 2 });
    });
    await waitFor(() => expect(logo()).toHaveAttribute('aria-expanded', 'false'));
    expect(switcher()).not.toBeInTheDocument();
  });

  test('without modes from the server the logo is no switch, and the home page names no experience', async () => {
    for (const settings of [
      { demoMode: true, features: { autoStart: true, ownStream: true } },
      { demoMode: false, features: { modes: MODES } },
      { demoMode: true, features: { modes: [{ id: '<b>', label: 'x' }] } },
    ]) {
      const routes = { '/api/auth/settings': () => json(settings) };
      // On the meeting's screen
      const one = await open({ state: ARLO_ABSENT, routes });
      await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' });
      // In demo mode pressing the logo there would do nothing: it is a picture, not a button
      const plain = settings.demoMode
        ? within(screen.getByRole('banner')).getByText('Arlo')
        : screen.getByRole('button', { name: 'Arlo' });
      if (settings.demoMode) {
        expect(screen.queryByRole('button', { name: 'Arlo' })).not.toBeInTheDocument();
        expect(plain.closest('button, a, [role], [tabindex]')).toBeNull();
      }
      expect(screen.queryByTitle('Switch experience')).not.toBeInTheDocument();
      expect(plain.closest('[aria-expanded]')).toBeNull();
      await userEvent.click(plain);
      expect(switcher()).not.toBeInTheDocument();
      if (settings.demoMode) {
        // Home has nothing inside a meeting: the logo stays on the meeting's screen
        expect(window.location.hash).toBe(MEETING_HASH);
      } else {
        // The logo goes home as before, to the dashboard
        await waitFor(() => expect(window.location.hash).toBe('#/home'));
        expect(await screen.findByRole('heading', { name: 'Hi, Ana' })).toBeInTheDocument();
        expect(screen.queryByText(/Click the Arlo icon to switch/)).not.toBeInTheDocument();
      }
      one.unmount();
      resetHarness();

      // On the home page, outside a meeting (in demo mode: with demo mode off it is the dashboard above)
      if (settings.demoMode) {
        const home = await openHomeOutsideMeeting(routes);
        expect(screen.queryByTitle('Switch experience')).not.toBeInTheDocument();
        await userEvent.click(screen.getByRole('button', { name: 'Arlo' }));
        expect(switcher()).not.toBeInTheDocument();
        expect(window.location.hash).toBe('#/home');
        expect(screen.queryByText(/Click the Arlo icon to switch/)).not.toBeInTheDocument();
        home.unmount();
        resetHarness();
      }
    }
  });
});
