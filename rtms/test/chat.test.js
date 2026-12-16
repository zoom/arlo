// Meeting chat through the session rules, with a fake client. The real SDK
// delivers chat on Linux only (rtms.SdkFeatures.CHAT), so whether it does is
// passed in (`chatSupported`), and nothing here needs the native module.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createSessionManager, JOIN_CONFIRM_TIMEOUT_MS } = require('../src/sessions');

class FakeClient {
  constructor() { this.handlers = {}; this.calls = []; this.joined = null; this.left = 0; }
  onTranscriptData(cb) { this.handlers.transcript = cb; }
  onJoinConfirm(cb) { this.handlers.joinConfirm = cb; }
  onLeave(cb) { this.handlers.leave = cb; }
  onSessionUpdate(cb) { this.handlers.sessionUpdate = cb; }
  onMediaConnectionInterrupted(cb) { this.handlers.mediaInterrupted = cb; }
  onParticipantEvent(cb) { this.handlers.participant = cb; }
  onChatData(cb) { this.calls.push('onChatData'); this.handlers.chat = cb; return true; }
  enableChat(enable) { this.calls.push(`enableChat(${enable})`); return true; }
  join(options) { this.calls.push('join'); this.joined = options; return true; }
  leave() { this.left += 1; }
}

function setup({ chatSupported, clientFactory } = {}) {
  const clients = [];
  // What was scheduled and not cancelled; nothing runs until a test says so
  const timers = [];
  const sent = { chat: [], segments: [], status: [], failChat: false };
  const clock = { now: 1_000_000 };
  const lines = [];
  const keep = (...args) => lines.push(args.map(String).join(' '));
  const manager = createSessionManager({
    createClient: () => { const c = clientFactory ? clientFactory() : new FakeClient(); clients.push(c); return c; },
    backend: {
      status: async (meetingId, status, extra) => { sent.status.push({ meetingId, status, ...extra }); },
      segment: async (meetingId, segment, extra) => { sent.segments.push({ meetingId, segment, ...extra }); },
      participantEvents: async () => {},
      chat: async (meetingId, message) => {
        if (sent.failChat) throw new Error('ECONNREFUSED');
        sent.chat.push({ meetingId, ...message });
      },
    },
    now: () => clock.now,
    defer: (fn) => fn(),
    schedule: (fn, ms) => {
      const timer = { fn, ms };
      timers.push(timer);
      return () => { const at = timers.indexOf(timer); if (at !== -1) timers.splice(at, 1); };
    },
    log: { log: keep, warn: keep, error: keep },
    ...(chatSupported !== undefined && { chatSupported }),
  });
  /** Let the one timer that waits run out. */
  const runTimer = (ms) => {
    assert.deepEqual(timers.map((timer) => timer.ms), [ms]);
    timers.shift().fn();
  };
  return {
    manager, clients, sent, clock, lines, timers, runTimer,
  };
}

const started = (overrides = {}) => ({
  meeting_uuid: 'MEETING-1==', rtms_stream_id: 'stream-1', server_urls: 'wss://zoom.example', operator_id: 'op-1', ...overrides,
});
const tick = () => new Promise((resolve) => setImmediate(resolve));
const ADA = { userId: 16778240, userName: 'Ada' };
const chat = (client, payload, metadata = ADA, timestamp = 1735689600123000) => {
  const buffer = Buffer.from(typeof payload === 'string' ? payload : JSON.stringify(payload), 'utf-8');
  client.handlers.chat(buffer, buffer.length, timestamp, metadata);
};
const content = (overrides = {}) => ({
  timestamp: 1735689600123, chat_session: { type: 1 }, operation_type: 1, message_id: 'msg-1', data: 'Arlo, start a timer', sender: { user_id: 16778240, user_name: 'Ada' }, ...overrides,
});
async function joined(s, payload = started()) {
  await s.manager.started(payload);
  const client = s.clients[s.clients.length - 1];
  client.handlers.joinConfirm(0);
  await tick();
  return client;
}

test('chat is not asked for when the SDK does not deliver it: nothing changes', async () => {
  for (const options of [{}, { chatSupported: false }, { chatSupported: 1 }, { chatSupported: 'yes' }]) {
    const s = setup(options);
    const client = await joined(s);
    assert.deepEqual(client.calls, ['join']);
    assert.equal(client.handlers.chat, undefined);
    assert.deepEqual(s.sent.status.map((one) => one.status), ['rtms_started']);
  }
  // A client without the chat methods (the SDK before 1.2, the macOS build) joins as before
  class OldClient extends FakeClient {}
  OldClient.prototype.onChatData = undefined;
  OldClient.prototype.enableChat = undefined;
  const s = setup({ clientFactory: () => new OldClient() });
  await joined(s);
  assert.deepEqual(s.sent.status.map((one) => one.status), ['rtms_started']);
});

test('where the SDK delivers chat, the callback is set and chat is enabled before the join', async () => {
  const s = setup({ chatSupported: true });
  const client = await joined(s);
  assert.deepEqual(client.calls, ['onChatData', 'enableChat(true)', 'join']);
});

test('a stream is joined all the same when chat cannot be enabled', async () => {
  for (const broken of [
    { onChatData() { throw new Error('not supported'); } },
    { enableChat() { throw new Error('not supported'); } },
    { onChatData() { return false; }, enableChat() { return false; } },
    { onChatData: undefined, enableChat: undefined },
  ]) {
    const s = setup({ chatSupported: true, clientFactory: () => Object.assign(new FakeClient(), broken) });
    const client = await joined(s);
    assert.ok(client.joined);
    assert.deepEqual(s.sent.status.map((one) => one.status), ['rtms_started']);
    // and the transcript is still taken
    client.handlers.transcript(Buffer.from('Hello.'), 6, 1000, { userId: 7, userName: 'Ana' });
    await tick();
    assert.equal(s.sent.segments.length, 1);
  }
});

test('a chat message is sent to the backend once, in each form the payload may have', async () => {
  const s = setup({ chatSupported: true });
  const client = await joined(s);
  chat(client, 'Arlo, share the notes');
  chat(client, content());
  chat(client, { msg_type: 18, content: content({ message_id: 'msg-2', data: 'Arlo, stop the timer' }) });
  await tick();
  assert.deepEqual(s.sent.chat, [
    { meetingId: 'MEETING-1==', senderId: '16778240', senderName: 'Ada', text: 'Arlo, share the notes', messageId: null, timestamp: 1_000_000 },
    { meetingId: 'MEETING-1==', senderId: '16778240', senderName: 'Ada', text: 'Arlo, start a timer', messageId: 'msg-1', timestamp: 1735689600123 },
    { meetingId: 'MEETING-1==', senderId: '16778240', senderName: 'Ada', text: 'Arlo, stop the timer', messageId: 'msg-2', timestamp: 1735689600123 },
  ]);
  // Chat is no transcript: no line, no participant, no status
  assert.deepEqual(s.sent.segments, []);
  assert.deepEqual(s.sent.status.map((one) => one.status), ['rtms_started']);
});

test('what is not a new message to everyone is not sent', async () => {
  const s = setup({ chatSupported: true });
  const client = await joined(s);
  chat(client, content({ operation_type: 2 }));
  chat(client, content({ operation_type: 3 }));
  chat(client, content({ operation_type: 4 }));
  chat(client, content({ chat_session: { type: 2 } }));
  chat(client, [content()]);
  chat(client, '   ');
  chat(client, content({ sender: { user_id: 99, user_name: 'Ada' } })); // not who the SDK says
  client.handlers.chat(Buffer.from([0xff, 0xfe]), 2, 0, ADA);
  client.handlers.chat(undefined, 0, 0, undefined);
  await tick();
  assert.deepEqual(s.sent.chat, []);
});

test('the first chat payload of a stream is one log line about its shape, and nothing of chat is logged otherwise', async () => {
  const s = setup({ chatSupported: true });
  const client = await joined(s);
  const before = s.lines.length;
  const secret = 'Zebra-Quartz-9';
  const who = { userId: 16778240, userName: 'Ada Zebrowski' };
  chat(client, content({ data: `Arlo, the code is ${secret}`, message_id: 'msg-secret-77' }), who);
  chat(client, `Arlo, again ${secret}`, who);
  chat(client, content({ operation_type: 2, data: secret }), who);
  s.sent.failChat = true;
  chat(client, `Arlo, a third time ${secret}`, who);
  await tick();
  const about = s.lines.slice(before);
  assert.equal(about.filter((line) => line.includes('chat payload')).length, 1);
  assert.match(about[0], /^First chat payload of this stream \(form: content, \d+ bytes, sender in metadata: yes, keys: [a-z_ ]+, sender keys: user_id user_name\)$/);
  // The one other line: the backend could not be reached
  assert.deepEqual(about.slice(1), ['Failed to send a chat message to the backend: ECONNREFUSED']);
  const all = s.lines.join('\n');
  for (const value of [secret, 'Zebrowski', '16778240', 'msg-secret-77', 'MEETING-1', 'stream-1']) assert.equal(all.includes(value), false, value);

  // Each stream says it once, and so does another stream of the meeting
  const other = await joined(s, started({ rtms_stream_id: 'stream-2', operator_id: 'op-2' }));
  chat(other, 'Hello');
  chat(other, 'Hello again');
  assert.equal(s.lines.filter((line) => line.includes('chat payload')).length, 2);
  assert.match(s.lines.find((line) => line.includes('form: text')), /^First chat payload of this stream \(form: text, 5 bytes, sender in metadata: yes\)$/);
});

test('two streams of one meeting deliver the same message: it is sent once', async () => {
  const s = setup({ chatSupported: true });
  const first = await joined(s);
  const second = await joined(s, started({ rtms_stream_id: 'stream-2', operator_id: 'op-2' }));

  // With an id
  chat(first, content());
  chat(second, content());
  // Without one: the same sender and text
  chat(second, 'Arlo, share the notes');
  chat(first, 'Arlo, share the notes');
  await tick();
  assert.deepEqual(s.sent.chat.map((one) => one.text), ['Arlo, start a timer', 'Arlo, share the notes']);

  // The same words from someone else are another message
  chat(first, 'Arlo, share the notes', { userId: 8, userName: 'Ben' });
  // The same person writing the same again on one stream wrote it twice
  // (whether that is one request is the backend's to say)
  chat(first, 'Arlo, share the notes');
  await tick();
  assert.deepEqual(s.sent.chat.slice(2).map((one) => [one.senderId, one.text]), [['8', 'Arlo, share the notes'], ['16778240', 'Arlo, share the notes']]);
  // and the other stream's copies of those two are copies
  chat(second, 'Arlo, share the notes', { userId: 8, userName: 'Ben' });
  chat(second, 'Arlo, share the notes');
  await tick();
  assert.equal(s.sent.chat.length, 4);

  // After 10 seconds the same text from the other stream is a new message
  s.clock.now += 10_001;
  chat(second, 'Arlo, share the notes');
  await tick();
  assert.equal(s.sent.chat.length, 5);
});

test('another meeting\'s chat is its own, and what is remembered of a meeting\'s chat goes with its last stream', async () => {
  const s = setup({ chatSupported: true });
  const first = await joined(s);
  const elsewhere = await joined(s, started({ meeting_uuid: 'MEETING-2==', rtms_stream_id: 'stream-9' }));
  chat(first, 'Arlo, share the notes');
  chat(elsewhere, 'Arlo, share the notes');
  await tick();
  assert.deepEqual(s.sent.chat.map((one) => one.meetingId), ['MEETING-1==', 'MEETING-2==']);
  assert.equal(s.manager.chatRemembered(), 2);

  await s.manager.stopped({ meeting_uuid: 'MEETING-1==', rtms_stream_id: 'stream-1', stop_reason: 2 });
  assert.equal(s.manager.chatRemembered(), 1);
  elsewhere.handlers.leave(6); // the meeting ended
  await tick();
  assert.equal(s.manager.chatRemembered(), 0);
  s.manager.closeAll();
  assert.equal(s.manager.chatRemembered(), 0);
});

test('a client that was replaced, or whose stream ended, delivers no chat', async () => {
  const s = setup({ chatSupported: true });
  const old = await joined(s);
  // Zoom's server failed over: the same stream is joined again with a new client
  await s.manager.started(started({ server_urls: 'wss://other.zoom.example' }));
  chat(old, 'Arlo, share the notes');
  await tick();
  assert.deepEqual(s.sent.chat, []);
  const current = s.clients[1];
  current.handlers.joinConfirm(0);
  chat(current, 'Arlo, share the notes');
  await tick();
  assert.equal(s.sent.chat.length, 1);
  await s.manager.stopped({ meeting_uuid: 'MEETING-1==', rtms_stream_id: 'stream-1', stop_reason: 2 });
  chat(current, 'Arlo, stop sharing');
  await tick();
  assert.equal(s.sent.chat.length, 1);
});

test('a backend that cannot be reached does not break the stream', async () => {
  const s = setup({ chatSupported: true });
  const client = await joined(s);
  s.sent.failChat = true;
  chat(client, 'Arlo, share the notes');
  await tick();
  s.sent.failChat = false;
  chat(client, 'Arlo, stop sharing the notes');
  client.handlers.transcript(Buffer.from('Hello.'), 6, 1000, { userId: 7, userName: 'Ana' });
  await tick();
  assert.deepEqual(s.sent.chat.map((one) => one.text), ['Arlo, stop sharing the notes']);
  assert.equal(s.sent.segments.length, 1);
  assert.equal(s.manager.size(), 1);
});

// Whether a join is refused when chat is asked for without Zoom having granted
// it is not known (RTMS_STATUS_CODE has STATUS_MEDIA_TYPE_CHAT_NOT_SUPPORT 13,
// STATUS_INVALID_MEDIA_CHAT_PARAMS 38, STATUS_CHAT_SESSION_KEY_NOT_AVAILABLE 47).
// Chat must never be why Arlo cannot join.
const REFUSED_LINE = 'RTMS join refused while meeting chat was asked for: this stream is joined without chat from here on';
const DROPPED_LINE = 'RTMS join did not succeed while meeting chat was asked for: joining this stream once more without chat';
const OFF_LINE = 'Meeting chat is off until this service restarts: two streams in a row could only be joined without it';
const statuses = (s) => s.sent.status.map((one) => one.status);

test('a join Zoom refuses while chat is asked for is tried again without chat, on its own, for the rest of that stream', async () => {
  const s = setup({ chatSupported: true });
  await s.manager.started(started());
  assert.deepEqual(s.clients[0].calls, ['onChatData', 'enableChat(true)', 'join']);
  s.clients[0].handlers.joinConfirm(13);
  await tick();
  assert.equal(s.lines.filter((line) => line === REFUSED_LINE).length, 1);
  // No second webhook: the reconnect backoff joins again, without chat
  assert.equal(s.clients.length, 1);
  s.runTimer(3000);
  assert.equal(s.clients.length, 2);
  const next = s.clients[1];
  assert.deepEqual(next.calls, ['join']);
  next.handlers.joinConfirm(0);
  await tick();
  // A first join that got in is a start
  assert.deepEqual(statuses(s), ['rtms_started']);
  // Later joins of this stream do not ask either
  await s.manager.started(started({ server_urls: 'wss://other.zoom.example' }));
  assert.deepEqual(s.clients[2].calls, ['join']);

  // Another stream starts with chat: the refusal was that stream's
  const other = await joined(s, started({ rtms_stream_id: 'stream-2', operator_id: 'op-2' }));
  assert.deepEqual(other.calls, ['onChatData', 'enableChat(true)', 'join']);
});

test('a first join that asked for chat and throws is tried once more without chat; only when that fails too does the start fail', async () => {
  let throwing = 1;
  const factory = () => Object.assign(new FakeClient(), throwing-- > 0 ? { join() { this.calls.push('join'); throw new Error('Zebra-Quartz-9'); } } : {});
  const s = setup({ chatSupported: true, clientFactory: factory });
  await s.manager.started(started());
  await tick();
  assert.deepEqual(s.clients[0].calls, ['onChatData', 'enableChat(true)', 'join']);
  // Not failed: one line, and the reconnect backoff waits
  assert.deepEqual(statuses(s), []);
  assert.equal(s.lines.filter((line) => line === DROPPED_LINE).length, 1);
  assert.equal(s.manager.size(), 1);
  s.runTimer(3000);
  assert.deepEqual(s.clients[1].calls, ['join']);
  s.clients[1].handlers.joinConfirm(0);
  await tick();
  assert.deepEqual(statuses(s), ['rtms_started']);

  // The join without chat throws as well: the start fails, as a first join that throws does without chat
  throwing = 2;
  const twice = setup({ chatSupported: true, clientFactory: factory });
  await twice.manager.started(started());
  twice.runTimer(3000);
  await tick();
  assert.deepEqual(twice.clients.map((client) => client.calls), [['onChatData', 'enableChat(true)', 'join'], ['join']]);
  assert.deepEqual(statuses(twice), ['rtms_failed']);
  assert.equal(twice.manager.size(), 0);
  assert.deepEqual(twice.timers, []);
  assert.equal(twice.lines.filter((line) => line === DROPPED_LINE).length, 1);

  // Without chat a first join that throws fails at once, as before
  throwing = 1;
  const plain = setup({ clientFactory: factory });
  await plain.manager.started(started());
  await tick();
  assert.deepEqual(statuses(plain), ['rtms_failed']);
  assert.equal(plain.lines.includes(DROPPED_LINE), false);
});

test('a first join that asked for chat and is closed before any confirm is tried once more without chat', async () => {
  const s = setup({ chatSupported: true });
  await s.manager.started(started());
  s.clients[0].handlers.leave(14); // closed, and nobody ended the stream on purpose
  await tick();
  assert.deepEqual(statuses(s), []);
  assert.equal(s.lines.filter((line) => line === DROPPED_LINE).length, 1);
  s.runTimer(3000);
  assert.deepEqual(s.clients[1].calls, ['join']);
  s.clients[1].handlers.joinConfirm(0);
  await tick();
  assert.deepEqual(statuses(s), ['rtms_started']);

  // Closed again without chat: the start failed
  const twice = setup({ chatSupported: true });
  await twice.manager.started(started());
  twice.clients[0].handlers.leave(14);
  twice.runTimer(3000);
  twice.clients[1].handlers.leave(14);
  await tick();
  assert.deepEqual(statuses(twice), ['rtms_failed']);
  assert.equal(twice.manager.size(), 0);
  assert.deepEqual(twice.timers, []);

  // Someone ended the stream on purpose before it was joined: a stop, and nothing is tried again
  const ended = setup({ chatSupported: true });
  await ended.manager.started(started());
  ended.clients[0].handlers.leave(6);
  await tick();
  assert.deepEqual(statuses(ended), ['rtms_stopped']);
  assert.equal(ended.clients.length, 1);
  assert.equal(ended.lines.includes(DROPPED_LINE), false);

  // A connection that was joined with chat and then closes is a lost connection, as before
  const lost = setup({ chatSupported: true });
  const client = await joined(lost);
  client.handlers.leave(14);
  await tick();
  assert.deepEqual(statuses(lost), ['rtms_started', 'rtms_interrupted']);
  assert.equal(lost.lines.includes(DROPPED_LINE), false);
});

test('a first join that asked for chat and is never confirmed is tried once more without chat', async () => {
  const s = setup({ chatSupported: true });
  await s.manager.started(started());
  // The time a rejoin is given to be confirmed
  s.runTimer(JOIN_CONFIRM_TIMEOUT_MS);
  await tick();
  assert.deepEqual(statuses(s), []);
  assert.equal(s.lines.filter((line) => line === DROPPED_LINE).length, 1);
  assert.equal(s.clients[0].left, 1);
  s.runTimer(3000);
  assert.deepEqual(s.clients[1].calls, ['join']);
  // The first client's late confirm changes nothing
  s.clients[0].handlers.joinConfirm(0);
  assert.deepEqual(statuses(s), []);
  // Never confirmed without chat either: the start failed
  s.runTimer(JOIN_CONFIRM_TIMEOUT_MS);
  await tick();
  assert.deepEqual(statuses(s), ['rtms_failed']);
  assert.equal(s.manager.size(), 0);

  // Confirmed in time: no timer is left behind
  const fine = setup({ chatSupported: true });
  await joined(fine);
  assert.deepEqual(fine.timers, []);
  // Without chat a first join waits for its confirm as before: no timer
  const plain = setup();
  await plain.manager.started(started());
  assert.deepEqual(plain.timers, []);
});

test('two streams in a row that could only be joined without chat: chat is not asked for again in this process', async () => {
  const s = setup({ chatSupported: true });
  /** A stream whose join with chat is refused and whose join without it gets in. */
  const dropsChat = async (n) => {
    await s.manager.started(started({ rtms_stream_id: `stream-${n}`, operator_id: `op-${n}`, meeting_uuid: `MEETING-${n}==` }));
    const first = s.clients.at(-1);
    assert.deepEqual(first.calls, ['onChatData', 'enableChat(true)', 'join'], `stream ${n}`);
    first.handlers.joinConfirm(13);
    await tick();
    s.runTimer(3000);
    s.clients.at(-1).handlers.joinConfirm(0);
    await tick();
  };
  const withChat = async (n) => {
    const client = await joined(s, started({ rtms_stream_id: `stream-${n}`, operator_id: `op-${n}`, meeting_uuid: `MEETING-${n}==` }));
    assert.deepEqual(client.calls, ['onChatData', 'enableChat(true)', 'join'], `stream ${n}`);
  };
  await dropsChat(1);
  // One that joins fine with chat starts the count again
  await withChat(2);
  await dropsChat(3);
  // A rejoin of a stream that dropped chat is the same stream, not a second one
  await s.manager.started(started({ rtms_stream_id: 'stream-3', operator_id: 'op-3', meeting_uuid: 'MEETING-3==', server_urls: 'wss://other.zoom.example' }));
  s.clients.at(-1).handlers.joinConfirm(0);
  await tick();
  assert.equal(s.lines.includes(OFF_LINE), false);
  await withChat(4);
  await dropsChat(5);
  assert.equal(s.lines.includes(OFF_LINE), false);
  await dropsChat(6);
  assert.equal(s.lines.filter((line) => line === OFF_LINE).length, 1);

  // From here on no stream asks, and nothing more is said about it
  const later = await joined(s, started({ rtms_stream_id: 'stream-7', operator_id: 'op-7', meeting_uuid: 'MEETING-7==' }));
  assert.deepEqual(later.calls, ['join']);
  assert.equal(later.handlers.chat, undefined);
  assert.equal(s.lines.filter((line) => line === OFF_LINE).length, 1);
  // No line names a stream or a meeting
  for (const value of ['MEETING-', 'stream-', 'op-']) assert.equal(s.lines.join('\n').includes(value), false, value);

  // A stream that dropped chat and never got in does not count
  const other = setup({ chatSupported: true });
  for (const n of [1, 2, 3]) {
    await other.manager.started(started({ rtms_stream_id: `stream-${n}`, operator_id: `op-${n}`, meeting_uuid: `MEETING-${n}==` })); // eslint-disable-line no-await-in-loop
    other.clients.at(-1).handlers.leave(14);
    other.runTimer(3000);
    other.clients.at(-1).handlers.leave(14);
    await tick(); // eslint-disable-line no-await-in-loop
  }
  assert.equal(other.lines.includes(OFF_LINE), false);
  await other.manager.started(started({ rtms_stream_id: 'stream-4', meeting_uuid: 'MEETING-4==' }));
  assert.deepEqual(other.clients.at(-1).calls, ['onChatData', 'enableChat(true)', 'join']);
});

test('status 16 is not about chat (a duplicate connection, seen on a quick restart): chat is asked for again', async () => {
  const s = setup({ chatSupported: true });
  await s.manager.started(started());
  s.clients[0].handlers.joinConfirm(16);
  await tick();
  await s.manager.started(started({ server_urls: 'wss://other.zoom.example' }));
  assert.deepEqual(s.clients[s.clients.length - 1].calls, ['onChatData', 'enableChat(true)', 'join']);
});
