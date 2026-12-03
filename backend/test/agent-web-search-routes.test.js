// A general question in a running server that has web search on
// (WEB_SEARCH_ENABLED=true and an OpenRouter key): what POST …/arlo/ask
// answers when the model searched and when it did not, what a speaking owner's
// panel is sent, the sheet's first words, the flag in the settings, and what
// the log lines say. The model calls are replaced: nothing reaches the network.
const h = require('./helpers');

// A made-up key: no request is ever sent with it
const KEY = 'sk-or-test-not-a-real-key';
h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9', WEB_SEARCH_ENABLED: 'true', OPENROUTER_API_KEY: KEY });

const test = require('node:test');
const assert = require('node:assert/strict');
const openrouter = require('../src/services/openrouter');
const { userStore } = require('../src/lib/memoryStore');
const { generateToken } = require('../src/services/auth');
const { handsPanels } = require('../src/services/websocket');

const QUESTION = 'What is the weather in Denver?';
const ANSWER = 'It is 4 degrees and snowing in Denver right now.';
const SEARCHED = { text: ANSWER, searched: true, sources: ['weather.gov', 'reuters.com'] };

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
  clientIp = `10.9.1.${testNo}`;
  chosen = [];
  asked = [];
  fromTranscript = [];
  pick = async () => ({ tool: 'answer_general', args: { question: QUESTION } });
  write = async () => SEARCHED;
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
  const zoomUserId = `zoom-agent-search-${people}`;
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

test('a typed general question that searched: { answer, general, searched, sources }, and the model call is asked to search with the deployment\'s engine', async () => {
  const m = await meetingWith('ASEARCH-ASK==');
  const res = await ask(m, { question: QUESTION, timeZone: 'America/Denver' });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, {
    answer: ANSWER, general: true, searched: true, sources: ['weather.gov', 'reuters.com'],
  });
  assert.equal(asked.length, 1);
  assert.deepEqual(Object.keys(asked[0]).filter((key) => key !== 'signal').sort(), ['engine', 'model', 'question', 'search', 'timeZone']);
  assert.deepEqual([asked[0].question, asked[0].timeZone, asked[0].search, asked[0].engine], [QUESTION, 'America/Denver', true, 'exa']);
  assert.equal(JSON.stringify(asked).includes('zebra'), false);
  assert.deepEqual(fromTranscript, []);
  // web_search is not a tool the model that picks is offered
  assert.equal(chosen[0].tools.some((tool) => tool.name === 'web_search'), false);
  assert.deepEqual(chosen[0].tools.slice(0, 2).map((tool) => tool.name), ['answer_from_meeting', 'answer_general']);
});

test('the two fields are there only when it searched, and the sources only when a host name is left', async () => {
  const m = await meetingWith('ASEARCH-SHAPES==');
  const bodyFor = async (written) => { write = async () => written; return (await ask(m, { question: QUESTION })).body; };
  // searched, and nothing that is a host name
  assert.deepEqual(await bodyFor({ text: ANSWER, searched: true, sources: [] }), { answer: ANSWER, general: true, searched: true });
  assert.deepEqual(await bodyFor({ text: ANSWER, searched: true, sources: ['https://evil.example/x', 'Evil.example', 7] }), { answer: ANSWER, general: true, searched: true });
  assert.deepEqual(await bodyFor({ text: ANSWER, searched: true }), { answer: ANSWER, general: true, searched: true });
  // more than three, twice the same, an address among them
  assert.deepEqual(
    await bodyFor({ text: ANSWER, searched: true, sources: ['a.example', 'a.example', 'http://b.example', 'c.example', 'd.example', 'e.example'] }),
    { answer: ANSWER, general: true, searched: true, sources: ['a.example', 'c.example', 'd.example'] },
  );
  // not searched: exactly the answer of a deployment without web search
  assert.deepEqual(await bodyFor({ text: ANSWER, searched: false, sources: ['weather.gov'] }), { answer: ANSWER, general: true });
  assert.deepEqual(await bodyFor(ANSWER), { answer: ANSWER, general: true });
  assert.deepEqual(await bodyFor({ text: ANSWER, searched: 'true', sources: ['weather.gov'] }), { answer: ANSWER, general: true });
  // what the model wrote is cleaned whether or not it searched
  assert.deepEqual(
    await bodyFor({ text: 'Snow. See [the forecast](https://evil.example/x) at www.evil.example now.', searched: true, sources: ['weather.gov'] }),
    { answer: 'Snow. See the forecast at now.', general: true, searched: true, sources: ['weather.gov'] },
  );
  // an answer from the meeting has none of it
  pick = async () => ({ tool: 'answer_from_meeting', args: { question: 'When do we ship?' } });
  assert.deepEqual((await ask(m, { question: 'When do we ship?' })).body, { answer: 'On Friday.' });
});

test('a search call that fails is answered as any answer that fails: 429 when rate limited, 502 otherwise, in the server\'s words', async () => {
  const m = await meetingWith('ASEARCH-FAIL==');
  write = async () => { throw Object.assign(new Error(`rate limited: ${QUESTION} ${KEY}`), { code: 'rate_limited' }); };
  const limited = await ask(m, { question: QUESTION });
  assert.equal(limited.status, 429);
  write = async () => { throw new Error(`Insufficient credits for ${KEY}: ${QUESTION}`); };
  const down = await ask(m, { question: QUESTION });
  assert.deepEqual([down.status, down.body], [502, { error: 'The AI service could not answer right now.' }]);
  write = async () => ({ text: 'https://evil.example', searched: true, sources: ['weather.gov'] });
  assert.equal((await ask(m, { question: QUESTION })).status, 502);
  assert.equal(/weather|sk-or|credits/.test(JSON.stringify([limited.body, down.body])), false);
  assert.deepEqual(fromTranscript, []);
});

test('spoken by an owner the server knows: `arlo.result` with the answer, and the two fields only when it searched; nobody else gets it', async () => {
  const m = await meetingWith('ASEARCH-VOICE==');
  const ana = await panel(m.meetingId, m.owner, { zoomRole: 'host', can: ['post_to_chat'], state: OFF, timeZone: 'America/Denver' });
  const ben = await panel(m.meetingId, m.participant);
  assert.equal((await call('POST', m.meetingId, 'identity', { headers: m.owner, body: { participantId: '7', screenName: 'Ana Ruiz' } })).status, 200);
  // each time in other words: the same request from the same speaker within ten seconds is heard once
  const hear = async (count) => {
    await say(m.meetingId, `Arlo, what is the weather in Denver ${['now', 'today', 'this hour'][count - 1]}?`, { speakerId: '7', speakerLabel: 'Ana' });
    for (let waited = 0; waited < 3000 && of(ana, 'arlo.result').length < count; waited += 25) await h.wait(25);
    return of(ana, 'arlo.result').at(-1).data;
  };
  const first = await hear(1);
  assert.deepEqual(Object.keys(first).sort(), ['actionId', 'meetingId', 'result']);
  assert.deepEqual(first.result, {
    kind: 'general_answer', answer: ANSWER, searched: true, sources: ['weather.gov', 'reuters.com'],
  });
  assert.equal(asked.at(-1).search, true);
  write = async () => ({ text: ANSWER, searched: true, sources: ['https://evil.example'] });
  assert.deepEqual((await hear(2)).result, { kind: 'general_answer', answer: ANSWER, searched: true });
  write = async () => ({ text: ANSWER, searched: false, sources: ['weather.gov'] });
  assert.deepEqual((await hear(3)).result, { kind: 'general_answer', answer: ANSWER });
  // no sheet, nothing for the participant, and no source in what everyone is told
  assert.equal(of(ana, 'arlo.approval').length, 0);
  assert.equal(/snowing|weather\.gov|reuters/.test(JSON.stringify(ben.messages)), false);
  assert.equal(/weather\.gov|reuters/.test(JSON.stringify(of(ana, 'arlo.did'))), false);
  ana.socket.close();
  ben.socket.close();
});

test('spoken by anyone else: the sheet\'s body begins "From a web search: ", has no source, and approving posts exactly it', async () => {
  const m = await meetingWith('ASEARCH-SHEET==');
  const ana = await panel(m.meetingId, m.owner, { zoomRole: 'host', can: ['post_to_chat'], state: OFF });
  await say(m.meetingId, `Arlo, ${QUESTION}`);
  for (let waited = 0; waited < 3000 && of(ana, 'arlo.approval').length === 0; waited += 25) await h.wait(25);
  const sheets = of(ana, 'arlo.approval');
  assert.equal(sheets.length, 1);
  assert.equal(sheets[0].data.body, `From a web search: ${ANSWER}`);
  assert.equal(/weather\.gov|reuters/.test(JSON.stringify(ana.messages)), false);
  // the owner agrees: their panel is handed that body to post, and nothing else
  const agreed = await call('POST', m.meetingId, `approvals/${sheets[0].data.id}`, { headers: m.owner, body: { approve: true } });
  assert.equal(agreed.status, 200);
  for (let waited = 0; waited < 3000 && of(ana, 'arlo.action').length === 0; waited += 25) await h.wait(25);
  const [todo] = of(ana, 'arlo.action');
  assert.deepEqual([todo.data.tool, todo.data.args], ['post_to_chat', { message: `Arlo: From a web search: ${ANSWER}` }]);
  assert.equal(asked.length, 1);
  ana.socket.close();
});

test('the settings say that web search is on, to anyone, and so does what a signed-in person is told about themselves', async () => {
  const m = await meetingWith('ASEARCH-SETTINGS==');
  const anyone = await (await fetch(`${srv.base}/api/auth/settings`)).json();
  assert.equal(anyone.webSearch, true);
  assert.equal(typeof anyone.demoMode, 'boolean');
  const me = await (await fetch(`${srv.base}/api/auth/me`, { headers: m.owner })).json();
  assert.equal(me.webSearch, true);
  // a flag and nothing more: no engine, no key
  assert.equal(/sk-or|"exa"|parallel|engine/i.test(JSON.stringify([anyone, me])), false);
});

test('no log line of the server holds the question, the answer, a source, the zone or the key', async () => {
  const m = await meetingWith('ASEARCH-LOG==');
  const lines = [];
  const names = ['log', 'info', 'debug', 'warn', 'error'];
  const kept = Object.fromEntries(names.map((name) => [name, console[name]]));
  for (const name of names) console[name] = (...args) => lines.push(args.map((one) => (typeof one === 'string' ? one : JSON.stringify(one))).join(' '));
  try {
    const ana = await panel(m.meetingId, m.owner, { zoomRole: 'host', can: ['post_to_chat'], timeZone: 'America/Denver' });
    await ask(m, { question: QUESTION, timeZone: 'America/Denver' });
    await say(m.meetingId, `Arlo, ${QUESTION}`);
    for (let waited = 0; waited < 3000 && of(ana, 'arlo.approval').length === 0; waited += 25) await h.wait(25);
    write = async () => { throw new Error(`${QUESTION} ${ANSWER} weather.gov America/Denver ${KEY}`); };
    await ask(m, { question: QUESTION, timeZone: 'America/Denver' });
    ana.socket.close();
    await h.wait(50);
  } finally {
    Object.assign(console, kept);
  }
  assert.ok(lines.some((line) => line.includes('answer_general done (panel)')));
  assert.ok(lines.some((line) => line.includes('answer_general waiting for approval (voice)')));
  assert.ok(lines.some((line) => line.includes('answer_general failed (model_error) (panel)')));
  for (const line of lines) assert.equal(/weather|snowing|degrees|reuters|Denver|sk-or/.test(line), false, line);
});
