// PUT /settings { notesBy } on a deployment with Zoom AI Services: an owner
// chooses who writes this meeting's notes and summaries. The key is made up
// and no panel is connected, so no provider is ever called from here.
const h = require('./helpers');

const KEY = 'made-up-zoom-ai-key-0123456789';
const printed = h.watchConsole();
h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9', ZOOM_AI_SERVICES_KEY: KEY, LOG_LEVEL: 'info' });
printed.watch();

const test = require('node:test');
const assert = require('node:assert/strict');
const { userStore } = require('../src/lib/memoryStore');
const { generateToken } = require('../src/services/auth');
const { getMeetingStore } = require('../src/storage');
const { getAiProvider } = require('../src/services/aiProvider');

let srv;
test.before(async () => { srv = await h.startServer(); });
test.after(() => {
  srv.server.closeAllConnections?.();
  srv.server.close();
});

const internal = { 'x-arlo-internal-key': h.internalKey() };
let people = 0;
function person(displayName) {
  people += 1;
  const zoomUserId = `zoom-notes-by-${people}`;
  const user = userStore.upsert(zoomUserId, { email: `${zoomUserId}@example.test`, displayName, avatarUrl: null });
  return { user, zoomUserId, session: `sessionToken=${generateToken({ userId: user.id, zoomUserId })}` };
}
const cookies = (...parts) => ({ cookie: parts.filter(Boolean).join('; ') });
const url = (meetingId, path) => `${srv.base}/api/meetings/by-zoom-id/${encodeURIComponent(meetingId)}/arlo/${path}`;
async function call(method, meetingId, path, { headers = {}, body } = {}) {
  const res = await fetch(url(meetingId, path), {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: parsed };
}
async function meetingWith(meetingId) {
  const ana = person('Ana Ruiz');
  const ben = person('Ben Okafor');
  const { cookie: pass } = await h.postJson(
    `${srv.base}/api/auth/meeting-access`,
    { appContext: h.makeAppContext(h.meetingPayload({ mid: meetingId })) },
  );
  await h.postJson(`${srv.base}/api/rtms/status`, {
    meetingId, status: 'rtms_started', streamId: 's1', operatorId: ana.zoomUserId,
  }, internal);
  await h.postJson(`${srv.base}/api/rtms/broadcast`, {
    meetingId, streamId: 's1', segment: { seqNo: 1, text: 'We ship on Friday.', speakerId: '7', speakerLabel: 'Ana', tStartMs: 1000, tEndMs: 1000 },
  }, internal);
  await h.wait(50);
  return {
    meetingId, owner: cookies(pass, ana.session), participant: cookies(pass, ben.session), guest: cookies(pass),
  };
}

test('an owner chooses OpenRouter for the meeting and Zoom again; every panel\'s state says so, and the provider switch follows', async () => {
  const m = await meetingWith('NOTES-BY-1==');
  const before = await call('GET', m.meetingId, 'state', { headers: m.owner });
  assert.equal(Object.prototype.hasOwnProperty.call(before.body, 'notesBy'), false);
  assert.equal(getAiProvider().notesFor(m.meetingId).provider, 'zoom');

  const changed = await call('PUT', m.meetingId, 'settings', { headers: m.owner, body: { notesBy: 'openrouter' } });
  assert.equal(changed.status, 200);
  assert.equal(changed.body.notesBy, 'openrouter');
  assert.equal(getMeetingStore().getMeta(m.meetingId).notesBy, 'openrouter');
  assert.equal(getAiProvider().notesFor(m.meetingId).provider, 'openrouter');
  assert.equal(getAiProvider().summaryFor(m.meetingId).provider, 'openrouter');
  assert.equal((await call('GET', m.meetingId, 'state', { headers: m.guest })).body.notesBy, 'openrouter');

  const back = await call('PUT', m.meetingId, 'settings', { headers: m.owner, body: { notesBy: 'zoom' } });
  assert.equal(back.status, 200);
  assert.equal(back.body.notesBy, 'zoom');
  assert.equal(getAiProvider().notesFor(m.meetingId).provider, 'zoom');
});

test('only an owner chooses, and only "zoom" or "openrouter"', async () => {
  const m = await meetingWith('NOTES-BY-2==');
  assert.equal((await call('PUT', m.meetingId, 'settings', { headers: m.participant, body: { notesBy: 'openrouter' } })).status, 403);
  assert.equal((await call('PUT', m.meetingId, 'settings', { headers: m.guest, body: { notesBy: 'openrouter' } })).status, 401);
  for (const notesBy of ['Zoom', 'OPENROUTER', '', null, true, 1, ['zoom'], { $ne: 'zoom' }, 'anthropic']) {
    const res = await call('PUT', m.meetingId, 'settings', { headers: m.owner, body: { notesBy } });
    assert.equal(res.status, 400, JSON.stringify(notesBy));
  }
  assert.equal(getMeetingStore().getMeta(m.meetingId).notesBy, null);
  // Nothing of a request is changed when one part of it is refused
  const mixed = await call('PUT', m.meetingId, 'settings', { headers: m.owner, body: { whoCanAsk: 'anyone', notesBy: 'someone' } });
  assert.equal(mixed.status, 400);
  assert.equal(getMeetingStore().getMeta(m.meetingId).whoCanAsk, 'owner');
});

test('one meeting\'s choice is not another\'s, and the settings say a meeting may choose', async () => {
  const one = await meetingWith('NOTES-BY-3==');
  const two = await meetingWith('NOTES-BY-4==');
  await call('PUT', one.meetingId, 'settings', { headers: one.owner, body: { notesBy: 'openrouter' } });
  assert.equal(getAiProvider().notesFor(two.meetingId).provider, 'zoom');
  const settings = await (await fetch(`${srv.base}/api/auth/settings`)).json();
  assert.deepEqual(settings.features.ai, { provider: 'zoom' });
  assert.match(settings.privacyNotice, /written by Zoom AI Services from the transcript, or by OpenRouter when the person who brought Arlo in chooses it for the meeting/);
});

test('the change is logged as one line without a name, a meeting text or the key', async () => {
  const m = await meetingWith('NOTES-BY-5==');
  await call('PUT', m.meetingId, 'settings', { headers: m.owner, body: { notesBy: 'openrouter' } });
  const text = printed.text();
  assert.match(text, /Arlo setting changed: who writes the notes/);
  assert.equal(text.includes(KEY), false);
  assert.equal(text.includes('Ana'), false);
  assert.equal(text.includes('Friday'), false);
});
