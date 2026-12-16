// The notes engine with a writer that keeps no "notes so far" (Zoom's
// summarizer): what a run is given, and how long a rate-limited run waits.
// The writer is a fake: nothing here leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const { createNotesEngine } = require('../src/services/notesEngine');

const M = 'MEETING-1==';
const INTERVAL = 45000;
const TWO_MINUTES = 120000;
const good = () => ({ summary: 'They agreed to ship on Friday.', decisions: [], actionItems: [] });
const tick = () => new Promise((resolve) => setImmediate(resolve));

function setup(options = {}) {
  const clock = { now: 1_000_000 };
  const store = createMemoryMeetingStore({ now: () => clock.now });
  const timers = [];
  const schedule = (fn, ms) => {
    const timer = { fn, ms, at: clock.now + ms, cancelled: false, fired: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  };
  const advance = async (ms) => {
    clock.now += ms;
    for (const timer of timers.filter((t) => !t.cancelled && !t.fired && t.at <= clock.now)) {
      timer.fired = true;
      timer.fn();
    }
    await tick();
  };
  const calls = [];
  const logged = [];
  const writer = { answer: () => good() };
  const engine = createNotesEngine({
    store,
    generate: async (input, context) => {
      calls.push({ input, context });
      return writer.answer(input);
    },
    presence: { ownerUserIds: () => ['u-ana'] },
    schedule,
    now: () => clock.now,
    intervalMs: INTERVAL,
    log: { warn: (line) => logged.push(line) },
    ...options,
  });
  let spoken = 0;
  const say = (count = 1) => {
    for (let i = 0; i < count; i += 1) {
      spoken += 1;
      store.appendSegment(M, { text: `line ${spoken}`, speakerLabel: 'Ana' });
      engine.segmentStored(M);
    }
  };
  return {
    engine, store, advance, calls, logged, writer, say,
  };
}

test('every run is told which meeting it is for, and in which mode', async () => {
  const { calls, say } = setup();
  say(5);
  await tick();
  assert.deepEqual(calls[0].context, { meetingId: M, profile: require('../src/services/modes').GENERAL });
  assert.deepEqual(Object.keys(calls[0].input).sort(), ['lines', 'previous']);
});

test('with fullTranscript every run is given all stored lines, not only the new ones', async () => {
  const { calls, say, advance, store } = setup({ fullTranscript: true });
  say(5);
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].input.lines.length, 5);
  say(2);
  await advance(INTERVAL);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1].input.lines, ['Ana: line 1', 'Ana: line 2', 'Ana: line 3', 'Ana: line 4', 'Ana: line 5', 'Ana: line 6', 'Ana: line 7']);
  assert.equal(store.getNotes(M).throughSeqNo, 7);
});

test('with fullTranscript nothing runs without lines since the last run', async () => {
  const { engine, calls, say, advance } = setup({ fullTranscript: true });
  say(5);
  await tick();
  await advance(INTERVAL);
  await advance(INTERVAL);
  assert.equal(await engine.runNow(M), false);
  assert.equal(calls.length, 1);
});

test('with fullTranscript the newest lines are kept within the size limit', async () => {
  const { calls, say } = setup({ fullTranscript: true, maxInputChars: 40 });
  say(5);
  await tick();
  assert.deepEqual(calls[0].input.lines, ['Ana: line 3', 'Ana: line 4', 'Ana: line 5']);
});

test('without fullTranscript a run is given the new lines only, as before', async () => {
  const { calls, say, advance } = setup();
  say(5);
  await tick();
  say(2);
  await advance(INTERVAL);
  assert.deepEqual(calls[1].input.lines, ['Ana: line 6', 'Ana: line 7']);
});

test('a rate-limited run waits two minutes when the provider names no wait, or a shorter one', async () => {
  for (const retryAfterSeconds of [undefined, null, 30, 0, -5, 1.5, '600', Number.NaN]) {
    const { calls, say, advance, writer } = setup({ fullTranscript: true });
    writer.answer = () => { throw Object.assign(new Error('rate_limited'), { code: 'rate_limited', retryAfterSeconds }); };
    say(5);
    await tick();
    assert.equal(calls.length, 1);
    await advance(TWO_MINUTES - 1);
    assert.equal(calls.length, 1, String(retryAfterSeconds));
    await advance(1);
    assert.equal(calls.length, 2, String(retryAfterSeconds));
  }
});

test('a rate-limited run waits at least as long as the provider said (Retry-After), at most an hour', async () => {
  const waits = async (retryAfterSeconds, expectedMs) => {
    const { calls, say, advance, writer } = setup({ fullTranscript: true });
    writer.answer = () => { throw Object.assign(new Error('rate_limited'), { code: 'rate_limited', retryAfterSeconds }); };
    say(5);
    await tick();
    await advance(expectedMs - 1);
    assert.equal(calls.length, 1, `${retryAfterSeconds} early`);
    await advance(1);
    assert.equal(calls.length, 2, `${retryAfterSeconds} due`);
  };
  await waits(300, 300000);
  await waits(121, 121000);
  await waits(3600, 3600000);
  await waits(999999, 3600000);
});

test('a wait named with another failure is not used', async () => {
  const { calls, say, advance, writer } = setup();
  writer.answer = () => { throw Object.assign(new Error('unreachable'), { code: 'unreachable', retryAfterSeconds: 900 }); };
  say(5);
  await tick();
  await advance(INTERVAL);
  assert.equal(calls.length, 2);
});

test('the log line of a failed run names the provider it was given, and the code', async () => {
  const zoom = setup({ provider: 'Zoom AI Services' });
  zoom.writer.answer = () => { throw Object.assign(new Error('bad_response'), { code: 'bad_response' }); };
  zoom.say(5);
  await tick();
  assert.deepEqual(zoom.logged, ['Live notes were not updated (Zoom AI Services: bad_response); the notes so far are kept']);
  const plain = setup();
  plain.writer.answer = () => { throw Object.assign(new Error('x'), { code: 'bad_answer' }); };
  plain.say(5);
  await tick();
  assert.deepEqual(plain.logged, ['Live notes were not updated (bad_answer); the notes so far are kept']);
});

test('a failed run keeps the notes there were', async () => {
  const { store, say, advance, writer } = setup({ fullTranscript: true });
  say(5);
  await tick();
  const before = store.getNotes(M);
  writer.answer = () => { throw Object.assign(new Error('unreachable'), { code: 'unreachable' }); };
  say(1);
  await advance(INTERVAL);
  assert.deepEqual(store.getNotes(M), before);
});
