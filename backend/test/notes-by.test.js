// Who writes one meeting's notes and summaries on a deployment with Zoom AI
// Services: Zoom unless an owner chose OpenRouter for that meeting (`notesBy`).
// The choice is made before a call, never after one failed. Every provider
// here is a fake: nothing leaves the machine.
const { watchConsole, setTestEnv } = require('./helpers');

const printed = watchConsole();
setTestEnv();
printed.watch();

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const { createMeetingStreams } = require('../src/services/meetingStreams');
const { createArloPresence } = require('../src/services/arloPresence');
const { createAiProvider } = require('../src/services/aiProvider');
const { createNotesEngine } = require('../src/services/notesEngine');
const { createAgent } = require('../src/services/agent/agent');
const { createApprovals } = require('../src/services/approvals');

const M = 'MEETING-BY==';
const OTHER = 'MEETING-OTHER==';
const WORDS = ['walrus', 'pomegranate'];
const LINES = ['Ana: The walrus launch is on the fourteenth.', 'Ben: I will order the pomegranate banners.'];
const ZOOM_NOTES = { summary: 'Zoom wrote this.', decisions: [], actionItems: [] };
const MODEL_NOTES = { summary: 'The model wrote this.', decisions: [], actionItems: [] };
const tick = () => new Promise((resolve) => setImmediate(resolve));
const codeOf = async (promise) => {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error.code;
  }
};

/** Both providers as fakes that record what they were asked, and a choice per meeting. */
function providers({ choices = {}, zoomFails = null, modelFails = null } = {}) {
  const asked = [];
  const fail = (code) => { throw Object.assign(new Error(code), { code }); };
  const zoomNotes = {
    write: async (input) => { asked.push(['zoom.write', input.meetingId]); if (zoomFails) fail(zoomFails); return ZOOM_NOTES; },
    recap: async () => { asked.push(['zoom.recap']); if (zoomFails) fail(zoomFails); return 'Zoom recap.'; },
    forget: (meetingId) => asked.push(['zoom.forget', meetingId]),
  };
  const openrouter = {
    generateLiveNotes: async () => { asked.push(['model.notes']); if (modelFails) fail(modelFails); return MODEL_NOTES; },
  };
  const provider = createAiProvider({
    mode: 'zoom', zoomNotes, openrouter, notesModel: 'a/one:free', choiceOf: (meetingId) => choices[meetingId] ?? null,
  });
  return { provider, asked, choices };
}

// --- the meeting store ---

test('the store keeps who writes a meeting\'s notes: nothing chosen at first, then zoom or openrouter and nothing else', () => {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'Hello.' });
  assert.equal(store.getMeta(M).notesBy, null);
  assert.equal(store.setMeta(M, { notesBy: 'openrouter' }).notesBy, 'openrouter');
  for (const bad of ['Zoom', 'OPENROUTER', '', true, 1, {}, ['zoom'], undefined, 'anthropic']) {
    assert.equal(store.setMeta(M, { notesBy: bad }).notesBy, 'openrouter', String(bad));
  }
  assert.equal(store.setMeta(M, { notesBy: 'zoom' }).notesBy, 'zoom');
  // Flushed with the meeting
  store.deleteMeeting(M);
  assert.equal(store.getMeta(M).notesBy, null);
});

test('stored notes say who wrote them when the writer is known, and nothing otherwise', () => {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'Hello.' });
  const raw = { summary: 'S.', decisions: [], actionItems: [], throughSeqNo: 1 };
  assert.equal(store.setNotes(M, { ...raw, by: 'zoom' }).by, 'zoom');
  assert.equal(store.getNotes(M).by, 'zoom');
  assert.equal(store.setNotes(M, { ...raw, by: 'openrouter' }).by, 'openrouter');
  for (const bad of ['Zoom', '<b>zoom</b>', true, { zoom: 1 }, null, undefined]) {
    const stored = store.setNotes(M, { ...raw, by: bad });
    assert.equal(Object.prototype.hasOwnProperty.call(stored, 'by'), false, String(bad));
  }
});

// --- who may choose ---

function presenceSetup() {
  const store = createMemoryMeetingStore();
  const streams = createMeetingStreams({ log: { warn() {} } });
  const users = { 'zoom-ana': { id: 'u-ana', displayName: 'Ana Ruiz' }, 'zoom-ben': { id: 'u-ben', displayName: 'Ben Okafor' } };
  const presence = createArloPresence({
    store, streams, findUserByZoomId: (zoomUserId) => users[zoomUserId] || null, streamStatus: () => 'rtms_started',
  });
  streams.streamStarted(M, { streamId: 's1', operatorId: 'zoom-ana', originalHost: false });
  store.appendEvent(M, { eventType: 'transcription_started' });
  return { store, presence };
}

test('an owner chooses who writes the notes; nobody else does, and only the two known values are taken', () => {
  const { store, presence } = presenceSetup();
  assert.equal(presence.setNotesBy(M, 'u-ben', 'openrouter'), 'refused');
  assert.equal(presence.setNotesBy(M, null, 'openrouter'), 'refused');
  for (const bad of ['Zoom', '', null, true, {}]) assert.equal(presence.setNotesBy(M, 'u-ana', bad), 'refused');
  assert.equal(store.getMeta(M).notesBy, null);

  assert.equal(presence.setNotesBy(M, 'u-ana', 'openrouter'), 'changed');
  assert.equal(presence.setNotesBy(M, 'u-ana', 'openrouter'), 'unchanged');
  assert.equal(store.getMeta(M).notesBy, 'openrouter');
  assert.equal(presence.setNotesBy(OTHER, 'u-ana', 'openrouter'), 'refused');
});

test('a panel is told the choice only once one was made', () => {
  const { presence } = presenceSetup();
  assert.equal(Object.prototype.hasOwnProperty.call(presence.stateFor(M, 'u-ana'), 'notesBy'), false);
  presence.setNotesBy(M, 'u-ana', 'openrouter');
  assert.equal(presence.stateFor(M, 'u-ana').notesBy, 'openrouter');
  assert.equal(presence.stateFor(M, 'u-ben').notesBy, 'openrouter');
  presence.setNotesBy(M, 'u-ana', 'zoom');
  assert.equal(presence.stateFor(M, 'u-ana').notesBy, 'zoom');
});

// --- the provider switch ---

test('a deployment with the key lets a meeting choose; one without it has nothing to choose', () => {
  assert.equal(providers().provider.canChoose, true);
  const plain = createAiProvider({ mode: 'openrouter', openrouter: {}, choiceOf: () => 'zoom' });
  assert.equal(plain.canChoose, false);
  // Without the key a stored "zoom" changes nothing: there is no Zoom to ask
  assert.equal(plain.notesFor(M).provider, 'openrouter');
  assert.equal(plain.summaryFor(M).provider, 'openrouter');
  assert.equal(plain.summaryFor(M).summarize, null);
});

test('Zoom writes a meeting\'s notes and summaries until its owner chooses OpenRouter, and again when they choose Zoom', async () => {
  const { provider, asked, choices } = providers();
  assert.equal(provider.notesFor(M).provider, 'zoom');
  assert.equal(provider.notesFor(M).fullTranscript, true);
  assert.equal(provider.notesFor(M).maxInputChars, 90000);
  assert.equal(provider.notesFor(M).label, 'Zoom AI Services');
  assert.equal(await provider.notesFor(M).generate({ previous: null, lines: LINES }, { meetingId: M }), ZOOM_NOTES);
  assert.equal(await provider.summaryFor(M).summarize({ lines: LINES }), 'Zoom recap.');

  choices[M] = 'openrouter';
  const writer = provider.notesFor(M);
  assert.equal(writer.provider, 'openrouter');
  assert.equal(writer.fullTranscript, false);
  assert.equal(writer.maxInputChars, undefined);
  assert.equal(writer.label, 'OpenRouter');
  assert.equal(await writer.generate({ previous: null, lines: LINES }, { meetingId: M }), MODEL_NOTES);
  // The summary is then one more question to the model that answers
  assert.deepEqual(provider.summaryFor(M), { provider: 'openrouter', summarize: null });
  // Another meeting is not touched by this one's choice
  assert.equal(provider.notesFor(OTHER).provider, 'zoom');

  choices[M] = 'zoom';
  assert.equal(provider.notesFor(M).provider, 'zoom');
  assert.deepEqual(asked, [['zoom.write', M], ['zoom.recap'], ['model.notes']]);
});

test('a choice that cannot be read, or is not one of the two, leaves the meeting with Zoom', () => {
  for (const odd of ['Zoom', 'OPENROUTER', '', true, {}, undefined]) {
    assert.equal(providers({ choices: { [M]: odd } }).provider.notesFor(M).provider, 'zoom', String(odd));
  }
  const throwing = createAiProvider({
    mode: 'zoom', zoomNotes: { write() {}, recap() {}, forget() {} }, openrouter: {}, choiceOf: () => { throw new Error('gone'); },
  });
  assert.equal(throwing.notesFor(M).provider, 'zoom');
  assert.equal(throwing.summaryFor(M).provider, 'zoom');
});

test('no fallback either way: the chosen writer\'s failure is the job\'s failure, and the other one is not asked', async () => {
  for (const code of ['unauthorized', 'rate_limited', 'unreachable', 'timeout', 'bad_response']) {
    const zoom = providers({ zoomFails: code });
    assert.equal(await codeOf(zoom.provider.notesFor(M).generate({ previous: null, lines: LINES }, { meetingId: M })), code);
    assert.equal(await codeOf(zoom.provider.summaryFor(M).summarize({ lines: LINES })), code);
    assert.deepEqual(zoom.asked, [['zoom.write', M], ['zoom.recap']]);

    const model = providers({ choices: { [M]: 'openrouter' }, modelFails: code });
    assert.equal(await codeOf(model.provider.notesFor(M).generate({ previous: null, lines: LINES }, { meetingId: M })), code);
    assert.deepEqual(model.asked, [['model.notes']]);
  }
});

// --- the notes engine ---

function engineSetup({ choices = {}, zoomFails = null } = {}) {
  const store = createMemoryMeetingStore();
  const { provider, asked } = providers({ choices, zoomFails });
  const inputs = [];
  const logged = [];
  const engine = createNotesEngine({
    store,
    writerFor: (meetingId) => {
      const writer = provider.notesFor(meetingId);
      return { ...writer, generate: (input, context) => { inputs.push(input); return writer.generate(input, context); } };
    },
    presence: { ownerUserIds: () => ['u-ana'] },
    schedule: () => () => {},
    log: { warn: (line) => logged.push(line) },
  });
  let spoken = 0;
  const say = (count) => {
    for (let i = 0; i < count; i += 1) {
      spoken += 1;
      store.appendSegment(M, { text: `line ${spoken}`, speakerLabel: 'Ana' });
    }
  };
  return {
    store, engine, asked, inputs, logged, say, choices,
  };
}

test('each run is written by the meeting\'s writer at that moment, from what that writer reads, and the notes say who wrote them', async () => {
  const s = engineSetup();
  s.say(3);
  assert.equal(await s.engine.runNow(M), true);
  assert.equal(s.store.getNotes(M).by, 'zoom');
  assert.equal(s.store.getNotes(M).summary, 'Zoom wrote this.');
  assert.equal(s.inputs[0].lines.length, 3);

  // The owner chooses OpenRouter: the next run gives the model the notes so far and only the new lines
  s.choices[M] = 'openrouter';
  s.say(2);
  assert.equal(await s.engine.runNow(M), true);
  assert.equal(s.store.getNotes(M).by, 'openrouter');
  assert.equal(s.store.getNotes(M).summary, 'The model wrote this.');
  assert.deepEqual(s.inputs[1].lines, ['Ana: line 4', 'Ana: line 5']);
  assert.equal(s.inputs[1].previous.summary, 'Zoom wrote this.');

  // Back to Zoom: the whole transcript again
  s.choices[M] = 'zoom';
  s.say(1);
  assert.equal(await s.engine.runNow(M), true);
  assert.equal(s.store.getNotes(M).by, 'zoom');
  assert.equal(s.inputs[2].lines.length, 6);
  assert.deepEqual(s.asked, [['zoom.write', M], ['model.notes'], ['zoom.write', M]]);
});

test('choosing a writer writes nothing by itself: the notes there are stay until lines arrive', async () => {
  const s = engineSetup();
  s.say(3);
  await s.engine.runNow(M);
  s.choices[M] = 'openrouter';
  assert.equal(await s.engine.runNow(M), false);
  assert.equal(s.store.getNotes(M).by, 'zoom');
  assert.deepEqual(s.asked, [['zoom.write', M]]);
});

test('a failed Zoom run keeps the notes and is not handed to the model; the log names the writer that failed', async () => {
  const s = engineSetup({ zoomFails: 'unreachable' });
  s.say(3);
  assert.equal(await s.engine.runNow(M), false);
  assert.equal(s.store.getNotes(M), null);
  assert.deepEqual(s.asked, [['zoom.write', M]]);
  assert.deepEqual(s.logged, ['Live notes were not updated (Zoom AI Services: unreachable); the notes so far are kept']);
});

test('a writer that cannot be looked up is a failed run, not a run by somebody else', async () => {
  const store = createMemoryMeetingStore();
  const logged = [];
  const engine = createNotesEngine({
    store,
    writerFor: () => { throw new Error('no writer'); },
    presence: { ownerUserIds: () => ['u-ana'] },
    schedule: () => () => {},
    log: { warn: (line) => logged.push(line) },
  });
  store.appendSegment(M, { text: 'line', speakerLabel: 'Ana' });
  assert.equal(await engine.runNow(M), false);
  assert.equal(store.getNotes(M), null);
  assert.equal(logged.length, 1);
  await tick();
});

// --- "summarize so far" ---

function agentSetup(writer) {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'The walrus launch is on the fourteenth.', speakerId: '7', speakerLabel: 'Ana' });
  store.appendSegment(M, { text: 'I will order the pomegranate banners.', speakerId: '8', speakerLabel: 'Ben' });
  const t = { answered: [], summarized: [], asked: [] };
  const agent = createAgent({
    store,
    presence: {
      ownerUserIds: (meetingId) => (store.has(meetingId) ? ['user-ana'] : []),
      isOwner: (meetingId, userId) => store.has(meetingId) && userId === 'user-ana',
    },
    approvals: createApprovals({ onClosed: () => {} }),
    hands: { run: async () => ({ ok: true }), whoCan: () => ['user-ana'] },
    choose: async () => ({ tool: 'summarize_so_far', args: {} }),
    answer: async (input) => { t.answered.push(input); return 'The model\'s summary.'; },
    summaryWriterFor: (meetingId) => { t.asked.push(meetingId); return writer(); },
    hasOwnerPanel: () => true,
    send: { approval: () => {} },
    log: { log() {}, warn() {} },
  });
  const typed = () => agent.handle(M, { text: 'Summarize so far', channel: 'panel', askedBy: { userId: 'user-ana', name: 'Ana Ruiz' } });
  return { t, typed };
}

test('a summary is written by the meeting\'s summary writer: Zoom, or the answering model once the owner chose OpenRouter', async () => {
  let choice = 'zoom';
  const s = agentSetup(() => (choice === 'zoom'
    ? { provider: 'zoom', maxInputChars: 90000, summarize: async (input) => { s.t.summarized.push(input); return 'Zoom\'s recap.'; } }
    : { provider: 'openrouter', summarize: null }));
  assert.equal((await s.typed()).answer, 'Zoom\'s recap.');
  assert.equal(s.t.answered.length, 0);
  choice = 'openrouter';
  assert.equal((await s.typed()).answer, 'The model\'s summary.');
  assert.equal(s.t.summarized.length, 1);
  assert.equal(s.t.answered.length, 1);
  assert.deepEqual(s.t.asked, [M, M]);
});

test('when Zoom is the meeting\'s summary writer and fails, or the writer cannot be looked up, the answering model is not asked', async () => {
  const failing = agentSetup(() => ({
    provider: 'zoom', summarize: async () => { throw Object.assign(new Error('x'), { code: 'unreachable' }); },
  }));
  const failed = await failing.typed();
  assert.notEqual(failed.status, 'answered');
  assert.equal(failing.t.answered.length, 0);

  const broken = agentSetup(() => { throw new Error('no writer'); });
  const res = await broken.typed();
  assert.notEqual(res.status, 'answered');
  assert.equal(broken.t.answered.length, 0);
});

test('nothing printed a word of the transcript', () => {
  printed.restore();
  for (const word of WORDS) assert.equal(printed.text().includes(word), false);
});
