import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import App from '../App';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath,
  ARLO_ABSENT, MEETING, server, send,
} from '../test/harness';

// Where the app lands: the single-action Arlo screens are the in-meeting view,
// the meeting record sits next to them, and the earlier dashboard is reached
// from Settings only.

const ID = encodeURIComponent(MEETING);
const socketOpen = () => waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
const startCalls = (sdk) => sdk.callZoomApi.mock.calls.filter(([name]) => name === 'startRTMS');
const ANA_BROUGHT_ARLO = { ...ARLO_ABSENT, present: true, role: 'participant', ownerName: 'Ana' };

/** Open the app the way Zoom does: at the root, which decides where to go. */
function openApp({ sdk = createZoomSdk(), hash = '#/' } = {}) {
  window.zoomSdk = sdk;
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  localStorage.setItem('arlo-vertical', 'notes');
  localStorage.setItem('arlo-auto-start', 'false');
  window.location.hash = hash;
  return { sdk, ...render(<App />) };
}

afterEach(() => { resetHarness(); localStorage.clear(); });

describe('opening Arlo in a meeting', () => {
  test('a signed-in host lands on "Bring Arlo into this meeting", and nothing is requested', async () => {
    mockFetch();
    const { sdk } = openApp();
    expect(await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' })).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/meeting/${ID}`);
    expect(screen.queryByText('Transcription not started')).not.toBeInTheDocument();
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
    expect(startCalls(sdk)).toHaveLength(0);
  });

  test('a guest lands on the participant screen, not the dashboard', async () => {
    mockFetch({ [arloPath('state')]: () => json(ANA_BROUGHT_ARLO) }, { signedIn: false });
    openApp({ sdk: createZoomSdk({ status: 'authenticated', role: 'attendee', screenName: 'Guest' }) });
    expect(await screen.findByRole('heading', { name: 'Ana brought Arlo into this meeting' })).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/guest-meeting/${ID}`);
    expect(screen.queryByRole('tab')).not.toBeInTheDocument();
  });

  test('a guest who opens a signed-in page in a meeting is sent to the Arlo screens, not the old transcript view', async () => {
    mockFetch({ [arloPath('state')]: () => json(ANA_BROUGHT_ARLO) }, { signedIn: false });
    openApp({
      sdk: createZoomSdk({ status: 'authenticated', role: 'attendee', screenName: 'Guest' }),
      hash: '#/settings',
    });
    expect(await screen.findByRole('heading', { name: 'Ana brought Arlo into this meeting' })).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/guest-meeting/${ID}`);
  });

  test('the meeting screen has no Back: it is where the app starts in a meeting', async () => {
    mockFetch();
    openApp();
    await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' });
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Settings' })).toBeInTheDocument();
  });

  test('inside a meeting, Home leads straight back to the meeting', async () => {
    mockFetch();
    openApp();
    await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' });
    const address = window.location.hash;
    act(() => { window.location.hash = '#/home'; });
    await waitFor(() => expect(window.location.hash).toBe(address));
    expect(await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Arlo' })).not.toBeInTheDocument();
  });

  test('the temporary routes are gone', async () => {
    mockFetch();
    openApp({ hash: `#/arlo/${ID}` });
    expect(await screen.findByText(/not found/i)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Bring Arlo into this meeting' })).not.toBeInTheDocument();
  });
});

describe('the meeting record link', () => {
  test('signed in: the link opens the record and Back returns to the Arlo screen', async () => {
    mockFetch({ [arloPath('state')]: () => json({ ...ANA_BROUGHT_ARLO, role: 'owner' }) });
    renderInMeeting();
    await socketOpen();
    await send(serverMessage.status('rtms_started'));
    await send(serverMessage.segment(1, 'Said in the meeting.'));
    await screen.findByText('Arlo is in the meeting');

    await userEvent.click(screen.getByRole('link', { name: 'Meeting record' }));
    expect(await screen.findByRole('heading', { name: 'Meeting record' })).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/meeting/${ID}/record`);
    expect(screen.getByText('Said in the meeting.')).toBeInTheDocument();

    // One way back for a signed-in person: the header's
    expect(screen.queryByRole('link', { name: 'Back' })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByText('Arlo is in the meeting')).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/meeting/${ID}`);
    expect(screen.queryByText('Said in the meeting.')).not.toBeInTheDocument();
  });

  test('the header back arrow on the record returns to the Arlo screen, not home', async () => {
    mockFetch();
    renderInMeeting({ page: 'record' });
    await screen.findByRole('heading', { name: 'Meeting record' });
    await userEvent.click(screen.getByRole('button', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' })).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/meeting/${ID}`);
  });

  test('guest: the link opens the record and Back returns to the guest screen', async () => {
    mockFetch({ [arloPath('state')]: () => json(ANA_BROUGHT_ARLO) }, { signedIn: false });
    renderInMeeting({ guest: true, sdk: createZoomSdk({ status: 'authenticated', role: 'attendee', screenName: 'Guest' }) });
    await socketOpen();
    await send(serverMessage.segment(1, 'Said in the meeting.'));

    await userEvent.click(await screen.findByRole('link', { name: 'Meeting record' }));
    expect(await screen.findByRole('heading', { name: 'Meeting record' })).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/guest-meeting/${ID}/record`);
    expect(screen.getByText('Said in the meeting.')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    expect(await screen.findByRole('heading', { name: 'Ana brought Arlo into this meeting' })).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/guest-meeting/${ID}`);
  });
});

describe('home', () => {
  const openHome = (routes, sdkOptions) => {
    const fetchMock = mockFetch(routes);
    const result = openApp({ sdk: createZoomSdk(sdkOptions), hash: '#/home' });
    return { ...result, fetchMock };
  };

  test('in demo mode: the name, the demo line and how to bring Arlo in; no list, search or ask input', async () => {
    const { fetchMock } = openHome({}, { runningContext: 'inMainClient' });
    expect(await screen.findByRole('heading', { name: 'Arlo' })).toBeInTheDocument();
    expect(screen.getByText('Demo mode: meetings and notes are not stored.')).toBeInTheDocument();
    expect(screen.getByText('Open Arlo from a Zoom meeting to bring it in.')).toBeInTheDocument();
    expect(screen.getByText(/^An agent you bring into a Zoom meeting\./)).toBeInTheDocument();
    // No experiences are offered: none is named, and the logo is not a switch
    expect(screen.queryByText(/Click the Arlo icon to switch/)).not.toBeInTheDocument();
    expect(screen.queryByTitle('Switch experience')).not.toBeInTheDocument();

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('list')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'View all meetings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Search' })).not.toBeInTheDocument();
    expect(screen.queryByText(/^Hi, /)).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to the meeting' })).not.toBeInTheDocument();
    // Nothing is asked of the routes that are stubs in demo mode
    const asked = fetchMock.mock.calls.map(([url]) => String(url));
    expect(asked.filter((url) => url.startsWith('/api/home') || url.startsWith('/api/zoom-meetings'))).toEqual([]);
  });

  test('in demo mode inside a meeting, the app opened at Home is on the Arlo screen at once: no Home page, no link to press', async () => {
    openHome();
    expect(await screen.findByRole('heading', { name: 'Bring Arlo into this meeting' })).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/meeting/${ID}`);
    expect(screen.queryByRole('heading', { name: 'Arlo' })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Back to the meeting' })).not.toBeInTheDocument();
    expect(screen.queryByText('Demo mode: meetings and notes are not stored.')).not.toBeInTheDocument();
  });

  test('with demo mode off, Home inside a meeting stays Home', async () => {
    openHome({ '/api/auth/settings': () => json({ demoMode: false }) });
    expect(await screen.findByRole('heading', { name: 'Hi, Ana' })).toBeInTheDocument();
    expect(window.location.hash).toBe('#/home');
  });

  test('with demo mode off the dashboard is shown with its example data, and nothing is fetched for it', async () => {
    const { fetchMock } = openHome(
      { '/api/auth/settings': () => json({ demoMode: false }) },
      { runningContext: 'inMainClient' },
    );
    expect(await screen.findByRole('heading', { name: 'Hi, Ana' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Your week in review' })).toBeInTheDocument();
    expect(screen.queryByText('Demo mode: meetings and notes are not stored.')).not.toBeInTheDocument();
    // No list of meetings, no search, and no row that leads to one
    expect(screen.queryByRole('button', { name: 'View all meetings' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Search' })).not.toBeInTheDocument();
    const asked = fetchMock.mock.calls.map(([url]) => String(url));
    expect(asked.filter((url) => /^\/api\/(home|zoom-meetings|search|highlights|meetings\/?$)/.test(url))).toEqual([]);
  });
});

describe('the "live meeting" banner in Settings', () => {
  test('leads to the Arlo screen', async () => {
    mockFetch({ [arloPath('state')]: () => json({ ...ANA_BROUGHT_ARLO, role: 'owner' }) });
    renderInMeeting();
    await socketOpen();
    await send(serverMessage.status('rtms_started'));
    await screen.findByText('Arlo is in the meeting');
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));

    await userEvent.click(await screen.findByText('Live meeting in progress'));
    expect(await screen.findByText('Arlo is in the meeting')).toBeInTheDocument();
    expect(window.location.hash).toBe(`#/meeting/${ID}`);
  });
});
