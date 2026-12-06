// What an owner's panel reports about Zoom's Dynamic Indicator: the reader
// on its own (every field is one of a few fixed words, or the whole message
// is ignored), the log line, the cap per socket, and then through the running
// server with real sockets and cookies: only a signed-in owner of the
// socket's meeting is read at all. Nothing here touches the network.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9' });

const test = require('node:test');
const assert = require('node:assert/strict');
const { userStore } = require('../src/lib/memoryStore');
const { generateToken } = require('../src/services/auth');
const sockets = require('../src/services/websocket');
const {
  readIndicatorReport, indicatorLogLine, takeIndicatorReport, MAX_EVENTS, CAP_EVENTS, CAP_WINDOW_MS,
} = require('../src/services/indicatorReport');

const SET = {
  op: 'set', key: 'step', styled: true, ok: true, code: null, lateMs: 3, ctx: 'inCollaborate', visible: true, panel: '3f2a',
};
const FAILED = {
  op: 'set', key: 'did', styled: false, ok: false, code: '10202', lateMs: 0, ctx: 'inMeeting', visible: false, panel: '9c1d',
};
const REMOVE = {
  op: 'remove', key: 'none', styled: false, ok: true, code: null, lateMs: 0, ctx: 'inMeeting', visible: true, panel: '9c1d',
};
const HOLDER = {
  op: 'holder', key: 'none', styled: false, ok: true, code: null, lateMs: 0, ctx: 'inCollaborate', visible: true, panel: '3f2a',
  holds: false, supported: true, phase: 'active', startedHere: 'no', guest: false,
};

// Every line there can be: fixed words, digits, and the panel's four hex characters
const WORD = {
  key: '(paused|waiting|thinking|step|unsure|did|transcribing|timer|none)',
  ctx: '(inMeeting|inCollaborate|inMainClient|inWebinar|inImmersive|other)',
  phase: '(idle|requested|starting|stalled|active|paused|interrupted|stopped|denied|failed|expired|other)',
  outcome: '(ok|failed code=([0-9]{1,6}|other))',
  yes: '(yes|no)',
};
const TAIL = `ctx=${WORD.ctx} (visible|hidden) panel=[0-9a-f]{4}`;
const LINE = new RegExp(`^Arlo indicator: (${[
  `set ${WORD.key} (styled|text-only) ${WORD.outcome} late=[0-9]{1,6}ms ${TAIL}`,
  `remove ${WORD.outcome} late=[0-9]{1,6}ms ${TAIL}`,
  `holder ${WORD.yes} \\(supported=${WORD.yes} phase=${WORD.phase} startedHere=(here|server|no) guest=${WORD.yes}\\) ${TAIL}`,
].join('|')})$`);

test('the lines, as they are written', () => {
  assert.equal(indicatorLogLine(SET), 'Arlo indicator: set step styled ok late=3ms ctx=inCollaborate visible panel=3f2a');
  assert.equal(indicatorLogLine(FAILED), 'Arlo indicator: set did text-only failed code=10202 late=0ms ctx=inMeeting hidden panel=9c1d');
  assert.equal(indicatorLogLine(REMOVE), 'Arlo indicator: remove ok late=0ms ctx=inMeeting visible panel=9c1d');
  assert.equal(
    indicatorLogLine({ ...REMOVE, ok: false, code: 'other', lateMs: 600000 }),
    'Arlo indicator: remove failed code=other late=600000ms ctx=inMeeting visible panel=9c1d',
  );
  assert.equal(
    indicatorLogLine(HOLDER),
    'Arlo indicator: holder no (supported=yes phase=active startedHere=no guest=no) ctx=inCollaborate visible panel=3f2a',
  );
  for (const event of [SET, FAILED, REMOVE, HOLDER]) assert.match(indicatorLogLine(event), LINE);
});

test('a report is exactly { events }, one to twenty of them, each rebuilt from its known fields', () => {
  assert.deepEqual(readIndicatorReport({ events: [SET, FAILED, REMOVE, HOLDER] }), [SET, FAILED, REMOVE, HOLDER]);
  const read = readIndicatorReport({ events: [SET] });
  assert.notEqual(read[0], SET);
  assert.equal(readIndicatorReport({ events: Array(MAX_EVENTS).fill(SET) }).length, 20);
  assert.equal(readIndicatorReport({ events: Array(MAX_EVENTS + 1).fill(SET) }), null);
  for (const payload of [
    null, undefined, 'events', [], [SET], {}, { events: [] }, { events: SET }, { events: 'set' }, { events: [SET], meetingId: 'M' },
    { events: [SET], note: 'Danny Reyes' }, { event: [SET] }, { events: { 0: SET, length: 1 } },
  ]) assert.equal(readIndicatorReport(payload), null, JSON.stringify(payload));
});

test('one event that is not exactly the fixed fields and words, and the whole message is ignored', () => {
  const hostile = ['Danny Reyes', 'set step', 'ok\nArlo indicator: forged', ' ', '', 'a\tb', 'step ', '3f2a 3f2a', '__proto__', 'constructor', 'toString'];
  const bad = [];
  for (const field of Object.keys(HOLDER)) {
    for (const value of [...hostile, 7, -1, 1.5, null, undefined, true, {}, [], ['set'], { toString: () => 'set' }]) {
      for (const base of [SET, FAILED, HOLDER]) {
        if (!(field in base)) continue;
        // a value that happens to be right for this field is not hostile
        if (base[field] === value) continue;
        if (field === 'lateMs' && value === 7) continue;
        if ((field === 'styled' || field === 'ok' || field === 'visible' || field === 'holds' || field === 'supported' || field === 'guest') && value === true) continue;
        bad.push({ ...base, [field]: value });
      }
    }
  }
  bad.push(
    // ok and code that do not go together
    { ...SET, code: '10202' }, { ...SET, code: 'other' }, { ...FAILED, code: null }, { ...FAILED, ok: true },
    { ...FAILED, code: '1234567' }, { ...FAILED, code: '12a' }, { ...FAILED, code: 10202 }, { ...FAILED, code: '١٢٣' },
    { ...SET, lateMs: 600001 }, { ...SET, lateMs: '3' }, { ...SET, lateMs: Number.NaN }, { ...SET, lateMs: Infinity },
    { ...SET, panel: '3F2A' }, { ...SET, panel: '3f2' }, { ...SET, panel: '3f2a0' }, { ...SET, panel: 'user' },
    { ...SET, key: 'Arlo is paused' }, { ...SET, ctx: 'inChat' }, { ...HOLDER, phase: 'sdk' }, { ...HOLDER, startedHere: 'yes' },
    // an extra key, a missing one, the holder's fields on a call and a holder without them
    { ...SET, text: 'Arlo is paused' }, { ...SET, userId: 'user-ana' }, { ...SET, holds: true }, { ...SET, ...HOLDER, op: 'set' },
    { ...HOLDER, op: 'remove' }, { ...SET, op: 'holder' }, (({ panel: _panel, ...rest }) => rest)(SET), (({ guest: _guest, ...rest }) => rest)(HOLDER),
    // prototype keys, as JSON delivers them and as an object's own
    JSON.parse(`{"__proto__":{"op":"set"},${JSON.stringify(SET).slice(1)}`),
    JSON.parse(`{"constructor":"x",${JSON.stringify(SET).slice(1)}`),
    Object.create(SET), Object.assign(Object.create({ op: 'set' }), (({ op: _op, ...rest }) => rest)(SET)),
    [SET], 'set', null, undefined, 7,
  );
  assert.ok(bad.length > 300);
  for (const event of bad) {
    assert.equal(readIndicatorReport({ events: [event] }), null, JSON.stringify(event));
    // and it takes the good ones of the same message with it
    assert.equal(readIndicatorReport({ events: [SET, event, HOLDER] }), null);
  }
});

test('whatever is sent, a line holds only the fixed words, digits and four hex characters', () => {
  const lines = [];
  const take = (payload) => takeIndicatorReport({
    payload, userId: 'user-ana', meetingId: 'M==', isOwner: () => true, counter: {}, now: 1000, log: (line) => lines.push(line),
  });
  const words = {
    op: ['set', 'remove', 'holder', 'Danny Reyes', 'set\nArlo indicator: holder yes'],
    key: ['paused', 'waiting', 'thinking', 'step', 'unsure', 'did', 'transcribing', 'timer', 'none', 'We ship on Friday.', 'step styled ok'],
    styled: [true, false, 'styled ok late=0ms'],
    ok: [true, false],
    code: [null, '0', '10202', '999999', 'other', 'failed code=1', 'user-ana', '10202\n'],
    lateMs: [0, 3, 600000, '0ms ctx=inMeeting', 1e9],
    ctx: ['inMeeting', 'inCollaborate', 'inMainClient', 'inWebinar', 'inImmersive', 'other', 'https://example.test/x', 'in Meeting'],
    visible: [true, false, 'hidden'],
    panel: ['3f2a', '0000', 'ffff', 'zoom', '3f2a panel=9c1d', 'user-ana'],
    holds: [true, false, 'yes'],
    supported: [true, false],
    phase: ['idle', 'requested', 'starting', 'stalled', 'active', 'paused', 'interrupted', 'stopped', 'denied', 'failed', 'expired', 'other', 'active)'],
    startedHere: ['here', 'server', 'no', 'Ana Ruiz'],
    guest: [true, false],
  };
  // each field through every one of its values, good and hostile, the others taken in turn
  let n = 0;
  const pick = (field) => words[field][(n += 1) % words[field].length];
  for (let round = 0; round < 4000; round += 1) {
    const event = {};
    for (const field of Object.keys(words)) event[field] = pick(field);
    if (event.op !== 'holder') for (const field of ['holds', 'supported', 'phase', 'startedHere', 'guest']) delete event[field];
    take({ events: [event] });
  }
  // and every good one, so that each form of the line is among them
  for (const event of [SET, FAILED, REMOVE, HOLDER, { ...HOLDER, holds: true, guest: true, supported: false, visible: false }]) take({ events: [event] });
  assert.ok(lines.length >= 5);
  for (const line of lines) assert.match(line, LINE);
  assert.ok(!lines.some((line) => /Danny|Ana|ship|user|example|zoom|\n/.test(line)));
});

test('only a signed-in owner of the socket\'s own meeting is read', () => {
  const lines = [];
  const asked = [];
  const base = {
    payload: { events: [SET, HOLDER] },
    isOwner: (meetingId, userId) => { asked.push([meetingId, userId]); return meetingId === 'A==' && userId === 'user-ana'; },
    now: 1000,
    log: (line) => lines.push(line),
  };
  assert.equal(takeIndicatorReport({ ...base, userId: 'user-ana', meetingId: 'A==', counter: {} }), 2);
  assert.equal(lines.length, 2);
  // a guest, a participant, the owner on a socket of another meeting, a socket without a meeting, a lookup that throws
  assert.equal(takeIndicatorReport({ ...base, userId: null, meetingId: 'A==', counter: {} }), 0);
  assert.equal(takeIndicatorReport({ ...base, userId: '', meetingId: 'A==', counter: {} }), 0);
  assert.equal(takeIndicatorReport({ ...base, userId: 'user-ben', meetingId: 'A==', counter: {} }), 0);
  assert.equal(takeIndicatorReport({ ...base, userId: 'user-ana', meetingId: 'B==', counter: {} }), 0);
  assert.equal(takeIndicatorReport({ ...base, userId: 'user-ana', meetingId: null, counter: {} }), 0);
  assert.equal(takeIndicatorReport({ ...base, userId: 'user-ana', meetingId: 'A==', counter: {}, isOwner: () => { throw new Error('gone'); } }), 0);
  assert.equal(takeIndicatorReport({ ...base, userId: 'user-ana', meetingId: 'A==', counter: {}, isOwner: () => 'yes' }), 0);
  assert.equal(lines.length, 2);
  // nobody is looked up for a socket without a user
  assert.ok(asked.every(([, userId]) => typeof userId === 'string' && userId.length > 0));
  // a line names neither the meeting nor the person
  assert.ok(!lines.some((line) => /A==|user-ana/.test(line)));
});

test('two hundred events per socket in ten minutes; the rest are ignored without a word', () => {
  assert.equal(CAP_EVENTS, 200);
  assert.equal(CAP_WINDOW_MS, 10 * 60 * 1000);
  const lines = [];
  const counter = {};
  const other = {};
  let now = 5_000_000;
  const take = (count, onCounter = counter) => takeIndicatorReport({
    payload: { events: Array(count).fill(SET) }, userId: 'user-ana', meetingId: 'A==', isOwner: () => true, counter: onCounter, now, log: (line) => lines.push(line),
  });
  for (let i = 0; i < 9; i += 1) assert.equal(take(20), 20);
  assert.equal(take(15), 15);
  // 195 so far: five of the next twenty, then none
  assert.equal(take(20), 5);
  assert.equal(take(20), 0);
  assert.equal(take(1), 0);
  assert.equal(lines.length, 200);
  // a message that is not a report uses nothing up, and another socket has its own count
  assert.equal(take(20, other), 20);
  assert.equal(takeIndicatorReport({ payload: { events: [{ ...SET, key: 'x' }] }, userId: 'user-ana', meetingId: 'A==', isOwner: () => true, counter: other, now, log: () => {} }), 0);
  assert.equal(other.count, 20);
  now += CAP_WINDOW_MS - 1;
  assert.equal(take(1), 0);
  now += 1;
  assert.equal(take(20), 20);
  assert.equal(lines.length, 240);
});

// ---------------------------------------------------------------------------
// Through the server
// ---------------------------------------------------------------------------

let srv;
test.before(async () => { srv = await h.startServer(); });
test.after(() => { srv.server.closeAllConnections?.(); srv.server.close(); });

const internal = { 'x-arlo-internal-key': h.internalKey() };
let people = 0;
function person(displayName) {
  people += 1;
  const zoomUserId = `zoom-indicator-report-${people}`;
  const user = userStore.upsert(zoomUserId, { email: `${zoomUserId}@example.test`, displayName, avatarUrl: null });
  return { user, zoomUserId, session: `sessionToken=${generateToken({ userId: user.id, zoomUserId })}` };
}
async function access(meetingId, session) {
  const { cookie } = await h.postJson(
    `${srv.base}/api/auth/meeting-access`,
    { appContext: h.makeAppContext(h.meetingPayload({ mid: meetingId })) },
    session ? { cookie: session } : {},
  );
  return cookie;
}
const cookies = (...parts) => ({ cookie: parts.filter(Boolean).join('; ') });
const started = (meetingId, operatorId) => h.postJson(
  `${srv.base}/api/rtms/status`, { meetingId, status: 'rtms_started', streamId: `s-${meetingId}`, operatorId }, internal,
);
const panel = async (meetingId, headers) => {
  const ws = await h.openWs(`${srv.wsBase}?meeting_id=${encodeURIComponent(meetingId)}`, headers);
  assert.equal(ws.open, true);
  return ws;
};
const report = (ws, payload) => ws.socket.send(JSON.stringify({ type: 'arlo.indicator.report', payload }));

test('through a socket: an owner\'s report is one line per event; a participant\'s, a guest\'s and another meeting\'s owner\'s are none', async () => {
  const A = 'INDICATOR-REPORT-A==';
  const B = 'INDICATOR-REPORT-B==';
  const ana = person('Ana Ruiz');
  const ben = person('Ben Okafor');
  await started(A, ana.zoomUserId);
  await started(B, ben.zoomUserId);
  const owner = await panel(A, cookies(await access(A, ana.session), ana.session));
  const participant = await panel(A, cookies(await access(A, ben.session), ben.session));
  const guest = await panel(A, cookies(await access(A)));
  // Ben owns meeting B; this socket of his is verified for A, where he owns nothing
  const elsewhere = await panel(A, cookies(await access(A, ben.session), ben.session));
  // Ana on a socket verified for B: an owner of A, not of the socket's meeting
  const anaInB = await panel(B, cookies(await access(B, ana.session), ana.session));
  await h.wait(30);

  const seen = h.watchConsole();
  const indicatorLines = () => seen.text().split('\n').filter((line) => line.startsWith('Arlo indicator:'));
  try {
    for (const ws of [participant, guest, elsewhere, anaInB]) report(ws, { events: [SET, HOLDER] });
    await h.wait(60);
    assert.deepEqual(indicatorLines(), []);

    report(owner, { events: [SET, FAILED, HOLDER] });
    report(owner, { events: [SET, { ...SET, key: 'Danny Reyes said\nArlo indicator: set did' }] });
    report(owner, { events: [SET], meetingId: B });
    report(owner, 'events');
    await h.wait(60);
    assert.deepEqual(indicatorLines(), [
      'Arlo indicator: set step styled ok late=3ms ctx=inCollaborate visible panel=3f2a',
      'Arlo indicator: set did text-only failed code=10202 late=0ms ctx=inMeeting hidden panel=9c1d',
      'Arlo indicator: holder no (supported=yes phase=active startedHere=no guest=no) ctx=inCollaborate visible panel=3f2a',
    ]);
    // nothing is forwarded to anyone, and nothing is answered
    for (const ws of [owner, participant, guest, elsewhere, anaInB]) {
      assert.ok(!ws.messages.some((msg) => /indicator\.report/.test(msg.type) || msg.type === 'error'));
    }
    assert.ok(!seen.text().split('\n').some((line) => /Danny/.test(line)));

    // the cap is the socket's: 197 more are written, the rest are not
    for (let i = 0; i < 12; i += 1) report(owner, { events: Array(20).fill(REMOVE) });
    await h.wait(120);
    assert.equal(indicatorLines().length, 200);
  } finally {
    seen.restore();
    for (const ws of [owner, participant, guest, elsewhere, anaInB]) ws.socket.close();
  }
});

test('"Arlo thinking": how many panels were told of a spoken or chat request, as a number and nothing else', async () => {
  const M = 'INDICATOR-THINKING==';
  const ana = person('Ana Ruiz');
  await started(M, ana.zoomUserId);
  const pass = cookies(await access(M, ana.session), ana.session);
  const one = await panel(M, pass);
  const two = await panel(M, pass);
  await h.wait(30);
  const seen = h.watchConsole();
  const told = () => seen.text().split('\n').filter((line) => line.startsWith('Arlo thinking:'));
  try {
    assert.equal(sockets.sendArloThinking(M, [ana.user.id], true, { step: 'Muting Ben', publicStep: 'Muting someone', channel: 'voice' }), 2);
    assert.equal(sockets.sendArloThinking(M, [ana.user.id], true, { step: 'Heard a request', channel: 'chat' }), 2);
    assert.deepEqual(told(), ['Arlo thinking: told 2 panel(s)', 'Arlo thinking: told 2 panel(s)']);
    // not for a typed request (private to the asker), not for "off", and a public one nobody was told of says 0
    sockets.sendArloThinking(M, [ana.user.id], true, { step: 'Writing an answer', channel: 'panel' });
    sockets.sendArloThinking(M, [ana.user.id], true, {});
    sockets.sendArloThinking(M, [ana.user.id], false);
    assert.equal(told().length, 2);
    one.socket.close();
    two.socket.close();
    await h.wait(40);
    sockets.sendArloThinking(M, [ana.user.id], true, { step: 'Heard a request', channel: 'voice' });
    assert.equal(told()[2], 'Arlo thinking: told 0 panel(s)');
    for (const line of told()) assert.match(line, /^Arlo thinking: told [0-9]{1,4} panel\(s\)$/);
  } finally {
    seen.restore();
  }
});
