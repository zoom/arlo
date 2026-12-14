// PUT /settings { mode } on a deployment in demo mode: an owner chooses the
// kind of meeting, every panel's state follows, and the notes are written
// again in that mode's sections. The model is a fake: nothing leaves the machine.
const h = require('./helpers');

const printed = h.watchConsole();
h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9', LOG_LEVEL: 'info', NOTES_INTERVAL_MS: '60000' });
printed.watch();

const test = require('node:test');
const assert = require('node:assert/strict');
const { getMeetingStore } = require('../src/storage');
const { getNotesEngine } = require('../src/services/notesEngine');
const { MODE_LIST } = require('../src/services/modes');
const openrouter = require('../src/services/openrouter');

const LIST = JSON.parse(JSON.stringify(MODE_LIST));
const realNotes = openrouter.generateLiveNotes;
const asked = [];
let srv;
test.before(async () => {
  openrouter.generateLiveNotes = async (input) => {
    asked.push(input);
    return input.profile && input.profile.id !== 'general'
      ? { summary: 'A call about exports.', needs: ['Faster exports'], issue: ['Exports fail'] }
      : { summary: 'They ship Friday.', decisions: ['Ship Friday'], actionItems: [] };
  };
  srv = await h.startServer();
});
test.after(() => {
  openrouter.generateLiveNotes = realNotes;
  srv.server.closeAllConnections?.();
  srv.server.close();
});

const { internal, person, cookies, call } = h.meetingKit({ server: () => srv, idPrefix: 'modes' });
const status = (meetingId, body) => h.postJson(`${srv.base}/api/rtms/status`, { meetingId, ...body }, internal);
async function meetingWith(meetingId) {
  const ana = person('Ana Ruiz');
  const ben = person('Ben Okafor');
  const { cookie: pass } = await h.postJson(
    `${srv.base}/api/auth/meeting-access`,
    { appContext: h.makeAppContext(h.meetingPayload({ mid: meetingId })) },
  );
  await status(meetingId, { status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId });
  await h.postJson(`${srv.base}/api/rtms/broadcast`, {
    meetingId, streamId: 's1', segment: { seqNo: 1, text: 'We ship on Friday.', speakerId: '7', speakerLabel: 'Ana', tStartMs: 1000, tEndMs: 1000 },
  }, internal);
  await h.wait(50);
  return {
    meetingId, ana, pass, owner: cookies(pass, ana.session), participant: cookies(pass, ben.session), guest: cookies(pass),
  };
}
const put = (m, who, body) => call('PUT', m.meetingId, 'settings', { headers: m[who], body });
const state = async (m, who) => (await call('GET', m.meetingId, 'state', { headers: m[who] })).body;
const modeOf = (m) => getMeetingStore().getMeta(m.meetingId).mode;

test('the state names the six modes to choose from, and the meeting\'s own mode for an owner only', async () => {
  const m = await meetingWith('MODES-1==');
  const owner = await state(m, 'owner');
  assert.deepEqual(owner.modes, LIST);
  assert.equal(owner.mode, 'general');
  for (const who of ['participant', 'guest']) {
    const body = await state(m, who);
    assert.deepEqual(body.modes, LIST);
    assert.equal(Object.prototype.hasOwnProperty.call(body, 'mode'), false, who);
  }
});

test('an owner sets the mode: their state carries it, every panel is told, and the notes are written again in its sections', async () => {
  const m = await meetingWith('MODES-2==');
  const ws = await h.openWs(`${srv.wsBase}?meeting_id=${encodeURIComponent(m.meetingId)}`, m.owner);
  const other = await h.openWs(`${srv.wsBase}?meeting_id=${encodeURIComponent(m.meetingId)}`, m.participant);
  await h.wait(100);
  assert.equal(await getNotesEngine().runNow(m.meetingId), true);
  assert.equal(getMeetingStore().getNotes(m.meetingId).summary, 'They ship Friday.');

  const before = { owner: ws.messages.length, other: other.messages.length };
  const changed = await put(m, 'owner', { mode: 'sales' });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.mode, 'sales');
  assert.equal(modeOf(m), 'sales');
  await h.wait(100);
  const told = (socket, from) => socket.messages.slice(from).filter((one) => one.type === 'arlo.state');
  assert.equal(told(ws, before.owner).at(-1).data.mode, 'sales');
  assert.equal(told(other, before.other).length, 1);
  assert.equal(Object.prototype.hasOwnProperty.call(told(other, before.other)[0].data, 'mode'), false);
  assert.deepEqual(told(other, before.other)[0].data.modes, LIST);
  // The old notes stay until the rewrite, which waits ten seconds from the last run
  assert.equal(getMeetingStore().getNotes(m.meetingId).mode, undefined);

  assert.equal(await getNotesEngine().runNow(m.meetingId), true);
  const notes = getMeetingStore().getNotes(m.meetingId);
  assert.equal(notes.mode, 'sales');
  assert.deepEqual(notes.sections.map((one) => one.key), ['summary', 'needs']);
  assert.equal(asked.at(-1).previous, null);
  assert.equal((await call('GET', m.meetingId, 'notes', { headers: m.owner })).body.notes.sections.length, 2);
  await h.wait(50);
  const update = ws.messages.filter((one) => one.type === 'notes.updated').at(-1);
  assert.deepEqual(update.data.notes.sections[1], { key: 'needs', heading: 'What they need', kind: 'list', lines: ['Faster exports'] });
  ws.socket.close();
  other.socket.close();
});

test('a participant, a guest and a signed-out caller cannot set it', async () => {
  const m = await meetingWith('MODES-3==');
  assert.equal((await put(m, 'participant', { mode: 'sales' })).status, 403);
  assert.equal((await put(m, 'guest', { mode: 'sales' })).status, 401);
  assert.equal((await call('PUT', m.meetingId, 'settings', { headers: {}, body: { mode: 'sales' } })).status, 401);
  assert.equal(modeOf(m), 'general');
});

test('what is not a mode is refused with 400, alone or beside another field, and nothing changes', async () => {
  const m = await meetingWith('MODES-4==');
  for (const mode of ['Sales', 'SALES', '', null, true, 1, ['sales'], { $ne: 'general' }, 'toString', '__proto__', 'constructor', 'recruiting']) {
    assert.equal((await put(m, 'owner', { mode })).status, 400, JSON.stringify(mode));
  }
  assert.equal((await put(m, 'owner', { mode: 'sales', other: 1 })).status, 400);
  assert.equal((await put(m, 'owner', { whoCanAsk: 'anyone', mode: 'nonsense' })).status, 400);
  assert.equal((await put(m, 'owner', { mode: 'sales', whoCanAsk: 'everyone' })).status, 400);
  assert.equal(modeOf(m), 'general');
  assert.equal(getMeetingStore().getMeta(m.meetingId).whoCanAsk, 'owner');
});

test('setting the mode it already has changes nothing and tells nobody', async () => {
  const m = await meetingWith('MODES-5==');
  await put(m, 'owner', { mode: 'support' });
  const ws = await h.openWs(`${srv.wsBase}?meeting_id=${encodeURIComponent(m.meetingId)}`, m.owner);
  await h.wait(100);
  const before = ws.messages.length;
  const again = await put(m, 'owner', { mode: 'support' });
  assert.equal(again.status, 200);
  assert.equal(again.body.mode, 'support');
  await h.wait(100);
  assert.equal(ws.messages.slice(before).filter((one) => one.type === 'arlo.state').length, 0);
  ws.socket.close();
});

test('one meeting\'s mode is not another\'s, and it is gone when the meeting\'s data is flushed', async () => {
  const one = await meetingWith('MODES-6==');
  const two = await meetingWith('MODES-7==');
  await put(one, 'owner', { mode: 'legal' });
  assert.equal(modeOf(two), 'general');
  await status(one.meetingId, { status: 'rtms_stopped', streamId: 's1', meetingEnded: true });
  assert.equal(modeOf(one), 'general');
  assert.equal(getMeetingStore().has(one.meetingId), false);
});

test('the change is logged as one line with the mode\'s id and nothing of the meeting', async () => {
  const m = await meetingWith('MODES-8==');
  await put(m, 'owner', { mode: 'healthcare' });
  const lines = printed.text().split('\n').filter((line) => line.includes('the meeting\'s mode'));
  assert.equal(lines.at(-1).endsWith('Arlo setting changed: the meeting\'s mode (healthcare)'), true);
  const text = printed.text();
  for (const never of ['Ana', 'Friday', 'exports', 'Clinical']) assert.equal(text.includes(never), false, never);
});

test('the public settings name the six modes, signed in or not, and nothing else of them', async () => {
  const body = await (await fetch(`${srv.base}/api/auth/settings`)).json();
  assert.deepEqual(body.features.modes, LIST);
  assert.equal(body.demoMode, true);
});
