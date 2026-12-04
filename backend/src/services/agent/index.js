/**
 * Arlo's agent as the running server uses it: the detector that hears
 * "Arlo, …" in the stored transcript, the agent that decides and runs what was
 * asked, and the hands that reach an owner's panel, wired to the meeting
 * store, the owners, the approvals, the sockets and the models.
 *
 *   lineStored(meetingId, line)  a transcript line was stored (routes/rtms.js)
 *   chatReceived(meetingId, message)  someone wrote to everyone in the meeting
 *                                chat (routes/rtms.js). Looked at for a request
 *                                ("Arlo, …", chatDetector.js, chatIntake.js) and
 *                                for nothing else: never stored, sent to a
 *                                panel or logged
 *   forget(meetingId)            the meeting's data is gone (the meeting lifecycle)
 *
 * The model calls go through the openrouter module object, so tests replace
 * them; nothing here is called at require time.
 */
const { createAgent } = require('./agent');
const { createCommandDetector } = require('./commandDetector');
const { createChatIntake } = require('./chatIntake');
const { createSpeakerMatch } = require('./speakerMatch');
const { getHands } = require('./hands');
const { listTools } = require('./tools');

let runtime = null;

function getAgentRuntime() {
  if (!runtime) {
    // Required here, not at the top: the lifecycle, the sockets and the
    // approvals require each other's neighbours, and tests build agents
    // without config
    /* eslint-disable global-require */
    const config = require('../../config');
    const { getMeetingStore } = require('../../storage');
    const { getArloPresence } = require('../arloPresence');
    const { getApprovals } = require('../approvals');
    const {
      sendApprovalOpened, sendArloThinking, sendArloIndicator, sendArloDid, sendArloResult, hasOwnerPanel, handsPanels,
    } = require('../websocket');
    const { getGithubConnector, getZoomConnector } = require('../connectors');
    const { getGithubConnections } = require('../connectors/githubConnections');
    const { shareNotes } = require('../notesSharing');
    const openrouter = require('../openrouter');
    const { userStore } = require('../../lib/memoryStore');
    const { getAiProvider } = require('../aiProvider');
    /* eslint-enable global-require */
    // Who writes a summary of a meeting from its transcript is decided in one
    // place, and asked for every summary: an owner may have chosen
    const aiProvider = getAiProvider();
    const store = getMeetingStore();
    const presence = getArloPresence();
    const hands = getHands();

    const agent = createAgent({
      store,
      presence,
      approvals: getApprovals(),
      hands,
      // The request, the tool table and the meeting's state as fixed sentences
      // (services/agent/meetingState.js): nothing else of the meeting goes to the model that picks
      choose: ({ request, state, signal }) => openrouter.chooseTool({
        request, tools: listTools(), state, model: config.agentModel, signal,
      }),
      // What the owners' open panels say is running on them (`state` of `arlo.hands`):
      // four booleans each, or null for a panel that said nothing. Never anyone else's panel
      panelStates: (meetingId, ownerUserIds) => handsPanels(meetingId)
        .filter((panel) => Array.isArray(ownerUserIds) && ownerUserIds.includes(panel.userId))
        .map((panel) => panel.state),
      answer: ({ question, lines, signal }) => openrouter.answerFromTranscript({
        question, lines, model: config.notesModel, signal,
      }),
      // A general question: the model that answers (also in Zoom AI Services mode,
      // services/aiProvider.js), given the question and the asker's time zone and nothing of the meeting.
      // `search`: the agent's word that this call may search the web once (webSearch below)
      answerGeneral: ({
        question, timeZone, signal, search, engine,
      }) => openrouter.answerGeneral({
        question, timeZone, model: config.notesModel, signal, search, ...(search === true && { engine }),
      }),
      // Whether a general answer may search the web on this deployment
      // (WEB_SEARCH_ENABLED and an OpenRouter key, config.js), and the engine asked
      webSearch: () => ({ on: config.webSearchEnabled === true, engine: config.webSearchEngine }),
      // The time zone each open panel of these people announced (`timeZone` of `arlo.hands`),
      // or null. The agent asks for an owner's panels, or for the one person who typed
      panelZones: (meetingId, userIds) => handsPanels(meetingId)
        .filter((panel) => Array.isArray(userIds) && userIds.includes(panel.userId))
        .map((panel) => ({ userId: panel.userId, timeZone: panel.timeZone })),
      summaryWriterFor: (meetingId) => aiProvider.summaryFor(meetingId),
      // A question about an owner's past Zoom meetings: the model that answers, given what Zoom returned
      answerPast: ({ question, meetings, signal }) => openrouter.answerFromPastMeetings({
        question, meetings, model: config.notesModel, signal,
      }),
      shareNotes: (meetingId, userId) => typeof userId === 'string' && shareNotes(meetingId, userId, true) !== 'refused',
      stopSharingNotes: (meetingId, userId) => typeof userId === 'string' && shareNotes(meetingId, userId, false) !== 'refused',
      // Which owner said a line: its speaker id is the participant id their panel reported
      speakerOwnerId: createSpeakerMatch({ store }),
      // "Act on my voice without asking first" (Settings): on unless that person turned it off
      actsOnVoice: (userId) => userStore.getPreferences(userId).actOnVoice !== false,
      // A spoken request is looked at only while an owner's panel is open
      hasOwnerPanel,
      // GitHub as one person: their own connection, asked for at the time of
      // each call. Without the connector (not set up) nothing is called
      github: {
        isConnected: (userId) => getGithubConnector() !== null && getGithubConnections().status(userId).connected === true,
        call: (tool, args, { userId }) => {
          const connector = getGithubConnector();
          return connector === null ? Promise.resolve({ ok: false, code: 'not_offered' }) : connector.call(tool, args, { userId });
        },
      },
      // Zoom Docs as one person: their own Zoom sign-in, asked for at the time
      // of each call. With ZOOM_MCP_ENABLED off there is no connector, nobody
      // has access and nothing is called
      zoom: {
        hasDocsAccess: (userId) => {
          const connector = getZoomConnector();
          return connector !== null && connector.hasDocsAccess(userId) === true;
        },
        saveNotes: (input) => {
          const connector = getZoomConnector();
          return connector === null ? Promise.resolve({ ok: false, code: 'not_offered' }) : connector.saveNotes(input);
        },
        // The reads of that person's past meetings, with the same sign-in
        hasMeetingsAccess: (userId, toolName) => {
          const connector = getZoomConnector();
          return connector !== null && connector.hasMeetingsAccess(userId, toolName) === true;
        },
        call: (toolName, args, who) => {
          const connector = getZoomConnector();
          return connector === null ? Promise.resolve({ ok: false, code: 'not_offered' }) : connector.call(toolName, args, who);
        },
      },
      send: {
        thinking: sendArloThinking, indicator: sendArloIndicator, did: sendArloDid, approval: sendApprovalOpened, result: sendArloResult,
      },
    });

    const detector = createCommandDetector({
      onRequest: (meetingId, heard) => {
        agent.handle(meetingId, {
          text: heard.text,
          channel: 'voice',
          askedBy: { speakerId: heard.speakerId, speakerLabel: heard.speakerLabel },
          // What ended the hearing; the agent takes one of the detector's six words or nothing
          closedBy: heard.closedBy,
        }).catch(() => {
          // handle() does not reject; this is only so nothing is ever unhandled
        });
      },
    });

    // "Arlo, …" written in the meeting chat: a request like a spoken one, with
    // the sender where the speaker is. Their id is the participant id Zoom's
    // SDK gave the rtms service, so an owner is known by it as a speaker is
    const chat = createChatIntake({
      // Never for a meeting that is not held (not started here, or flushed): chat creates nothing
      isKnown: (meetingId) => store.has(meetingId),
      // As for speech: looked at only while an owner's panel is open
      ownerPanelOpen: (meetingId) => hasOwnerPanel(meetingId, presence.ownerUserIds(meetingId)),
      onRequest: (meetingId, asked) => {
        agent.handle(meetingId, {
          text: asked.text,
          channel: 'chat',
          askedBy: { speakerId: asked.senderId, speakerLabel: asked.senderName },
        }).catch(() => {
          // handle() does not reject; this is only so nothing is ever unhandled
        });
      },
    });

    runtime = {
      agent,
      detector,
      chat,
      hands,
      /** A stored transcript line. Nothing is listened for while AI is off. Never throws. */
      lineStored(meetingId, line) {
        if (!config.aiEnabled) return;
        try {
          detector.lineStored(meetingId, line);
        } catch {
          // Listening for requests must never get in the way of keeping the transcript
        }
      },
      /**
       * A message someone wrote to everyone in the meeting chat:
       * { senderId, senderName, text, messageId }. Nothing is looked at while
       * AI is off. Never throws.
       */
      chatReceived(meetingId, message) {
        if (!config.aiEnabled) return;
        try {
          chat.received(meetingId, message);
        } catch {
          // A chat message that cannot be read is no request
        }
      },
      forget(meetingId) {
        detector.forget(meetingId);
        chat.forget(meetingId);
        agent.forget(meetingId);
        hands.forget(meetingId);
      },
    };
  }
  return runtime;
}

module.exports = { getAgentRuntime };
