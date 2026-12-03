// A general question in the running server: POST …/arlo/ask with the asker's
// time zone, the zone a panel announces with its hands, a spoken question
// with its sheet, and what the log lines say. The model calls are replaced:
// nothing reaches the network.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9' });

const test = require('node:test');
const assert = require('node:assert/strict');
const openrouter = require('../src/services/openrouter');
const { userStore } = require('../src/lib/memoryStore');
const { generateToken } = require('../src/services/auth');
const { handsPanels } = require('../src/services/websocket');

const QUESTION = 'When is the next federal holiday?';
const ANSWER = 'Assuming the United States, the next federal holiday is Christmas Day on Friday, December 25.';

let srv;
const real = {
  notes: openrouter.generateLiveNotes, ask: openrouter.answerFromTranscript, choose: openrouter.chooseTool, general: openrouter.answerGeneral,
};
let pick;
let write;
let chosen;
let asked;
let fromTranscript;
let clientIp;
let testNo = 0;
test.before(async () => { srv = await h.startServer(); });
test.beforeEach(() => {
  testNo += 1;
  clientIp = `10.9.0.${testNo}`;
  chosen = [];
  asked = [];
  fromTranscript = [];
  pick = async () => ({ tool: 'answer_general', args: { question: QUESTION } });
  write = async () => ANSWER;
  openrouter.generateLiveNotes = async () => ({ summary: 'They ship Friday.', decisions: [], actionItems: [] });
  openrouter.answerFromTranscript = async (input) => { fromTranscript.push(input); return 'On Friday.'; };
  openrouter.chooseTool = async (input) => { chosen.push(input); return pick(input); };
  openrouter.answerGeneral = async (input) => { asked.push(input); return write(input); };
});
test.after(() => {
  openrouter.generateLiveNotes = real.notes;
  openrouter.answerFromTranscript = real.ask;
  openrouter.chooseTool = real.choose;
  openrouter.answerGeneral = real.general;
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

let people = 0;
function person(displayName) {
  people += 1;
  const zoomUserId = `zoom-agent-general-${people}`;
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
const url = (meetingId, path) => `${srv.base}/api/meetings/by-zoom-id/${encodeURIComponent(meetingId)}/arlo/${path}`;

async function call(method, meetingId, path, { headers = {}, body } = {}) {
  const res = await fetch(url(meetingId, path), {
    method,
    headers: { 'x-forwarded-for': clientIp, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}

/** A meeting Ana brought Arlo into, with Ben in it signed in. `spoken`: whether anyone has said anything yet. */
async function meetingWith(meetingId, { spoken = true } = {}) {
  const ana = person('Ana Ruiz');
  const ben = person('Ben Okafor');
  const pass = await access(meetingId);
  await status(meetingId, { status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId });
  if (spoken) await say(meetingId, 'The zebra budget is forty thousand.', { speakerId: '7', speakerLabel: 'Ana' });
  return {
    meetingId, ana, ben, pass, owner: cookies(pass, ana.session), participant: cookies(pass, ben.session),
  };
}
async function panel(meetingId, headers, hands) {
  const ws = await h.openWs(`${srv.wsBase}?meeting_id=${encodeURIComponent(meetingId)}`, headers);
  assert.equal(ws.open, true);
  ws.socket.send(JSON.stringify({ type: 'subscribe', payload: { meetingId } }));
  if (hands) ws.socket.send(JSON.stringify({ type: 'arlo.hands', payload: hands }));
  await h.wait(50);
  return ws;
}
const of = (ws, type) => ws.messages.filter((msg) => msg.type === type);
const ask = (m, body, headers = m.owner) => call('POST', m.meetingId, 'ask', { headers, body });
const OFF = {
  collaborate: false, sharingScreen: false, sharingArlo: false, timerRunning: false,
};

test('a typed general question: { answer, general: true }, and the model gets the question and the zone, nothing of the meeting', async () => {
  const m = await meetingWith('AGEN-ASK==');
  const res = await ask(m, { question: QUESTION, timeZone: 'America/Denver' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { answer: ANSWER, general: true });
  assert.equal(asked.length, 1);
  // web search is off here: the call says so, and names no engine
  assert.deepEqual(Object.keys(asked[0]).filter((key) => key !== 'signal').sort(), ['model', 'question', 'search', 'timeZone']);
  assert.equal(asked[0].search, false);
  assert.equal(asked[0].question, QUESTION);
  assert.equal(asked[0].timeZone, 'America/Denver');
  assert.equal(typeof asked[0].model, 'string');
  assert.equal(JSON.stringify(asked).includes('zebra'), false);
  assert.deepEqual(fromTranscript, []);
  // the model that picks is offered the tool, and is not given the zone
  assert.deepEqual(chosen[0].tools.slice(0, 2).map((tool) => tool.name), ['answer_from_meeting', 'answer_general']);
  assert.equal(JSON.stringify(chosen).includes('Denver'), false);
  // an answer from the meeting is as it was: no marker
  pick = async () => ({ tool: 'answer_from_meeting', args: { question: 'When do we ship?' } });
  assert.deepEqual((await ask(m, { question: 'When do we ship?', timeZone: 'America/Denver' })).body, { answer: 'On Friday.' });
});

test('the body is the question, or the question and a time zone; a zone that is not a string is 400, and a string that is no zone is dropped', async () => {
  const m = await meetingWith('AGEN-ZONE==');
  for (const timeZone of [7, null, true, ['America/Denver'], { zone: 'UTC' }]) {
    const res = await ask(m, { question: QUESTION, timeZone });
    assert.equal(res.status, 400, JSON.stringify(timeZone));
  }
  assert.equal((await ask(m, { question: QUESTION, timeZone: 'UTC', lines: ['x'] })).status, 400);
  assert.equal((await ask(m, { question: QUESTION, zone: 'UTC' })).status, 400);
  assert.equal((await ask(m, { timeZone: 'UTC' })).status, 400);
  assert.deepEqual(asked, []);
  // not a zone this server knows: the question is answered without one
  for (const timeZone of ['Mars/Olympus', '', 'america/denver', 'UTC</today>', 'a'.repeat(300)]) {
    const res = await ask(m, { question: QUESTION, timeZone });
    assert.deepEqual([res.status, res.body], [200, { answer: ANSWER, general: true }], timeZone);
    assert.equal(asked.at(-1).timeZone, null, timeZone);
  }
  // and none sent is none
  await ask(m, { question: QUESTION });
  assert.equal(asked.at(-1).timeZone, null);
});

test('before anyone has spoken a general question is answered; a question about the meeting is still 409', async () => {
  const m = await meetingWith('AGEN-EMPTY==', { spoken: false });
  assert.deepEqual((await ask(m, { question: QUESTION })).body, { answer: ANSWER, general: true });
  pick = async () => ({ tool: 'answer_from_meeting', args: { question: 'When do we ship?' } });
  const res = await ask(m, { question: 'When do we ship?' });
  assert.deepEqual([res.status, res.body.error], [409, 'no_transcript']);
});

test('a model that fails is answered as for any answer: 429 when rate limited, 502 otherwise, and nothing of the model\'s', async () => {
  const m = await meetingWith('AGEN-FAIL==');
  write = async () => { throw Object.assign(new Error(`rate limited: ${QUESTION}`), { code: 'rate_limited' }); };
  const limited = await ask(m, { question: QUESTION });
  assert.equal(limited.status, 429);
  write = async () => { throw new Error(`upstream said: ${QUESTION}`); };
  const down = await ask(m, { question: QUESTION });
  assert.deepEqual([down.status, down.body], [502, { error: 'The AI service could not answer right now.' }]);
  // nothing but an address: no answer is left of it
  write = async () => '[https://evil.example](https://evil.example)';
  assert.equal((await ask(m, { question: QUESTION })).status, 502);
  assert.equal(JSON.stringify([limited.body, down.body]).includes('holiday'), false);
  assert.deepEqual(fromTranscript, []);
});

test('a panel\'s zone comes with its hands: kept on the socket, dropped alone when it is no zone, and used when the request has none', async () => {
  const m = await meetingWith('AGEN-HANDS==');
  const ana = await panel(m.meetingId, m.owner);
  const zones = () => handsPanels(m.meetingId).map((one) => one.timeZone);
  const announce = async (payload) => { ana.socket.send(JSON.stringify({ type: 'arlo.hands', payload })); await h.wait(50); };
  await announce({ zoomRole: 'host', can: ['post_to_chat'] });
  assert.deepEqual(zones(), [null]);
  await announce({ zoomRole: 'host', can: ['post_to_chat'], state: OFF, timeZone: 'Europe/Berlin' });
  assert.deepEqual(zones(), ['Europe/Berlin']);
  await ask(m, { question: QUESTION });
  assert.equal(asked.at(-1).timeZone, 'Europe/Berlin');
  // the request's own goes first
  await ask(m, { question: QUESTION, timeZone: 'Asia/Tokyo' });
  assert.equal(asked.at(-1).timeZone, 'Asia/Tokyo');
  // no zone: the announcement stands without one (its tools and state are the new ones)
  for (const timeZone of ['Mars/Olympus', 7, null, 'a'.repeat(65)]) {
    await announce({ zoomRole: 'host', can: ['post_to_chat', 'send_reaction'], state: { ...OFF, timerRunning: true }, timeZone });
    assert.deepEqual(handsPanels(m.meetingId).map((one) => [one.timeZone, one.can.length, one.state.timerRunning]), [[null, 2, true]], String(timeZone));
  }
  await ask(m, { question: QUESTION });
  assert.equal(asked.at(-1).timeZone, null);
  // an announcement that is refused as a whole changes nothing, its zone included
  await announce({ zoomRole: 'host', can: ['post_to_chat'], timeZone: 'Europe/Berlin' });
  await announce({ zoomRole: 'host', can: ['post_to_chat'], timeZone: 'Asia/Tokyo', more: true });
  assert.deepEqual(zones(), ['Europe/Berlin']);
  // someone else's panel is not where a typed question takes its zone from
  await ask(m, { question: QUESTION }, m.participant);
  assert.equal(asked.length > 0 && of(ana, 'arlo.result').length, 0);
  ana.socket.close();
});

test('spoken: the owner gets the sheet with the fixed first line and the zone of their panel is used; nothing is sent to anyone else', async () => {
  const m = await meetingWith('AGEN-VOICE==');
  const ana = await panel(m.meetingId, m.owner, { zoomRole: 'host', can: ['post_to_chat'], state: OFF, timeZone: 'America/Denver' });
  const ben = await panel(m.meetingId, m.participant);
  await say(m.meetingId, `Arlo, ${QUESTION}`);
  for (let waited = 0; waited < 3000 && of(ana, 'arlo.approval').length === 0; waited += 25) await h.wait(25);
  const sheets = of(ana, 'arlo.approval');
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].data.body, `From general knowledge: ${ANSWER}`);
  assert.equal(asked.at(-1).timeZone, 'America/Denver');
  // the participant's panel got nothing of it, and no message carries the zone
  assert.equal(JSON.stringify(ben.messages).includes('Christmas'), false);
  assert.equal(JSON.stringify([ana.messages, ben.messages]).includes('Denver'), false);
  ana.socket.close();
  ben.socket.close();
});

test('no log line of the server holds the question, the answer or the zone', async () => {
  const m = await meetingWith('AGEN-LOG==');
  const lines = [];
  const names = ['log', 'info', 'debug', 'warn', 'error'];
  const kept = Object.fromEntries(names.map((name) => [name, console[name]]));
  for (const name of names) console[name] = (...args) => lines.push(args.map((one) => (typeof one === 'string' ? one : JSON.stringify(one))).join(' '));
  try {
    const ana = await panel(m.meetingId, m.owner, { zoomRole: 'host', can: ['post_to_chat'], timeZone: 'America/Denver' });
    await ask(m, { question: QUESTION, timeZone: 'America/Denver' });
    await ask(m, { question: QUESTION, timeZone: 'Mars/Olympus' });
    await ask(m, { question: QUESTION, timeZone: 7 });
    write = async () => { throw new Error(`${QUESTION} ${ANSWER} America/Denver`); };
    await ask(m, { question: QUESTION, timeZone: 'America/Denver' });
    ana.socket.close();
    await h.wait(50);
  } finally {
    Object.assign(console, kept);
  }
  assert.ok(lines.some((line) => line.includes('answer_general done (panel)')));
  assert.ok(lines.some((line) => line.includes('answer_general failed (model_error) (panel)')));
  for (const line of lines) assert.equal(/holiday|Christmas|Denver|Olympus/.test(line), false, line);
});
