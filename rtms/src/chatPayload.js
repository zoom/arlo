/**
 * What a chat payload of the @zoom/rtms SDK says: one new message that
 * someone wrote to everyone in the meeting chat, or nothing.
 *
 * The SDK hands `onChatData` a buffer and a metadata object, and its types
 * say no more about the buffer than "Chat payload as delivered by the SDK".
 * Three forms are accepted and nothing else:
 *   (a) UTF-8 text that is not JSON: the message itself;
 *   (b) a JSON object with `data` and `sender`: the `content` of Zoom's
 *       documented chat packet;
 *   (c) a JSON object with `content` holding that: the whole packet.
 * Seen in a meeting on 2026-12-06 (@zoom/rtms 1.2.0, linux-x64): the SDK
 * delivers form (a), the text alone, and names the sender in the metadata.
 * Forms (b) and (c) have not been seen; they stay readable, as the types
 * promise nothing about the buffer and another version may deliver them.
 * Everything that is assumed here is written down in CHAT_PAYLOAD_GUESSES,
 * with the words of Zoom's it rests on, and for what a meeting has shown,
 * what was seen and when. Change an entry there and here when a real message
 * shows something else (the shape line below says).
 *
 * Who wrote a message is the SDK's word (`metadata.userId`), never the
 * payload's alone: with form (a) anyone can type the JSON of (b) into the
 * chat and name another person as its sender. So a payload whose own sender
 * differs from the metadata's is dropped, and one whose sender the metadata
 * does not confirm is from nobody the server knows (`senderId: null`). The
 * name shown is the metadata's for the same reason; the payload's
 * `user_name` is taken only when the metadata has no name.
 *
 * Chat text is what people wrote in a meeting: nothing here logs it, and
 * chatPayloadShape() describes a payload without any value of it.
 */
const CHAT_PAYLOAD_GUESSES = Object.freeze({
  bufferForm: Object.freeze({
    guess: 'The buffer is the message text alone, or the documented `content` object as JSON, or the whole packet as JSON. All three are read; anything else is dropped. Seen 2026-12-06 (@zoom/rtms 1.2.0, linux-x64): the text alone, not the documented JSON. The two JSON forms have not been seen. Not seen either: what the SDK delivers for an edited or deleted message or an emoji reaction.',
    restsOn: 'The service\'s own log line in a meeting on 2026-12-06: "First chat payload of this stream (form: text, 20 bytes, sender in metadata: yes)". Before that only rtms.d.ts, ChatDataCallback: "@param buffer Chat payload as delivered by the SDK", and Zoom\'s docs, which give only the wire packet: { "msg_type": 18, "content": { "timestamp", "chat_session": { "type": 1 }, "operation_type": 1, "message_id", "data", "sender": { "user_id", "user_name" } } }.',
  }),
  senderInMetadata: Object.freeze({
    guess: 'The metadata names who wrote the message, in `userId` and `userName`, as it names the speaker of a transcript line. Seen 2026-12-06 (@zoom/rtms 1.2.0, linux-x64): it does. It may also be empty, which has not been seen: then nobody is taken to have written it.',
    restsOn: 'The service\'s own log line in a meeting on 2026-12-06: "sender in metadata: yes". rtms.d.ts, ChatDataCallback: "@param metadata Sender metadata", typed as Metadata ("userId: number", "userName: string"). The SDK\'s source: "Chat metadata is passed through and read defensively."',
  }),
  senderIdIsParticipantId: Object.freeze({
    guess: 'A chat sender\'s user id is the same number as that person\'s speaker id on transcript lines, which is the participant id their Arlo panel reports. The backend matches an owner on it. Seen 2026-12-06 (@zoom/rtms 1.2.0, linux-x64) for one owner in one meeting: it is. Not seen: a webinar, or a meeting with two streams.',
    restsOn: 'A meeting on 2026-12-06: the owner\'s own request in the chat ran at once without a sheet, which happens only when the chat sender\'s id is the participant id that owner\'s panel reported. Zoom states it nowhere; its example chat packet, "sender": { "user_id": 16778240, "user_name": "Ada" }, only has the form of the user ids on transcript packets.',
  }),
  absentFieldsMeanEveryoneAndNew: Object.freeze({
    guess: 'A payload without `chat_session` is chat to everyone, and one without `operation_type` is a new message. When either is present it must be 1.',
    restsOn: '"Only messages where `chat_session.type` is `1` (`EVERYONE`) are delivered to your app." RTMS_CHAT_OPERATION_TYPE: "NEW = 1, // A new message was sent". Form (a), the one seen on 2026-12-06, has neither field: whether an edit, a delete or a reaction arrives as bare text too has not been seen.',
  }),
  messageId: Object.freeze({
    guess: '`message_id` is a short string (a number is taken as its digits). Form (a) has none; then the backend tells a copy by sender and text.',
    restsOn: 'Zoom\'s example: "message_id": "msg-123", and "Use `message_id` to apply each operation idempotently". Its type and length are not stated.',
  }),
  timestamp: Object.freeze({
    guess: 'The payload\'s `timestamp` is in milliseconds. The callback\'s own `timestamp` argument has no stated unit (a transcript\'s is microseconds), so it is not used; without the payload\'s, the time of arrival is sent.',
    restsOn: 'Zoom\'s example: "timestamp": 1735689600123. rtms.d.ts: "@param timestamp Timestamp from the payload".',
  }),
  onePayloadOneMessage: Object.freeze({
    guess: 'Each call of the callback carries one message, not a list of them.',
    restsOn: 'Zoom\'s example packet holds one message. rtms.d.ts: "Callback for meeting chat messages". Not stated.',
  }),
});

const MAX_CHAT_TEXT_CHARS = 2000;
const MAX_NAME_CHARS = 100;
const MAX_ID_CHARS = 64;
// More than the longest message in the largest form; a larger payload is not read at all
const MAX_PAYLOAD_BYTES = 64 * 1024;
// RTMS_CHAT_SESSION_TYPE EVERYONE and RTMS_CHAT_OPERATION_TYPE NEW
const SESSION_EVERYONE = 1;
const OPERATION_NEW = 1;
// A message is text: a tab and line breaks are, any other control character is not
const NOT_TEXT = /[\0-\x08\x0B\x0C\x0E-\x1F\x7F-\x9F]/;
// The key names of Zoom's documented packet. Only these are ever printed:
// with form (a) every other key of a JSON payload is something a person typed
const DOCUMENTED_KEYS = new Set([
  'msg_type', 'content', 'timestamp', 'chat_session', 'type', 'operation_type', 'message_id', 'data', 'sender',
  'user_id', 'user_name', 'files', 'delete_file_id_list',
]);
const MAX_KEYS_NAMED = 16;

const utf8 = new TextDecoder('utf-8', { fatal: true });
const own = (object, key) => (Object.prototype.hasOwnProperty.call(object, key) ? object[key] : undefined);
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cut = (value, max) => (value.length > max ? value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '') : value);

/** The buffer as text, or null: not a buffer, too large, or not UTF-8. */
function decode(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_PAYLOAD_BYTES) return null;
  try {
    return utf8.decode(buffer);
  } catch {
    return null;
  }
}

/** { json } when the text is JSON, else null. */
function parse(text) {
  try {
    return { json: JSON.parse(text) };
  } catch {
    return null;
  }
}

/** A message's text, trimmed, or null when it is not 1 to 2000 characters of text. */
function messageText(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (text.length === 0 || text.length > MAX_CHAT_TEXT_CHARS || NOT_TEXT.test(text)) return null;
  return text;
}

/** An id as a string of 1 to 64 characters, or null. 0 is Zoom's "no user". */
function idOrNull(value) {
  if (Number.isSafeInteger(value) && value > 0) return String(value);
  if (typeof value !== 'string') return null;
  const id = value.trim();
  return id.length > 0 && id.length <= MAX_ID_CHARS && id !== '0' && !NOT_TEXT.test(id) ? id : null;
}

function nameOrNull(value) {
  if (typeof value !== 'string' || NOT_TEXT.test(value)) return null;
  const name = cut(value.trim(), MAX_NAME_CHARS).trim();
  return name.length > 0 ? name : null;
}

/** Who the SDK says wrote it: { id, name }, each null when the metadata does not say. */
function metadataSender(metadata) {
  if (!isObject(metadata)) return { id: null, name: null };
  return { id: idOrNull(own(metadata, 'userId')), name: nameOrNull(own(metadata, 'userName')) };
}

/** The documented `content` object in a JSON payload (forms b and c), or null. */
function contentOf(json) {
  if (!isObject(json)) return null;
  const isContent = (value) => isObject(value) && own(value, 'data') !== undefined && own(value, 'sender') !== undefined;
  if (isContent(json)) return { form: 'content', content: json };
  const inner = own(json, 'content');
  return isContent(inner) ? { form: 'packet', content: inner } : null;
}

/**
 * (buffer, metadata) -> { text, senderId, senderName, messageId, operation, timestamp } or null.
 *
 * `senderId`: a string, or null when the SDK's metadata does not say who
 * wrote it. `messageId`: a string or null. `operation` is always 'new':
 * edits, deletes and emoji reactions are nothing. `timestamp`: the payload's
 * own, in milliseconds, or null. Never throws.
 */
function readChatPayload(buffer, metadata) {
  const raw = decode(buffer);
  if (raw === null) return null;
  const said = metadataSender(metadata);
  const parsed = parse(raw);
  if (parsed === null) {
    // Form (a)
    const text = messageText(raw);
    if (text === null) return null;
    return {
      text, senderId: said.id, senderName: said.name, messageId: null, operation: 'new', timestamp: null,
    };
  }
  const found = contentOf(parsed.json);
  if (found === null) return null;
  const { content } = found;
  const session = own(content, 'chat_session');
  if (session !== undefined && (!isObject(session) || own(session, 'type') !== SESSION_EVERYONE)) return null;
  const operation = own(content, 'operation_type');
  if (operation !== undefined && operation !== OPERATION_NEW) return null;
  const text = messageText(own(content, 'data'));
  const sender = own(content, 'sender');
  if (text === null || !isObject(sender)) return null;
  const claimedId = idOrNull(own(sender, 'user_id'));
  if (claimedId === null) return null;
  // The payload names someone else than the SDK does: not a message of Zoom's
  if (said.id !== null && said.id !== claimedId) return null;
  const stamp = own(content, 'timestamp');
  return {
    text,
    // Only what the SDK confirms is an id. The name to show is the SDK's as
    // well; the payload's own counts only when the metadata has none
    senderId: said.id,
    senderName: said.name ?? nameOrNull(own(sender, 'user_name')),
    messageId: idOrNull(own(content, 'message_id')),
    operation: 'new',
    timestamp: Number.isSafeInteger(stamp) && stamp > 0 ? stamp : null,
  };
}

/** The documented key names of an object, in its own order, and how many others it has. */
function keyNames(object) {
  const keys = Object.keys(object);
  const named = keys.filter((key) => DOCUMENTED_KEYS.has(key)).slice(0, MAX_KEYS_NAMED);
  const others = keys.length - named.length;
  return [...named, ...(others > 0 ? [`+${others} other`] : [])].join(' ');
}

/**
 * One line about a payload's shape, for the log: its form, its size, whether
 * the metadata names a sender, and for JSON the documented key names. Never a
 * value, and never a key name that is not one of Zoom's. Never throws.
 */
function chatPayloadShape(buffer, metadata) {
  const bytes = Buffer.isBuffer(buffer) ? buffer.length : 0;
  let form = 'other';
  const parts = [];
  try {
    const raw = decode(buffer);
    const parsed = raw === null ? null : parse(raw);
    if (raw !== null && parsed === null) {
      if (messageText(raw) !== null) form = 'text';
    } else if (parsed !== null && isObject(parsed.json)) {
      const found = contentOf(parsed.json);
      if (found !== null) form = found.form;
      parts.push(`keys: ${keyNames(parsed.json)}`);
      if (found !== null && found.form === 'packet') parts.push(`content keys: ${keyNames(found.content)}`);
      const sender = found === null ? undefined : own(found.content, 'sender');
      if (isObject(sender)) parts.push(`sender keys: ${keyNames(sender)}`);
    }
  } catch {
    form = 'other';
    parts.length = 0;
  }
  let inMetadata = false;
  try {
    inMetadata = metadataSender(metadata).id !== null;
  } catch {
    inMetadata = false;
  }
  return [`form: ${form}`, `${bytes} bytes`, `sender in metadata: ${inMetadata ? 'yes' : 'no'}`, ...parts.filter((part) => !part.endsWith(': '))].join(', ');
}

module.exports = {
  readChatPayload, chatPayloadShape, CHAT_PAYLOAD_GUESSES, MAX_CHAT_TEXT_CHARS,
};
