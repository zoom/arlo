// "Arlo, open the notes as a doc" in the running server: the settings, GET
// /api/connectors, POST …/arlo/ask, the approval routes, the sockets, logout
// and app_deauthorized. Who gets the sheet, whose Zoom the document is created
// in, and that its title and link reach the panels of the one owner who
// agreed and nothing else: not another owner, a participant, a guest, the
// record or a log line. Zoom's MCP server is a made-up pool and the model
// calls are replaced: nothing reaches the network.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9', ZOOM_MCP_ENABLED: 'true' });

const crypto = require('node:crypto');
const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const openrouter = require('../src/services/openrouter');
const { userStore, tokenStore } = require('../src/lib/memoryStore');
const { generateToken, encryptToken } = require('../src/services/auth');
const connectors = require('../src/services/connectors');
const { getMeetingStore } = require('../src/storage');
const { notesToMarkdown } = require('../src/lib/notesText');

const DOCS = 'docs:write:import';
const LINK = 'https://us01docs.zoom.us/doc/SeCrEtDocId-771';
const TITLE = 'Roadmap sync Quokka';
const NOTES = { summary: 'The Pelican launch moves to March.', decisions: ['Pelican ships in March'], actionItems: [{ text: 'Tell the Heron team', owner: 'Priya' }] };
// Made up for this run; shaped like tokens so a leak would be found by its text
const ACCESS = `zoomaccess.${crypto.randomBytes(24).toString('hex')}`;
const REFRESH = `zoomrefresh.${crypto.randomBytes(24).toString('hex')}`;
// Nothing of the document or the notes may be where everyone, another owner, or a log reader sees it
const OF_THE_DOC = /SeCrEtDocId|us01docs|Quokka|Roadmap|Pelican|Heron|Priya|Meeting notes, \d{4}/i;

// Everything the server prints while these tests run
const logged = [];
for (const method of ['log', 'info', 'debug', 'warn', 'error']) {
  console[method] = (...args) => logged.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
}

let srv;
const real = { notes: openrouter.generateLiveNotes, ask: openrouter.answerFromTranscript, choose: openrouter.chooseTool };
const realAxios = { post: axios.post, get: axios.get };
let pick;
let chosen;
// Zoom's MCP server, made up: what a create is answered, and what was called as whom
const pool = {
  calls: [],
  closed: [],
  answer: async () => ({ isError: false, texts: [JSON.stringify({ file_id: 'f_1', file_link: LINK })] }),
  call: async (userId, tool, args, options) => { pool.calls.push({ userId, tool, args, options }); return pool.answer(); },
  close: async (userId) => { pool.closed.push(userId); },
};
test.before(async () => {
  srv = await h.startServer();
  // The real connector (the scopes are the token store's), on the made-up pool
  connectors._setZoomForTests(undefined, pool);
});
let clientIp;
let testNo = 0;
test.beforeEach(() => {
  testNo += 1;
  clientIp = `10.11.0.${testNo}`;
  chosen = [];
  pool.calls = [];
  pool.closed = [];
  pool.answer = async () => ({ isError: false, texts: [JSON.stringify({ file_id: 'f_1', file_link: LINK })] });
  pick = async () => ({ tool: 'zoom_save_notes', args: { then: 'show' } });
  openrouter.generateLiveNotes = async () => ({ ...NOTES });
  openrouter.answerFromTranscript = async () => assert.fail('no model writes anything for a Zoom Doc');
  openrouter.chooseTool = async (input) => { chosen.push(input); return pick(input); };
});
test.afterEach(() => Object.assign(axios, realAxios));
test.after(() => {
  openrouter.generateLiveNotes = real.notes;
  openrouter.answerFromTranscript = real.ask;
  openrouter.chooseTool = real.choose;
  connectors._setZoomForTests(undefined, null);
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
const userIds = [];
/** A signed-in person with Zoom tokens in the store. `scopes`: what Zoom's token answer said. */
function person(displayName, scopes = ['zoomapp:inmeeting']) {
  people += 1;
  const zoomUserId = `zoom-agent-docs-${people}`;
  const user = userStore.upsert(zoomUserId, { email: `${zoomUserId}@example.test`, displayName, avatarUrl: null });
  userIds.push(user.id);
  tokenStore.store(user.id, {
    accessToken: encryptToken(ACCESS), refreshToken: encryptToken(REFRESH), expiresAt: new Date(Date.now() + 3600 * 1000), scopes,
  });
  return { user, zoomUserId, session: `sessionToken=${generateToken({ userId: user.id, zoomUserId })}` };
}
async function access(meetingId) {
  const { cookie } = await h.postJson(`${srv.base}/api/auth/meeting-access`, { appContext: h.makeAppContext(h.meetingPayload({ mid: meetingId })) });
  return cookie;
}
const cookies = (...parts) => ({ cookie: parts.filter(Boolean).join('; ') });
const url = (meetingId, path) => `${srv.base}/api/meetings/by-zoom-id/${encodeURIComponent(meetingId)}/arlo/${path}`;
async function request(method, address, { headers = {}, body } = {}) {
  const res = await fetch(address, {
    method,
    headers: { 'x-forwarded-for': clientIp, ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed, headers: res.headers };
}
const call = (method, meetingId, path, options) => request(method, url(meetingId, path), options);

const HANDS = ['post_to_chat', 'open_doc'];
/** A meeting Ana and Cy brought Arlo into, with notes. Ana's Zoom sign-in may write to Zoom Docs; Cy's may not. Ben is signed in and may too; he is no owner. */
async function meeting(meetingId, { anaScopes = ['zoomapp:inmeeting', DOCS] } = {}) {
  const ana = person('Ana Ruiz', anaScopes);
  const cy = person('Cy Young');
  const ben = person('Ben Okafor', ['zoomapp:inmeeting', DOCS]);
  const pass = await access(meetingId);
  await status(meetingId, { status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId });
  await status(meetingId, { status: 'rtms_started', streamId: 's2', operatorId: cy.zoomUserId });
  await say(meetingId, 'We move the launch to March.', { speakerId: '7', speakerLabel: 'Ana' });
  assert.notEqual(getMeetingStore().setNotes(meetingId, { ...NOTES, throughSeqNo: 1 }), null);
  const m = {
    meetingId, ana, cy, ben, pass,
    owner: cookies(pass, ana.session),
    owner2: cookies(pass, cy.session),
    participant: cookies(pass, ben.session),
    guest: cookies(pass),
  };
  const open = async (headers, id = meetingId) => {
    const ws = await h.openWs(`${srv.wsBase}?meeting_id=${encodeURIComponent(id)}`, headers);
    assert.equal(ws.open, true);
    return ws;
  };
  m.panels = {
    ana: await open(m.owner), ana2: await open(m.owner), cy: await open(m.owner2), ben: await open(m.participant), guest: await open(m.guest),
  };
  m.open = open;
  await h.wait(50);
  // What each panel can do for Arlo: Ana's first panel, Cy's and Ben's can open a doc and post
  for (const ws of [m.panels.ana, m.panels.cy, m.panels.ben]) {
    ws.socket.send(JSON.stringify({ type: 'arlo.hands', payload: { zoomRole: 'attendee', can: HANDS } }));
  }
  await h.wait(50);
  return m;
}
const of = (ws, type) => ws.messages.filter((msg) => msg.type === type);
const closeAll = (m) => Object.values(m.panels).forEach((ws) => ws.socket.close());
const ask = (m, question, headers = m.owner) => call('POST', m.meetingId, 'ask', { headers, body: { question } });
// What Arlo told one panel, as text. Not the transcript (the spoken request, with the title someone
// said aloud, is a line of it for everyone) and not the notes (an owner has them anyway)
const sentTo = (ws) => JSON.stringify(ws.messages.filter((msg) => msg.type !== 'transcript.segment' && msg.type !== 'notes.updated'));
const actionsFor = async (m, headers) => (await call('GET', m.meetingId, 'actions', { headers })).body.actions;

// --- the settings and the connectors ---------------------------------------------------

test('the settings say that notes can be saved to Zoom Docs here, to anyone', async () => {
  const res = await request('GET', `${srv.base}/api/auth/settings`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body.features.zoomDocs, { enabled: true });
  assert.equal(res.headers.get('cache-control'), 'no-store');
  const ana = person('Ana Ruiz', [DOCS]);
  assert.deepEqual((await request('GET', `${srv.base}/api/auth/settings`, { headers: cookies(ana.session) })).body.features.zoomDocs, { enabled: true });
});

test('GET /api/connectors says whether the caller\'s own Zoom sign-in may write to Zoom Docs, beside GitHub, and nothing more', async () => {
  const ana = person('Ana Ruiz', ['zoomapp:inmeeting', DOCS]);
  const ben = person('Ben Okafor', ['zoomapp:inmeeting', 'docs:read', 'docs:write']);
  const get = (headers) => request('GET', `${srv.base}/api/connectors`, { headers });
  const mine = await get(cookies(ana.session));
  assert.equal(mine.status, 200);
  assert.deepEqual(mine.body, { github: { available: false, connected: false, login: null }, zoom: { available: true, docs: true, meetings: false } });
  assert.equal(mine.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await get(cookies(ben.session))).body.zoom, { available: true, docs: false, meetings: false });
  // no tokens held for this user (signed in, and the store has nothing): no access
  const eve = person('Eve Adams', [DOCS]);
  tokenStore.delete(eve.user.id);
  assert.deepEqual((await get(cookies(eve.session))).body.zoom, { available: true, docs: false, meetings: false });
  assert.equal((await get({})).status, 401);
  // never a scope list or a token
  assert.equal(/docs:write|zoomapp|zoomaccess|zoomrefresh/.test(JSON.stringify(mine.body)), false);
});

test('the diagnostic routes are gone', async () => {
  const ana = person('Ana Ruiz', [DOCS]);
  for (const path of ['zoom/check', 'zoom/probe', 'zoom/probe-doc']) {
    // eslint-disable-next-line no-await-in-loop
    const res = await request('POST', `${srv.base}/api/connectors/${path}`, { headers: cookies(ana.session), body: {} });
    assert.equal(res.status, 404, path);
  }
  assert.deepEqual(pool.calls, []);
});

// --- the flow --------------------------------------------------------------------------

test('a spoken "open the notes as a doc": only the owner with the scope gets the sheet; the document is created as her, and its link reaches only her panels', async () => {
  const m = await meeting('ZD-VOICE-SHOW==');
  // Ana also has Arlo open in another meeting
  const elsewhere = await m.open(cookies(await access('ZD-VOICE-OTHER=='), m.ana.session), 'ZD-VOICE-OTHER==');
  pick = async () => ({ tool: 'zoom_save_notes', args: { then: 'show', title: TITLE } });
  await say(m.meetingId, 'Arlo, open the notes as a doc called Roadmap sync Quokka.');
  await h.wait(150);

  const sheets = of(m.panels.ana, 'arlo.approval');
  assert.equal(sheets.length, 1);
  const { data } = sheets[0];
  assert.deepEqual(
    [data.kind, data.question, data.primaryLabel, data.channel, data.askedBy, data.askerVerified],
    ['agent_action', 'Save the notes as a Zoom Doc in your account, open it and share your screen?', 'Save and open', 'voice', 'Ben', false],
  );
  assert.equal(data.body, `${TITLE}\n\nSummary\nThe Pelican launch moves to March.\n\nDecisions\n- Pelican ships in March\n\nAction items\n- Tell the Heron team · Priya`);
  assert.deepEqual(of(m.panels.ana2, 'arlo.approval'), sheets);
  // the owner without the scope is not asked, nor Ben who has it and is no owner, nor anyone else
  for (const ws of [m.panels.cy, m.panels.ben, m.panels.guest, elsewhere]) {
    assert.deepEqual(of(ws, 'arlo.approval'), []);
    assert.equal(OF_THE_DOC.test(sentTo(ws)), false);
  }
  assert.deepEqual((await call('GET', m.meetingId, 'approvals', { headers: m.owner2 })).body, { approvals: [] });
  assert.equal((await call('GET', m.meetingId, 'approvals', { headers: m.owner })).body.approvals.length, 1);
  // the model that picks got the request and the tools, and nothing of the notes
  assert.equal(chosen.length, 1);
  assert.equal(chosen[0].tools.some((tool) => tool.name === 'zoom_save_notes'), true);
  assert.equal(/Pelican|Heron|Priya/.test(JSON.stringify(chosen)), false);
  // nothing was asked of Zoom yet
  assert.deepEqual(pool.calls, []);

  // Cy cannot answer it, Ben cannot, and it stays open
  assert.equal((await call('POST', m.meetingId, `approvals/${data.id}`, { headers: m.owner2, body: { approve: true } })).status, 404);
  assert.equal((await call('POST', m.meetingId, `approvals/${data.id}`, { headers: m.participant, body: { approve: true } })).status, 403);
  assert.deepEqual(pool.calls, []);
  const agreed = await call('POST', m.meetingId, `approvals/${data.id}`, { headers: m.owner, body: { approve: true } });
  assert.deepEqual(agreed.body, { id: data.id, outcome: 'approved' });
  await h.wait(150);

  // one create, as the owner who pressed the button, never to be sent twice
  assert.equal(pool.calls.length, 1);
  const [created] = pool.calls;
  assert.deepEqual([created.userId, created.tool, created.options], [m.ana.user.id, 'create_new_file_with_markdown', { retry: false }]);
  assert.deepEqual(created.args, { content: notesToMarkdown({ ...NOTES }, { title: TITLE }), file_name: TITLE });

  // her panel that announced it is asked to open the link and bring up the share dialog
  const actions = of(m.panels.ana, 'arlo.action');
  assert.equal(actions.length, 1);
  assert.deepEqual([actions[0].data.tool, actions[0].data.args], ['open_doc', { url: LINK, share: true }]);
  for (const ws of [m.panels.ana2, m.panels.cy, m.panels.ben, m.panels.guest, elsewhere]) assert.deepEqual(of(ws, 'arlo.action'), []);
  // the result is on both of her panels in this meeting already, with the action's id
  const waiting = await actionsFor(m, m.guest);
  assert.deepEqual(waiting.map((action) => [action.tool, action.status, action.label]), [['zoom_save_notes', 'pending', 'Asked to save the notes to Zoom Docs']]);
  for (const ws of [m.panels.ana, m.panels.ana2]) {
    assert.deepEqual(of(ws, 'arlo.result'), [{
      type: 'arlo.result', data: { meetingId: m.meetingId, actionId: waiting[0].id, result: { kind: 'zoom_doc_created', title: TITLE, url: LINK } },
    }]);
  }
  // before the panel was asked to open it
  const order = m.panels.ana.messages.map((msg) => msg.type).filter((type) => type === 'arlo.result' || type === 'arlo.action');
  assert.deepEqual(order, ['arlo.result', 'arlo.action']);

  // another owner cannot report for her; she reports that it opened
  const report = (headers, body) => call('POST', m.meetingId, `actions/${actions[0].data.actionId}/result`, { headers, body });
  assert.equal((await report(m.owner2, { ok: true })).status, 404);
  assert.deepEqual((await report(m.owner, { ok: true })).body, { received: true });
  await h.wait(150);

  // everyone reads that it was done, in the server's words: no title, no link
  for (const headers of [m.owner, m.owner2, m.participant, m.guest]) {
    // eslint-disable-next-line no-await-in-loop
    const seen = await actionsFor(m, headers);
    assert.deepEqual(seen.map((action) => [action.tool, action.status, action.label, action.askedBy]), [
      ['zoom_save_notes', 'done', 'Saved the notes to Zoom Docs and opened the share dialog', 'Ben'],
    ]);
    assert.equal(OF_THE_DOC.test(JSON.stringify(seen)), false);
  }
  for (const ws of [m.panels.cy, m.panels.ben, m.panels.guest, elsewhere]) {
    assert.deepEqual(of(ws, 'arlo.result'), []);
    assert.equal(OF_THE_DOC.test(sentTo(ws)), false, 'something of the document reached a panel it is not for');
  }
  for (const ws of [m.panels.ana, m.panels.cy, m.panels.ben, m.panels.guest]) {
    assert.deepEqual(of(ws, 'arlo.did').map((msg) => msg.data.action.label).at(-1), 'Saved the notes to Zoom Docs and opened the share dialog');
  }
  // what the owners were told Arlo is doing
  const steps = of(m.panels.cy, 'arlo.thinking').filter((msg) => msg.data.on).map((msg) => msg.data.step);
  assert.equal(steps.includes('Saving the notes to Zoom Docs'), true);
  assert.equal(OF_THE_DOC.test(JSON.stringify(of(m.panels.cy, 'arlo.thinking'))), false);
  // nothing is created a second time
  assert.equal(pool.calls.length, 1);
  elsewhere.socket.close();
  closeAll(m);
});

test('an owner types "share these notes as a doc": the sheet on her own panel, then the link is posted from her panel; when it is not, the record says both', async () => {
  const m = await meeting('ZD-TYPED-CHAT==');
  pick = async () => ({ tool: 'zoom_save_notes', args: { then: 'chat' } });
  const res = await ask(m, 'share these notes as a doc');
  assert.equal(res.status, 200);
  assert.equal(res.body.answer, 'Check the request on your screen and confirm it.');
  assert.deepEqual([res.body.action.tool, res.body.action.status, res.body.action.label], ['zoom_save_notes', 'waiting_approval', 'Asked to save the notes to Zoom Docs']);
  assert.equal('result' in res.body, false);
  assert.deepEqual(pool.calls, []);
  const { data } = of(m.panels.ana, 'arlo.approval')[0];
  assert.deepEqual([data.question, data.primaryLabel, data.channel, data.askerVerified], [
    'Save the notes as a Zoom Doc in your account and post its link in the meeting chat? People can open it once you give them access in Zoom Docs.', 'Save and post', 'panel', true,
  ]);
  assert.match(data.body, /^Meeting notes, \d{4}-\d{2}-\d{2}\n\nSummary\nThe Pelican launch moves to March\./);
  const title = data.body.split('\n')[0];

  await call('POST', m.meetingId, `approvals/${data.id}`, { headers: m.owner, body: { approve: true } });
  await h.wait(150);
  assert.deepEqual(pool.calls.map((one) => [one.userId, one.args.file_name]), [[m.ana.user.id, title]]);
  assert.deepEqual(of(m.panels.ana, 'arlo.result').map((msg) => msg.data.result), [{ kind: 'zoom_doc_created', title, url: LINK }]);
  const actions = of(m.panels.ana, 'arlo.action');
  assert.deepEqual(actions.map((msg) => [msg.data.tool, msg.data.args]), [['post_to_chat', { message: `Arlo: Meeting notes as a Zoom Doc: ${LINK}` }]]);
  for (const ws of [m.panels.cy, m.panels.ben, m.panels.guest]) assert.deepEqual([of(ws, 'arlo.action'), of(ws, 'arlo.result')], [[], []]);

  // Zoom's chat refused it: the document exists, and the record says both halves
  await call('POST', m.meetingId, `actions/${actions[0].data.actionId}/result`, { headers: m.owner, body: { ok: false, code: 'sdk_error' } });
  await h.wait(150);
  const seen = await actionsFor(m, m.guest);
  assert.deepEqual(seen.map((action) => [action.status, action.label]), [['failed', 'Saved the notes to Zoom Docs. Couldn\'t post the link.']]);
  assert.equal(pool.calls.length, 1);
  for (const ws of [m.panels.cy, m.panels.ben, m.panels.guest]) assert.equal(OF_THE_DOC.test(sentTo(ws)), false);
  closeAll(m);
});

test('nobody who brought Arlo in has the scope: an owner is told where to add it, and nothing is asked of Zoom', async () => {
  const m = await meeting('ZD-NO-SCOPE==', { anaScopes: ['zoomapp:inmeeting'] });
  const res = await ask(m, 'open the notes as a doc');
  assert.equal(res.status, 200);
  assert.equal(res.body.answer, 'Add Zoom Docs access in Settings to let Arlo do that.');
  assert.deepEqual([res.body.action.status, res.body.action.label], ['failed', 'Asked to save the notes to Zoom Docs. Nobody who brought Arlo in has given Arlo access to Zoom Docs.']);
  // Ben has the scope and is no owner: under "anyone can ask" he is told nobody has
  await call('PUT', m.meetingId, 'settings', { headers: m.owner, body: { whoCanAsk: 'anyone' } });
  const other = await ask(m, 'open the notes as a doc', m.participant);
  assert.equal(other.body.answer, 'Nobody who brought Arlo in has given Arlo access to Zoom Docs.');
  await h.wait(50);
  for (const ws of Object.values(m.panels)) assert.deepEqual([of(ws, 'arlo.approval'), of(ws, 'arlo.action'), of(ws, 'arlo.result')], [[], [], []]);
  assert.deepEqual(pool.calls, []);
  closeAll(m);
});

test('the scope went while the sheet waited (a token answer with fewer scopes): nothing is sent to Zoom', async () => {
  const m = await meeting('ZD-SCOPE-GONE==');
  await ask(m, 'open the notes as a doc');
  const { data } = of(m.panels.ana, 'arlo.approval')[0];
  tokenStore.update(m.ana.user.id, { scopes: ['zoomapp:inmeeting'] });
  await call('POST', m.meetingId, `approvals/${data.id}`, { headers: m.owner, body: { approve: true } });
  await h.wait(150);
  assert.deepEqual(pool.calls, []);
  assert.deepEqual((await actionsFor(m, m.guest)).map((action) => [action.status, action.label]), [
    ['failed', 'Asked to save the notes to Zoom Docs. Arlo doesn\'t have access to Zoom Docs.'],
  ]);
  assert.deepEqual([of(m.panels.ana, 'arlo.action'), of(m.panels.ana, 'arlo.result')], [[], []]);
  closeAll(m);
});

test('Zoom answers with something that is not a Zoom link: not confirmed, and nothing is opened, posted or told', async () => {
  const m = await meeting('ZD-BAD-ANSWER==');
  pool.answer = async () => ({ isError: false, texts: [JSON.stringify({ file_id: 'f_1', file_link: 'https://evil.example/SeCrEtDocId' })] });
  await ask(m, 'open the notes as a doc');
  const { data } = of(m.panels.ana, 'arlo.approval')[0];
  await call('POST', m.meetingId, `approvals/${data.id}`, { headers: m.owner, body: { approve: true } });
  await h.wait(150);
  assert.equal(pool.calls.length, 1);
  assert.deepEqual((await actionsFor(m, m.guest)).map((action) => [action.status, action.label]), [['failed', 'Zoom didn\'t confirm. Check Zoom Docs for the document.']]);
  for (const ws of Object.values(m.panels)) {
    assert.deepEqual([of(ws, 'arlo.action'), of(ws, 'arlo.result')], [[], []]);
    assert.equal(/evil\.example/.test(sentTo(ws)), false);
  }
  closeAll(m);
});

test('a panel that announces open_doc is taken; the twenty names of a host\'s panel fit in one announcement', async () => {
  const m = await meeting('ZD-HANDS==');
  const { handsPanels } = require('../src/services/websocket');
  const ten = [
    'post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'open_notes_for_everyone', 'close_notes_for_everyone', 'send_reaction',
    'mute_participant', 'unmute_participant', 'mute_everyone', 'open_issue', 'set_timer', 'extend_timer', 'stop_timer', 'stop_screen_share',
    'pause_arlo', 'resume_arlo', 'remove_arlo', 'create_breakout_rooms', 'close_breakout_rooms', 'open_doc',
  ];
  assert.equal(ten.length, 20);
  m.panels.ana2.socket.send(JSON.stringify({ type: 'arlo.hands', payload: { zoomRole: 'host', can: ten } }));
  // a guest has no hands, whatever it announces
  m.panels.guest.socket.send(JSON.stringify({ type: 'arlo.hands', payload: { zoomRole: 'host', can: ten } }));
  await h.wait(80);
  const panels = handsPanels(m.meetingId).filter((panel) => panel.userId === m.ana.user.id);
  assert.deepEqual(panels.map((panel) => panel.can).sort((a, b) => a.length - b.length), [HANDS, ten]);
  assert.equal(handsPanels(m.meetingId).length, 4);
  closeAll(m);
});

// --- signing out -----------------------------------------------------------------------

test('logout and app_deauthorized close that user\'s MCP client', async () => {
  const ana = person('Ana Ruiz', [DOCS]);
  const res = await request('POST', `${srv.base}/api/auth/logout`, { headers: cookies(ana.session) });
  assert.equal(res.status, 200);
  assert.deepEqual(pool.closed, [ana.user.id]);
  assert.equal(tokenStore.get(ana.user.id), null);

  const cy = person('Cy Young', [DOCS]);
  const gone = await h.postWebhook(srv.base, {
    event: 'app_deauthorized',
    payload: {
      account_id: 'acct-1', user_id: cy.zoomUserId, signature: 'uninstall-1', deauthorization_time: new Date().toISOString(), client_id: 'test-client-id',
    },
  });
  assert.equal(gone.status, 200);
  assert.deepEqual(pool.closed, [ana.user.id, cy.user.id]);
  assert.equal(userStore.findById(cy.user.id), null);
  // someone whose data is not held: nothing to close
  await h.postWebhook(srv.base, {
    event: 'app_deauthorized',
    payload: {
      account_id: 'acct-1', user_id: 'zoom-nobody-here', signature: 'uninstall-2', deauthorization_time: new Date().toISOString(), client_id: 'test-client-id',
    },
  });
  assert.equal(pool.closed.length, 2);
  // a pool that cannot close does not fail a logout
  const ben = person('Ben Okafor', [DOCS]);
  const realClose = pool.close;
  pool.close = async () => { throw new Error('no'); };
  try {
    assert.equal((await request('POST', `${srv.base}/api/auth/logout`, { headers: cookies(ben.session) })).status, 200);
  } finally {
    pool.close = realClose;
  }
});

// --- whose scopes ----------------------------------------------------------------------

test('the stored scopes are what Zoom\'s latest token answer said: the web install adds Zoom Docs, and a later answer with fewer scopes takes it away', async () => {
  const zoomUserId = `zoom-docs-scopes-${crypto.randomUUID()}`;
  let scope = `zoomapp:inmeeting user:read ${DOCS}`;
  let tokens = 0;
  axios.post = async () => {
    tokens += 1;
    return {
      data: {
        access_token: `${ACCESS}.${tokens}`, refresh_token: `${REFRESH}.${tokens}`, expires_in: 3600, scope,
      },
    };
  };
  axios.get = async () => ({
    data: {
      id: zoomUserId, email: 'a@example.test', first_name: 'Ana', last_name: 'Ruiz', pic_url: null,
    },
  });
  const connectorsFor = async (session) => (await request('GET', `${srv.base}/api/connectors`, { headers: cookies(session) })).body.zoom;
  const sessionOf = (res) => res.headers.getSetCookie().find((one) => one.startsWith('sessionToken=')).split(';')[0];

  // 1. "Add access in your browser": the web install (GET /api/auth/start, then Zoom's redirect back)
  const start = await fetch(`${srv.base}/api/auth/start`, { redirect: 'manual', headers: { 'x-forwarded-for': clientIp } });
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const web = await fetch(`${srv.base}/api/auth/callback?${new URLSearchParams({ code: 'web-code-1', state })}`, { redirect: 'manual', headers: { 'x-forwarded-for': clientIp } });
  assert.equal(web.status, 302);
  const user = userStore.findByZoomId(zoomUserId);
  assert.deepEqual(tokenStore.get(user.id).scopes, ['zoomapp:inmeeting', 'user:read', DOCS]);
  assert.deepEqual(await connectorsFor(sessionOf(web)), { available: true, docs: true, meetings: false });

  // 2. the same Zoom user signs in inside the Zoom client, and Zoom's token answer names fewer scopes
  scope = 'zoomapp:inmeeting user:read';
  const authorize = await request('GET', `${srv.base}/api/auth/authorize`);
  const inClient = await fetch(`${srv.base}/api/auth/callback`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': clientIp }, body: JSON.stringify({ code: 'inclient-code-1', state: authorize.body.state }),
  });
  assert.equal(inClient.status, 200);
  // one user record, and the scopes are the latest answer's: the token in use is that one
  assert.equal(userStore.findByZoomId(zoomUserId).id, user.id);
  assert.deepEqual(tokenStore.get(user.id).scopes, ['zoomapp:inmeeting', 'user:read']);
  assert.deepEqual(await connectorsFor(sessionOf(inClient)), { available: true, docs: false, meetings: false });

  // 3. the web install again brings it back
  scope = `zoomapp:inmeeting user:read ${DOCS}`;
  const again = await fetch(`${srv.base}/api/auth/start`, { redirect: 'manual', headers: { 'x-forwarded-for': clientIp } });
  const web2 = await fetch(`${srv.base}/api/auth/callback?${new URLSearchParams({ code: 'web-code-2', state: new URL(again.headers.get('location')).searchParams.get('state') })}`, { redirect: 'manual', headers: { 'x-forwarded-for': clientIp } });
  assert.equal(web2.status, 302);
  assert.deepEqual(await connectorsFor(sessionOf(web2)), { available: true, docs: true, meetings: false });

  // 4. a token refresh whose answer names fewer scopes takes it away as well (POST /api/auth/refresh)
  scope = 'zoomapp:inmeeting';
  tokenStore.update(user.id, { expiresAt: new Date(Date.now() + 60 * 1000) });
  const refreshed = await request('POST', `${srv.base}/api/auth/refresh`, { headers: cookies(sessionOf(web2)) });
  assert.equal(refreshed.status, 200);
  assert.deepEqual(tokenStore.get(user.id).scopes, ['zoomapp:inmeeting']);
  assert.deepEqual(await connectorsFor(sessionOf(web2)), { available: true, docs: false, meetings: false });

  // 5. and so does the refresh the server makes by itself before a call to Zoom (services/zoomApi.js),
  //    while an answer that names no scopes keeps what was stored
  tokenStore.update(user.id, { scopes: ['zoomapp:inmeeting', DOCS], expiresAt: new Date(Date.now() + 60 * 1000) });
  const realFetch = global.fetch;
  const { getAccessToken } = require('../src/services/zoomApi');
  let answered = { access_token: `${ACCESS}.r1`, refresh_token: `${REFRESH}.r1`, expires_in: 3600 };
  global.fetch = async (address, init) => (String(address).endsWith('/token')
    ? new Response(JSON.stringify(answered), { status: 200, headers: { 'content-type': 'application/json' } })
    : realFetch(address, init));
  try {
    await getAccessToken(user.id);
    assert.deepEqual(tokenStore.get(user.id).scopes, ['zoomapp:inmeeting', DOCS]);
    tokenStore.update(user.id, { expiresAt: new Date(Date.now() + 60 * 1000) });
    answered = { ...answered, scope: 'zoomapp:inmeeting' };
    await getAccessToken(user.id);
    assert.deepEqual(tokenStore.get(user.id).scopes, ['zoomapp:inmeeting']);
  } finally {
    global.fetch = realFetch;
  }
  assert.deepEqual(await connectorsFor(sessionOf(web2)), { available: true, docs: false, meetings: false });
});

// --- the logs --------------------------------------------------------------------------

test('nothing of the notes, the document, a token, a name or a user id was printed', () => {
  const text = logged.join('\n');
  assert.equal(OF_THE_DOC.test(text), false);
  assert.equal(/zoomaccess|zoomrefresh|docs:write:import|Bearer/.test(text), false);
  assert.equal(/Ana Ruiz|Cy Young|Ben Okafor|Eve Adams|zoom-agent-docs-|zoom-docs-scopes-|@example\.test/.test(text), false);
  assert.equal(/evil\.example/.test(text), false);
  assert.equal(userIds.length > 10, true);
  for (const userId of userIds) assert.equal(text.includes(userId), false);
  // what was printed about it: the tool and how it ended
  assert.equal(text.includes('Arlo agent: zoom_save_notes waiting for approval (voice)'), true);
  assert.equal(text.includes('Arlo agent: zoom_save_notes done (voice)'), true);
  assert.equal(text.includes('Arlo agent: zoom_save_notes failed (sdk_error) (panel)'), true);
  assert.equal(text.includes('Arlo agent: zoom_save_notes failed (no_zoom_access) (panel)'), true);
  assert.equal(text.includes('Arlo agent: zoom_save_notes failed (bad_response) (panel)'), true);
});

test('with Zoom\'s MCP server on, the privacy notice says what is sent to OpenRouter for a question about earlier meetings', async () => {
  const body = await (await fetch(`${srv.base}/api/auth/settings`)).json();
  assert.match(body.privacyNotice, /in memory while the meeting is running/);
  assert.match(body.privacyNotice, /earlier Zoom meetings, what Zoom returns about them \(topics, times and Zoom's summaries\) is sent to OpenRouter to write the answer, and is not kept\.$/);
});
