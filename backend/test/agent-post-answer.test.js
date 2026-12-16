// "Summarize the meeting in the chat", typed in the Ask input or said aloud:
// Arlo writes the summary (or the answer) and an owner gets the sheet with
// exactly that text; one press posts it. A model wrote the text, so nothing
// is posted before an owner saw it, whoever asked and however. The models,
// the panels and the sockets are the tests'.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9' });
delete process.env.WEB_SEARCH_ENABLED;

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../src/services/agent/agent');
const { createApprovals } = require('../src/services/approvals');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const { createSpeakerMatch } = require('../src/services/agent/speakerMatch');
const { getTool, validateToolCall } = require('../src/services/agent/tools');
const { TOOL_TEXTS } = require('../src/services/agent/texts');

const M = 'MEETING-POST-ANSWER==';
const ANA = { userId: 'user-ana', name: 'Ana Ruiz' }; // an owner
const BEN = { userId: 'user-ben', name: 'Ben Okafor' }; // signed in, not an owner
const ANA_SPEAKING = { speakerId: '16778240', speakerLabel: 'Ana' };
const SUMMARY = 'They ship on Friday.\nBen writes the release notes.';
const ONE_LINE = 'They ship on Friday. Ben writes the release notes.';

function setup() {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'We ship on Friday.', speakerId: '7', speakerLabel: 'Ana' });
  store.setIdentity(M, 'user-ana', { participantId: '16778240' });
  const t = {
    choose: async () => ({ tool: 'summarize_so_far', args: { post: true } }),
    write: async () => SUMMARY,
    answered: [], handed: [], approval: [], results: [],
  };
  const approvals = createApprovals({ onClosed: () => {} });
  const agent = createAgent({
    store,
    presence: {
      ownerUserIds: (meetingId) => (store.has(meetingId) ? ['user-ana'] : []),
      isOwner: (meetingId, userId) => store.has(meetingId) && userId === 'user-ana',
    },
    approvals,
    hands: { run: (meetingId, call) => { t.handed.push(call); return { ok: true }; }, whoCan: () => ['user-ana'] },
    choose: (input) => t.choose(input),
    answer: (input) => { t.answered.push(input.question); return t.write(input); },
    hasOwnerPanel: () => true,
    speakerOwnerId: createSpeakerMatch({ store }),
    actsOnVoice: () => true,
    send: {
      thinking: () => {},
      did: () => {},
      approval: (meetingId, userIds, data) => t.approval.push({ userIds, data }),
      result: (meetingId, userId, data) => t.results.push({ userId, ...data }),
    },
    log: { log() {}, warn() {} },
  });
  const answer = async (approve) => {
    const outcome = approvals.answer(M, t.approval.at(-1).data.id, { byUserId: 'user-ana', approve, ...(approve && { done: true }) });
    await agent.whenIdle(M);
    return outcome;
  };
  return {
    t,
    agent,
    store,
    typed: (text, askedBy = ANA) => agent.handle(M, { text, channel: 'panel', askedBy }),
    said: (text, askedBy = ANA_SPEAKING) => agent.handle(M, { text, channel: 'voice', askedBy }),
    picks: (tool, args = {}) => { t.choose = async () => ({ tool, args }); },
    approve: () => answer(true),
    decline: () => answer(false),
  };
}

test('a summary and an answer can be asked for in the chat: one optional yes or no, and nothing else new', () => {
  assert.deepEqual(Object.keys(getTool('summarize_so_far').parameters.properties), ['post']);
  assert.deepEqual(getTool('summarize_so_far').parameters.required, []);
  assert.deepEqual(Object.keys(getTool('answer_from_meeting').parameters.properties), ['question', 'post']);
  assert.deepEqual(getTool('answer_from_meeting').parameters.required, ['question']);

  // Left out, it is not there: a summary is the asker's own unless they asked for the chat
  assert.deepEqual(validateToolCall('summarize_so_far', {}), { ok: true, args: {} });
  assert.deepEqual(validateToolCall('summarize_so_far', { post: true }), { ok: true, args: { post: true } });
  assert.deepEqual(validateToolCall('summarize_so_far', { post: false }), { ok: true, args: { post: false } });
  assert.deepEqual(validateToolCall('answer_from_meeting', { question: 'When do we ship?' }), { ok: true, args: { question: 'When do we ship?' } });
  assert.deepEqual(validateToolCall('answer_from_meeting', { question: 'When do we ship?', post: true }), { ok: true, args: { question: 'When do we ship?', post: true } });
  for (const [name, args] of [
    ['summarize_so_far', { post: 'true' }], ['summarize_so_far', { post: 1 }], ['summarize_so_far', { post: null }], ['summarize_so_far', { post: true, message: 'x' }],
    ['answer_from_meeting', { post: true }], ['answer_from_meeting', { question: 'x', post: 'yes' }], ['answer_from_meeting', {}],
  ]) assert.deepEqual(validateToolCall(name, args), { ok: false }, JSON.stringify(args));
  // Other tools still take exactly their arguments
  assert.deepEqual(validateToolCall('post_to_chat', {}), { ok: false });
  assert.deepEqual(validateToolCall('share_notes', { post: true }), { ok: false });
});

test('an owner types "summarize the meeting in the chat": the summary is written, the sheet shows exactly it, and one press posts it', async () => {
  const s = setup();
  const res = await s.typed('summarize the meeting in the chat');
  assert.deepEqual([res.status, res.tool, res.askerIsAsked], ['waiting_approval', 'summarize_so_far', true]);
  assert.equal(s.t.answered.length, 1);
  const sheet = s.t.approval[0];
  assert.deepEqual(sheet.userIds, ['user-ana']);
  assert.deepEqual([sheet.data.question, sheet.data.primaryLabel, sheet.data.body, sheet.data.channel],
    [TOOL_TEXTS.summarize_so_far.question(), TOOL_TEXTS.summarize_so_far.primary(), ONE_LINE, 'panel']);
  // Nothing is posted, and nothing is handed to the asker as a private answer, before the press
  assert.deepEqual([s.t.handed, s.t.results], [[], []]);
  assert.equal(Object.prototype.hasOwnProperty.call(res, 'answer'), false);

  assert.equal(await s.approve(), 'approved');
  assert.equal(s.t.handed.length, 1);
  assert.equal(s.t.handed[0].userId, 'user-ana');
  assert.ok(JSON.stringify(s.t.handed[0]).includes(ONE_LINE));
  // No model is asked again: what was shown is what is posted
  assert.equal(s.t.answered.length, 1);
  assert.deepEqual(s.store.listActions(M).map((action) => [action.status, action.public]), [['done', true]]);
  assert.equal(JSON.stringify(s.store.listActions(M)).includes('Friday'), false);
});

test('"not now" posts nothing', async () => {
  const s = setup();
  await s.typed('summarize the meeting in the chat');
  assert.equal(await s.decline(), 'declined');
  assert.deepEqual(s.t.handed, []);
});

test('an answer the same way: "answer in the chat: when do we ship"', async () => {
  const s = setup();
  s.picks('answer_from_meeting', { question: 'When do we ship?', post: true });
  s.t.write = async () => 'On Friday.';
  const res = await s.typed('answer in the chat: when do we ship');
  assert.equal(res.status, 'waiting_approval');
  assert.deepEqual([s.t.answered, s.t.approval[0].data.body], [['When do we ship?'], 'On Friday.']);
});

test('without "in the chat" a typed summary is the asker\'s own, as it was', async () => {
  const s = setup();
  for (const args of [{}, { post: false }]) {
    s.picks('summarize_so_far', args);
    const res = await s.typed('summarize the meeting');
    assert.deepEqual([res.status, res.answer], ['answered', SUMMARY]);
  }
  assert.deepEqual([s.t.approval, s.t.handed], [[], []]);
});

test('said aloud by an owner the server knows: asked for the chat it is the sheet, otherwise their own card', async () => {
  const s = setup();
  const posted = await s.said('Arlo, summarize the meeting in the chat');
  assert.equal(posted.status, 'waiting_approval');
  assert.deepEqual([s.t.approval[0].data.body, s.t.results], [ONE_LINE, []]);
  s.picks('summarize_so_far', {});
  const own = await s.said('Arlo, summarize the meeting');
  assert.equal(own.status, 'done');
  assert.deepEqual(s.t.results.map((one) => [one.userId, one.result.kind]), [['user-ana', 'meeting_answer']]);
  assert.equal(s.t.approval.length, 1);
});

test('typed by someone who is not an owner: the owners get the sheet with the text, and the asker is not handed it', async () => {
  const s = setup();
  s.store.setMeta(M, { whoCanAsk: 'anyone' });
  const res = await s.typed('summarize the meeting in the chat', BEN);
  assert.deepEqual([res.status, res.askerIsAsked], ['waiting_approval', false]);
  assert.equal(Object.prototype.hasOwnProperty.call(res, 'answer'), false);
  assert.deepEqual([s.t.approval[0].userIds, s.t.approval[0].data.body], [['user-ana'], ONE_LINE]);
});

test('a model that fails, or writes nothing, ends it without a sheet', async () => {
  const s = setup();
  s.t.write = async () => { throw Object.assign(new Error('x'), { code: 'rate_limited' }); };
  assert.equal((await s.typed('summarize the meeting in the chat')).status, 'failed');
  s.t.write = async () => '   ';
  assert.equal((await s.typed('summarize the meeting in the chat')).status, 'failed');
  assert.deepEqual([s.t.approval, s.t.handed], [[], []]);
});
