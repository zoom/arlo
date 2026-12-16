import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import { resolveUserStatus } from '../lib/userStatus';
import { isInCollaborate, meetingRunningContext, readRunningContext } from '../lib/collaborate';
import { sharingScreenAfter } from '../lib/screenShare';
import { negotiateCapabilities, rememberedCapabilities } from '../lib/sdkCapabilities';

const ZoomSdkContext = createContext();

// What the panel asks Zoom for, and how it finds out what it is given:
// lib/sdkCapabilities.js
const WAITING_ROOM_CAPABILITIES = ['getWaitingRoomParticipants', 'admitParticipantFromWaitingRoom'];

// Where Zoom does not tell the panel that its context or its user changed (an
// app whose Marketplace page does not list the two events yet), Zoom is asked.
const CONTEXT_POLL_MS = 10000;

// Check if running outside Zoom - evaluated dynamically
const checkIsTestMode = () => !window.zoomSdk || window.location.search.includes('test=true');

// Legacy export for backwards compatibility
export const isTestMode = checkIsTestMode();

export function ZoomSdkProvider({ children }) {
  // Use state for isTestMode so it can update after SDK loads
  const initialTestMode = checkIsTestMode();
  console.log('ZoomSdkProvider init:', {
    initialTestMode,
    zoomSdkAvailable: !!window.zoomSdk,
    hasTestParam: window.location.search.includes('test=true')
  });

  const [isTestModeState, setIsTestModeState] = useState(initialTestMode);
  const [sdkConfigured, setSdkConfigured] = useState(initialTestMode);
  const [sdkError, setSdkError] = useState(null);
  // The running context as Zoom gives it. What the panel reads (`runningContext`
  // below) says 'inMeeting' for Collaborate too: Collaborate is in a meeting
  // (lib/collaborate.js); `inCollaborate` says which of the two it is
  const [zoomRunningContext, setRunningContext] = useState(initialTestMode ? 'test' : null);
  const runningContext = meetingRunningContext(zoomRunningContext);
  const inCollaborate = isInCollaborate(zoomRunningContext);
  const [meetingContext, setMeetingContext] = useState(null);
  const [userContext, setUserContext] = useState(null);
  // "Accepted" below: asked for in the set Zoom took, and not in the answer's `unsupportedApis`
  // true once zoomSdk.config() accepted getRTMSStatus + onRTMSStatusChange
  const [rtmsStatusSupported, setRtmsStatusSupported] = useState(false);
  // true once zoomSdk.config() accepted setDynamicIndicator + removeDynamicIndicator
  const [dynamicIndicatorSupported, setDynamicIndicatorSupported] = useState(false);
  // true once zoomSdk.config() accepted sendMessageToChat and the client has the method
  const [chatSupported, setChatSupported] = useState(false);
  // true once zoomSdk.config() accepted the waiting-room APIs and the client has the methods
  const [waitingRoomSupported, setWaitingRoomSupported] = useState(false);
  // The same for sendAppInvitationToAllParticipants, for setEmojiReaction, and for
  // toggleParticipantMediaAudio with getMeetingParticipants
  const [invitationSupported, setInvitationSupported] = useState(false);
  const [reactionSupported, setReactionSupported] = useState(false);
  const [muteSupported, setMuteSupported] = useState(false);
  // The same for openUrl (in the core set) and for promptShareScreen
  const [openUrlSupported, setOpenUrlSupported] = useState(false);
  const [shareScreenSupported, setShareScreenSupported] = useState(false);
  // The same for startCollaborate: Arlo's notes opened for everyone (lib/collaborate.js).
  // That Zoom took the API does not say Collaborate is switched on for the app
  // in Marketplace: that is only known when it is started
  const [collaborateSupported, setCollaborateSupported] = useState(false);
  // The same for shareApp (Arlo's view shared as a screen: lib/shareIssue.js),
  // and for its event, without which the panel is not told that Zoom stopped the share
  const [shareAppSupported, setShareAppSupported] = useState(false);
  const [shareAppEventSupported, setShareAppEventSupported] = useState(false);
  // The same for endCollaborate, beside startCollaborate: closing the notes for everyone again
  const [endCollaborateSupported, setEndCollaborateSupported] = useState(false);
  // The same for stopShareScreen: ending this person's own screen share
  const [stopShareSupported, setStopShareSupported] = useState(false);
  // The same for toggleParticipantMediaAudio alone (muting everyone needs no
  // list of people), for extendDynamicIndicator beside the indicator's own two
  // (more time for a timer), for createBreakoutRooms with openBreakoutRooms
  // (rooms are created only where they can be opened), and for closeBreakoutRooms
  const [muteEveryoneSupported, setMuteEveryoneSupported] = useState(false);
  const [extendTimerSupported, setExtendTimerSupported] = useState(false);
  const [createRoomsSupported, setCreateRoomsSupported] = useState(false);
  const [closeRoomsSupported, setCloseRoomsSupported] = useState(false);
  // Whether this person shares their screen, as far as Zoom's onShareScreen
  // told this panel (lib/screenShare.js, with what is guessed there). false
  // is "not known": a share that began before the panel loaded is not seen
  const [sharingScreen, setSharingScreen] = useState(false);
  // The panel ended the share itself (Arlo's `stop_screen_share`): known at once
  const noteScreenShareStopped = useCallback(() => setSharingScreen(false), []);
  // null = SDK not loaded yet, true = guest, false = authorized user
  const [isGuest, setIsGuest] = useState(initialTestMode ? false : null);

  useEffect(() => {
    // Re-check if SDK is available now (might have loaded after initial render)
    const sdkAvailable = !!window.zoomSdk;
    const testModeNow = !sdkAvailable || window.location.search.includes('test=true');

    console.log('useEffect check:', { testModeNow, isTestModeState, sdkAvailable });
    if (!testModeNow && isTestModeState) {
      // SDK became available - update state
      console.log('SDK detected after initial render - updating isTestModeState to false');
      setIsTestModeState(false);
    }

    if (testModeNow) {
      console.log('Running in test mode (outside Zoom)');
      return;
    }

    const zoomSdk = window.zoomSdk;
    // Set when the provider goes away: nothing is started after it, and what runs on a timer stops
    let cancelled = false;
    const timers = [];
    const every = (ms, run) => {
      if (cancelled) return;
      timers.push(setInterval(() => { if (!cancelled) run(); }, ms));
    };

    async function configureSdk() {
      try {
        // Everything is asked for once. A client or a Marketplace app that
        // refuses it is asked group by group, and the panel runs with what
        // it is given (lib/sdkCapabilities.js)
        let storage = null;
        try {
          storage = window.localStorage;
        } catch {
          // a webview without storage: nothing is remembered
        }
        const negotiated = await negotiateCapabilities(
          (capabilities) => zoomSdk.config({ capabilities, version: '0.16.0' }),
          { remembered: storage ? rememberedCapabilities(storage) : null },
        );
        const configResponse = negotiated.response;
        const acceptedCapabilities = negotiated.accepted;
        if (cancelled) return;
        if (negotiated.refused.length > 0) {
          // API names of the panel's own list only: nothing of a person or a meeting
          console.warn(`[capabilities] Zoom refused ${negotiated.refused.length} of the APIs asked for, after ${negotiated.attempts} config calls. Not available:`, negotiated.refused.join(', '));
        }

        console.log('SDK Configured:', configResponse);
        // Zoom can accept the configuration and still say it lacks some of the
        // APIs asked for (ConfigResponse `unsupportedApis`, a list of API
        // names): those are not there, whatever the client object has.
        const unsupportedApis = new Set(
          (Array.isArray(configResponse?.unsupportedApis) ? configResponse.unsupportedApis : [])
            .filter((name) => typeof name === 'string'),
        );
        /** Asked for, accepted, and not listed as unsupported. */
        const granted = (name) => acceptedCapabilities.includes(name) && !unsupportedApis.has(name);
        const rtmsApisAccepted = granted('onRTMSStatusChange') && granted('getRTMSStatus');
        // If this prints false, the client sends Arlo no RTMS status at all
        console.log('RTMS SDK APIs (start/stop/pause/resume/status) accepted by this client:', rtmsApisAccepted);
        setRtmsStatusSupported(rtmsApisAccepted);
        const indicatorAccepted = granted('setDynamicIndicator') && granted('removeDynamicIndicator')
          && typeof zoomSdk.setDynamicIndicator === 'function'
          && typeof zoomSdk.removeDynamicIndicator === 'function';
        console.log('[indicator] APIs accepted by this client:', indicatorAccepted, {
          requested: acceptedCapabilities.includes('setDynamicIndicator'),
          granted: granted('setDynamicIndicator') && granted('removeDynamicIndicator'),
          setMethod: typeof zoomSdk.setDynamicIndicator,
          removeMethod: typeof zoomSdk.removeDynamicIndicator,
        });
        setDynamicIndicatorSupported(indicatorAccepted);
        setChatSupported(granted('sendMessageToChat') && typeof zoomSdk.sendMessageToChat === 'function');
        setWaitingRoomSupported(WAITING_ROOM_CAPABILITIES.every((name) => (
          granted(name) && typeof zoomSdk[name] === 'function'
        )));
        /** Granted, and the client object has the method. */
        const usable = (name) => granted(name) && typeof zoomSdk[name] === 'function';
        setInvitationSupported(usable('sendAppInvitationToAllParticipants'));
        setReactionSupported(usable('setEmojiReaction'));
        setMuteSupported(usable('toggleParticipantMediaAudio') && usable('getMeetingParticipants'));
        setOpenUrlSupported(usable('openUrl'));
        setShareScreenSupported(usable('promptShareScreen'));
        setCollaborateSupported(usable('startCollaborate'));
        setShareAppSupported(usable('shareApp'));
        setShareAppEventSupported(usable('shareApp') && usable('onShareApp'));
        setEndCollaborateSupported(usable('startCollaborate') && usable('endCollaborate'));
        setStopShareSupported(usable('stopShareScreen'));
        setMuteEveryoneSupported(usable('toggleParticipantMediaAudio'));
        setExtendTimerSupported(indicatorAccepted && usable('extendDynamicIndicator'));
        setCreateRoomsSupported(usable('createBreakoutRooms') && usable('openBreakoutRooms'));
        setCloseRoomsSupported(usable('closeBreakoutRooms'));
        setSdkConfigured(true);
        setIsTestModeState(false); // Definitely not in test mode if SDK configured

        // Get running context
        const contextResponse = await zoomSdk.getRunningContext();
        const context = contextResponse.context || contextResponse;
        setRunningContext(context);
        // Whether the app is in a meeting: its side panel, or Collaborate
        const inAMeeting = (value) => meetingRunningContext(value) === 'inMeeting';

        // Get user context. Guest mode only exists in a meeting; outside one the
        // person opened their own app and is never a guest (lib/userStatus.js).
        let user = null;
        try {
          user = await zoomSdk.getUserContext();
        } catch (err) {
          console.warn('getUserContext failed:', err?.message || err);
        }
        // Who this person is in the meeting, for telling their own screen share from someone else's
        let selfParticipantUUID = typeof user?.participantUUID === 'string' ? user.participantUUID : null;
        const resolved = resolveUserStatus({ runningContext: context, reported: user?.status || null });
        setUserContext({ ...(user || {}), status: resolved.status });
        setIsGuest(resolved.isGuest);

        async function fetchMeetingContext() {
          let data = {};
          let meetingUUID = null;
          let meetingID = null;

          try {
            const uuidResponse = await zoomSdk.getMeetingUUID();
            console.log('getMeetingUUID answered:', !!uuidResponse);
            if (uuidResponse) {
              meetingUUID = uuidResponse?.meetingUUID ||
                uuidResponse?.uuid ||
                (typeof uuidResponse === 'string' ? uuidResponse : null);
            }
          } catch (uuidErr) {
            console.error('getMeetingUUID failed:', uuidErr);
          }

          try {
            const meeting = await zoomSdk.getMeetingContext();
            // Not logged: the response holds the meeting topic and ids
            if (!meetingUUID && meeting) {
              meetingUUID = meeting.meetingUUID || meeting.meetingId || meeting.uuid || meeting.id;
            }
            // Also capture numeric meeting ID as fallback
            meetingID = meeting?.meetingID || meeting?.meetingId || meeting?.id;
            data = { ...data, ...meeting };
          } catch (ctxErr) {
            console.error('getMeetingContext failed:', ctxErr);
          }

          if (meetingUUID) {
            data.meetingUUID = meetingUUID;
          }
          if (meetingID) {
            data.meetingID = meetingID;
          }

          // Use meetingID as fallback if no UUID available
          if (!data.meetingUUID && data.meetingID) {
            console.log('Using the numeric meeting ID as fallback identifier');
            data.meetingUUID = String(data.meetingID);
          }

          console.log('Meeting context ready:', { hasMeetingUUID: !!data.meetingUUID });
          return data;
        }

        // Get meeting context (if in meeting)
        if (inAMeeting(context)) {
          const meetingData = await fetchMeetingContext();
          setMeetingContext(meetingData);
        }

        // The context the panel is in changed: into or out of a meeting, or
        // between a meeting's side panel and Collaborate (the same meeting)
        let lastContext = context;
        const contextChanged = async (newContext) => {
          const collaborateInvolved = isInCollaborate(newContext) || isInCollaborate(lastContext);
          lastContext = newContext;
          setRunningContext(newContext);
          if (!inAMeeting(newContext)) {
            setMeetingContext(null);
            // Out of the meeting: nothing is shared in it by this person any more
            setSharingScreen(false);
            return;
          }
          const meetingData = await fetchMeetingContext();
          // Superseded by a later change while Zoom answered
          if (lastContext !== newContext) return;
          // Not known whether Zoom answers for the meeting while in
          // Collaborate (lib/collaborate.js): when it does not, the meeting
          // the panel was in is kept. It is the same meeting
          setMeetingContext((held) => (
            collaborateInvolved && !meetingData.meetingUUID && held?.meetingUUID ? held : meetingData
          ));
        };

        // Listen for context changes (e.g. user joins/leaves a meeting). Where
        // Zoom does not give the panel the event, the context is read on a timer
        if (usable('onRunningContextChange')) {
          zoomSdk.onRunningContextChange((event) => contextChanged(event.runningContext));
        } else {
          every(CONTEXT_POLL_MS, async () => {
            const read = readRunningContext(await zoomSdk.getRunningContext().catch(() => null));
            if (read !== null && read !== lastContext) await contextChanged(read);
          });
        }

        // Collaborate started or ended, or this person joined or left it. The
        // event says nothing to rely on, so the running context is read again
        if (usable('onCollaborateChange')) {
          zoomSdk.onCollaborateChange(async () => {
            const read = readRunningContext(await zoomSdk.getRunningContext().catch(() => null));
            if (read !== null && read !== lastContext) await contextChanged(read);
          });
        }

        // Someone in the meeting started or stopped sharing their screen. Only
        // this person's own share is kept, and nothing of the event is logged
        // (lib/screenShare.js reads it, as untrusted input)
        if (usable('onShareScreen')) {
          zoomSdk.onShareScreen((event) => {
            setSharingScreen((sharing) => sharingScreenAfter(sharing, event, selfParticipantUUID));
          });
        }

        // Listen for user context changes (e.g. guest → authorized after promptAuthorize)
        let lastStatus = user?.status || null;
        const userContextChanged = async (event) => {
          lastStatus = event?.status || lastStatus;
          if (typeof event?.participantUUID === 'string') selfParticipantUUID = event.participantUUID;
          const newStatus = event.status;
          console.log('User context changed:', newStatus);
          const current = await zoomSdk.getRunningContext().catch(() => null);
          const resolvedNow = resolveUserStatus({
            runningContext: current?.context || current || context,
            reported: newStatus || null,
          });
          setUserContext(prev => ({ ...prev, ...event, status: resolvedNow.status }));
          setIsGuest(resolvedNow.isGuest);

          // When user becomes authorized, re-configure SDK and fetch meeting context
          if (newStatus === 'authorized') {
            try {
              // Same set the client accepted at startup (keeps RTMS status events).
              await zoomSdk.config({
                capabilities: acceptedCapabilities,
                version: '0.16.0',
              });
            } catch (err) {
              console.warn('Re-config after elevation failed:', err);
            }
          }
        };
        if (usable('onMyUserContextChange')) {
          zoomSdk.onMyUserContextChange(userContextChanged);
        } else {
          // Zoom does not give the panel the event: its user is read on a timer,
          // and only a changed status is taken as a change
          every(CONTEXT_POLL_MS, async () => {
            const read = await zoomSdk.getUserContext().catch(() => null);
            if (read && typeof read.status === 'string' && read.status !== lastStatus) await userContextChanged(read);
          });
        }
      } catch (error) {
        console.error('SDK Configuration Error:', error);
        setSdkError(error.message);
        // Prevent infinite loading states if SDK setup fails.
        setRunningContext('error');
        // Route as non-guest so RootView sends the user to /auth (web OAuth fallback).
        setIsGuest(false);
      }
    }

    configureSdk();
    return () => {
      cancelled = true;
      timers.forEach((timer) => clearInterval(timer));
    };
  }, [isTestModeState]);

  // Get current SDK reference for context value
  const zoomSdk = window.zoomSdk;

  const contextValue = useMemo(() => ({
    zoomSdk,
    sdkConfigured,
    sdkError,
    runningContext,
    meetingContext,
    userContext,
    userContextStatus: userContext?.status || null,
    isGuest,
    rtmsStatusSupported,
    dynamicIndicatorSupported,
    chatSupported,
    waitingRoomSupported,
    invitationSupported,
    reactionSupported,
    muteSupported,
    openUrlSupported,
    shareScreenSupported,
    collaborateSupported,
    shareAppSupported,
    shareAppEventSupported,
    endCollaborateSupported,
    stopShareSupported,
    muteEveryoneSupported,
    extendTimerSupported,
    createRoomsSupported,
    closeRoomsSupported,
    sharingScreen,
    noteScreenShareStopped,
    inCollaborate,
    isTestMode: isTestModeState,
  }), [muteEveryoneSupported, extendTimerSupported, createRoomsSupported, closeRoomsSupported, endCollaborateSupported, stopShareSupported, sharingScreen, noteScreenShareStopped, shareAppSupported, shareAppEventSupported, collaborateSupported, inCollaborate, openUrlSupported, shareScreenSupported, invitationSupported, reactionSupported, muteSupported, waitingRoomSupported, zoomSdk, sdkConfigured, sdkError, runningContext, meetingContext, userContext, isGuest, rtmsStatusSupported, dynamicIndicatorSupported, chatSupported, isTestModeState]);

  return (
    <ZoomSdkContext.Provider value={contextValue}>
      {children}
    </ZoomSdkContext.Provider>
  );
}

export function useZoomSdk() {
  const context = useContext(ZoomSdkContext);
  if (!context) {
    throw new Error('useZoomSdk must be used within a ZoomSdkProvider');
  }
  return context;
}
