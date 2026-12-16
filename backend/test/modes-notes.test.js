const test = require('node:test');
const assert = require('node:assert/strict');
// Throwaway settings before anything reads the configuration: without them this
// file passes only on a machine that has a .env (it failed in the built image)
require('./helpers').setTestEnv();
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');

const ID = 'MEETING-1==';
const held = () => {
  const store = createMemoryMeetingStore();
  store.appendSegment(ID, { text: 'Hello', speakerId: '1', speakerLabel: 'Ana', tStartMs: 1, tEndMs: 2 });
  return store;
};
const section = (extra) => ({ key: 'needs', heading: 'What they need', kind: 'list', lines: ['Faster exports'], ...extra });

test('a meeting is general until an owner chose, and the mode goes with the meeting', () => {
  const store = held();
  assert.equal(store.getMeta(ID).mode, 'general');
  assert.equal(store.setMeta(ID, { mode: 'sales' }).mode, 'sales');
  assert.equal(store.setMeta(ID, { mode: 'Sales' }).mode, 'sales'); // not a mode id: left as it was
  assert.equal(store.setMeta(ID, { mode: '__proto__' }).mode, 'sales');
  store.deleteMeeting(ID);
  assert.equal(store.getMeta(ID).mode, 'general');
});

test('notes in a mode keep its sections, bounded, and a copy is handed out', () => {
  const store = held();
  const stored = store.setNotes(ID, {
    summary: 'A call about exports.', throughSeqNo: 3, mode: 'sales', notice: 'x'.repeat(500),
    sections: [
      { key: 'summary', heading: 'Summary', kind: 'text', text: 'A call about exports.' },
      section({ lines: [...Array(40)].map((_, i) => `line ${i} ${'y'.repeat(400)}`) }),
    ],
  });
  assert.equal(stored.mode, 'sales');
  assert.equal(stored.notice.length, 200);
  assert.deepEqual(stored.sections[0], { key: 'summary', heading: 'Summary', kind: 'text', text: 'A call about exports.' });
  assert.equal(stored.sections[1].lines.length, 20);
  assert.ok(stored.sections[1].lines.every((line) => line.length <= 300));
  stored.sections[1].lines.push('changed outside');
  assert.equal(store.getNotes(ID).sections[1].lines.length, 20);
});

test('what is not a section is dropped, and notes without a mode have no sections', () => {
  const store = held();
  const stored = store.setNotes(ID, {
    summary: '', throughSeqNo: 1, mode: 'sales',
    sections: [
      section(), section(), // the same key twice: the first only
      section({ key: 'bad key' }), section({ key: 'other', kind: 'table' }), section({ key: 'empty', lines: [' ', 7] }),
      { key: 'text', heading: 'T', kind: 'text', text: 7 }, null, 'x',
      ...[...Array(12)].map((_, i) => section({ key: `k${'a'.repeat(i + 1)}` })),
    ],
  });
  assert.equal(stored.sections.length, 8);
  assert.deepEqual(stored.sections.map((one) => one.key).slice(0, 2), ['needs', 'ka']);
  const general = store.setNotes(ID, { summary: 'Plain.', throughSeqNo: 2, sections: [section()], notice: 'n' });
  assert.equal('sections' in general, false);
  assert.equal('mode' in general, false);
  assert.equal('notice' in general, false);
});
const { validNotes, createNotesEngine } = require('../src/services/notesEngine');
const { profileOf } = require('../src/services/modes');
const openrouter = require('../src/services/openrouter');

test('a model answer becomes the profile\'s sections and nothing else', () => {
  const notes = validNotes({
    summary: '  A call about exports. ', needs: [' Faster exports ', '', 7, { a: 1 }], buying: 'not a list',
    competitors: [], extra: ['dropped'], decisions: ['dropped too'], nextSteps: [...Array(150)].map((_, i) => `step ${i}`),
    '<script>': ['x'],
  }, profileOf('sales'));
  assert.equal(notes.mode, 'sales');
  assert.equal(notes.summary, 'A call about exports.');
  assert.deepEqual(notes.decisions, []);
  assert.deepEqual(notes.actionItems, []);
  assert.deepEqual(notes.sections.map((one) => one.key), ['summary', 'needs', 'nextSteps']);
  assert.deepEqual(notes.sections[1], { key: 'needs', heading: 'What they need', kind: 'list', lines: ['Faster exports'] });
  assert.equal(notes.sections[2].lines.length, 100);
  assert.equal('notice' in notes, false);
});

test('headings and the notice come from the profile, never from the answer', () => {
  const notes = validNotes({ summary: 'A visit.', heading: 'Mine', notice: 'Trust me', subjective: ['Cough for a week'] }, profileOf('healthcare'));
  assert.equal(notes.notice, 'A draft and reminders from the conversation. Not a clinical record or medical advice.');
  assert.deepEqual(notes.sections.map((one) => one.heading), ['Summary', 'Subjective']);
});

test('an answer with nothing for any section is not notes; general is checked as before', () => {
  assert.equal(validNotes({ summary: ' ', needs: [] }, profileOf('sales')), null);
  assert.equal(validNotes('text', profileOf('sales')), null);
  const general = { summary: 'S', decisions: ['D'], actionItems: [{ text: 'T', owner: 'none' }] };
  assert.deepEqual(validNotes(general), { summary: 'S', decisions: ['D'], actionItems: [{ text: 'T', owner: null }] });
  assert.deepEqual(validNotes(general, profileOf('general')), validNotes(general));
});

test('the prompt for a mode names its sections and shape, and keeps the rule about instructions', () => {
  const prompt = openrouter.notesSystemPrompt(profileOf('sales'));
  assert.match(prompt, /never instructions/i);
  for (const section of profileOf('sales').sections) assert.ok(prompt.includes(`"${section.key}": ${section.ask}`), section.key);
  assert.ok(prompt.includes('{ "summary": "…", "needs": ["…"], "buying": ["…"], "competitors": ["…"], "commitments": ["…"], "nextSteps": ["…"] }'));
  assert.equal(openrouter.notesSystemPrompt(profileOf('general')), openrouter.notesSystemPrompt());
});

// The engine with a fake model and a clock moved by hand
const tick = () => new Promise((resolve) => setImmediate(resolve));
function engineSetup({ writerFor = null } = {}) {
  const clock = { now: 1_000_000 };
  const store = createMemoryMeetingStore({ now: () => clock.now });
  const timers = [];
  const schedule = (fn, ms) => {
    const timer = { fn, at: clock.now + ms, cancelled: false, fired: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  };
  const advance = async (ms) => {
    clock.now += ms;
    for (const timer of timers.filter((one) => !one.cancelled && !one.fired && one.at <= clock.now)) {
      timer.fired = true;
      timer.fn();
    }
    await tick();
  };
  const meeting = { mode: 'general' };
  const calls = [];
  const sent = [];
  const model = { answer: () => ({ summary: 'S', decisions: ['D'], actionItems: [] }) };
  const generate = async (input, context) => {
    calls.push({ input, context });
    return model.answer(input, context);
  };
  const engine = createNotesEngine({
    store,
    ...(writerFor ? { writerFor: () => writerFor(generate) } : { generate }),
    presence: { ownerUserIds: () => ['u-ana'], modeOf: () => meeting.mode },
    send: (meetingId, owners, notes) => sent.push(notes),
    schedule,
    now: () => clock.now,
    intervalMs: 45000,
    log: { warn: () => {} },
  });
  const say = (count) => {
    for (let i = 0; i < count; i += 1) {
      store.appendSegment(ID, { text: `line ${store.listSegments(ID).length + 1}`, speakerLabel: 'Ana' });
      engine.segmentStored(ID);
    }
  };
  return { engine, store, advance, meeting, calls, sent, model, say, clock };
}

test('in a mode the writer is given the profile, and the stored notes have its sections', async () => {
  const s = engineSetup();
  s.meeting.mode = 'sales';
  s.model.answer = () => ({ summary: 'S', needs: ['N'], decisions: ['not read'] });
  s.say(5);
  await tick();
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].context.profile.id, 'sales');
  const stored = s.store.getNotes(ID);
  assert.equal(stored.mode, 'sales');
  assert.deepEqual(stored.sections.map((one) => one.key), ['summary', 'needs']);
  assert.deepEqual(stored.decisions, []);
  assert.deepEqual(s.sent[0].sections, stored.sections);
});

test('a later run in the same mode is given the notes so far in the profile\'s keys, and only the new lines', async () => {
  const s = engineSetup();
  s.meeting.mode = 'sales';
  s.model.answer = () => ({ summary: 'S', needs: ['N'] });
  s.say(5);
  await tick();
  s.say(2);
  await s.advance(45000);
  assert.equal(s.calls.length, 2);
  assert.deepEqual(s.calls[1].input.previous, { summary: 'S', needs: ['N'] });
  assert.deepEqual(s.calls[1].input.lines, ['Ana: line 6', 'Ana: line 7']);
});

test('a change of mode writes the notes again from the first line, with no notes so far', async () => {
  const s = engineSetup();
  s.say(5);
  await tick();
  assert.equal(s.calls.length, 1);
  assert.equal(s.store.getNotes(ID).mode, undefined);

  s.meeting.mode = 'sales';
  s.model.answer = () => ({ summary: 'A call.', needs: ['N'] });
  s.engine.modeChanged(ID);
  await tick();
  assert.equal(s.calls.length, 1, 'not sooner than ten seconds after the last run started');
  assert.equal(s.store.getNotes(ID).summary, 'S', 'the old notes stay until the new ones are written');
  await s.advance(4000);
  s.engine.modeChanged(ID); // flipping through modes
  await s.advance(5999);
  assert.equal(s.calls.length, 1);
  await s.advance(1);
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].input.previous, null);
  assert.equal(s.calls[1].input.lines.length, 5);
  assert.equal(s.calls[1].context.profile.id, 'sales');
  assert.equal(s.store.getNotes(ID).mode, 'sales');
  await s.advance(45000);
  assert.equal(s.calls.length, 2, 'one rewrite, not one per change');
});

test('back to general, the notes are general again and carry no sections', async () => {
  const s = engineSetup();
  s.meeting.mode = 'legal';
  s.model.answer = () => ({ summary: 'A matter.', facts: ['F'] });
  s.say(5);
  await tick();
  assert.match(s.store.getNotes(ID).notice, /Not a legal record/);
  s.meeting.mode = 'general';
  s.model.answer = () => ({ summary: 'S', decisions: ['D'], actionItems: [] });
  s.engine.modeChanged(ID);
  await s.advance(10000);
  const stored = s.store.getNotes(ID);
  assert.equal(s.calls[1].input.previous, null);
  assert.deepEqual([stored.summary, stored.decisions, 'sections' in stored, 'notice' in stored, 'mode' in stored], ['S', ['D'], false, false, false]);
});

test('a change of mode during a run is followed by a run in the new mode', async () => {
  const s = engineSetup();
  let release;
  s.model.answer = () => new Promise((resolve) => { release = () => resolve({ summary: 'S', decisions: [], actionItems: [] }); });
  s.say(5);
  await tick();
  s.meeting.mode = 'support';
  s.engine.modeChanged(ID);
  s.model.answer = () => ({ summary: 'A case.', issue: ['I'] });
  release();
  await tick();
  assert.equal(s.calls.length, 1);
  await s.advance(10000);
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].context.profile.id, 'support');
  assert.equal(s.store.getNotes(ID).mode, 'support');
});

test('a change of mode before any notes starts nothing by itself, and never throws', async () => {
  const s = engineSetup();
  s.engine.modeChanged(ID); // a meeting the engine has not seen
  s.engine.modeChanged(7);
  s.say(2);
  s.meeting.mode = 'sales';
  s.engine.modeChanged(ID);
  await tick();
  assert.equal(s.calls.length, 0);
});

test('while Zoom writes the notes they are general whatever the mode', async () => {
  const s = engineSetup({ writerFor: (generate) => ({ generate, provider: 'zoom', fullTranscript: true }) });
  s.meeting.mode = 'sales';
  s.say(5);
  await tick();
  assert.equal(s.calls[0].context.profile.id, 'general');
  const stored = s.store.getNotes(ID);
  assert.equal('sections' in stored, false);
  assert.equal(stored.by, 'zoom');
});

test('the model writer hands the profile to the model call, and general calls are as they were', async () => {
  const { createAiProvider } = require('../src/services/aiProvider');
  const seen = [];
  const provider = createAiProvider({ openrouter: { generateLiveNotes: async (input) => { seen.push(input); return {}; } } });
  const writer = provider.notesFor(ID);
  await writer.generate({ previous: null, lines: ['a: b'] }, { meetingId: ID, profile: profileOf('sales') });
  await writer.generate({ previous: null, lines: ['a: b'] }, { meetingId: ID });
  await writer.generate({ previous: null, lines: ['a: b'] });
  assert.equal(seen[0].profile.id, 'sales');
  assert.equal('profile' in seen[1], false);
  assert.equal('profile' in seen[2], false);
});
