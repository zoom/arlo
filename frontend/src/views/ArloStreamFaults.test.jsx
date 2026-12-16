import { screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, renderInMeeting, resetHarness, serverMessage, arloPath,
  ARLO_ABSENT, server, send, OWNER,
} from '../test/harness';

// What the meeting's stream does to the Arlo screen when it drops, fails, is
// stopped or is started by someone else: when Arlo asks Zoom for a new stream
// by itself and when it must not, what Zoom's notification and indicator are
// told, and what the deployment's auto-start flag forbids.

const startCalls = (sdk) => sdk.callZoomApi.mock.calls.filter(([name]) => name === 'startRTMS').length;
const pause = (ms) => act(() => new Promise((resolve) => { setTimeout(resolve, ms); }));
const notified = (sdk, message) => sdk.showNotification.mock.calls.some(([options]) => options?.message === message);

async function open({ routes = {}, ...options } = {}) {
  mockFetch(routes);
  const result = renderInMeeting(options);
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  return result;
}

/** The host brings Arlo in with a click here, and the server confirms the stream. */
async function broughtInHere(options) {
  const result = await open(options);
  await userEvent.click(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' }));
  await send(serverMessage.status('rtms_started'));
  await send(serverMessage.arloState(OWNER));
  await screen.findByText('Arlo is in the meeting');
  expect(startCalls(result.sdk)).toBe(1);
  return result;
}

/** An owner's panel in a meeting whose stream this panel did not start. */
async function startedElsewhere() {
  const result = await open({ routes: { [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...OWNER }) } });
  await send(serverMessage.status('rtms_started'));
  await screen.findByText('Arlo is in the meeting');
  return result;
}

const faultStop = async () => {
  await send(serverMessage.status('rtms_stopped', { fault: true }));
  await send(serverMessage.arloState({ ...OWNER, present: false, myStreamLive: false }));
};

afterEach(resetHarness);

describe('a stream that drops', () => {
  test('says "Reconnecting…" and is back in the meeting when the server rejoins it', async () => {
    const { sdk } = await broughtInHere();
    await send(serverMessage.status('rtms_interrupted'));
    expect(await screen.findByText('Reconnecting…')).toBeInTheDocument();

    await send(serverMessage.status('rtms_started')); // what a rejoin looks like to the panel
    await waitFor(() => expect(screen.queryByText('Reconnecting…')).not.toBeInTheDocument());
    expect(screen.getByText('Arlo is in the meeting')).toBeInTheDocument();
    expect(startCalls(sdk)).toBe(1);
  });

  test('ended by a fault, started elsewhere: this panel asks Zoom for nothing by itself', async () => {
    const { sdk } = await startedElsewhere();
    await faultStop();
    expect(await screen.findByText('Arlo has left')).toBeInTheDocument();
    await pause(2500);
    expect(startCalls(sdk)).toBe(0);
  });

  test('the Zoom client reporting the stop first does not lose the restart', async () => {
    const { sdk } = await broughtInHere();
    await act(async () => { sdk.emit('onRTMSStatusChange', { status: 'stopped' }); });
    await faultStop();
    await waitFor(() => expect(startCalls(sdk)).toBe(2), { timeout: 4000 });
  });

  test('a failed automatic restart says why and is not tried again', async () => {
    const { sdk } = await broughtInHere();
    sdk.startRTMS.mockImplementation(async () => {
      throw Object.assign(new Error('Zoom could not start the stream'), { code: '10000' });
    });
    await faultStop();

    await waitFor(() => expect(startCalls(sdk)).toBe(2), { timeout: 4000 });
    expect(await screen.findByText('Zoom could not start the stream')).toBeInTheDocument();
    await pause(2500);
    expect(startCalls(sdk)).toBe(2);
  }, 15000);

  test('a stream the user removed here is not restarted by a late fault report', async () => {
    const { sdk } = await broughtInHere();
    await userEvent.click(screen.getByRole('button', { name: 'Remove Arlo' }));
    await userEvent.click(screen.getByRole('button', { name: 'Remove Arlo?' }));
    expect(sdk.stopRTMS).toHaveBeenCalledTimes(1);
    await send(serverMessage.status('rtms_stopped'));
    await faultStop(); // a late, contradictory report
    await pause(2500);
    expect(startCalls(sdk)).toBe(1);
  });

  test('an ordinary stop shows no connection problem and starts nothing', async () => {
    const { sdk } = await broughtInHere();
    await send(serverMessage.status('rtms_stopped'));
    await send(serverMessage.arloState({ ...OWNER, present: false, myStreamLive: false }));
    await waitFor(() => expect(screen.queryByText('Arlo is in the meeting')).not.toBeInTheDocument());
    expect(screen.queryByText(/connection problem/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await pause(2500);
    expect(startCalls(sdk)).toBe(1);
  });
});

describe('what the server says about a start', () => {
  test('a stream Arlo could not join is reported, and Arlo can be brought in again', async () => {
    await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' }));
    await send(serverMessage.status('rtms_failed'));

    expect(await screen.findByText('Arlo could not connect to the meeting\'s transcript. Try again.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' })).toBeEnabled();
  });

  test('Zoom\'s notification "Transcription started" waits for the server\'s word, not the click', async () => {
    const { sdk } = await open();
    await userEvent.click(await screen.findByRole('button', { name: 'Bring Arlo into this meeting' }));
    await waitFor(() => expect(startCalls(sdk)).toBe(1));
    expect(notified(sdk, 'Transcription started')).toBe(false);

    await send(serverMessage.status('rtms_started'));
    await waitFor(() => expect(notified(sdk, 'Transcription started')).toBe(true));
  });
});

describe('the deployment\'s auto-start flag is off', () => {
  const flagOff = { '/api/auth/settings': () => json({ demoMode: true }) };

  test('a first-time user: Zoom reporting "started" with no stream does not make Arlo request one', async () => {
    // The "allowed but not started" recovery calls startRTMS for a user who wants
    // transcription. With the flag off, only a click means that.
    mockFetch(flagOff);
    const { sdk } = renderInMeeting({ autoStart: true });
    localStorage.removeItem('arlo-auto-start'); // a first-time user has no saved preference
    await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
    await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });

    await act(async () => { sdk.emit('onRTMSStatusChange', { status: 'started' }); });
    await pause(7500); // past the 6s recovery delay
    expect(startCalls(sdk)).toBe(0);
  }, 15000);

  test('nothing is requested even if the user turned auto-start on', async () => {
    mockFetch(flagOff);
    const { sdk } = renderInMeeting({ autoStart: true });
    await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
    await screen.findByRole('button', { name: 'Bring Arlo into this meeting' });
    await pause(900); // past the 500ms auto-start delay

    expect(startCalls(sdk)).toBe(0);
    expect(screen.getByRole('button', { name: 'Bring Arlo into this meeting' })).toBeEnabled();
  });
});

describe('Zoom\'s indicator and a stream that drops', () => {
  test('it is removed while the stream is reconnecting, and set again on the rejoin', async () => {
    const { sdk } = await broughtInHere();
    await waitFor(() => expect(sdk.setDynamicIndicator).toHaveBeenCalledTimes(1));

    await send(serverMessage.status('rtms_interrupted'));
    await waitFor(() => expect(sdk.removeDynamicIndicator).toHaveBeenCalledTimes(1));
    await send(serverMessage.status('rtms_started'));
    await waitFor(() => expect(sdk.setDynamicIndicator).toHaveBeenCalledTimes(2));
  });

  test('a refusal from Zoom is not shown to the user', async () => {
    const sdk = createZoomSdk();
    sdk.setDynamicIndicator.mockRejectedValue(Object.assign(new Error('No Permission for this API'), { code: '10012' }));
    await broughtInHere({ sdk });
    await waitFor(() => expect(sdk.setDynamicIndicator).toHaveBeenCalled());
    await pause(100);

    expect(screen.getByText('Arlo is in the meeting')).toBeInTheDocument();
    expect(screen.queryByText(/No Permission/)).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(sdk.showNotification).not.toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringMatching(/Permission/) }));
  });
});
