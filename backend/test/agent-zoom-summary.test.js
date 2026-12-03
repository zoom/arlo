// "Arlo, summarize so far" on a deployment where Zoom AI Services write the
// summaries: who is asked, and that the model that answers questions is never
// asked in Zoom's place, also when Zoom fails. Zoom, the model, the hands and
// the sockets are the test's; nothing here leaves the machine.
const { watchConsole, setTestEnv } = require('./helpers');

const printed = watchConsole();
setTestEnv();
printed.watch();

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../src/services/agent/agent');
const { createApprovals } = require('../src/services/approvals');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');

const M = 'MEETING-AGENT-ZOOM==';
const ANA = { userId: 'user-ana', name: 'Ana Ruiz' }; // an owner
const BEN = { userId: 'user-ben', name: 'Ben Okafor' }; // signed in, not an owner
const WORDS = ['walrus', 'pomegranate'];

function setup(options = {}) {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'The walrus launch is on the fourteenth.', speakerId: '7', speakerLabel: 'Ana' });
  store.appendSegment(M, { text: 'I will order the pomegranate banners.', speakerId: '8', speakerLabel: 'Ben' });
  const t = {
    choose: async () => ({ tool: 'summarize_so_far', args: {} }),
    summarize: async () => 'The walrus launch is on the fourteenth; Ben orders banners.',
    // The model that answers: a summary must never reach it here
    answer: async () => assert.fail('the answering model was asked'),
    summarized: [],
    answered: [],
    handed: [],
    approval: [],
  };
  const approvals = createApprovals({ onClosed: () => {} });
  const agent = createAgent({
    store,
    presence: {
      ownerUserIds: (meetingId) => (store.has(meetingId) ? ['user-ana'] : []),
      isOwner: (meetingId, userId) => store.has(meetingId) && userId === 'user-ana',
    },
    approvals,
    hands: {
      run: async (meetingId, call) => { t.handed.push(call); return { ok: true }; },
      whoCan: () => ['user-ana'],
    },
    choose: (input) => t.choose(input),
    answer: (input) => { t.answered.push(input); return t.answer(input); },
    summarize: (input) => { t.summarized.push(input); return t.summarize(input); },
    hasOwnerPanel: () => true,
    send: { approval: (meetingId, userIds, data) => t.approval.push(data) },
    log: { log() {}, warn() {} },
    ...options,
  });
  return {
    t,
    agent,
    store,
    approvals,
    typed: (text, askedBy = ANA) => agent.handle(M, { text, channel: 'panel', askedBy }),
    said: (text) => agent.handle(M, { text, channel: 'voice', askedBy: { speakerId: '8', speakerLabel: 'Ben' } }),
  };
}

test('an owner\'s typed summary is written by the summary writer from the transcript, private to them', async () => {
  const s = setup();
  const res = await s.typed('Summarize so far');
  assert.equal(res.status, 'answered');
  assert.equal(res.tool, 'summarize_so_far');
  assert.equal(res.answer, 'The walrus launch is on the fourteenth; Ben orders banners.');
  assert.equal(res.action.label, 'Summarized the meeting so far');
  assert.equal(s.t.summarized.length, 1);
  assert.deepEqual(s.t.summarized[0].lines, ['Ana: The walrus launch is on the fourteenth.', 'Ben: I will order the pomegranate banners.']);
  assert.ok(s.t.summarized[0].signal instanceof AbortSignal);
  assert.deepEqual(Object.keys(s.t.summarized[0]).sort(), ['lines', 'signal']);
  assert.equal(s.t.answered.length, 0);
  assert.equal(s.t.handed.length, 0);
});

test('an owner\'s typed summary still comes from the notes when they are up to date', async () => {
  const s = setup();
  s.store.setNotes(M, { summary: 'They set the date.', decisions: ['Launch on the fourteenth'], actionItems: [], throughSeqNo: 2 });
  const res = await s.typed('Summarize so far');
  assert.equal(res.answer, 'They set the date.\nDecisions: Launch on the fourteenth');
  assert.equal(s.t.summarized.length, 0);
  assert.equal(s.t.answered.length, 0);
});

test('someone who is not an owner gets a summary from the transcript, not from notes that are not shared', async () => {
  const s = setup();
  s.store.setMeta(M, { whoCanAsk: 'anyone' });
  s.store.setNotes(M, { summary: 'PRIVATE notes.', decisions: [], actionItems: [], throughSeqNo: 2 });
  const res = await s.typed('Summarize so far', BEN);
  assert.equal(res.answer, 'The walrus launch is on the fourteenth; Ben orders banners.');
  assert.equal(s.t.summarized.length, 1);
});

test('a spoken summary is written first and shown on the sheet; approving posts exactly that text', async () => {
  const s = setup();
  s.t.summarize = async () => '  The walrus\nlaunch   is on the fourteenth.  ';
  const res = await s.said('Arlo, summarize so far');
  assert.equal(res.status, 'waiting_approval');
  const sheet = s.t.approval.at(-1);
  assert.equal(sheet.body, 'The walrus launch is on the fourteenth.');
  assert.equal(s.t.summarized.length, 1);
  s.approvals.answer(M, sheet.id, { byUserId: 'user-ana', approve: true, done: true });
  await s.agent.whenIdle(M);
  assert.deepEqual(s.t.handed, [{ tool: 'post_to_chat', args: { message: 'Arlo: The walrus launch is on the fourteenth.' }, userId: 'user-ana' }]);
  // Written once: approving calls nobody again
  assert.equal(s.t.summarized.length, 1);
  assert.equal(s.t.answered.length, 0);
});

test('when the summary writer fails the summary fails, and the answering model is not asked in its place', async () => {
  const cases = [
    ['rate_limited', 'model_rate_limited'], ['timeout', 'timeout'], ['unreachable', 'model_error'], ['unauthorized', 'model_error'],
    ['forbidden', 'model_error'], ['bad_request', 'model_error'], ['bad_response', 'model_error'], ['no_transcript', 'model_error'],
  ];
  for (const [thrown, code] of cases) {
    const s = setup();
    s.t.summarize = async () => { throw Object.assign(new Error(thrown), { code: thrown }); };
    const typed = await s.typed('Summarize so far');
    assert.deepEqual([typed.status, typed.code, typed.action.status], ['failed', code, 'failed'], thrown);
    const said = await s.said('Arlo, summarize so far');
    assert.equal(said.status, 'failed', thrown);
    assert.equal(s.t.approval.length, 0, thrown);
    assert.equal(s.t.answered.length, 0, thrown);
    assert.equal(s.t.handed.length, 0, thrown);
  }
});

test('a summary that is not text is a failed one, and the answering model is not asked', async () => {
  for (const odd of ['', '   ', null, 42, { text: 'walrus' }, undefined]) {
    const s = setup();
    s.t.summarize = async () => odd;
    const res = await s.typed('Summarize so far');
    assert.deepEqual([res.status, res.code], ['failed', 'model_error'], String(odd));
    assert.equal(s.t.answered.length, 0);
  }
});

test('a summary writer that does not answer in time is given up, and its call is aborted', async () => {
  const s = setup({ runLimitMs: 20 });
  let signal;
  s.t.summarize = (input) => { signal = input.signal; return new Promise(() => {}); };
  // The agent's own timers do not keep the process alive: this one does
  const alive = setTimeout(() => {}, 5000);
  const res = await s.typed('Summarize so far');
  clearTimeout(alive);
  assert.deepEqual([res.status, res.code], ['failed', 'timeout']);
  assert.equal(signal.aborted, true);
  assert.equal(s.t.answered.length, 0);
});

test('the summary writer is given the newest lines within its own size limit', async () => {
  const s = setup({ summaryMaxChars: 60 });
  await s.typed('Summarize so far');
  assert.deepEqual(s.t.summarized[0].lines, ['Ben: I will order the pomegranate banners.']);
});

test('a question is still answered by the model that answers', async () => {
  const s = setup();
  s.t.choose = async () => ({ tool: 'answer_from_meeting', args: { question: 'When is the launch?' } });
  s.t.answer = async () => 'On the fourteenth.';
  const res = await s.typed('When is the launch?');
  assert.equal(res.answer, 'On the fourteenth.');
  assert.equal(s.t.answered.length, 1);
  assert.equal(s.t.summarized.length, 0);
});

test('without a summary writer a summary is one more question to the model that answers, as before', async () => {
  const s = setup({ summarize: null });
  s.t.answer = async () => 'They set a date.';
  const res = await s.typed('Summarize so far');
  assert.equal(res.answer, 'They set a date.');
  assert.match(s.t.answered[0].question, /^Summarize the meeting so far/);
});

test('nothing printed a word of the transcript or of a summary', () => {
  printed.restore();
  for (const word of WORDS) assert.equal(printed.text().includes(word), false);
});
