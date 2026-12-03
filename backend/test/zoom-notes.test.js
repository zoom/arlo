// The notes and the recap as Zoom AI Services write them: what is sent, how
// the notes document is rebuilt from the answer, and how sentences are graded
// as decisions. Zoom is a fake: nothing here leaves the machine. Every word of
// "meeting content" is made up, and the last test checks none was printed.
const { watchConsole } = require('./helpers');

const printed = watchConsole();

const test = require('node:test');
const assert = require('node:assert/strict');
const { createZoomNotes, transcriptText, DECISION_QUESTION } = require('../src/services/zoomNotes');

const M = 'MEETING-ZN==';
const WORDS = ['walrus', 'pomegranate', 'zeppelin'];
const LINES = ['Ana: The walrus launch is on the fourteenth.', 'Ben: I will order the pomegranate banners.'];
const FULL = `# Recap
The team set the walrus launch for the fourteenth.

# Summary
## Launch
Ana asked for a date. The team decided to launch the walrus on the fourteenth. Ben mentioned a zeppelin.

## Banners
Ben will order the pomegranate banners.

# Action Items
**Ben**
- Order the pomegranate banners.
`;
const SENTENCES = [
  'Ana asked for a date.',
  'The team decided to launch the walrus on the fourteenth.',
  'Ben mentioned a zeppelin.',
  'Ben will order the pomegranate banners.',
];
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

/** Fake Zoom: `t.summary` is what the summarizer answers, `t.grade(sentence)` the probability (or a whole result). */
function setup(options = {}) {
  const t = {
    summary: { ok: true, task: 'full_summary', text: FULL },
    grade: (sentence) => (sentence.includes('decided') ? 0.93 : 0.07),
    summarized: [],
    decided: [],
    running: 0,
    most: 0,
  };
  const zoomAi = {
    summarize: async (text, given) => {
      t.summarized.push({ text, ...given });
      return typeof t.summary === 'function' ? t.summary(text, given) : t.summary;
    },
    decide: async (input, questions, given = {}) => {
      t.decided.push({ input, questions, given });
      t.running += 1;
      t.most = Math.max(t.most, t.running);
      try {
        await tick();
        const graded = await t.grade(input, given);
        if (typeof graded !== 'number') return graded;
        return { ok: true, answers: [{ type: 'predicate', name: questions[0].name, probability: graded }] };
      } finally {
        t.running -= 1;
      }
    },
  };
  return { t, notes: createZoomNotes({ zoomAi, ...options }) };
}
const codeOf = async (promise) => {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error;
  }
};

test('the transcript is sent as its lines, to the task full_summary', async () => {
  const { t, notes } = setup();
  await notes.write({ meetingId: M, lines: LINES });
  assert.equal(t.summarized.length, 1);
  assert.equal(t.summarized[0].text, LINES.join('\n'));
  assert.equal(t.summarized[0].task, 'full_summary');
});

test('the newest lines are kept within 90 KB, cut at a line and counted in bytes', () => {
  assert.equal(transcriptText(['a: one', 'b: two'], 90000), 'a: one\nb: two');
  assert.equal(transcriptText(['a: one', 'b: two', 'c: three'], 15), 'b: two\nc: three');
  assert.equal(transcriptText(['a: one', 'b: two'], 5), '');
  // A euro sign is three bytes: each line is 54 bytes
  const wide = ['a: €€€€€€€€€€€€€€€€€', 'b: €€€€€€€€€€€€€€€€€', 'c: €€€€€€€€€€€€€€€€€'];
  assert.equal(transcriptText(wide, 120), wide.slice(1).join('\n'));
  assert.equal(transcriptText(['a: one', 7, null, 'b: two\nc: forged'], 90000), 'a: one\nb: two c: forged');
  assert.equal(transcriptText('a: one', 90000), '');
  const long = Array.from({ length: 5000 }, (_, i) => `Ana: line ${i} ${'word '.repeat(10)}`);
  const text = transcriptText(long, 90000);
  assert.ok(Buffer.byteLength(text, 'utf8') <= 90000);
  assert.ok(text.endsWith(long[4999].trim()));
  assert.ok(text.startsWith('Ana: line '));
});

test('the notes document: the recap, the graded decisions, the items with their person', async () => {
  const { notes } = setup();
  assert.deepEqual(await notes.write({ meetingId: M, lines: LINES }), {
    summary: 'The team set the walrus launch for the fourteenth.',
    decisions: ['The team decided to launch the walrus on the fourteenth.'],
    actionItems: [{ text: 'Order the pomegranate banners.', owner: 'Ben' }],
  });
});

test('each sentence of the summary\'s paragraphs is graded on its own, with one predicate', async () => {
  const { t, notes } = setup();
  await notes.write({ meetingId: M, lines: LINES });
  assert.deepEqual(t.decided.map((call) => call.input), SENTENCES);
  for (const call of t.decided) {
    assert.deepEqual(call.questions, [DECISION_QUESTION]);
    assert.equal(call.questions[0].type, 'predicate');
    assert.equal(call.questions[0].instructions, 'The text states a decision that the people in the meeting made.');
  }
});

test('a decision needs a probability of 0.8 or more', async () => {
  const { t, notes } = setup();
  const marks = { 'Ana asked for a date.': 0.8, 'The team decided to launch the walrus on the fourteenth.': 0.79, 'Ben mentioned a zeppelin.': 1, 'Ben will order the pomegranate banners.': 0 };
  t.grade = (sentence) => marks[sentence];
  assert.deepEqual((await notes.write({ meetingId: M, lines: LINES })).decisions, ['Ana asked for a date.', 'Ben mentioned a zeppelin.']);
});

test('at most ten sentences are graded, each at most 300 characters, and at most three at a time', async () => {
  const { t, notes } = setup();
  const many = Array.from({ length: 25 }, (_, i) => `The team decided on point number ${i}.`);
  t.summary = { ok: true, task: 'full_summary', text: `# Recap\nR.\n\n# Summary\n## A\n${'Very long '.repeat(80)}sentence here. ${many.join(' ')}\n` };
  const written = await notes.write({ meetingId: M, lines: LINES });
  assert.equal(t.decided.length, 10);
  assert.ok(t.decided[0].input.length <= 300);
  assert.ok(t.decided[0].input.endsWith('…'));
  assert.equal(t.most, 3);
  assert.deepEqual(written.decisions, many.slice(0, 9));
});

test('a failed or refused grading is "not a decision", and the notes are written all the same', async () => {
  const { t, notes } = setup();
  const answers = {
    'Ana asked for a date.': { ok: false, code: 'unreachable' },
    'The team decided to launch the walrus on the fourteenth.': { ok: true, answers: [{ type: 'refusal', name: 'is_decision' }] },
    'Ben mentioned a zeppelin.': { ok: true, answers: [] },
    'Ben will order the pomegranate banners.': 0.95,
  };
  t.grade = (sentence) => answers[sentence];
  const written = await notes.write({ meetingId: M, lines: LINES });
  assert.deepEqual(written.decisions, ['Ben will order the pomegranate banners.']);
  assert.equal(written.summary, 'The team set the walrus launch for the fourteenth.');
  // A grading that throws is one that failed
  t.grade = () => { throw new Error('walrus'); };
  assert.deepEqual((await notes.write({ meetingId: 'OTHER==', lines: LINES })).decisions, []);
});

test('a sentence graded in an earlier run of the meeting is not graded again; a failed one is', async () => {
  const { t, notes } = setup();
  t.grade = (sentence) => (sentence.includes('zeppelin') ? { ok: false, code: 'timeout' } : sentence.includes('decided') ? 0.9 : 0.1);
  const first = await notes.write({ meetingId: M, lines: LINES });
  assert.equal(t.decided.length, 4);
  t.grade = () => 0.99;
  const second = await notes.write({ meetingId: M, lines: LINES });
  // Only the one that failed is asked again; the others keep their first grade
  assert.deepEqual(t.decided.slice(4).map((call) => call.input), ['Ben mentioned a zeppelin.']);
  assert.deepEqual(first.decisions, ['The team decided to launch the walrus on the fourteenth.']);
  assert.deepEqual(second.decisions, ['The team decided to launch the walrus on the fourteenth.', 'Ben mentioned a zeppelin.']);
  // Another meeting has a memory of its own
  await notes.write({ meetingId: 'OTHER==', lines: LINES });
  assert.equal(t.decided.length, 9);
});

test('the memory of graded sentences goes with the meeting, and holds no sentence', async () => {
  const { t, notes } = setup();
  await notes.write({ meetingId: M, lines: LINES });
  assert.equal(notes.size(), 1);
  assert.equal(JSON.stringify(notes.peek(M)).includes('walrus'), false);
  assert.equal(notes.peek(M).length, 4);
  notes.forget(M);
  assert.equal(notes.size(), 0);
  await notes.write({ meetingId: M, lines: LINES });
  assert.equal(t.decided.length, 8);
});

test('a meeting flushed while Zoom worked keeps no memory', async () => {
  const { t, notes } = setup();
  t.grade = async () => {
    notes.forget(M);
    return 0.9;
  };
  await notes.write({ meetingId: M, lines: LINES });
  assert.equal(notes.size(), 0);
});

test('at most `maxMeetings` memories are held: the oldest goes', async () => {
  const { notes } = setup({ maxMeetings: 2 });
  for (const id of ['A==', 'B==', 'C==']) await notes.write({ meetingId: id, lines: LINES });
  assert.equal(notes.size(), 2);
  assert.equal(notes.peek('A=='), null);
});

test('when Zoom limits the rate of gradings, the rest is not asked', async () => {
  const { t, notes } = setup({ concurrency: 1 });
  t.grade = () => ({ ok: false, code: 'rate_limited', retryAfterSeconds: 30 });
  const written = await notes.write({ meetingId: M, lines: LINES });
  assert.equal(t.decided.length, 1);
  assert.deepEqual(written.decisions, []);
});

test('grading as a whole has a time limit: what is not answered by then is not a decision, and is asked again next time', async () => {
  const { t, notes } = setup({ gradeLimitMs: 30 });
  const signals = [];
  t.grade = (sentence, given) => new Promise((resolve) => {
    signals.push(given.signal);
    given.signal.addEventListener('abort', () => resolve({ ok: false, code: 'aborted' }));
  });
  const written = await notes.write({ meetingId: M, lines: LINES });
  assert.deepEqual(written.decisions, []);
  assert.ok(signals.length >= 1 && signals.every((signal) => signal.aborted));
  assert.equal(written.actionItems.length, 1);
  assert.deepEqual(notes.peek(M), []);
});

test('when the summarizer fails the run fails with its code, and nothing is graded', async () => {
  for (const failure of [{ ok: false, code: 'unauthorized' }, { ok: false, code: 'forbidden' }, { ok: false, code: 'unreachable' }, { ok: false, code: 'timeout' }, { ok: false, code: 'bad_request' }, { ok: false, code: 'bad_response' }]) {
    const { t, notes } = setup();
    t.summary = failure;
    const error = await codeOf(notes.write({ meetingId: M, lines: LINES }));
    assert.equal(error.code, failure.code);
    assert.equal(error.message, failure.code);
    assert.equal(t.decided.length, 0);
  }
});

test('a rate limit is passed on with the wait Zoom named', async () => {
  const { t, notes } = setup();
  t.summary = { ok: false, code: 'rate_limited', retryAfterSeconds: 300 };
  const error = await codeOf(notes.write({ meetingId: M, lines: LINES }));
  assert.equal(error.code, 'rate_limited');
  assert.equal(error.retryAfterSeconds, 300);
  t.summary = { ok: false, code: 'rate_limited', retryAfterSeconds: null };
  assert.equal((await codeOf(notes.write({ meetingId: M, lines: LINES }))).retryAfterSeconds, null);
});

test('an answer with none of the three sections is a failed run (bad_response)', async () => {
  for (const text of ['The walrus says hello.', '# Sentiment\nCheerful walrus.', '<h1>Recap</h1><p>walrus</p>', '# Recap\n\n# Action Items\n']) {
    const { t, notes } = setup();
    t.summary = { ok: true, task: 'full_summary', text };
    const error = await codeOf(notes.write({ meetingId: M, lines: LINES }));
    assert.equal(error.code, 'bad_response');
    assert.equal(error.message, 'bad_response');
  }
  // A result that is not of the client's form at all
  for (const odd of [null, undefined, 'walrus', { ok: true }, { ok: true, text: 7 }, { ok: false }, { ok: false, code: `walrus ${'x'.repeat(50)}` }]) {
    const { t, notes } = setup();
    t.summary = odd;
    const error = await codeOf(notes.write({ meetingId: M, lines: LINES }));
    assert.match(error.code, /^(bad_response|error)$/);
    assert.doesNotMatch(error.message, /walrus/);
  }
  // A client that throws
  const { t, notes } = setup();
  t.summary = () => { throw new Error('walrus'); };
  const error = await codeOf(notes.write({ meetingId: M, lines: LINES }));
  assert.equal(error.code, 'error');
  assert.doesNotMatch(error.message, /walrus/);
});

test('without a recap the summary is the topics\' text', async () => {
  const { t, notes } = setup();
  t.summary = { ok: true, task: 'full_summary', text: '# Summary\n## Launch\nThe team decided to launch.\n## Banners\nBen orders them.\n' };
  const written = await notes.write({ meetingId: M, lines: LINES });
  assert.equal(written.summary, 'The team decided to launch. Ben orders them.');
  assert.deepEqual(written.decisions, ['The team decided to launch.']);
});

test('hostile text in the answer ends up as plain, bounded text', async () => {
  const { t, notes } = setup();
  t.grade = () => 0.99;
  t.summary = {
    ok: true,
    task: 'full_summary',
    text: `# Recap
<script>alert(1)</script>The **walrus** [won](https://evil.example).

# Summary
## T
We decided to <img src=x onerror=alert(1)> ship [now](javascript:alert(1)). ${'A'.repeat(900)} is long.

# Action Items
**<b>Ben</b>**
- <a href="https://evil.example">Pay</a> the ![x](https://evil.example/x.png) bill.
`,
  };
  const written = await notes.write({ meetingId: M, lines: LINES });
  assert.equal(written.summary, 'alert(1)The walrus won.');
  assert.deepEqual(written.actionItems, [{ text: 'Pay the x bill.', owner: 'Ben' }]);
  assert.equal(written.decisions[0], 'We decided to ship now.');
  assert.ok(written.decisions.every((line) => line.length <= 300));
  assert.doesNotMatch(JSON.stringify(written), /<[a-z/]|evil|javascript:|\]\(/i);
});

test('nothing to send: the run fails without calling Zoom', async () => {
  const { t, notes } = setup();
  for (const lines of [[], [''], undefined, 'Ana: walrus']) {
    const error = await codeOf(notes.write({ meetingId: M, lines }));
    assert.equal(error.code, 'no_transcript');
  }
  assert.equal((await codeOf(notes.write({ meetingId: '', lines: LINES }))).code, 'no_transcript');
  assert.equal(t.summarized.length, 0);
});

test('a recap: the task recap on the transcript, as one plain paragraph', async () => {
  const { t, notes } = setup();
  t.summary = (text, given) => ({ ok: true, task: given.task, text: '# Recap\nThe **walrus** launch is on the [fourteenth](https://evil.example).\n\nBen orders banners.' });
  const controller = new AbortController();
  assert.equal(await notes.recap({ lines: LINES, signal: controller.signal }), 'The walrus launch is on the fourteenth. Ben orders banners.');
  assert.equal(t.summarized[0].task, 'recap');
  assert.equal(t.summarized[0].text, LINES.join('\n'));
  assert.equal(t.summarized[0].signal, controller.signal);
  assert.equal(t.decided.length, 0);
});

test('a recap that fails or says nothing rejects with a code', async () => {
  const { t, notes } = setup();
  t.summary = { ok: false, code: 'rate_limited', retryAfterSeconds: 5 };
  assert.equal((await codeOf(notes.recap({ lines: LINES }))).code, 'rate_limited');
  t.summary = { ok: false, code: 'timeout' };
  assert.equal((await codeOf(notes.recap({ lines: LINES }))).code, 'timeout');
  t.summary = { ok: true, task: 'recap', text: '# Recap\n\n---\n' };
  assert.equal((await codeOf(notes.recap({ lines: LINES }))).code, 'bad_response');
  assert.equal((await codeOf(notes.recap({ lines: [] }))).code, 'no_transcript');
});

test('nothing printed a word of the transcript or of what Zoom answered', () => {
  printed.restore();
  const all = printed.text();
  for (const word of WORDS) assert.equal(all.includes(word), false);
});

test('a meeting flushed while the summary was being written: nothing is graded and no memory is made for it', async () => {
  const { t, notes } = setup();
  const whole = t.summary;
  t.summary = async () => {
    notes.forget(M);
    return whole;
  };
  await assert.rejects(notes.write({ meetingId: M, lines: LINES }), (error) => error.code === 'forgotten');
  assert.equal(t.decided.length, 0);
  assert.equal(notes.size(), 0);
});
