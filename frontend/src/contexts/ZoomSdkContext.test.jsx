import React from 'react';
import { render, waitFor, act } from '@testing-library/react';
import { createZoomSdk, resetHarness, MEETING } from '../test/harness';
import { ZoomSdkProvider, useZoomSdk } from './ZoomSdkContext';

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
// The meeting controls of 2026-12-04 are the two tiers asked for last: the breakout rooms, which go first, and
// more time for a timer, which goes after them. Muting everyone is in neither: it needs toggleParticipantMediaAudio only
const NO_ROOMS = { createRooms: false, closeRooms: false };
const NO_CONTROLS = { extendTimer: false, ...NO_ROOMS };
// The app share is the tier before it, and stopping a screen share (stopShareScreen, onShareScreen) is asked for in it
const NO_SHARE_APP = { shareApp: false, shareAppEvent: false, stopShare: false, ...NO_CONTROLS };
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

test('the waiting-room APIs refused at config: a smaller set is asked for, and they are not supported although the methods exist', async () => {
  const flags = await configured({ waitingRoomRefused: true });
  expect(typeof window.zoomSdk.getWaitingRoomParticipants).toBe('function');
  // The tiers added after the waiting room are in every set that has it, so they go too
  expect(flags).toEqual({ ...ALL, waitingRoom: false, reaction: false, ...NO_AUDIO, shareScreen: false, ...NO_SHARE_APP });
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(7);
});

test('the share dialog\'s API is asked for with the reactions, in one set of theirs: no set of its own', async () => {
  await configured();
  expect(lastCapabilities()).toEqual(expect.arrayContaining(['openUrl', 'promptShareScreen', 'setEmojiReaction']));
  resetHarness();
  // Refused: the two sets without the meeting controls and the one without the app share, then one smaller; the reactions go with it, everything before stays
  const flags = await configured({ refusedApis: ['promptShareScreen'] });
  expect(typeof window.zoomSdk.promptShareScreen).toBe('function');
  expect(flags).toEqual({ ...ALL, reaction: false, shareScreen: false, ...NO_SHARE_APP });
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(5);
  expect(lastCapabilities()).toContain('toggleParticipantMediaAudio');
  expect(lastCapabilities()).not.toContain('promptShareScreen');
});

test('sharing Arlo\'s own view is a tier of its own: refused at config, the meeting controls asked for after it go too, and every tier before stays', async () => {
  await configured();
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(1);
  expect(lastCapabilities()).toEqual(expect.arrayContaining(['shareApp', 'onShareApp']));
  resetHarness();
  for (const refused of ['shareApp', 'onShareApp']) {
    const flags = await configured({ refusedApis: [refused] });
    expect(typeof window.zoomSdk.shareApp).toBe('function');
    expect(flags).toEqual({ ...ALL, ...NO_SHARE_APP });
    expect(window.zoomSdk.config).toHaveBeenCalledTimes(4);
    expect(lastCapabilities()).not.toContain('shareApp');
    expect(lastCapabilities()).not.toContain('onShareApp');
    expect(lastCapabilities()).toEqual(expect.arrayContaining(['promptShareScreen', 'setEmojiReaction', 'toggleParticipantMediaAudio']));
    resetHarness();
  }
});

test('a client object without shareApp does not support it, whatever config said; without onShareApp only the event is missing', async () => {
  window.zoomSdk = createZoomSdk();
  delete window.zoomSdk.shareApp;
  render(<ZoomSdkProvider><Probe /></ZoomSdkProvider>);
  await waitFor(() => expect(zoom.sdkConfigured).toBe(true));
  expect(zoom.shareAppSupported).toBe(false);
  expect(zoom.shareAppEventSupported).toBe(false);
});

test('the meeting controls are two tiers: the breakout rooms go first, and an app without them keeps more time for a timer', async () => {
  await configured();
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(1);
  // The names as Zoom's `Apis` type has them (read 2026-12-04, @zoom/appssdk v0.16.43)
  const rooms = ['createBreakoutRooms', 'openBreakoutRooms', 'closeBreakoutRooms'];
  const asked = ['extendDynamicIndicator', ...rooms];
  expect(lastCapabilities()).toEqual(expect.arrayContaining(asked));
  expect(lastCapabilities().slice(-4)).toEqual(asked);
  resetHarness();
  // A breakout API refused at config: one smaller set, without the three, and the timer's extension stays
  for (const refused of rooms) {
    const flags = await configured({ refusedApis: [refused] });
    expect(typeof window.zoomSdk[refused]).toBe('function');
    expect(flags).toEqual({ ...ALL, ...NO_ROOMS });
    expect(window.zoomSdk.config).toHaveBeenCalledTimes(2);
    rooms.forEach((name) => expect(lastCapabilities()).not.toContain(name));
    expect(lastCapabilities().at(-1)).toBe('extendDynamicIndicator');
    expect(lastCapabilities()).toEqual(expect.arrayContaining(['shareApp', 'stopShareScreen', 'toggleParticipantMediaAudio', 'setDynamicIndicator']));
    resetHarness();
  }
  // The extension refused: the rooms were asked for with it and go too; two smaller sets, and every other tier stays
  const flags = await configured({ refusedApis: ['extendDynamicIndicator'] });
  expect(typeof window.zoomSdk.extendDynamicIndicator).toBe('function');
  expect(flags).toEqual({ ...ALL, ...NO_CONTROLS });
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(3);
  asked.forEach((name) => expect(lastCapabilities()).not.toContain(name));
  expect(lastCapabilities()).toEqual(expect.arrayContaining(['shareApp', 'stopShareScreen', 'toggleParticipantMediaAudio', 'setDynamicIndicator']));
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

test('the reaction APIs refused at config: four smaller sets, and everything before them stays, muting too', async () => {
  const flags = await configured({ refusedApis: ['setEmojiReaction'] });
  expect(typeof window.zoomSdk.setEmojiReaction).toBe('function');
  expect(flags).toEqual({ ...ALL, reaction: false, shareScreen: false, ...NO_SHARE_APP });
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(5);
  expect(lastCapabilities()).toContain('toggleParticipantMediaAudio');
  expect(lastCapabilities()).not.toContain('setEmojiReaction');
});

test('the participant-audio API refused at config: five smaller sets, reactions go with it, the waiting room stays', async () => {
  const flags = await configured({ refusedApis: ['toggleParticipantMediaAudio'] });
  expect(typeof window.zoomSdk.toggleParticipantMediaAudio).toBe('function');
  expect(flags).toEqual({ ...ALL, reaction: false, ...NO_AUDIO, shareScreen: false, ...NO_SHARE_APP });
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(6);
  expect(lastCapabilities()).toContain('getWaitingRoomParticipants');
});

test('both new tiers and the waiting room refused: what the client had before is kept', async () => {
  const flags = await configured({ refusedApis: ['setEmojiReaction', 'toggleParticipantMediaAudio'], waitingRoomRefused: true });
  expect(flags).toEqual({ ...ALL, reaction: false, ...NO_AUDIO, waitingRoom: false, shareScreen: false, ...NO_SHARE_APP });
  expect(window.zoomSdk.config).toHaveBeenCalledTimes(7);
});

test('a client that takes the core set only: every set is tried once, largest first, and nothing optional is supported', async () => {
  const flags = await configured({ refusedApis: ['getMeetingParticipants'] });
  expect(flags).toEqual({
    chat: true, waitingRoom: false, indicator: false, rtmsStatus: false, invitation: false, reaction: false, ...NO_AUDIO,
    openUrl: true, shareScreen: false, collaborate: false, endCollaborate: false, ...NO_SHARE_APP,
  });
  const sizes = window.zoomSdk.config.mock.calls.map(([options]) => options.capabilities.length);
  expect(sizes).toHaveLength(10);
  expect(sizes).toEqual([...sizes].sort((a, b) => b - a));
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

  test('asked for with the app share, in one set of theirs: no set of its own, and refused at config it takes only that tier', async () => {
    await configured();
    expect(window.zoomSdk.config).toHaveBeenCalledTimes(1);
    expect(lastCapabilities()).toEqual(expect.arrayContaining(['stopShareScreen', 'onShareScreen', 'shareApp']));
    resetHarness();
    for (const refused of ['stopShareScreen', 'onShareScreen']) {
      const flags = await configured({ refusedApis: [refused] });
      expect(flags).toEqual({ ...ALL, ...NO_SHARE_APP });
      expect(window.zoomSdk.config).toHaveBeenCalledTimes(4);
      expect(lastCapabilities()).not.toContain('stopShareScreen');
      expect(lastCapabilities()).not.toContain('onShareScreen');
      expect(zoom.sharingScreen).toBe(false);
      resetHarness();
    }
  });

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
