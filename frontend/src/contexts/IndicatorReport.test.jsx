import React, { useEffect } from 'react';
import { render, waitFor, act } from '@testing-library/react';
import { vi } from 'vitest';
import {
  createZoomSdk, FakeWebSocket, json, mockFetch, resetHarness, serverMessage, arloPath, ARLO_ABSENT,
} from '../test/harness';
import { ZoomSdkProvider } from './ZoomSdkContext';
import { AuthProvider } from './AuthContext';
import { ServerSettingsProvider } from './ServerSettingsContext';
import { MeetingProvider, useMeeting } from './MeetingContext';
import { ArloProvider, useArlo } from './ArloContext';

// What the panel tells the server about Zoom's indicator (lib/indicatorReport.js):
// only a signed-in owner's panel sends anything, on the meeting's socket. The
// hook is replaced by one that keeps what it was given, so a test reports
// what the hook would.

const given = vi.hoisted(() => ({ last: null }));
vi.mock('../hooks/useDynamicIndicator', () => ({
  useDynamicIndicator: (props) => { given.last = props; },
}));

const OWNER = { present: true, role: 'owner', ownerName: 'Ana' };
const PARTICIPANT = { present: true, role: 'participant', ownerName: 'Ana' };
const SET = { op: 'set', key: 'did', styled: true, ok: true, code: null, lateMs: 0 };
const HOLDER = {
  op: 'holder', key: 'none', styled: false, ok: true, code: null, lateMs: 0,
  holds: false, supported: true, phase: 'active', startedHere: 'no', guest: false,
};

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
const reports = (socket = server()) => socket.sent.filter((message) => message.type === 'arlo.indicator.report');
const events = (socket) => reports(socket).flatMap((message) => message.payload.events);

async function open(state = OWNER, { signedIn = true, sdk = createZoomSdk() } = {}) {
  mockFetch({ [arloPath('state')]: () => json({ ...ARLO_ABSENT, ...state }) }, { signedIn });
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

afterEach(() => {
  resetHarness();
  given.last = null;
});

test('the hook is given a report, and why this panel would hold the indicator', async () => {
  await open();
  expect(typeof given.last.report).toBe('function');
  expect(given.last.holder).toBe('no');
  await send(serverMessage.arloState({ ...OWNER, myStreamLive: true }));
  await waitFor(() => expect(given.last.holder).toBe('server'));
});

test('an owner\'s panel sends what the hook reports once the server said it is an owner\'s, with where the panel is', async () => {
  await open();
  act(() => { given.last.report(HOLDER); });
  // who this panel is to Arlo is not known on this socket yet: it waits
  expect(reports()).toEqual([]);
  await send(serverMessage.arloState(OWNER));
  expect(reports()).toHaveLength(1);
  const [event] = events();
  expect(event).toEqual({ ...HOLDER, ctx: 'inMeeting', visible: document.visibilityState === 'visible', panel: event.panel });
  expect(event.panel).toMatch(/^[0-9a-f]{4}$/);
  // exactly the message, and nothing beside the events
  expect(reports()[0]).toEqual({ type: 'arlo.indicator.report', payload: { events: [event] } });
  expect(JSON.stringify(reports())).not.toMatch(/Ana|PARTICIPANT|meetingId/);
});

test('a participant\'s panel sends nothing, also when it is told of a call', async () => {
  await open(PARTICIPANT);
  await send(serverMessage.arloState(PARTICIPANT));
  act(() => { given.last.report(SET); given.last.report(HOLDER); });
  await send(serverMessage.arloState(PARTICIPANT));
  expect(reports()).toEqual([]);
  // nor later what it was told before, should it become an owner's
  await send(serverMessage.arloState(OWNER));
  expect(reports()).toEqual([]);
});

test('a signed-out panel sends nothing, whatever the socket says it is', async () => {
  await open(PARTICIPANT, { signedIn: false });
  act(() => { given.last.report(SET); });
  await send(serverMessage.arloState(OWNER));
  act(() => { given.last.report(SET); });
  expect(reports()).toEqual([]);
});

test('a socket that closed: nothing is sent on it, and what waited goes on the next one once it is an owner\'s', async () => {
  await open();
  await send(serverMessage.arloState(OWNER));
  const first = server();
  act(() => { first.readyState = FakeWebSocket.CLOSED; });
  act(() => { given.last.report(SET); });
  expect(reports(first)).toEqual([]);
  act(() => { first.readyState = FakeWebSocket.OPEN; });
  await send(serverMessage.arloState(OWNER));
  expect(events(first)).toHaveLength(1);
  expect(events(first)[0].key).toBe('did');
});
