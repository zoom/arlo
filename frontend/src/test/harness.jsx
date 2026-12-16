/**
 * Test doubles for running the real app as it runs inside a Zoom meeting:
 * a fake Zoom Apps SDK, a fake WebSocket the test can speak through as the
 * server, and a fetch router. The app code under test is not mocked.
 */
import { render, act, screen, waitFor } from '@testing-library/react';
import { vi } from 'vitest';
import App from '../App';

export const MEETING = 'MEETING-1==';

/**
 * Arlo's routes for the test meeting: arloPath('state' | 'settings' | 'notes' | 'ask' |
 * 'notes-request' | 'open-notes' | 'approvals' | 'approvals/<id>' | 'actions' | 'actions/<id>/result').
 * `meetingId`: the id the server knows the meeting by, when a test makes it
 * differ from the one the Zoom SDK reports (see mockFetch `serverMeetingId`).
 */
export const arloPath = (name, meetingId = MEETING) => `/api/meetings/by-zoom-id/${encodeURIComponent(meetingId)}/arlo/${name}`;

/**
 * What the server says about Arlo before anyone brought it in. `paused` is
 * about the meeting (true only when every live stream is paused);
 * `myStreamPaused` is about the own stream of the person it is sent to;
 * `notesShared` says whether the owners share the notes with everyone.
 */
export const ARLO_ABSENT = Object.freeze({
  present: false, paused: false, myStreamPaused: false, role: 'participant', ownerName: null, whoCanAsk: 'owner', notesShared: false,
});

/** Fake `window.zoomSdk`. `sdk.emit(event, payload)` fires an SDK event. */
export function createZoomSdk({
  status = 'authorized',
  role = 'host',
  screenName = 'Ana',
  // Who Zoom says this user is in the meeting (the owner's panel reports them once)
  participantUUID = 'PARTICIPANT-UUID-1',
  participantId = '16778240',
  rtmsStatus = [],
  startRTMS = async () => ({ message: 'Success' }),
  runningContext = 'inMeeting',
  userContextFails = false, // outside a meeting Zoom may not answer getUserContext
  // The meeting id the SDK reports. The server may know the meeting by another
  // id (mockFetch `serverMeetingId`): the SDK path has fallbacks.
  meetingUUID = MEETING,
  // The people in the waiting room, as Zoom lists them: [{ screenName, participantUUID }]
  waitingRoom = [],
  // false: a Zoom client without the waiting-room APIs (config refuses them, the methods are missing)
  waitingRoomApis = true,
  // true: config refuses the waiting-room APIs although the client object has the methods
  waitingRoomRefused = false,
  // APIs Zoom accepts at config and then lists as not supported (`unsupportedApis` in its answer)
  unsupportedApis = [],
  // APIs whose presence in the capabilities makes config fail (an older client, or
  // a Marketplace configuration that does not list them); the methods stay
  refusedApis = [],
  // The people in the meeting, as Zoom lists them for a host: [{ screenName, participantUUID, role }]
  participants = [],
} = {}) {
  const listeners = new Map();
  const on = (event) => (handler) => {
    if (!listeners.has(event)) listeners.set(event, new Set());
    listeners.get(event).add(handler);
  };
  const sdk = {
    rtmsStatus,
    // What getRunningContext answers; a test changes it to move into or out of Collaborate
    runningContext,
    config: vi.fn(async ({ capabilities }) => {
      if ((!waitingRoomApis || waitingRoomRefused) && capabilities.includes('getWaitingRoomParticipants')) {
        throw new Error('getWaitingRoomParticipants is not supported by this client');
      }
      if (refusedApis.some((name) => capabilities.includes(name))) {
        throw new Error('An API in the capabilities is not supported by this client');
      }
      // The shape of the SDK's ConfigResponse: the APIs asked for that this client does not have
      return { clientVersion: '6.6.0', unsupportedApis: unsupportedApis.filter((name) => capabilities.includes(name)) };
    }),
    getRunningContext: vi.fn(async () => ({ context: sdk.runningContext })),
    getUserContext: vi.fn(async () => {
      if (userContextFails) throw new Error('getUserContext is not available in this context');
      return { status, role, screenName, participantUUID, participantId };
    }),
    getMeetingUUID: vi.fn(async () => ({ meetingUUID })),
    getMeetingContext: vi.fn(async () => ({ meetingTopic: 'Planning', meetingID: '123456' })),
    getAppContext: vi.fn(async () => ({ context: 'signed-app-context' })),
    getRTMSStatus: vi.fn(async () => ({ rtmsStatus: sdk.rtmsStatus })),
    getMeetingParticipants: vi.fn(async () => ({ participants })),
    // Mute (audio: false) or unmute people; host and co-host only in Zoom
    toggleParticipantMediaAudio: vi.fn(async () => ({ message: 'Success' })),
    setEmojiReaction: vi.fn(async () => ({ message: 'Success' })),
    onRunningContextChange: on('onRunningContextChange'),
    onMyUserContextChange: on('onMyUserContextChange'),
    onSendAppInvitation: on('onSendAppInvitation'),
    onCollaborateChange: on('onCollaborateChange'),
    onMessage: on('onMessage'),
    addEventListener: (event, handler) => on(event)(handler),
    removeEventListener: (event, handler) => listeners.get(event)?.delete(handler),
    authorize: vi.fn(async () => ({ message: 'Success' })),
    showNotification: vi.fn(async () => ({})),
    sendMessageToChat: vi.fn(async () => ({})),
    // The system browser, and Zoom's share dialog
    openUrl: vi.fn(async () => ({ message: 'Success' })),
    promptShareScreen: vi.fn(async () => ({ message: 'Success' })),
    // Arlo's own view shared as a screen ({ action: 'start' | 'stop' }), and Zoom's
    // word about it: sdk.emit('onShareApp', payload)
    shareApp: vi.fn(async () => ({ message: 'Success' })),
    onShareApp: on('onShareApp'),
    // Someone's screen share started or stopped: sdk.emit('onShareScreen', { participantUUID,
    // timestamp, action: 'start' | 'stop', withSound }); and ending this person's own
    stopShareScreen: vi.fn(async () => ({ message: 'Success' })),
    onShareScreen: on('onShareScreen'),
    sendAppInvitationToAllParticipants: vi.fn(async () => ({})),
    showAppInvitationDialog: vi.fn(async () => ({})),
    startCollaborate: vi.fn(async () => ({})),
    endCollaborate: vi.fn(async () => ({})),
    joinCollaborate: vi.fn(async () => ({})),
    leaveCollaborate: vi.fn(async () => ({})),
    // RTMS controls: the app calls start through callZoomApi (it passes media
    // options) and the others through the documented methods.
    startRTMS: vi.fn(startRTMS),
    stopRTMS: vi.fn(async () => ({ message: 'Success' })),
    pauseRTMS: vi.fn(async () => ({ message: 'Success' })),
    resumeRTMS: vi.fn(async () => ({ message: 'Success' })),
    // Dynamic Indicator: Arlo's status in Zoom's own meeting window
    setDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
    removeDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
    // More time for a countdown on the indicator ({ extendDuration })
    extendDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
    // Breakout rooms: host and co-host only in Zoom
    createBreakoutRooms: vi.fn(async () => ({ rooms: [], state: 'closed' })),
    openBreakoutRooms: vi.fn(async () => ({ message: 'Success' })),
    closeBreakoutRooms: vi.fn(async () => ({ message: 'Success' })),
    // The waiting room: host and co-host only in Zoom
    ...(waitingRoomApis ? {
      getWaitingRoomParticipants: vi.fn(async () => ({ participants: waitingRoom })),
      admitParticipantFromWaitingRoom: vi.fn(async () => ({ message: 'Success' })),
    } : {}),
    callZoomApi: vi.fn(async (name, options) => sdk[name](options)),
    emit(event, payload) {
      [...(listeners.get(event) || [])].forEach((handler) => handler(payload));
    },
  };
  return sdk;
}

/** Fake browser WebSocket. The test plays the server with `serverSend`. */
export class FakeWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances = [];

  static get last() {
    return FakeWebSocket.instances[FakeWebSocket.instances.length - 1];
  }

  constructor(url) {
    this.url = url;
    this.readyState = FakeWebSocket.CONNECTING;
    this.sent = [];
    this.listeners = new Set();
    FakeWebSocket.instances.push(this);
    queueMicrotask(() => {
      if (this.readyState !== FakeWebSocket.CONNECTING) return;
      this.readyState = FakeWebSocket.OPEN;
      this.onopen?.({});
    });
  }

  addEventListener(type, handler) {
    if (type === 'message') this.listeners.add(handler);
  }

  removeEventListener(type, handler) {
    if (type === 'message') this.listeners.delete(handler);
  }

  send(data) {
    this.sent.push(JSON.parse(data));
  }

  close(code = 1000) {
    if (this.readyState === FakeWebSocket.CLOSED) return;
    this.readyState = FakeWebSocket.CLOSED;
    this.onclose?.({ code });
  }

  serverSend(message) {
    const event = { data: JSON.stringify(message) };
    this.onmessage?.(event);
    [...this.listeners].forEach((handler) => handler(event));
  }
}

const json = (body, status = 200) => new Response(JSON.stringify(body), {
  status,
  headers: { 'Content-Type': 'application/json' },
});

/**
 * Route fetch by "METHOD /path" or "/path" prefix. Unlisted API calls answer
 * 200 {} the way the demo-mode stubs do. Returns the mock to inspect calls.
 *
 * `serverMeetingId`: the meeting id inside the verified app context, which the
 * meeting-access check returns and Arlo's routes are served under. Give
 * createZoomSdk another `meetingUUID` (and send messages from
 * `serverMessagesFor(serverMeetingId)`) to make the SDK and the server disagree.
 */
export function mockFetch(routes = {}, { signedIn = true, serverMeetingId = MEETING } = {}) {
  // The app context is signed by Zoom for the meeting the client is in: the
  // access check answers with that meeting, unless the test makes the two
  // differ. Read without calling the mock, so its call count stays the app's.
  const sdkMeetingId = async () => {
    const answer = await window.zoomSdk?.getMeetingUUID?.getMockImplementation?.()?.();
    return answer?.meetingUUID || MEETING;
  };
  const verifiedMeetingId = async () => (serverMeetingId === MEETING ? sdkMeetingId() : serverMeetingId);
  const table = {
    '/api/auth/me': () => (signedIn
      ? json({ user: { id: 'user-1', displayName: 'Ana' } })
      : json({ error: 'Not authenticated' }, 401)),
    // Tests run with the deployment's auto-start flag ON unless a test overrides
    // this route, so `renderInMeeting({ autoStart })` alone decides the behaviour.
    // The same goes for "Take notes yourself" (ownStream), which a deployment has on unless it turns it off.
    '/api/auth/settings': () => json({ demoMode: true, features: { autoStart: true, ownStream: true } }),
    '/api/auth/meeting-access': async () => json({ verified: true, isGuest: !signedIn, meetingId: await verifiedMeetingId() }),
    // Arlo's routes: not in the meeting, nobody's notes, until a test says otherwise
    [arloPath('state', serverMeetingId)]: () => json({ ...ARLO_ABSENT }),
    // The caller's state, as the server answers it: an owner the server has a name for
    [`PUT ${arloPath('settings', serverMeetingId)}`]: ({ body }) => json({
      ...ARLO_ABSENT, role: 'owner', ownerName: 'Ana', whoCanAsk: body?.whoCanAsk, notesShared: body?.shareNotes === true,
    }),
    [arloPath('notes', serverMeetingId)]: () => json({ notes: null }),
    [`POST ${arloPath('ask', serverMeetingId)}`]: () => json({ answer: 'Arlo answers from the transcript.' }),
    // Requests for the owner's approval: none open; asking and answering work
    [arloPath('approvals', serverMeetingId)]: () => json({ approvals: [] }),
    [`POST ${arloPath('approvals/', serverMeetingId)}`]: ({ url, body }) => json({
      id: url.split('/').pop(), outcome: body?.approve ? 'approved' : 'declined',
    }),
    [`POST ${arloPath('notes-request', serverMeetingId)}`]: () => json({
      id: '11111111-1111-4111-8111-111111111111', expiresAt: Date.now() + 60000,
    }),
    // What Arlo was asked and did: nothing yet; a panel's report of an action is taken
    [arloPath('actions', serverMeetingId)]: () => json({ actions: [] }),
    [`POST ${arloPath('actions/', serverMeetingId)}`]: () => json({ received: true }),
    ...routes,
  };
  const fetchMock = vi.fn(async (input, init = {}) => {
    const url = String(input);
    const method = (init.method || 'GET').toUpperCase();
    const key = Object.keys(table)
      .sort((a, b) => b.length - a.length)
      .find((route) => {
        const [routeMethod, routePath] = route.includes(' ') ? route.split(' ') : [null, route];
        return (!routeMethod || routeMethod === method) && url.startsWith(routePath);
      });
    if (!key) return json({});
    const body = init.body ? JSON.parse(init.body) : undefined;
    return table[key]({ url, method, body });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

export { json };

/** Messages the server sends about one meeting, in the shapes the backend uses. */
export const serverMessagesFor = (ofMeeting) => ({
  status: (status, extra = {}) => ({ type: 'meeting.status', data: { meetingId: ofMeeting, status, ...extra } }),
  requestStatus: (status) => ({ type: 'rtms.request_status', data: { meetingId: ofMeeting, status } }),
  // `state` may set `paused` (the meeting) and `myStreamPaused` (the receiver's
  // own stream); both are false unless given
  arloState: (state = {}, meetingId = ofMeeting) => ({
    type: 'arlo.state', data: { meetingId, ...ARLO_ABSENT, ...state },
  }),
  notes: (notes, meetingId = ofMeeting) => ({ type: 'notes.updated', data: { meetingId, notes } }),
  // The server's last run to write the notes failed (true); to the same sockets as the notes
  notesStatus: (stalled, meetingId = ofMeeting) => ({ type: 'notes.status', data: { meetingId, stalled } }),
  // A request for the owners' approval, as only their panels are told; it runs out in a minute unless given
  // `extra`: what an 'agent_action' carries besides ({ question, primaryLabel, body, request, askerVerified, channel }),
  // or an 'agent_choice' ({ question, options: [{ id, label }], request, askerVerified, channel })
  approval: ({ id, kind = 'share_notes', askedBy = null, expiresAt = Date.now() + 60000, ...extra }, meetingId = ofMeeting) => ({
    type: 'arlo.approval', data: { meetingId, id, kind, askedBy, expiresAt, ...extra },
  }),
  // How it ended: 'approved' | 'declined' | 'failed' | 'expired'
  approvalClosed: (id, outcome, meetingId = ofMeeting) => ({
    type: 'arlo.approval.closed', data: { meetingId, id, outcome },
  }),
  // The server confirms the subscription: from here on the socket is this meeting's
  subscribed: (meetingId = ofMeeting) => ({ type: 'subscribed', data: { meetingId } }),
  // Something for this owner's panel to do with the Zoom Apps SDK
  action: ({ actionId, tool, args }, meetingId = ofMeeting) => ({
    type: 'arlo.action', data: { meetingId, actionId, tool, args },
  }),
  // Arlo is handling a request (owners only), or stopped. `detail`: { step, channel } with "on"
  thinking: (on, meetingId = ofMeeting, detail = {}) => ({ type: 'arlo.thinking', data: { meetingId, on, ...detail } }),
  // The task of a typed request that changes the meeting, for Zoom's indicator (owners only): on with one
  // of the server's fixed steps, or off. `extra`: fields the server does not send, to try the panel with
  indicator: (on, step, meetingId = ofMeeting, extra = {}) => ({
    type: 'arlo.indicator', data: { meetingId, on, ...(step === undefined ? {} : { step }), ...extra },
  }),
  // How something Arlo was asked stands: see arloAction below
  did: (action, meetingId = ofMeeting) => ({ type: 'arlo.did', data: { meetingId, action } }),
  timelineEvent: (event) => ({ type: 'participant.event', data: { meetingId: ofMeeting, event } }),
  segment: (seqNo, text, extra = {}) => ({
    type: 'transcript.segment',
    data: {
      meetingId: ofMeeting,
      segment: {
        seqNo, text, speakerId: '1', speakerLabel: 'Ana', tStartMs: 1000 * seqNo, tEndMs: 1000 * seqNo, ...extra,
      },
    },
  }),
});

/** An action as the server keeps it (GET …/arlo/actions, `arlo.did`): done, public, asked aloud, unless given. */
export const arloAction = ({
  id, at = Date.now(), tool = 'post_to_chat', label = 'Posted to the chat', askedBy = null, channel = 'voice',
  status = 'done', isPublic = true,
}) => ({
  id, at, tool, label, askedBy, channel, status, public: isPublic,
});

/** The server's messages about the test meeting. */
export const serverMessage = serverMessagesFor(MEETING);

/** The panel's socket, as the server's end of it. */
export const server = () => FakeWebSocket.last;
/** The server sends one message, and React settles. */
export const send = (message) => act(async () => { server().serverSend(message); });
/** Lets what was started (a request, a timer of a few milliseconds) finish. */
export const settle = () => act(async () => { await new Promise((resolve) => { setTimeout(resolve, 30); }); });

// What most screen tests start from. Frozen: a test that needs another form
// spreads one of these into its own object.
/** The state the server sends the person who brought Arlo in, with their stream live. */
export const OWNER = Object.freeze({ present: true, role: 'owner', ownerName: 'Ana', myStreamLive: true });
/** The state the server sends someone else in a meeting Ana brought Arlo into. */
export const ANA_BROUGHT_ARLO = Object.freeze({ present: true, role: 'participant', ownerName: 'Ana' });
/** Notes as the server sends them. */
export const NOTES = Object.freeze({
  summary: 'The beta moves to March 3 so billing can finish first.',
  decisions: ['Beta launch moves to March 3'],
  actionItems: [{ text: 'Send the revised timeline', owner: 'Ana' }],
  updatedAt: '2026-11-23T12:00:00.000Z',
  throughSeqNo: 9,
});
/** An id in the form the server gives an approval or an action. */
export const ID1 = '11111111-1111-4111-8111-111111111111';

/**
 * Render the real app inside a (fake) Zoom meeting, on the in-meeting route:
 * the single-action Arlo screens. `page: 'record'` opens the meeting record.
 * Auto-start is off unless asked for, so each test decides when a start happens.
 * `routeMeetingId`: the meeting id in the address (the one the SDK reports).
 */
export function renderInMeeting({
  sdk = createZoomSdk(), autoStart = false, guest = false, page = null, routeMeetingId = MEETING,
} = {}) {
  window.zoomSdk = sdk;
  FakeWebSocket.instances = [];
  vi.stubGlobal('WebSocket', FakeWebSocket);
  localStorage.setItem('arlo-vertical', 'notes');
  localStorage.setItem('arlo-auto-start', autoStart ? 'true' : 'false');
  const route = guest ? 'guest-meeting' : 'meeting';
  window.location.hash = `#/${route}/${encodeURIComponent(routeMeetingId)}${page ? `/${page}` : ''}`;
  return { sdk, ...render(<App />) };
}

/**
 * Wait until an approval sheet that is open takes an answer: for its first
 * 700 ms it takes none (ApprovalSheet SHEET_GUARD_MS). Real timers.
 */
export const pastSheetGuard = () => act(async () => {
  await new Promise((resolve) => { setTimeout(resolve, 760); });
});

/**
 * Open the owner's "Share" controls on the notes screen (share with everyone,
 * open for everyone, post to chat), when they are there and closed. Waits a
 * moment for the screen; does nothing on a screen without them.
 */
export async function openShare() {
  try {
    await waitFor(() => { if (!screen.queryByRole('button', { name: 'Share', expanded: false })) throw new Error('no share button'); }, { timeout: 300 });
  } catch {
    return;
  }
  await act(async () => { screen.queryByRole('button', { name: 'Share', expanded: false })?.click(); });
}

/** Undo what renderInMeeting and mockFetch installed. */
export function resetHarness() {
  delete window.zoomSdk;
  // What a panel remembers of the APIs Zoom gave it (lib/sdkCapabilities.js) is not one test's to leave to the next
  try { window.localStorage.removeItem('arlo-sdk-capabilities'); } catch { /* no storage in this environment */ }
  vi.unstubAllGlobals();
  window.location.hash = '#/';
}
