import React, { useEffect } from 'react';
import { render, waitFor, act } from '@testing-library/react';
import { vi } from 'vitest';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, resetHarness, serverMessage, serverMessagesFor, arloPath, ARLO_ABSENT,
} from '../test/harness';
import { STEP_TEXT } from '../lib/dynamicIndicator';
import { ZoomSdkProvider } from './ZoomSdkContext';
import { AuthProvider } from './AuthContext';
import { ServerSettingsProvider } from './ServerSettingsContext';
import { MeetingProvider, useMeeting } from './MeetingContext';
import { ArloProvider, useArlo } from './ArloContext';

// What the contexts hand to Zoom's indicator of what Arlo is doing: the step
// of a spoken request (`arlo.thinking`) and the task of a typed one
// (`arlo.indicator`). The hook is replaced by one that only keeps what it was
// given, so this holds whoever owns the indicator.

const given = vi.hoisted(() => ({ last: null }));
vi.mock('../hooks/useDynamicIndicator', () => ({
  useDynamicIndicator: (props) => { given.last = props; },
}));

const OWNER = { present: true, role: 'owner', ownerName: 'Ana' };
const OTHER = serverMessagesFor('OTHER-MEETING==');
const MUTING = 'Muting someone';

let arlo;
function Probe() {
  const { ws, meetingId, connectWebSocket } = useMeeting();
  arlo = useArlo();
  useEffect(() => {
    if (!ws && meetingId) connectWebSocket(meetingId);
  }, [ws, meetingId, connectWebSocket]);
  return null;
}

const server = () => FakeWebSocket.last;
const send = (message) => act(async () => { server().serverSend(message); });
const wait = (ms = 50) => act(async () => { await new Promise((resolve) => { setTimeout(resolve, ms); }); });
const task = () => given.last.inputs.task;
const inputs = () => given.last.inputs;

async function open(state = OWNER, { signedIn = true } = {}) {
  mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }) }, { signedIn });
  const sdk = createZoomSdk();
  window.zoomSdk = sdk;
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  localStorage.setItem('arlo-auto-start', 'false');
  render(
    <ZoomSdkProvider>
      <AuthProvider>
        <ServerSettingsProvider>
          <MeetingProvider>
            <ArloProvider>
              <Probe />
            </ArloProvider>
          </MeetingProvider>
        </ServerSettingsProvider>
      </AuthProvider>
    </ZoomSdkProvider>,
  );
  await waitFor(() => expect(server()?.readyState).toBe(FakeWebSocket.OPEN));
  await waitFor(() => expect(arlo.loaded).toBe(true));
  return sdk;
}
/** An owner's panel that was told of a task, and gave it to the indicator. */
async function withTask() {
  const sdk = await open();
  await send(serverMessage.indicator(true, MUTING));
  await waitFor(() => expect(task()).toBe(MUTING));
  return sdk;
}

afterEach(() => {
  vi.useRealTimers();
  resetHarness();
  given.last = null;
});

describe('`arlo.indicator`: the task of a typed request that changes the meeting', () => {
  test('on with one of the fixed sentences: the indicator is given it; off: it is gone', async () => {
    await open();
    expect(task()).toBeNull();
    await send(serverMessage.indicator(true, MUTING));
    await waitFor(() => expect(task()).toBe(MUTING));
    // each one takes the last one's place
    await send(serverMessage.indicator(true, 'Opening an issue'));
    await waitFor(() => expect(task()).toBe('Opening an issue'));
    await send(serverMessage.indicator(false));
    await waitFor(() => expect(task()).toBeNull());
    for (const step of Object.keys(STEP_TEXT)) {
      await send(serverMessage.indicator(true, step));
      await waitFor(() => expect(task()).toBe(step));
    }
  });

  test('a task that is over at once (on and off together) is still handed on, and gone soon after', async () => {
    await open();
    // sharing the notes takes no time on the server: both messages arrive in the same moment
    await send(serverMessage.indicator(true, 'Sharing the notes with everyone'));
    await send(serverMessage.indicator(false));
    await waitFor(() => expect(task()).toBe('Sharing the notes with everyone'));
    await new Promise((resolve) => { setTimeout(resolve, 300); });
    // long enough for Zoom's indicator to be given it (it waits 250 ms for a state to last)
    expect(task()).toBe('Sharing the notes with everyone');
    await waitFor(() => expect(task()).toBeNull(), { timeout: 2000 });
    // an "off" that belongs to an earlier task does not end the next one
    await send(serverMessage.indicator(true, MUTING));
    await send(serverMessage.indicator(false));
    await send(serverMessage.indicator(true, 'Opening an issue'));
    await new Promise((resolve) => { setTimeout(resolve, 700); });
    expect(task()).toBe('Opening an issue');
  });

  test('it is not Arlo thinking: nothing the panel shows changes with it', async () => {
    await withTask();
    expect(inputs().thinking).toBe(false);
    expect(inputs().thinkingStep).toBeNull();
    expect(arlo.thinking).toBe(false);
    expect(arlo.thinkingStep).toBeNull();
    expect(arlo.thinkingChannel).toBeNull();
    expect(JSON.stringify(arlo)).not.toContain(MUTING);
  });

  test('another meeting\'s is not this panel\'s, on or off', async () => {
    await open();
    await send(OTHER.indicator(true, MUTING));
    await wait();
    expect(task()).toBeNull();
    await send(serverMessage.indicator(true, MUTING));
    await waitFor(() => expect(task()).toBe(MUTING));
    await send(OTHER.indicator(false));
    await send({ type: 'arlo.indicator', data: { on: false } });
    await wait();
    expect(task()).toBe(MUTING);
  });

  test('a step that is not one of the fixed sentences: the message is ignored, and what was shown stays', async () => {
    await open();
    for (const step of ['Muting Ben', 'Opening issue #42', 'Starting a 5 minute timer', 'muting someone', '', 7, null, undefined, ['Muting someone'], { step: MUTING }, 'constructor']) {
      await send(serverMessage.indicator(true, step));
    }
    await wait();
    expect(task()).toBeNull();
    await send(serverMessage.indicator(true, MUTING));
    await waitFor(() => expect(task()).toBe(MUTING));
    await send(serverMessage.indicator(true, 'Muting Ben'));
    await wait();
    expect(task()).toBe(MUTING);
  });

  test('`on` that is not true or false: the message is ignored', async () => {
    await open();
    for (const on of ['true', 'yes', 1, {}, null, undefined]) await send(serverMessage.indicator(on, MUTING));
    await wait();
    expect(task()).toBeNull();
    await send(serverMessage.indicator(true, MUTING));
    await waitFor(() => expect(task()).toBe(MUTING));
    for (const on of ['false', 0, null, undefined, '']) await send(serverMessage.indicator(on));
    await wait();
    expect(task()).toBe(MUTING);
  });

  test('anything else in the message is not read: only which fixed sentence', async () => {
    await open();
    await send(serverMessage.indicator(true, MUTING, undefined, {
      label: 'Muting Danny Reyes', askedBy: 'Priya', channel: 'voice', text: 'Buy now', args: { name: 'Danny' }, publicStep: 'Opening issue #42',
    }));
    await waitFor(() => expect(task()).toBe(MUTING));
    expect(JSON.stringify(given.last.inputs)).not.toMatch(/Danny|Priya|Buy|#42/);
    expect(inputs().thinking).toBe(false);
    expect(JSON.stringify(arlo)).not.toMatch(/Danny|Priya|Buy|#42|Muting/);
  });

  test('only an owner who is signed in is given it', async () => {
    await open({ present: true, role: 'participant', ownerName: 'Ana' });
    await send(serverMessage.indicator(true, MUTING));
    await wait();
    expect(task()).toBeNull();
  });

  test('an owner stops being one: the task goes', async () => {
    await withTask();
    await send(serverMessage.arloState({ ...ARLO_ABSENT, present: true, role: 'participant', ownerName: 'Ben' }));
    await waitFor(() => expect(task()).toBeNull());
  });

  test('without an "off" it ends by itself after 30 seconds, counted from the last "on"', async () => {
    await open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    await send(serverMessage.indicator(true, MUTING));
    await waitFor(() => expect(task()).toBe(MUTING));
    await act(async () => { vi.advanceTimersByTime(20000); });
    await send(serverMessage.indicator(true, MUTING));
    await act(async () => { vi.advanceTimersByTime(20000); });
    expect(task()).toBe(MUTING);
    await act(async () => { vi.advanceTimersByTime(11000); });
    expect(task()).toBeNull();
  });

  test('the socket is replaced: the "off" may have been missed, so the task goes', async () => {
    await withTask();
    const first = server();
    await act(async () => { first.close(1006); });
    await waitFor(() => expect(server()).not.toBe(first), { timeout: 8000 });
    await waitFor(() => expect(server().readyState).toBe(FakeWebSocket.OPEN));
    await waitFor(() => expect(task()).toBeNull());
  }, 12000);

  test('another meeting, or none: the task is not carried along', async () => {
    const sdk = await withTask();
    await act(async () => {
      sdk.getMeetingUUID.mockResolvedValue({ meetingUUID: 'MEETING-2==' });
      sdk.emit('onRunningContextChange', { runningContext: 'inMeeting' });
    });
    await waitFor(() => expect(task()).toBeNull());
    await wait(200);
    expect(task()).toBeNull();
  });
});

describe('`arlo.thinking` with `publicStep`: a spoken request whose step has a name or a number in it', () => {
  const aloud = (detail) => serverMessage.thinking(true, undefined, { channel: 'voice', ...detail });
  const step = () => inputs().thinkingStep;

  test('the indicator is given the public step; the owner\'s status line keeps the step as it is', async () => {
    await open();
    await send(aloud({ step: 'Muting Ben', publicStep: MUTING }));
    await waitFor(() => expect(step()).toBe(MUTING));
    expect(inputs().thinking).toBe(true);
    expect(arlo.thinkingStep).toBe('Muting Ben');
    await send(aloud({ step: 'Starting a 5 minute timer', publicStep: 'Starting a timer' }));
    await waitFor(() => expect(step()).toBe('Starting a timer'));
    expect(arlo.thinkingStep).toBe('Starting a 5 minute timer');
    await send(serverMessage.thinking(false));
    await waitFor(() => expect(step()).toBeNull());
    expect(inputs().thinking).toBe(false);
  });

  test('no public step, or one that is not a fixed sentence: the step when it is one', async () => {
    await open();
    for (const publicStep of [undefined, null, '', 7, 'Muting Danny Reyes', ['Muting someone'], { text: MUTING }, 'constructor', 'writing an answer']) {
      await send(aloud({ step: 'Heard a request' }));
      await waitFor(() => expect(step()).toBe('Heard a request'));
      await send(aloud({ step: 'Writing an answer', publicStep }));
      await waitFor(() => expect(step()).toBe('Writing an answer'));
      expect(arlo.thinkingStep).toBe('Writing an answer');
    }
  });

  test('neither is a fixed sentence: the indicator says "Arlo is thinking…", whatever was sent', async () => {
    const { indicatorState } = await vi.importActual('../lib/dynamicIndicator');
    const shown = () => indicatorState({ ...inputs(), phase: 'active', startedHere: true, guest: false })?.text;
    await open();
    for (const detail of [
      { step: 'Muting Ben' }, { step: 'Muting Ben', publicStep: 'Muting Ben' }, { step: 'Opening issue #42', publicStep: 'Opening issue #42' },
      { publicStep: 'Danny Reyes' }, {},
    ]) {
      await send(aloud({ step: 'Writing an answer' }));
      await waitFor(() => expect(shown()).toBe('Writing an answer'));
      await send(aloud(detail));
      await waitFor(() => expect(shown()).toBe('Arlo is thinking…'));
    }
  });

  test('a request written in the meeting chat is given like a spoken one: thinking, and its public step', async () => {
    await open();
    await send(serverMessage.thinking(true, undefined, { step: 'Muting Ben', publicStep: MUTING, channel: 'chat' }));
    await waitFor(() => expect(step()).toBe(MUTING));
    expect(inputs().thinking).toBe(true);
    expect(arlo.thinkingStep).toBe('Muting Ben');
    expect(arlo.thinkingChannel).toBe('chat');
    await send(serverMessage.thinking(false));
    await waitFor(() => expect(step()).toBeNull());
    expect(inputs().thinking).toBe(false);
  });

  test('a typed request\'s public step is not for the indicator: still only what was said aloud', async () => {
    await open();
    for (const channel of ['panel', 'radio', 'Chat', undefined, 7]) {
      await send(serverMessage.thinking(true, undefined, { step: 'Muting Ben', publicStep: MUTING, channel }));
      await waitFor(() => expect(arlo.thinkingStep).toBe('Muting Ben'));
      expect(inputs().thinking).toBe(false);
      expect(step()).toBeNull();
      await send(serverMessage.thinking(false));
      await waitFor(() => expect(arlo.thinking).toBe(false));
    }
  });

  test('a spoken step and a typed task at once: both are given, and the table says the spoken one', async () => {
    await withTask();
    await send(aloud({ step: 'Writing an answer' }));
    await waitFor(() => expect(step()).toBe('Writing an answer'));
    expect(task()).toBe(MUTING);
    await send(serverMessage.thinking(false));
    await waitFor(() => expect(inputs().thinking).toBe(false));
    expect(task()).toBe(MUTING);
  });
});
