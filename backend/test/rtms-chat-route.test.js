// POST /api/rtms/chat in the running server: a message of the meeting chat
// from the rtms service. Who may send one, what a body must be, that nothing
// of chat is stored, sent to a panel or logged, and that "Arlo, …" in it is
// a request like a spoken one, with channel 'chat'. The model calls are
// replaced: nothing reaches the network.
const h = require('./helpers');

const watched = h.watchConsole();
h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9' });
watched.watch();

const test = require('node:test');
const assert = require('node:assert/strict');
const openrouter = require('../src/services/openrouter');
const config = require('../src/config');
const { userStore } = require('../src/lib/memoryStore');
const { generateToken } = require('../src/services/auth');
const { getMeetingStore } = require('../src/storage');
const { getAgentRuntime } = require('../src/services/agent');
const { sendArloThinking } = require('../src/services/websocket');

// In no log line, whatever happens: what was written, and who wrote it
const SECRET = 'Zebra-Quartz-9';
const NAME = 'Ben Zebrowski';

let srv;
const real = { notes: openrouter.generateLiveNotes, ask: openrouter.answerFromTranscript, choose: openrouter.chooseTool };
let pick;
let chosen;
test.before(async () => { srv = await h.startServer(); });
test.beforeEach(() => {
  chosen = [];
  pick = async () => ({ tool: 'share_notes', args: {} });
  openrouter.generateLiveNotes = async () => ({ summary: 'They ship Friday.', decisions: ['Ship Friday'], actionItems: [] });
  openrouter.answerFromTranscript = async () => 'On Friday.';
  openrouter.chooseTool = async (input) => { chosen.push(input); return pick(input); };
});
test.after(() => {
  openrouter.generateLiveNotes = real.notes;
  openrouter.answerFromTranscript = real.ask;
  openrouter.chooseTool = real.choose;
  watched.restore();
  srv.server.closeAllConnections?.();
  srv.server.close();
});

const internal = { 'x-arlo-internal-key': h.internalKey() };
const status = (meetingId, body) => h.postJson(`${srv.base}/api/rtms/status`, { meetingId, ...body }, internal);
let lineNo = 0;
const say = (meetingId, text, { speakerId = '8', speakerLabel = 'Ben' } = {}) => {
  lineNo += 1;
  return h.postJson(
    `${srv.base}/api/rtms/broadcast`,
    { meetingId, streamId: 's1', segment: { seqNo: lineNo, text, speakerId, speakerLabel, tStartMs: lineNo * 1000, tEndMs: lineNo * 1000 } },
    internal,
  );
};
let messageNo = 0;
const message = (meetingId, overrides = {}) => {
  messageNo += 1;
  return {
    meetingId, senderId: '8', senderName: NAME, text: 'Arlo, share the notes with everyone', messageId: `msg-${messageNo}`, timestamp: 1735689600123, ...overrides,
  };
};
const chat = (meetingId, overrides = {}, headers = internal) => h.postJson(`${srv.base}/api/rtms/chat`, message(meetingId, overrides), headers);

let people = 0;
function person(displayName) {
  people += 1;
  const zoomUserId = `zoom-chat-route-${people}`;
  const user = userStore.upsert(zoomUserId, { email: `${zoomUserId}@example.test`, displayName, avatarUrl: null });
  return { user, zoomUserId, session: `sessionToken=${generateToken({ userId: user.id, zoomUserId })}` };
}
async function access(meetingId) {
  const { cookie } = await h.postJson(
    `${srv.base}/api/auth/meeting-access`,
    { appContext: h.makeAppContext(h.meetingPayload({ mid: meetingId })) },
  );
  return cookie;
}
const cookies = (...parts) => ({ cookie: parts.filter(Boolean).join('; ') });
const url = (meetingId, path) => `${srv.base}/api/meetings/by-zoom-id/${encodeURIComponent(meetingId)}/${path}`;
async function call(method, meetingId, path, { headers = {}, body } = {}) {
  const res = await fetch(url(meetingId, path), {
    method, headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
/** A meeting Ana (and Cy) brought Arlo into, with Ben in it signed in, and one line said. */
async function meetingWith(meetingId) {
  const ana = person('Ana Ruiz');
  const cy = person('Cy Young');
  const ben = person('Ben Okafor');
  const pass = await access(meetingId);
  await status(meetingId, { status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId });
  await status(meetingId, { status: 'rtms_started', streamId: 's2', operatorId: cy.zoomUserId });
  await say(meetingId, 'We ship on Friday.', { speakerId: '7', speakerLabel: 'Ana' });
  return {
    meetingId, ana, cy, ben, pass,
    owner: cookies(pass, ana.session), owner2: cookies(pass, cy.session), participant: cookies(pass, ben.session), guest: cookies(pass),
  };
}
const panel = async (meetingId, headers) => {
  const ws = await h.openWs(`${srv.wsBase}?meeting_id=${encodeURIComponent(meetingId)}`, headers);
  assert.equal(ws.open, true);
  return ws;
};
const of = (ws, type) => ws.messages.filter((msg) => msg.type === type);
const closeAll = (...panels) => panels.forEach((ws) => ws.socket.close());
const transcript = async (m) => (await call('GET', m.meetingId, 'transcript', { headers: m.owner })).body.segments.map((s) => s.text);
const actions = async (m, headers = m.owner) => (await call('GET', m.meetingId, 'arlo/actions', { headers })).body.actions;
/** Everything the store holds of a meeting, as one string. */
const held = (meetingId) => {
  const store = getMeetingStore();
  return JSON.stringify([store.listSegments(meetingId), store.listEvents(meetingId), store.listActions(meetingId), store.getNotes(meetingId), store.getMeta(meetingId)]);
};
const notesShared = async (m) => (await call('GET', m.meetingId, 'arlo/state', { headers: m.guest })).body.notesShared;

test('only the rtms service may send a chat message', async () => {
  const m = await meetingWith('CHAT-AUTH==');
  const ownerPanel = await panel(m.meetingId, m.owner);
  for (const headers of [
    {},
    { 'x-arlo-internal-key': '' },
    { 'x-arlo-internal-key': 'wrong' },
    { 'x-arlo-internal-key': `${h.internalKey()}x` },
    { 'x-arlo-internal-key': h.internalKey().toUpperCase() },
    m.owner, // a signed-in owner in the meeting is not the rtms service
    { authorization: `Bearer ${h.internalKey()}` },
  ]) {
    const res = await chat(m.meetingId, {}, headers);
    assert.equal(res.status, 401, JSON.stringify(Object.keys(headers)));
    assert.deepEqual(res.body, { error: 'Unauthorized' });
  }
  const got = await fetch(`${srv.base}/api/rtms/chat`, { headers: internal });
  assert.notEqual(got.status, 200);
  await h.wait(100);
  assert.equal(chosen.length, 0);
  assert.deepEqual(of(ownerPanel, 'arlo.approval'), []);
  closeAll(ownerPanel);
});

test('a body is the six fields with their types and lengths, and nothing else', async () => {
  const m = await meetingWith('CHAT-BODY==');
  const ownerPanel = await panel(m.meetingId, m.owner);
  const bad = [
    ['meetingId', undefined], ['meetingId', null], ['meetingId', ''], ['meetingId', 42], ['meetingId', 'x'.repeat(257)], ['meetingId', [m.meetingId]],
    ['senderId', undefined], ['senderId', ''], ['senderId', 8], ['senderId', 'x'.repeat(65)], ['senderId', ['8']], ['senderId', { id: '8' }], ['senderId', true],
    ['senderName', undefined], ['senderName', ''], ['senderName', 42], ['senderName', 'n'.repeat(101)], ['senderName', ['Ben']],
    ['text', undefined], ['text', null], ['text', ''], ['text', '   '], ['text', 42], ['text', 'a'.repeat(2001)], ['text', ['Arlo, share the notes']], ['text', { text: 'Arlo, hi' }],
    ['messageId', undefined], ['messageId', ''], ['messageId', 7], ['messageId', 'x'.repeat(65)], ['messageId', {}],
    ['timestamp', undefined], ['timestamp', null], ['timestamp', '1735689600123'], ['timestamp', -1], ['timestamp', 1.5], ['timestamp', Number.MAX_SAFE_INTEGER + 2],
  ];
  for (const [field, value] of bad) {
    const res = await chat(m.meetingId, { [field]: value });
    assert.equal(res.status, 400, `${field}: ${JSON.stringify(value)}`);
    assert.deepEqual(res.body, { error: 'Invalid chat payload' });
  }
  // An extra key, whatever it is
  for (const extra of [{ streamId: 's1' }, { segment: { text: 'x' } }, { operatorId: 'op' }, { channel: 'panel' }, { askedBy: { userId: m.ana.user.id } }, { __proto__x: 1 }, { extra: null }]) {
    assert.equal((await chat(m.meetingId, extra)).status, 400, JSON.stringify(extra));
  }
  // Not an object at all
  for (const body of ['[]', '"Arlo, share the notes"', 'null', '42', '[{"meetingId":"CHAT-BODY=="}]']) {
    const res = await fetch(`${srv.base}/api/rtms/chat`, { method: 'POST', headers: { ...internal, 'content-type': 'application/json' }, body });
    assert.equal(res.status, 400, body);
  }
  const proto = await fetch(`${srv.base}/api/rtms/chat`, {
    method: 'POST',
    headers: { ...internal, 'content-type': 'application/json' },
    body: `{"__proto__":{"meetingId":"${m.meetingId}","senderId":"8","senderName":"Ben","text":"Arlo, share the notes","messageId":null,"timestamp":1}}`,
  });
  assert.equal(proto.status, 400);
  await h.wait(100);
  assert.equal(chosen.length, 0);

  // The longest of each is taken, and so is a sender or an id that is not known
  const ok = await chat(m.meetingId, { senderId: 'x'.repeat(64), senderName: 'n'.repeat(100), text: 'a'.repeat(2000), messageId: 'i'.repeat(64), timestamp: 0 });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { received: true });
  assert.equal((await chat(m.meetingId, { senderId: null, senderName: null, messageId: null, text: 'hello' })).status, 200);
  closeAll(ownerPanel);
});

test('a chat message that is no request leaves nothing: not in the meeting\'s data, not on a panel, not in a log', async () => {
  const m = await meetingWith('CHAT-NOTHING==');
  const [ownerPanel, benPanel, guestPanel] = await Promise.all([panel(m.meetingId, m.owner), panel(m.meetingId, m.participant), panel(m.meetingId, m.guest)]);
  await h.wait(100);
  const before = [ownerPanel, benPanel, guestPanel].map((ws) => ws.messages.length);
  const stored = held(m.meetingId);

  const messages = [
    `The code is ${SECRET}`,
    `I asked Arlo, share the notes ${SECRET}`,
    `Arlo: Arlo, share the notes with everyone ${SECRET}`, // Arlo's own post, come back
    `arlo ： Arlo, share the notes ${SECRET}`,
    `Arlo is great ${SECRET}`,
    'Arlo',
  ];
  for (const text of messages) {
    const res = await chat(m.meetingId, { text });
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { received: true });
  }
  await h.wait(150);

  assert.equal(chosen.length, 0);
  assert.deepEqual([ownerPanel, benPanel, guestPanel].map((ws) => ws.messages.length), before);
  assert.deepEqual(await transcript(m), ['We ship on Friday.']);
  assert.deepEqual(await actions(m), []);
  assert.equal(held(m.meetingId), stored);
  assert.equal(getAgentRuntime().chat.remembered(m.meetingId), 0);
  assert.equal(await notesShared(m), false);
  closeAll(ownerPanel, benPanel, guestPanel);
});

test('"Arlo, …" in the chat from anyone: the owners get the sheet a spoken request gets, with channel chat; the chat itself goes nowhere', async () => {
  const m = await meetingWith('CHAT-SHEET==');
  const [anaPanel, cyPanel, benPanel, guestPanel] = await Promise.all([
    panel(m.meetingId, m.owner), panel(m.meetingId, m.owner2), panel(m.meetingId, m.participant), panel(m.meetingId, m.guest),
  ]);
  await h.wait(100);
  const others = [benPanel, guestPanel].map((ws) => ws.messages.length);

  const sent = message(m.meetingId, { text: `Arlo, share the notes with everyone ${SECRET}` });
  const res = await h.postJson(`${srv.base}/api/rtms/chat`, sent, internal);
  assert.deepEqual([res.status, res.body], [200, { received: true }]);
  // Zoom's stream "can contain duplicates", and each owner's stream delivers the chat: the same id is one request
  await h.postJson(`${srv.base}/api/rtms/chat`, sent, internal);
  await h.postJson(`${srv.base}/api/rtms/chat`, { ...sent, timestamp: 1735689600999 }, internal);
  await h.wait(200);

  assert.equal(chosen.length, 1);
  assert.equal(chosen[0].request, `share the notes with everyone ${SECRET}`);
  // The model that picks gets the request and the meeting's state as fixed sentences: no name, no id
  assert.deepEqual(Object.keys(chosen[0]).filter((key) => key !== 'signal').sort(), ['model', 'request', 'state', 'tools']);
  assert.equal(JSON.stringify(chosen[0]).includes('Zebrowski'), false);

  const sheets = of(anaPanel, 'arlo.approval');
  assert.equal(sheets.length, 1);
  const { data } = sheets[0];
  assert.deepEqual(data, {
    meetingId: m.meetingId,
    id: data.id,
    kind: 'agent_action',
    askedBy: NAME,
    askerVerified: false,
    expiresAt: data.expiresAt,
    expiresInMs: data.expiresInMs,
    question: 'Share the notes with everyone in the meeting?',
    primaryLabel: 'Share notes',
    channel: 'chat',
    request: `share the notes with everyone ${SECRET}`,
  });
  assert.deepEqual(of(cyPanel, 'arlo.approval'), sheets);
  // "Thinking" with how it was asked, to the owners
  const thinking = of(anaPanel, 'arlo.thinking').map((msg) => msg.data);
  assert.deepEqual(thinking[0], { meetingId: m.meetingId, on: true, step: 'Heard a request', publicStep: 'Heard a request', channel: 'chat' });
  assert.ok(thinking.filter((one) => one.on).every((one) => one.channel === 'chat'));
  assert.equal(thinking.at(-1).on, false);
  // Nobody else is told anything, and no chat text is on any socket but as the sheet's request
  assert.deepEqual([benPanel, guestPanel].map((ws) => ws.messages.length), others);
  for (const ws of [anaPanel, cyPanel]) {
    const withText = ws.messages.filter((msg) => JSON.stringify(msg).includes(SECRET));
    assert.deepEqual(withText.map((msg) => msg.type), ['arlo.approval']);
    assert.equal(ws.messages.some((msg) => msg.type === 'transcript.segment' && JSON.stringify(msg).includes('share the notes')), false);
  }
  // In the record for everyone, as a spoken request is: the server's label, the name, the channel
  const waiting = await actions(m, m.guest);
  assert.deepEqual(waiting.map((action) => [action.tool, action.status, action.label, action.askedBy, action.channel, action.public]),
    [['share_notes', 'waiting_approval', 'Asked to share the notes with everyone', NAME, 'chat', true]]);
  assert.equal(JSON.stringify(waiting).includes(SECRET), false);
  // Not in the transcript, and nothing was done
  assert.deepEqual(await transcript(m), ['We ship on Friday.']);
  assert.equal(await notesShared(m), false);

  // An owner agrees: done, and told to everyone as for a spoken request
  const agreed = await call('POST', m.meetingId, `arlo/approvals/${data.id}`, { headers: m.owner2, body: { approve: true } });
  assert.equal(agreed.status, 200);
  await h.wait(150);
  assert.equal(await notesShared(m), true);
  for (const ws of [anaPanel, cyPanel, benPanel, guestPanel]) {
    const did = of(ws, 'arlo.did').map((msg) => msg.data.action);
    assert.deepEqual(did.map((action) => [action.status, action.channel, action.public]), [['done', 'chat', true]]);
    assert.equal(JSON.stringify(did).includes(SECRET), false);
  }
  closeAll(anaPanel, cyPanel, benPanel, guestPanel);
});

test('an owner the server knows by the sender id: their own words run at once with the voice setting on, and get the sheet with it off', async () => {
  const m = await meetingWith('CHAT-OWNER==');
  const ownerPanel = await panel(m.meetingId, m.owner);
  assert.equal((await call('POST', m.meetingId, 'arlo/identity', { headers: m.owner, body: { participantId: '16778240', screenName: 'Ana Ruiz' } })).status, 200);

  // Her name, another id: not her
  await chat(m.meetingId, { senderId: '9', senderName: 'Ana Ruiz' });
  await h.wait(150);
  assert.equal(of(ownerPanel, 'arlo.approval').length, 1);
  assert.deepEqual([of(ownerPanel, 'arlo.approval')[0].data.askedBy, of(ownerPanel, 'arlo.approval')[0].data.askerVerified], ['Ana Ruiz', false]);
  assert.equal(await notesShared(m), false);
  // Nobody the SDK named
  await chat(m.meetingId, { senderId: null, senderName: 'Ana Ruiz', messageId: null });
  await h.wait(150);
  assert.equal(of(ownerPanel, 'arlo.approval').length, 2);
  assert.equal(of(ownerPanel, 'arlo.approval')[1].data.askerVerified, false);
  assert.equal(await notesShared(m), false);

  // Her id, whatever the name: done at once, no sheet
  await chat(m.meetingId, { senderId: '16778240', senderName: 'Renamed' });
  await h.wait(150);
  assert.equal(of(ownerPanel, 'arlo.approval').length, 2);
  assert.equal(await notesShared(m), true);
  const did = of(ownerPanel, 'arlo.did').map((msg) => msg.data.action).at(-1);
  assert.deepEqual([did.tool, did.status, did.channel, did.public, did.askedBy], ['share_notes', 'done', 'chat', true, 'Renamed']);

  // Words the model made more of than was written: the sheet, which says the server knows who wrote
  assert.equal((await call('PUT', m.meetingId, 'arlo/settings', { headers: m.owner, body: { shareNotes: false } })).status, 200);
  await chat(m.meetingId, { senderId: '16778240', senderName: 'Renamed', text: 'Arlo, everyone should see what we have' });
  await h.wait(150);
  assert.equal(of(ownerPanel, 'arlo.approval').length, 3);
  assert.deepEqual([of(ownerPanel, 'arlo.approval')[2].data.askerVerified, of(ownerPanel, 'arlo.approval')[2].data.channel], [true, 'chat']);
  assert.equal(await notesShared(m), false);

  // "Act on my voice without asking first" off: the sheet for her own words too
  const off = await fetch(`${srv.base}/api/preferences`, {
    method: 'PUT', headers: { ...m.owner, 'content-type': 'application/json' }, body: JSON.stringify({ actOnVoice: false }),
  });
  assert.equal(off.status, 200);
  await chat(m.meetingId, { senderId: '16778240', senderName: 'Renamed' });
  await h.wait(150);
  assert.equal(of(ownerPanel, 'arlo.approval').length, 4);
  assert.equal(of(ownerPanel, 'arlo.approval')[3].data.askerVerified, true);
  assert.equal(await notesShared(m), false);
  closeAll(ownerPanel);
});

test('dropped before any model: AI off, a meeting that is not held or was flushed, and while no owner has a panel open', async () => {
  const m = await meetingWith('CHAT-DROPPED==');
  // No owner has Arlo open (a participant has)
  const benPanel = await panel(m.meetingId, m.participant);
  assert.equal((await chat(m.meetingId)).status, 200);
  await h.wait(100);
  assert.equal(chosen.length, 0);
  assert.deepEqual(await actions(m), []);

  const ownerPanel = await panel(m.meetingId, m.owner);
  await h.wait(50);
  // AI off: nothing is looked at
  config.aiEnabled = false;
  try {
    assert.deepEqual((await chat(m.meetingId)).body, { received: true });
    await h.wait(100);
  } finally {
    config.aiEnabled = true;
  }
  assert.equal(chosen.length, 0);

  // A meeting nobody started: chat starts none
  assert.deepEqual((await chat('CHAT-NEVER-STARTED==')).body, { received: true });
  await h.wait(100);
  assert.equal(getMeetingStore().has('CHAT-NEVER-STARTED=='), false);
  assert.equal(chosen.length, 0);

  // Taken now
  await chat(m.meetingId);
  await h.wait(150);
  assert.equal(chosen.length, 1);
  assert.equal(of(ownerPanel, 'arlo.approval').length, 1);

  // The meeting ended: its data is gone, with what was remembered of its chat, and a late message is nothing
  closeAll(ownerPanel, benPanel);
  await status(m.meetingId, { status: 'rtms_stopped', streamId: 's1', meetingEnded: true });
  await h.wait(100);
  assert.equal(getMeetingStore().has(m.meetingId), false);
  assert.equal(getAgentRuntime().chat.remembered(m.meetingId), 0);
  assert.deepEqual((await chat(m.meetingId)).body, { received: true });
  await h.wait(100);
  assert.equal(getMeetingStore().has(m.meetingId), false);
  assert.equal(chosen.length, 1);
});

test('sendArloThinking takes chat as a channel, and still nothing that is not one', async () => {
  const m = await meetingWith('CHAT-THINKING==');
  const ownerPanel = await panel(m.meetingId, m.owner);
  await h.wait(50);
  const owners = [m.ana.user.id];
  const before = of(ownerPanel, 'arlo.thinking').length;
  sendArloThinking(m.meetingId, owners, true, { step: 'Heard a request', channel: 'chat' });
  sendArloThinking(m.meetingId, owners, true, { step: 'Heard a request', channel: 'Chat' });
  sendArloThinking(m.meetingId, owners, true, { step: 'Heard a request', channel: 'radio' });
  sendArloThinking(m.meetingId, owners, true, { step: 'Heard a request', channel: ['chat'] });
  sendArloThinking(m.meetingId, owners, false, { step: 'Heard a request', channel: 'chat' });
  await h.wait(100);
  assert.deepEqual(of(ownerPanel, 'arlo.thinking').slice(before).map((msg) => msg.data), [
    { meetingId: m.meetingId, on: true, step: 'Heard a request', channel: 'chat' },
    { meetingId: m.meetingId, on: true, step: 'Heard a request' },
    { meetingId: m.meetingId, on: true, step: 'Heard a request' },
    { meetingId: m.meetingId, on: true, step: 'Heard a request' },
    { meetingId: m.meetingId, on: false },
  ]);
  closeAll(ownerPanel);
});

// Last: everything the server printed while the tests above ran
test('no log line holds what was written in the chat, who wrote it, or a message id', () => {
  const printed = watched.text();
  for (const value of [SECRET, 'Zebrowski', 'Renamed', 'share the notes', 'msg-1']) assert.equal(printed.includes(value), false, value);
  // What is printed of a chat request: the tool and how it ended, as for speech
  assert.match(printed, /Arlo agent: share_notes waiting for approval \(chat\)/);
  assert.match(printed, /Arlo agent: share_notes done \(chat\)/);
});
