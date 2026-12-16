/**
 * Chat messages on their way to the agent: which of them are handed on as a
 * request, once.
 *
 *   received(meetingId, { senderId, senderName, text, messageId }) -> boolean
 *
 * A message is dropped, and nothing of it remembered, when it is not a
 * request (services/agent/chatDetector.js), when the meeting is not known
 * (never started here, or flushed), and while no owner has a panel open in
 * the meeting: as for speech, nothing it leads to could be shown or approved.
 *
 * A request is handed on once. Zoom's chat stream "can contain gaps or
 * duplicates", and every stream of a meeting delivers the same chat:
 *   - a `messageId` seen in this meeting before is a copy (the last 500 are
 *     remembered);
 *   - without an id, the same sender and text within 5 minutes is a copy:
 *     a copy can come late, and a stream that reconnects may deliver again.
 *     Someone who means to ask the same again words it differently, or
 *     waits. The sender is their id; the name only for a sender without one.
 *
 * Then onRequest(meetingId, { text, senderId, senderName }) is called, with
 * `text` the request without the name.
 *
 * Chat text is used for that one request and nothing else: nothing here
 * stores, sends or logs it. What is remembered per meeting are the last 500
 * message ids and, for a request without one, a hash (the last 50). A hash
 * older than 5 minutes no longer counts; it is taken out when the meeting's
 * next request without an id arrives, not by a timer. Ids and hashes all go
 * at forget(meetingId), and with the meeting heard from longest ago when
 * `maxMeetings` are held.
 *
 * `senderId` is the participant id the rtms service took from Zoom's SDK
 * (null when the SDK named nobody); a name is a Zoom display name, which
 * anyone can set. Whether the sender is an owner is the agent's to decide.
 */
const crypto = require('node:crypto');
const { readChatRequest } = require('./chatDetector');

const MAX_MEETING_ID_CHARS = 256;
const MAX_ID_CHARS = 64;
const MAX_NAME_CHARS = 100;
const MAX_MESSAGE_IDS = 500;
const REPEAT_WINDOW_MS = 5 * 60 * 1000;
const MAX_RECENT = 50;

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
const isIdOrNull = (value) => value === null || isId(value);
const isNameOrNull = (value) => value === null || (typeof value === 'string' && value.length <= MAX_NAME_CHARS);

function createChatIntake({
  // (meetingId) -> whether the meeting's data is held right now
  isKnown,
  // (meetingId) -> whether an owner has a panel open in the meeting right now
  ownerPanelOpen,
  onRequest,
  now = Date.now,
  maxMeetings = 500,
} = {}) {
  if (typeof isKnown !== 'function' || typeof ownerPanelOpen !== 'function' || typeof onRequest !== 'function') {
    throw new TypeError('createChatIntake needs isKnown, ownerPanelOpen and onRequest');
  }
  // Keys the hashes below: made once per process, so a hash cannot be found by hashing a guessed message
  const salt = crypto.randomBytes(16);
  // meetingId -> { ids: Set of message ids, recent: [{ key, at }] }
  const meetings = new Map();

  function stateFor(meetingId) {
    let state = meetings.get(meetingId);
    if (state) {
      // Move to the end: the first key is the meeting heard from longest ago
      meetings.delete(meetingId);
    } else {
      if (meetings.size >= maxMeetings) meetings.delete(meetings.keys().next().value);
      state = { ids: new Set(), recent: [] };
    }
    meetings.set(meetingId, state);
    return state;
  }

  /** Whether this request was handed on before. One that was not is remembered. */
  function isCopy(meetingId, message) {
    const state = stateFor(meetingId);
    if (message.messageId !== null) {
      if (state.ids.has(message.messageId)) return true;
      state.ids.add(message.messageId);
      if (state.ids.size > MAX_MESSAGE_IDS) state.ids.delete(state.ids.values().next().value);
      return false;
    }
    const at = now();
    state.recent = state.recent.filter((one) => at - one.at <= REPEAT_WINDOW_MS);
    const who = message.senderId !== null ? ['id', message.senderId] : ['name', message.senderName];
    const key = crypto.createHmac('sha256', salt).update(JSON.stringify([...who, message.text])).digest('hex');
    if (state.recent.some((one) => one.key === key)) return true;
    state.recent.push({ key, at });
    if (state.recent.length > MAX_RECENT) state.recent.shift();
    return false;
  }

  /** One chat message. True when it was handed on as a request. Never throws. */
  function received(meetingId, message) {
    try {
      if (typeof meetingId !== 'string' || meetingId.length === 0 || meetingId.length > MAX_MEETING_ID_CHARS) return false;
      if (message === null || typeof message !== 'object' || Array.isArray(message)) return false;
      const {
        senderId, senderName, text, messageId,
      } = message;
      if (!isIdOrNull(senderId) || !isNameOrNull(senderName) || !isIdOrNull(messageId)) return false;
      const request = readChatRequest(text);
      if (request === null) return false;
      if (isKnown(meetingId) !== true || ownerPanelOpen(meetingId) !== true) return false;
      if (isCopy(meetingId, {
        senderId, senderName, text: text.trim(), messageId,
      })) return false;
      try {
        onRequest(meetingId, { text: request, senderId, senderName });
      } catch {
        // The handler's failure is its own: the next request is still taken
      }
      return true;
    } catch {
      return false;
    }
  }

  /** The meeting is over: nothing of its chat is remembered. */
  function forget(meetingId) {
    meetings.delete(meetingId);
  }

  return {
    received,
    forget,
    tracked: () => meetings.size,
    // How many messages of a meeting are remembered, and as what: for tests
    remembered: (meetingId) => {
      const state = meetings.get(meetingId);
      return state ? state.ids.size + state.recent.length : 0;
    },
    peek: (meetingId) => {
      const state = meetings.get(meetingId);
      return state ? { ids: [...state.ids], recent: state.recent.map((one) => ({ ...one })) } : null;
    },
  };
}

module.exports = { createChatIntake };
