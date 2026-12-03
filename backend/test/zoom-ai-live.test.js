// A deployment in Zoom mode, end to end in the running server: the notes and
// "summarize so far" are Zoom AI Services', and OpenRouter is never given the
// transcript in Zoom's place, also when Zoom fails. Zoom is a fake behind
// `fetch`: nothing here leaves the machine, and a call to any other host
// fails the test. The key and every word of "meeting content" are made up,
// and the last test checks that none of them was printed or answered.
const h = require('./helpers');

const printed = h.watchConsole();
const KEY = 'zk_made-up_Qv7xW3pL9sT2hY6nB4cD8fG1jK5mR0aZ'; // not a real key
h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9', ZOOM_AI_SERVICES_KEY: KEY });
printed.watch();

const test = require('node:test');
const assert = require('node:assert/strict');

const WORDS = ['walrus', 'pomegranate', 'zeppelin', 'kumquat'];
const FULL = `# Recap
The team set the walrus launch for the fourteenth.

# Summary
## Launch
Ana asked for a date. The team decided to launch the walrus on the fourteenth.

# Action Items
**Ben**
- Order the pomegranate banners.
`;

// Everything the server fetches: Zoom is the fake below, the test's own
// requests go to the local server, and anything else is recorded and refused
const realFetch = globalThis.fetch;
const zoom = { calls: [], summarize: null, decide: null };
const outside = [];
const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
globalThis.fetch = async (url, init = {}) => {
  const address = String(url);
  if (address.startsWith('http://127.0.0.1:')) return realFetch(url, init);
  if (address === 'https://api.zoom.us/v2/aiservices/summarizer/summarize') {
    zoom.calls.push({ kind: 'summarize', init, body: JSON.parse(init.body) });
    return zoom.summarize(JSON.parse(init.body));
  }
  if (address === 'https://api.zoom.us/v2/aiservices/decisions/decide') {
    zoom.calls.push({ kind: 'decide', init, body: JSON.parse(init.body) });
    return zoom.decide(JSON.parse(init.body));
  }
  outside.push(address.slice(0, 60));
  throw new TypeError('no network in tests');
};

const openrouter = require('../src/services/openrouter');
const { userStore } = require('../src/lib/memoryStore');
const { generateToken } = require('../src/services/auth');
const { getNotesEngine } = require('../src/services/notesEngine');
const { getMeetingStore } = require('../src/storage');

// OpenRouter in Zoom mode: it picks the tool and answers questions. Notes and
// summaries are not its job: being asked for either fails the test
const real = { notes: openrouter.generateLiveNotes, ask: openrouter.answerFromTranscript, choose: openrouter.chooseTool };
const openrouterAsked = { notes: 0, answers: [], choices: [] };
let pick;

let srv;
test.before(async () => { srv = await h.startServer(); });
test.beforeEach(() => {
  zoom.calls.length = 0;
  zoom.summarize = (body) => json(200, {
    request_id: 'r-1', task: body.config.task, model: 'zoom-summarizer-v1', result: { [body.config.task]: body.config.task === 'recap' ? 'The **walrus** launch is on the fourteenth.' : FULL }, usage: { input_units: 1, output_units: 1, unit_type: 'characters' },
  });
  zoom.decide = (body) => json(200, { answers: [{ type: 'predicate', name: body.questions[0].name, probability: body.input.includes('decided') ? 0.94 : 0.05 }] });
  openrouterAsked.notes = 0;
  openrouterAsked.answers.length = 0;
  openrouterAsked.choices.length = 0;
  pick = async () => ({ tool: 'summarize_so_far', args: {} });
  openrouter.generateLiveNotes = async () => { openrouterAsked.notes += 1; throw new Error('OpenRouter was asked for the notes'); };
  openrouter.answerFromTranscript = async (input) => { openrouterAsked.answers.push(input); return 'On the fourteenth.'; };
  openrouter.chooseTool = async (input) => { openrouterAsked.choices.push(input); return pick(input); };
});
test.after(() => {
  openrouter.generateLiveNotes = real.notes;
  openrouter.answerFromTranscript = real.ask;
  openrouter.chooseTool = real.choose;
  globalThis.fetch = realFetch;
  srv.server.closeAllConnections?.();
  srv.server.close();
});

const internal = { 'x-arlo-internal-key': h.internalKey() };
let lineNo = 0;
const say = (meetingId, text, speakerLabel = 'Ana') => {
  lineNo += 1;
  return h.postJson(
    `${srv.base}/api/rtms/broadcast`,
    { meetingId, streamId: 's1', segment: { seqNo: lineNo, text, speakerId: '7', speakerLabel, tStartMs: lineNo * 1000, tEndMs: lineNo * 1000 } },
    internal,
  );
};
const status = (meetingId, body) => h.postJson(`${srv.base}/api/rtms/status`, { meetingId, ...body }, internal);
let people = 0;
function person(displayName) {
  people += 1;
  const zoomUserId = `zoom-ai-live-${people}`;
  const user = userStore.upsert(zoomUserId, { email: `${zoomUserId}@example.test`, displayName, avatarUrl: null });
  return { user, zoomUserId, session: `sessionToken=${generateToken({ userId: user.id, zoomUserId })}` };
}
async function access(meetingId) {
  const { cookie } = await h.postJson(`${srv.base}/api/auth/meeting-access`, { appContext: h.makeAppContext(h.meetingPayload({ mid: meetingId })) });
  return cookie;
}
async function openPanel(meetingId, pass, session) {
  const ws = await h.openWs(`${srv.wsBase}?meeting_id=${encodeURIComponent(meetingId)}`, { cookie: [pass, session].filter(Boolean).join('; ') });
  assert.equal(ws.open, true);
  ws.socket.send(JSON.stringify({ type: 'subscribe', payload: { meetingId } }));
  await h.wait(100);
  return ws;
}
const notesSent = (ws) => ws.messages.filter((m) => m.type === 'notes.updated').map((m) => m.data.notes);
let askNo = 0;
async function ask(meetingId, cookie, question) {
  askNo += 1;
  const res = await fetch(`${srv.base}/api/meetings/by-zoom-id/${encodeURIComponent(meetingId)}/arlo/ask`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, 'x-forwarded-for': `10.9.0.${askNo}` },
    body: JSON.stringify({ question }),
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text), text };
}
/** A meeting Ana brought Arlo into, with five lines said and her panel open. */
async function meetingWithNotes(meetingId) {
  const ana = person('Ana Ruiz');
  const pass = await access(meetingId);
  const owner = await openPanel(meetingId, pass, ana.session);
  await status(meetingId, { status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId });
  await say(meetingId, 'When do we launch the walrus?');
  await say(meetingId, 'Engineering is ready by the fourteenth.', 'Ben');
  await say(meetingId, 'Then we launch on the fourteenth.');
  await say(meetingId, 'I will order the pomegranate banners.', 'Ben');
  await say(meetingId, 'Good. Next topic: the zeppelin.');
  await h.wait(250);
  return { ana, pass, owner, cookie: [pass, ana.session].join('; ') };
}
const everythingAnswered = [];

test('the settings say that Zoom AI Services write the notes, and who is sent the transcript', async () => {
  const res = await fetch(`${srv.base}/api/auth/settings`);
  const text = await res.text();
  everythingAnswered.push(text);
  const body = JSON.parse(text);
  assert.deepEqual(body.features.ai, { provider: 'zoom' });
  assert.match(body.privacyNotice, /in memory while the meeting is running/);
  assert.match(body.privacyNotice, /Notes and summaries are written by Zoom AI Services/);
  assert.match(body.privacyNotice, /OpenRouter/);
});

test('the notes are written by Zoom from the whole transcript, and its decisions graded by Zoom', async () => {
  const meeting = 'ZOOM-AI-A==';
  const m = await meetingWithNotes(meeting);
  m.owner.socket.close();

  const summaries = zoom.calls.filter((call) => call.kind === 'summarize');
  assert.equal(summaries.length, 1);
  assert.deepEqual(summaries[0].body, {
    input: { text: 'Ana: When do we launch the walrus?\nBen: Engineering is ready by the fourteenth.\nAna: Then we launch on the fourteenth.\nBen: I will order the pomegranate banners.\nAna: Good. Next topic: the zeppelin.' },
    config: { task: 'full_summary', language: 'en-US' },
  });
  for (const call of zoom.calls) {
    assert.equal(call.init.headers['x-api-key'], KEY);
    assert.equal(call.init.redirect, 'error');
    assert.equal(call.init.method, 'POST');
  }
  assert.deepEqual(zoom.calls.filter((call) => call.kind === 'decide').map((call) => call.body.input), [
    'Ana asked for a date.', 'The team decided to launch the walrus on the fourteenth.',
  ]);

  const got = notesSent(m.owner);
  assert.equal(got.length, 1);
  assert.equal(got[0].summary, 'The team set the walrus launch for the fourteenth.');
  assert.deepEqual(got[0].decisions, ['The team decided to launch the walrus on the fourteenth.']);
  assert.deepEqual(got[0].actionItems, [{ text: 'Order the pomegranate banners.', owner: 'Ben' }]);
  assert.equal(got[0].throughSeqNo, 5);
  // The same fields as ever
  assert.deepEqual(Object.keys(got[0]).sort(), ['actionItems', 'by', 'decisions', 'summary', 'throughSeqNo', 'updatedAt']);
  assert.deepEqual(getMeetingStore().getNotes(meeting), got[0]);
  assert.equal(openrouterAsked.notes, 0);
  assert.equal(openrouterAsked.answers.length, 0);
});

test('when Zoom fails the notes there were are kept, and OpenRouter is not asked for the notes', async () => {
  const meeting = 'ZOOM-AI-B==';
  const m = await meetingWithNotes(meeting);
  const before = getMeetingStore().getNotes(meeting);
  assert.notEqual(before, null);

  const failures = [
    () => json(500, { code: 'INTERNAL', message: 'kumquat' }),
    () => json(401, { code: 'UNAUTHORIZED', message: `bad key ${KEY}` }),
    () => json(429, { code: 'RATE_LIMITED' }, { 'retry-after': '600' }),
    () => json(200, { result: { full_summary: 'The kumquat says nothing that is a section.' } }),
    () => json(200, { result: { full_summary: 7 } }),
    () => { throw new TypeError(`fetch failed ${KEY}`); },
  ];
  for (const failure of failures) {
    zoom.summarize = failure;
    await say(meeting, 'One more line about the kumquat.');
    assert.equal(await getNotesEngine().runNow(meeting), false);
    assert.deepEqual(getMeetingStore().getNotes(meeting), before);
  }
  m.owner.socket.close();
  assert.equal(notesSent(m.owner).length, 1);
  assert.equal(zoom.calls.filter((call) => call.kind === 'summarize').length, 1 + failures.length);
  assert.equal(openrouterAsked.notes, 0);
  assert.equal(openrouterAsked.answers.length, 0);
  const said = printed.text();
  for (const code of ['unreachable', 'unauthorized', 'rate_limited', 'bad_response']) {
    assert.ok(said.includes(`Live notes were not updated (Zoom AI Services: ${code}); the notes so far are kept`), code);
  }
});

test('a typed "summarize so far" is Zoom\'s recap; OpenRouter picks the tool from the request alone', async () => {
  const meeting = 'ZOOM-AI-C==';
  const ana = person('Ana Ruiz');
  const pass = await access(meeting);
  await status(meeting, { status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId });
  await say(meeting, 'When do we launch the walrus?');
  await say(meeting, 'On the fourteenth.', 'Ben');
  const res = await ask(meeting, [pass, ana.session].join('; '), 'Summarize so far');
  everythingAnswered.push(res.text.replace(/walrus/g, ''));
  assert.equal(res.status, 200);
  assert.equal(res.body.answer, 'The walrus launch is on the fourteenth.');
  const recaps = zoom.calls.filter((call) => call.kind === 'summarize');
  assert.equal(recaps.length, 1);
  assert.deepEqual(recaps[0].body, { input: { text: 'Ana: When do we launch the walrus?\nBen: On the fourteenth.' }, config: { task: 'recap', language: 'en-US' } });
  assert.equal(openrouterAsked.choices.length, 1);
  // The model that picks is shown the request and nothing of the meeting
  assert.equal(JSON.stringify(openrouterAsked.choices[0].request).includes('walrus'), false);
  assert.equal(openrouterAsked.answers.length, 0);
});

test('when Zoom fails a summary fails with the usual sentence, and OpenRouter is not given the transcript', async () => {
  const meeting = 'ZOOM-AI-D==';
  const ana = person('Ana Ruiz');
  const pass = await access(meeting);
  await status(meeting, { status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId });
  await say(meeting, 'When do we launch the walrus?');
  const cookie = [pass, ana.session].join('; ');

  zoom.summarize = () => json(503, { message: 'kumquat' });
  const down = await ask(meeting, cookie, 'Summarize so far');
  everythingAnswered.push(down.text);
  assert.equal(down.status, 502);
  assert.deepEqual(down.body, { error: 'The AI service could not answer right now.' });

  zoom.summarize = () => json(429, {}, { 'retry-after': '30' });
  const limited = await ask(meeting, cookie, 'Summarize so far');
  everythingAnswered.push(limited.text);
  assert.equal(limited.status, 429);
  assert.deepEqual(Object.keys(limited.body), ['error']);

  assert.equal(zoom.calls.filter((call) => call.kind === 'summarize').length, 2);
  assert.equal(openrouterAsked.answers.length, 0);
  assert.equal(openrouterAsked.notes, 0);
});

test('a question is still answered by OpenRouter (the hybrid), from the transcript', async () => {
  const meeting = 'ZOOM-AI-E==';
  const ana = person('Ana Ruiz');
  const pass = await access(meeting);
  await status(meeting, { status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId });
  await say(meeting, 'We launch on the fourteenth.');
  pick = async () => ({ tool: 'answer_from_meeting', args: { question: 'When do we launch?' } });
  const res = await ask(meeting, [pass, ana.session].join('; '), 'When do we launch?');
  assert.equal(res.body.answer, 'On the fourteenth.');
  assert.equal(openrouterAsked.answers.length, 1);
  assert.equal(zoom.calls.length, 0);
});

test('when the meeting ends, what was remembered of its graded sentences goes with it', async () => {
  const meeting = 'ZOOM-AI-F==';
  const m = await meetingWithNotes(meeting);
  m.owner.socket.close();
  const { getAiProvider } = require('../src/services/aiProvider');
  assert.equal(getAiProvider().mode, 'zoom');
  const before = getAiProvider().remembered();
  assert.ok(before >= 1);
  await status(meeting, { status: 'rtms_stopped', streamId: 's1', meetingEnded: true });
  assert.equal(getMeetingStore().getNotes(meeting), null);
  assert.equal(getAiProvider().remembered(), before - 1);
});

test('nothing was fetched outside the machine but Zoom\'s two addresses', () => {
  assert.deepEqual(outside, []);
});

test('the key and the words of the meeting were never printed, and the key was never answered', () => {
  printed.restore();
  const all = printed.text();
  assert.ok(all.length > 0); // the failed runs were logged
  for (const secret of [KEY, ...WORDS]) assert.equal(all.includes(secret), false, secret === KEY ? 'the key' : secret);
  for (const answered of everythingAnswered) {
    assert.equal(answered.includes(KEY), false);
    assert.equal(answered.includes('kumquat'), false);
  }
});
