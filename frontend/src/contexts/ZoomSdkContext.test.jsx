import React from 'react';
import { render, waitFor, act, cleanup } from '@testing-library/react';
import { createZoomSdk, resetHarness, MEETING } from '../test/harness';
import { ZoomSdkProvider, useZoomSdk } from './ZoomSdkContext';
import { ALL_CAPABILITIES, BASE_CAPABILITIES, CAPABILITY_GROUPS } from '../lib/sdkCapabilities';

// What the panel takes a Zoom client to support. Zoom can accept a
// configuration and still say, in its answer, that it lacks some of the APIs
// asked for (`unsupportedApis`): those count as not supported.

let zoom;
function Probe() {
  zoom = useZoomSdk();
  return null;
}

async function configured(options) {
  window.zoomSdk = createZoomSdk(options);
  render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
  await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
  return {
    chat: zoom.chatSupported,
    waitingRoom: zoom.waitingRoomSupported,
    indicator: zoom.dynamicIndicatorSupported,
    rtmsStatus: zoom.rtmsStatusSupported,
    invitation: zoom.invitationSupported,
    reaction: zoom.reactionSupported,
    mute: zoom.muteSupported,
    openUrl: zoom.openUrlSupported,
    shareScreen: zoom.shareScreenSupported,
    collaborate: zoom.collaborateSupported,
    shareApp: zoom.shareAppSupported,
    shareAppEvent: zoom.shareAppEventSupported,
    stopShare: zoom.stopShareSupported,
    endCollaborate: zoom.endCollaborateSupported,
    muteEveryone: zoom.muteEveryoneSupported,
    extendTimer: zoom.extendTimerSupported,
    createRooms: zoom.createRoomsSupported,
    closeRooms: zoom.closeRoomsSupported,
  };
}
const ALL = {
  chat: true, waitingRoom: true, indicator: true, rtmsStatus: true, invitation: true, reaction: true, mute: true, openUrl: true, shareScreen: true, collaborate: true, shareApp: true, shareAppEvent: true, stopShare: true, endCollaborate: true,
  muteEveryone: true, extendTimer: true, createRooms: true, closeRooms: true,
};
// Without toggleParticipantMediaAudio: nobody is muted or asked to unmute, one person or everyone
const NO_AUDIO = { mute: false, muteEveryone: false };
const lastCapabilities = () => window.zoomSdk.config.mock.calls.at(-1)[0].capabilities;

afterEach(resetHarness);

test('a client that accepts everything and lists nothing as unsupported has everything', async () => {
  expect(await configured()).toEqual(ALL);
});

test.each([
  ['sendMessageToChat', { chat: false }],
  ['getWaitingRoomParticipants', { waitingRoom: false }],
  ['admitParticipantFromWaitingRoom', { waitingRoom: false }],
  // More time for a timer needs the timer: both of its APIs, and its own
  ['setDynamicIndicator', { indicator: false, extendTimer: false }],
  ['removeDynamicIndicator', { indicator: false, extendTimer: false }],
  ['extendDynamicIndicator', { extendTimer: false }],
  // Rooms are created only by a client that can also open them; closing stands alone
  ['createBreakoutRooms', { createRooms: false }],
  ['openBreakoutRooms', { createRooms: false }],
  ['closeBreakoutRooms', { closeRooms: false }],
  ['getRTMSStatus', { rtmsStatus: false }],
  ['onRTMSStatusChange', { rtmsStatus: false }],
  ['sendAppInvitationToAllParticipants', { invitation: false }],
  ['setEmojiReaction', { reaction: false }],
  ['toggleParticipantMediaAudio', NO_AUDIO],
  // Muting everyone needs no list of people
  ['getMeetingParticipants', { mute: false }],
  ['openUrl', { openUrl: false }],
  ['promptShareScreen', { shareScreen: false }],
  // Closing the notes for everyone needs both: nothing is closed that this panel could not have opened
  ['startCollaborate', { collaborate: false, endCollaborate: false }],
  ['endCollaborate', { endCollaborate: false }],
  ['stopShareScreen', { stopShare: false }],
  // Without the event the share can still be stopped; the panel is only not told that one runs
  ['onShareScreen', {}],
  // Without the event the view can still be shared; the panel is only not told when Zoom stops it
  ['shareApp', { shareApp: false, shareAppEvent: false }],
  ['onShareApp', { shareAppEvent: false }],
])('%s accepted at config but listed in unsupportedApis is not supported', async (api, lost) => {
  expect(await configured({ unsupportedApis: [api] })).toEqual({ ...ALL, ...lost });
  // Zoom accepted the first, largest set: nothing was asked again
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(1);
});

test('an API of another tier in the list takes nothing away', async () => {
  expect(await configured({ unsupportedApis: ['joinCollaborate', 'runRenderingContext'] })).toEqual(ALL);
});

test.each([
  ['no list', undefined],
  ['a list that is not one', 'sendMessageToChat'],
  ['entries that are not names', [null, 7, { name: 'sendMessageToChat' }]],
])('an answer with %s is read as nothing unsupported', async (_name, unsupportedApis) => {
  window.zoomSdk = createZoomSdk();
  window.zoomSdk.config.mockImplementation(async () => ({ clientVersion: '6.6.0', unsupportedApis }));
  render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
  await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
  expect(zoom.chatSupported).toBe(true);
  expect(zoom.waitingRoomSupported).toBe(true);
});

// --- An API refused at config ------------------------------------------------------
//
// Zoom may refuse the whole request when one name in it is not available: an
// older client, or an app whose Marketplace page does not list that API yet.
// The panel then asks group by group (lib/sdkCapabilities.js) and loses only
// the group the refused API is in.

test.each([
  ['getWaitingRoomParticipants', { waitingRoom: false }],
  ['admitParticipantFromWaitingRoom', { waitingRoom: false }],
  ['promptShareScreen', { shareScreen: false }],
  ['setEmojiReaction', { reaction: false }],
  ['toggleParticipantMediaAudio', NO_AUDIO],
  ['getMeetingParticipants', { mute: false }],
  ['sendMessageToChat', { chat: false }],
  ['openUrl', { openUrl: false }],
  ['sendAppInvitationToAllParticipants', { invitation: false }],
  ['startCollaborate', { collaborate: false, endCollaborate: false }],
  ['endCollaborate', { endCollaborate: false }],
  // The view can still be shared without the event; the panel is only not told when Zoom stops it
  ['shareApp', { shareApp: false, shareAppEvent: false }],
  ['onShareApp', { shareAppEvent: false }],
  ['stopShareScreen', { stopShare: false }],
  ['onShareScreen', {}],
  // The indicator is never set where it cannot be taken down, and a timer that cannot be set is not extended
  ['setDynamicIndicator', { indicator: false, extendTimer: false }],
  ['removeDynamicIndicator', { indicator: false, extendTimer: false }],
  ['extendDynamicIndicator', { extendTimer: false }],
  // Rooms are created only where they can be opened; closing stands alone
  ['createBreakoutRooms', { createRooms: false }],
  ['openBreakoutRooms', { createRooms: false }],
  ['closeBreakoutRooms', { closeRooms: false }],
  ['getRTMSStatus', { rtmsStatus: false }],
  ['onRTMSStatusChange', { rtmsStatus: false }],
  // Asked for and called nowhere: nothing the panel offers goes with them
  ['runRenderingContext', {}],
  ['joinCollaborate', {}],
])('%s refused at config: only what needs it is lost, although the client object has the method', async (api, lost) => {
  const flags = await configured({ refusedApis: [api] });
  expect(flags).toEqual({ ...ALL, ...lost });
  expect(window.zoomSdk.config.mock.calls.length).toBeGreaterThan(1);
  // Zoom is left configured with exactly what it took: everything but the refused API's group
  const group = CAPABILITY_GROUPS.find((names) => names.includes(api));
  expect(lastCapabilities()).toEqual(ALL_CAPABILITIES.filter((name) => !group.includes(name)));
});

test('several APIs refused at once: each takes its own group and nothing else', async () => {
  const flags = await configured({ refusedApis: ['setEmojiReaction', 'toggleParticipantMediaAudio'], waitingRoomRefused: true });
  expect(flags).toEqual({ ...ALL, reaction: false, ...NO_AUDIO, waitingRoom: false });
});

// The published app on 2026-12-15, before the new version's review: thirteen of
// the APIs this panel asks for were not on its Marketplace page
const NOT_LISTED_YET = [
  'onRunningContextChange', 'onMyUserContextChange', 'getRTMSStatus', 'onRTMSStatusChange', 'removeDynamicIndicator',
  'sendAppInvitationToAllParticipants', 'sendAppInvitation', 'showAppInvitationDialog', 'onSendAppInvitation',
  'joinCollaborate', 'leaveCollaborate', 'onCollaborateChange', 'runRenderingContext',
];

test('an app whose Marketplace page lacks the newer APIs still runs: the stream, the chat, the meeting controls and Collaborate stay', async () => {
  const flags = await configured({ refusedApis: NOT_LISTED_YET });
  expect(flags).toEqual({ ...ALL, rtmsStatus: false, indicator: false, extendTimer: false, invitation: false });
  const asked = lastCapabilities();
  NOT_LISTED_YET.forEach((name) => expect(asked).not.toContain(name));
  // The stream is still started, through callZoomApi (MeetingContext)
  expect(asked).toEqual(expect.arrayContaining(['startRTMS', 'stopRTMS', 'pauseRTMS', 'resumeRTMS', 'getAppContext']));
  // setDynamicIndicator went with the API that takes the indicator down
  expect(asked).not.toContain('setDynamicIndicator');
  expect(window.zoomSdk.config.mock.calls.length).toBeLessThanOrEqual(40);
});

test('what Zoom gave the panel is remembered: the next time it opens, two calls and no asking group by group', async () => {
  const first = await configured({ refusedApis: NOT_LISTED_YET });
  const given = lastCapabilities();
  window.zoomSdk = undefined;
  cleanup();
  const again = await configured({ refusedApis: NOT_LISTED_YET });
  expect(again).toEqual(first);
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(2);
  expect(lastCapabilities()).toEqual(given);
});

test('once Zoom takes everything, nothing is remembered: the app\'s new version went live', async () => {
  await configured({ refusedApis: NOT_LISTED_YET });
  window.zoomSdk = undefined;
  cleanup();
  expect(await configured()).toEqual(ALL);
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(1);
  expect(window.localStorage.getItem('arlo-sdk-capabilities')).toBeNull();
});

test('a client that takes the base set only: the panel is configured and offers nothing that needs more', async () => {
  const flags = await configured({ refusedApis: CAPABILITY_GROUPS.flat() });
  expect(flags).toEqual(Object.fromEntries(Object.keys(ALL).map((key) => [key, false])));
  expect(lastCapabilities()).toEqual([...BASE_CAPABILITIES]);
  expect(zoom.sdkError).toBeNull();
});

test('a client that refuses the base set too cannot run the panel: that is the error shown', async () => {
  window.zoomSdk = createZoomSdk({ refusedApis: ['getAppContext'] });
  render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
  await waitFor(() => expect(zoom.sdkError).toBe('An API in the capabilities is not supported by this client'));
  expect(zoom.sdkConfigured).toBe(false);
});




test('a client object without shareApp does not support it, whatever config said; without onShareApp only the event is missing', async () => {
  window.zoomSdk = createZoomSdk();
  delete window.zoomSdk.shareApp;
  render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
  await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
  expect(zoom.shareAppSupported).toBe(false);
  expect(zoom.shareAppEventSupported).toBe(false);
});


test('a client object without the meeting controls\' methods does not support them, whatever config said', async () => {
  window.zoomSdk = createZoomSdk();
  delete window.zoomSdk.extendDynamicIndicator;
  delete window.zoomSdk.openBreakoutRooms;
  delete window.zoomSdk.closeBreakoutRooms;
  render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
  await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
  expect(zoom.extendTimerSupported).toBe(false);
  expect(zoom.createRoomsSupported).toBe(false);
  expect(zoom.closeRoomsSupported).toBe(false);
  expect(zoom.muteEveryoneSupported).toBe(true);
  expect(zoom.dynamicIndicatorSupported).toBe(true);
});

test('an API that is never called is never asked for: a client that refuses it must not lose what is', async () => {
  await configured();
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(1);
  for (const call of window.zoomSdk.config.mock.calls) {
    expect(call[0].capabilities).not.toContain('getEmojiConfiguration');
    expect(call[0].capabilities).not.toContain('shareComputerAudio');
    // Rooms are created and opened as they are: nothing is configured, listed or listened to
    for (const name of ['configureBreakoutRooms', 'getBreakoutRoomList', 'onBreakoutRoomChange', 'onExtendDynamicIndicator']) {
      expect(call[0].capabilities).not.toContain(name);
    }
  }
  resetHarness();
  // also in none of the smaller sets
  await configured({ refusedApis: ['toggleParticipantMediaAudio'] });
  expect(window.zoomSdk.config.mock.calls.length).toBeGreaterThan(1);
  for (const call of window.zoomSdk.config.mock.calls) {
    expect(call[0].capabilities).not.toContain('getEmojiConfiguration');
    expect(call[0].capabilities).not.toContain('shareComputerAudio');
  }
});

test('the first set asked for has the reaction and participant-audio APIs', async () => {
  await configured();
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(1);
  expect(lastCapabilities()).toEqual(expect.arrayContaining([
    'setEmojiReaction', 'toggleParticipantMediaAudio', 'getMeetingParticipants',
    'sendAppInvitationToAllParticipants', 'getWaitingRoomParticipants',
  ]));
});





test('a client object without the methods does not support them, whatever config said', async () => {
  window.zoomSdk = createZoomSdk();
  delete window.zoomSdk.setEmojiReaction;
  delete window.zoomSdk.toggleParticipantMediaAudio;
  delete window.zoomSdk.sendAppInvitationToAllParticipants;
  delete window.zoomSdk.openUrl;
  delete window.zoomSdk.promptShareScreen;
  render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
  await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
  expect(zoom.reactionSupported).toBe(false);
  expect(zoom.muteSupported).toBe(false);
  expect(zoom.invitationSupported).toBe(false);
  expect(zoom.openUrlSupported).toBe(false);
  expect(zoom.shareScreenSupported).toBe(false);
});

// --- Without the two context events ---------------------------------------------------
//
// An app whose Marketplace page does not list onRunningContextChange or
// onMyUserContextChange is not told when its context or its user changes. The
// panel then asks Zoom every ten seconds.

describe('where Zoom does not give the panel its context events', () => {
  beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());
  const tick = () => act(async () => { await vi.advanceTimersByTimeAsync(10000); });

  test('leaving the meeting is noticed by asking: no listener is registered for the event', async () => {
    window.zoomSdk = createZoomSdk({ refusedApis: ['onRunningContextChange'] });
    const listen = vi.spyOn(window.zoomSdk, 'onRunningContextChange');
    render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
    await waitFor(() => expect(zoom.runningContext).toBe('inMeeting'));
    await waitFor(() => expect(zoom.meetingContext?.meetingUUID).toBe(MEETING));
    expect(listen).not.toHaveBeenCalled();
    window.zoomSdk.runningContext = 'inMainClient';
    await tick();
    await waitFor(() => expect(zoom.runningContext).toBe('inMainClient'));
    expect(zoom.meetingContext).toBeNull();
  });

  test('a guest who signs in is noticed by asking, and Zoom is configured again with the same set', async () => {
    window.zoomSdk = createZoomSdk({ status: 'unauthenticated', refusedApis: ['onMyUserContextChange'] });
    const listen = vi.spyOn(window.zoomSdk, 'onMyUserContextChange');
    render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
    await waitFor(() => expect(zoom.isGuest).toBe(true));
    expect(listen).not.toHaveBeenCalled();
    const given = lastCapabilities();
    const calls = window.zoomSdk.config.mock.calls.length;
    await tick();
    // Nothing changed: nothing is done
    expect(window.zoomSdk.config).toHaveBeenCalledTimes(calls);
    window.zoomSdk.getUserContext.mockImplementation(async () => ({ status: 'authorized', role: 'host' }));
    await tick();
    await waitFor(() => expect(zoom.isGuest).toBe(false));
    expect(window.zoomSdk.config).toHaveBeenCalledTimes(calls + 1);
    expect(lastCapabilities()).toEqual(given);
  });

  test('with both events given, Zoom is not asked on a timer', async () => {
    window.zoomSdk = createZoomSdk();
    render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
    await waitFor(() => expect(zoom.runningContext).toBe('inMeeting'));
    await waitFor(() => expect(zoom.userContext).not.toBeNull());
    const asked = window.zoomSdk.getRunningContext.mock.calls.length + window.zoomSdk.getUserContext.mock.calls.length;
    await tick();
    await tick();
    expect(window.zoomSdk.getRunningContext.mock.calls.length + window.zoomSdk.getUserContext.mock.calls.length).toBe(asked);
  });

  test('a provider that went away stops asking', async () => {
    window.zoomSdk = createZoomSdk({ refusedApis: ['onRunningContextChange', 'onMyUserContextChange'] });
    const view = render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
    await waitFor(() => expect(zoom.runningContext).toBe('inMeeting'));
    await tick();
    view.unmount();
    const asked = window.zoomSdk.getRunningContext.mock.calls.length + window.zoomSdk.getUserContext.mock.calls.length;
    await tick();
    expect(window.zoomSdk.getRunningContext.mock.calls.length + window.zoomSdk.getUserContext.mock.calls.length).toBe(asked);
  });
});

// --- Collaborate mode: the running context ---------------------------------------

async function started(options) {
  window.zoomSdk = createZoomSdk(options);
  render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
  await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
  await waitFor(() => expect(zoom.runningContext).not.toBeNull());
  return window.zoomSdk;
}
const fire = (sdk, event, payload) => act(async () => { sdk.emit(event, payload); });

test('in a meeting\'s side panel: in a meeting, not in Collaborate', async () => {
  await started();
  expect([zoom.runningContext, zoom.inCollaborate]).toEqual(['inMeeting', false]);
  await waitFor(() => expect(zoom.meetingContext?.meetingUUID).toBe(MEETING));
});

test('an app that starts in Collaborate is in a meeting, with the meeting\'s id, and says it is in Collaborate', async () => {
  await started({ runningContext: 'inCollaborate' });
  expect([zoom.runningContext, zoom.inCollaborate]).toEqual(['inMeeting', true]);
  await waitFor(() => expect(zoom.meetingContext?.meetingUUID).toBe(MEETING));
  expect(zoom.isGuest).toBe(false);
});

test('onCollaborateChange carries no state: the running context is read again, each time', async () => {
  const sdk = await started();
  await waitFor(() => expect(zoom.meetingContext?.meetingUUID).toBe(MEETING));
  const reads = sdk.getRunningContext.mock.calls.length;
  sdk.runningContext = 'inCollaborate';
  await fire(sdk, 'onCollaborateChange', { action: 'start', timestamp: 1 });
  await waitFor(() => expect(zoom.inCollaborate).toBe(true));
  expect(sdk.getRunningContext.mock.calls.length).toBe(reads + 1);
  // still the same meeting for everything else in the panel
  expect(zoom.runningContext).toBe('inMeeting');
  expect(zoom.meetingContext?.meetingUUID).toBe(MEETING);

  sdk.runningContext = 'inMeeting';
  await fire(sdk, 'onCollaborateChange', undefined);
  await waitFor(() => expect(zoom.inCollaborate).toBe(false));
  expect([zoom.runningContext, zoom.meetingContext?.meetingUUID]).toEqual(['inMeeting', MEETING]);
});

test('onRunningContextChange into and out of Collaborate keeps the meeting', async () => {
  const sdk = await started();
  await waitFor(() => expect(zoom.meetingContext?.meetingUUID).toBe(MEETING));
  await fire(sdk, 'onRunningContextChange', { runningContext: 'inCollaborate' });
  await waitFor(() => expect(zoom.inCollaborate).toBe(true));
  expect([zoom.runningContext, zoom.meetingContext?.meetingUUID]).toEqual(['inMeeting', MEETING]);
  await fire(sdk, 'onRunningContextChange', { runningContext: 'inMeeting' });
  await waitFor(() => expect(zoom.inCollaborate).toBe(false));
  expect(zoom.meetingContext?.meetingUUID).toBe(MEETING);
  // out of the meeting altogether: no meeting, as before
  await fire(sdk, 'onRunningContextChange', { runningContext: 'inMainClient' });
  await waitFor(() => expect(zoom.meetingContext).toBeNull());
  expect([zoom.runningContext, zoom.inCollaborate]).toEqual(['inMainClient', false]);
});

test('Zoom does not answer for the meeting while in Collaborate: the meeting the panel was in is kept', async () => {
  const sdk = await started();
  await waitFor(() => expect(zoom.meetingContext?.meetingUUID).toBe(MEETING));
  sdk.getMeetingUUID.mockImplementation(async () => { throw new Error('not in this context'); });
  sdk.getMeetingContext.mockImplementation(async () => { throw new Error('not in this context'); });
  await fire(sdk, 'onRunningContextChange', { runningContext: 'inCollaborate' });
  await waitFor(() => expect(zoom.inCollaborate).toBe(true));
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
  expect(zoom.meetingContext?.meetingUUID).toBe(MEETING);
});

test('a re-read that fails, or answers nothing usable, changes nothing', async () => {
  const sdk = await started();
  sdk.getRunningContext.mockImplementation(async () => { throw new Error('no'); });
  await fire(sdk, 'onCollaborateChange', {});
  sdk.getRunningContext.mockImplementation(async () => ({ context: 7 }));
  await fire(sdk, 'onCollaborateChange', {});
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
  expect([zoom.runningContext, zoom.inCollaborate]).toEqual(['inMeeting', false]);
});

test('a client that did not take onCollaborateChange is not listened to for it', async () => {
  const sdk = await started({ unsupportedApis: ['onCollaborateChange'] });
  const reads = sdk.getRunningContext.mock.calls.length;
  sdk.runningContext = 'inCollaborate';
  await fire(sdk, 'onCollaborateChange', {});
  await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 20); }); });
  expect(sdk.getRunningContext.mock.calls.length).toBe(reads);
  expect(zoom.inCollaborate).toBe(false);
});

describe('whether this person shares their screen', () => {
  const ME = 'PARTICIPANT-UUID-1';
  const share = (action, participantUUID = ME) => ({ participantUUID, timestamp: 1655142791, action, withSound: false });
  async function inMeeting(options) {
    window.zoomSdk = createZoomSdk(options);
    render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
    await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
    await waitFor(() => expect(zoom.userContext?.participantUUID).toBe(ME));
    return window.zoomSdk;
  }


  test('not known before Zoom says so; this person\'s own start and stop are followed', async () => {
    const sdk = await inMeeting();
    expect(zoom.sharingScreen).toBe(false);
    await fire(sdk, 'onShareScreen', share('start'));
    expect(zoom.sharingScreen).toBe(true);
    await fire(sdk, 'onShareScreen', share('stop'));
    expect(zoom.sharingScreen).toBe(false);
  });

  test('someone else\'s share is not this person\'s; their start is taken to end this person\'s, their stop changes nothing', async () => {
    const sdk = await inMeeting();
    await fire(sdk, 'onShareScreen', share('start', 'SOMEONE-ELSE'));
    expect(zoom.sharingScreen).toBe(false);
    await fire(sdk, 'onShareScreen', share('start'));
    await fire(sdk, 'onShareScreen', share('stop', 'SOMEONE-ELSE'));
    expect(zoom.sharingScreen).toBe(true);
    await fire(sdk, 'onShareScreen', share('start', 'SOMEONE-ELSE'));
    expect(zoom.sharingScreen).toBe(false);
  });

  test('an event that is not the documented shape changes nothing', async () => {
    const sdk = await inMeeting();
    for (const payload of ['start', null, {}, { action: 'start' }, share('started'), share('start', 7), [share('start')]]) {
      await fire(sdk, 'onShareScreen', payload);
      expect(zoom.sharingScreen).toBe(false);
    }
    await fire(sdk, 'onShareScreen', share('start'));
    for (const payload of ['stop', null, { action: 'stop' }, share('stopped')]) {
      await fire(sdk, 'onShareScreen', payload);
      expect(zoom.sharingScreen).toBe(true);
    }
  });

  test('the panel that stopped the share itself says so, without waiting for Zoom\'s word; leaving the meeting ends it too', async () => {
    const sdk = await inMeeting();
    await fire(sdk, 'onShareScreen', share('start'));
    expect(zoom.sharingScreen).toBe(true);
    await act(async () => { zoom.noteScreenShareStopped(); });
    expect(zoom.sharingScreen).toBe(false);
    await fire(sdk, 'onShareScreen', share('start'));
    expect(zoom.sharingScreen).toBe(true);
    await fire(sdk, 'onRunningContextChange', { runningContext: 'inMainClient' });
    await waitFor(() => expect(zoom.sharingScreen).toBe(false));
  });

  test('without the event, or without knowing who this person is in the meeting, no share is taken to be theirs', async () => {
    const without = await inMeeting({ unsupportedApis: ['onShareScreen'] });
    await fire(without, 'onShareScreen', share('start'));
    expect(zoom.sharingScreen).toBe(false);
    expect(zoom.stopShareSupported).toBe(true);
    resetHarness();
    window.zoomSdk = createZoomSdk({ participantUUID: null });
    render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
    await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
    await waitFor(() => expect(zoom.userContext?.status).toBe('authorized'));
    await fire(window.zoomSdk, 'onShareScreen', share('start'));
    await fire(window.zoomSdk, 'onShareScreen', share('start', null));
    expect(zoom.sharingScreen).toBe(false);
  });
});
