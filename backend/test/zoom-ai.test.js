// Zoom AI Services as Arlo calls them: the Summarizer and the Decisions API.
// `fetch` is the test's: nothing here leaves the machine. The key and every
// word of "meeting content" are made up, and the last test checks that none
// of them was printed.
const { watchConsole } = require('./helpers');

const printed = watchConsole();

const test = require('node:test');
const assert = require('node:assert/strict');
const { createZoomAi, readZoomAiKey, SUMMARIZE_URL, DECIDE_URL } = require('../src/services/zoomAi');

const KEY = 'zk_made-up_Qv7xW3pL9sT2hY6nB4cD8fG1jK5mR0aZ'; // not a real key
const WORDS = ['walrus', 'pomegranate', 'zeppelin'];
const TEXT = 'Ana: The walrus launch is on the fourteenth.\nBen: I will order the pomegranate banners.';

const json = (status, body, headers = {}) => new Response(typeof body === 'string' ? body : JSON.stringify(body), {
  status, headers: { 'content-type': 'application/json', ...headers },
});

/** A client whose fetch is `answer(url, init)`, and what it was called with. */
function setup(answer, options = {}) {
  const calls = [];
  const zoomAi = createZoomAi({
    key: KEY,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return answer(url, init);
    },
    ...options,
  });
  return { zoomAi, calls };
}

const summaryAnswer = (task, text) => ({
  request_id: 'r-1', task, model: 'zoom-summarizer-v1', result: { [task]: text }, usage: { input_units: 80, output_units: 40, unit_type: 'characters' },
});
const PREDICATE = { name: 'is_decision', type: 'predicate', instructions: 'The text states a decision.' };
const CHOICE = {
  name: 'kind', type: 'choice', instructions: 'Which kind of statement is this?', choices: [{ value: 'decision', description: 'Something decided' }, { value: 'question' }],
};

test('a key is 20 to 4000 visible ASCII characters; anything else is not a key', () => {
  assert.deepEqual(readZoomAiKey(undefined), { key: null, known: true });
  assert.deepEqual(readZoomAiKey(''), { key: null, known: true });
  assert.deepEqual(readZoomAiKey(KEY), { key: KEY, known: true });
  assert.deepEqual(readZoomAiKey('x'.repeat(4000)), { key: 'x'.repeat(4000), known: true });
  for (const bad of ['short', 'x'.repeat(19), 'x'.repeat(4001), `${KEY} `, ` ${KEY}`, `${KEY}\n`, `${KEY}\r\nx-evil: 1`, `${KEY}é`, 12345678901234567890, null, {}]) {
    const read = readZoomAiKey(bad);
    assert.equal(read.key, null);
    assert.equal(read.known, bad === null);
  }
});

test('summarize sends the text to Zoom\'s summarizer with the key in x-api-key, and follows no redirect', async () => {
  const { zoomAi, calls } = setup(() => json(200, summaryAnswer('recap', 'They talked about the walrus launch.')));
  const result = await zoomAi.summarize(TEXT, { task: 'recap' });
  assert.deepEqual(result, { ok: true, task: 'recap', text: 'They talked about the walrus launch.' });
  assert.equal(calls.length, 1);
  const { url, init } = calls[0];
  assert.equal(url, 'https://api.zoom.us/v2/aiservices/summarizer/summarize');
  assert.equal(url, SUMMARIZE_URL);
  assert.equal(init.method, 'POST');
  assert.equal(init.redirect, 'error');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json', 'x-api-key': KEY });
  assert.deepEqual(JSON.parse(init.body), { input: { text: TEXT }, config: { task: 'recap', language: 'en-US' } });
  assert.ok(init.signal instanceof AbortSignal);
});

test('summarize takes the four tasks and a language tag, and refuses anything else without calling Zoom', async () => {
  const { zoomAi, calls } = setup((url, init) => {
    const { task } = JSON.parse(init.body).config;
    return json(200, summaryAnswer(task, 'ok'));
  });
  for (const task of ['full_summary', 'recap', 'action_items', 'summary']) {
    assert.equal((await zoomAi.summarize(TEXT, { task, language: 'de-DE' })).ok, true);
  }
  assert.equal(JSON.parse(calls[0].init.body).config.language, 'de-DE');
  const before = calls.length;
  assert.deepEqual(await zoomAi.summarize(TEXT, { task: 'poem' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await zoomAi.summarize(TEXT, { task: 'recap', language: 'en-US\r\nx: 1' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await zoomAi.summarize('', { task: 'recap' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await zoomAi.summarize('   ', { task: 'recap' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await zoomAi.summarize({ text: TEXT }, { task: 'recap' }), { ok: false, code: 'bad_request' });
  // More than Zoom takes (96 KB) is not sent
  assert.deepEqual(await zoomAi.summarize('walrus '.repeat(15000), { task: 'recap' }), { ok: false, code: 'bad_request' });
  assert.deepEqual(await zoomAi.summarize('é'.repeat(50000), { task: 'recap' }), { ok: false, code: 'bad_request' });
  assert.equal(calls.length, before);
});

test('without a key nothing is called', async () => {
  let called = 0;
  const zoomAi = createZoomAi({ key: null, fetch: async () => { called += 1; return json(200, {}); } });
  assert.deepEqual(await zoomAi.summarize(TEXT, { task: 'recap' }), { ok: false, code: 'unauthorized' });
  assert.deepEqual(await zoomAi.decide('We launch on the fourteenth.', [PREDICATE]), { ok: false, code: 'unauthorized' });
  assert.equal(called, 0);
  assert.equal(createZoomAi({ key: 'short', fetch: async () => json(200, {}) }).available, false);
  assert.equal(createZoomAi({ key: KEY, fetch: async () => json(200, {}) }).available, true);
});

test('what Zoom answers to a summary is read strictly: the asked task\'s text, a string, bounded', async () => {
  const bad = [
    'not json',
    '[]',
    'null',
    { result: {} },
    { result: { recap: 7 } },
    { result: { recap: '' } },
    { result: { recap: '   ' } },
    { result: { summary: 'walrus' } }, // another task's field
    { result: 'walrus' },
    { result: { recap: 'x'.repeat(100001) } },
    { task: 'full_summary', result: { recap: 'walrus' } }, // says it did another task
  ];
  for (const body of bad) {
    const { zoomAi } = setup(() => json(200, body));
    assert.deepEqual(await zoomAi.summarize(TEXT, { task: 'recap' }), { ok: false, code: 'bad_response' }, JSON.stringify(body).slice(0, 60));
  }
  // An inherited field is not the answer
  const { zoomAi } = setup(() => json(200, '{"result":{"__proto__":{"recap":"walrus"}}}'));
  assert.deepEqual(await zoomAi.summarize(TEXT, { task: 'recap' }), { ok: false, code: 'bad_response' });
});

test('an answer longer than the limit is not read to its end', async () => {
  const { zoomAi } = setup(() => json(200, summaryAnswer('recap', 'x'.repeat(5000))), { maxBytes: 1000 });
  assert.deepEqual(await zoomAi.summarize(TEXT, { task: 'recap' }), { ok: false, code: 'bad_response' });
  const declared = setup(() => json(200, summaryAnswer('recap', 'short'), { 'content-length': '999999' }), { maxBytes: 1000 });
  assert.deepEqual(await declared.zoomAi.summarize(TEXT, { task: 'recap' }), { ok: false, code: 'bad_response' });
});

test('failures are codes, and what Zoom says with an error is never read', async () => {
  const said = { code: 'INVALID_INPUT', reason: 'walrus', message: `the key ${KEY} and the zeppelin` };
  const cases = [
    [400, 'bad_request'], [413, 'bad_request'], [422, 'bad_request'], [404, 'bad_request'],
    [401, 'unauthorized'], [403, 'forbidden'],
    [500, 'unreachable'], [502, 'unreachable'], [503, 'unreachable'],
    [204, 'bad_response'], [302, 'bad_response'],
  ];
  for (const [status, code] of cases) {
    const { zoomAi } = setup(() => (status === 204 ? new Response(null, { status }) : json(status, said)));
    const result = await zoomAi.summarize(TEXT, { task: 'recap' });
    assert.deepEqual(result, { ok: false, code }, String(status));
    const decided = await zoomAi.decide('We launch on the fourteenth.', [PREDICATE]);
    assert.deepEqual(decided, { ok: false, code }, String(status));
  }
});

test('a 429 says how long to wait when Retry-After is whole seconds', async () => {
  const wait = async (header) => {
    const { zoomAi } = setup(() => json(429, { code: 'RATE_LIMITED' }, header === undefined ? {} : { 'retry-after': header }));
    return zoomAi.summarize(TEXT, { task: 'recap' });
  };
  assert.deepEqual(await wait('30'), { ok: false, code: 'rate_limited', retryAfterSeconds: 30 });
  assert.deepEqual(await wait('1'), { ok: false, code: 'rate_limited', retryAfterSeconds: 1 });
  // Never longer than an hour, whatever is said
  assert.deepEqual(await wait('86400'), { ok: false, code: 'rate_limited', retryAfterSeconds: 3600 });
  for (const unread of [undefined, '', '0', '-5', '1.5', '1e3', 'soon', 'Wed, 21 Oct 2026 07:28:00 GMT', '30, 60', '30s']) {
    assert.deepEqual(await wait(unread), { ok: false, code: 'rate_limited', retryAfterSeconds: null }, String(unread));
  }
  const { zoomAi } = setup(() => json(429, {}, { 'retry-after': '12' }));
  assert.deepEqual(await zoomAi.decide('We launch.', [PREDICATE]), { ok: false, code: 'rate_limited', retryAfterSeconds: 12 });
});

test('a call that cannot be made is unreachable, and its error is not passed on', async () => {
  const { zoomAi } = setup(() => { throw new TypeError(`fetch failed for ${KEY} walrus`); });
  assert.deepEqual(await zoomAi.summarize(TEXT, { task: 'recap' }), { ok: false, code: 'unreachable' });
  assert.deepEqual(await zoomAi.decide('We launch.', [PREDICATE]), { ok: false, code: 'unreachable' });
});

test('a call that takes longer than the limit is given up as a timeout, and the request is aborted', async () => {
  let aborted = false;
  const { zoomAi } = setup((url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      aborted = true;
      reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    });
  }), { timeoutMs: 20 });
  assert.deepEqual(await zoomAi.summarize(TEXT, { task: 'recap' }), { ok: false, code: 'timeout' });
  assert.equal(aborted, true);
});

test('the caller\'s signal stops a call: before it is sent, and while it runs', async () => {
  const gone = new AbortController();
  gone.abort();
  const never = setup(() => json(200, summaryAnswer('recap', 'x')));
  assert.deepEqual(await never.zoomAi.summarize(TEXT, { task: 'recap', signal: gone.signal }), { ok: false, code: 'aborted' });
  assert.equal(never.calls.length, 0);

  const controller = new AbortController();
  const { zoomAi } = setup((url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
  }));
  const asking = zoomAi.decide('We launch.', [PREDICATE], { signal: controller.signal });
  controller.abort();
  assert.deepEqual(await asking, { ok: false, code: 'aborted' });
});

test('decide sends the input as a string and the questions rebuilt from their known fields', async () => {
  const { zoomAi, calls } = setup(() => json(200, {
    answers: [
      { type: 'predicate', name: 'is_decision', probability: 0.93 },
      { type: 'choice', name: 'kind', choice: 'decision', probabilities: [{ value: 'decision', probability: 0.9 }, { value: 'question', probability: 0.1 }] },
    ],
  }));
  const result = await zoomAi.decide('We launch the walrus on the fourteenth.', [{ ...PREDICATE, extra: 'dropped' }, CHOICE], { model: 'zoom-decisions-pro' });
  assert.deepEqual(result, {
    ok: true,
    answers: [
      { type: 'predicate', name: 'is_decision', probability: 0.93 },
      { type: 'choice', name: 'kind', choice: 'decision', probabilities: [{ value: 'decision', probability: 0.9 }, { value: 'question', probability: 0.1 }] },
    ],
  });
  const { url, init } = calls[0];
  assert.equal(url, 'https://api.zoom.us/v2/aiservices/decisions/decide');
  assert.equal(url, DECIDE_URL);
  assert.equal(init.redirect, 'error');
  assert.deepEqual(init.headers, { 'Content-Type': 'application/json', 'x-api-key': KEY });
  assert.deepEqual(JSON.parse(init.body), {
    input: 'We launch the walrus on the fourteenth.',
    questions: [PREDICATE, CHOICE],
    model: 'zoom-decisions-pro',
  });
});

test('decide leaves the model out unless one of the two is named', async () => {
  const { zoomAi, calls } = setup(() => json(200, { answers: [{ type: 'predicate', name: 'is_decision', probability: 0.5 }] }));
  await zoomAi.decide('We launch.', [PREDICATE]);
  assert.equal(Object.prototype.hasOwnProperty.call(JSON.parse(calls[0].init.body), 'model'), false);
  assert.deepEqual(await zoomAi.decide('We launch.', [PREDICATE], { model: 'gpt' }), { ok: false, code: 'bad_request' });
  assert.equal(calls.length, 1);
});

test('decide refuses input and questions it cannot send, without calling Zoom', async () => {
  const { zoomAi, calls } = setup(() => json(200, { answers: [] }));
  const refused = async (input, questions) => assert.deepEqual(await zoomAi.decide(input, questions), { ok: false, code: 'bad_request' });
  await refused({ text: 'We launch.' }, [PREDICATE]); // Zoom refuses an object too (400 INVALID_INPUT)
  await refused('', [PREDICATE]);
  await refused('x'.repeat(20001), [PREDICATE]);
  await refused('We launch.', []);
  await refused('We launch.', 'is it?');
  await refused('We launch.', Array.from({ length: 11 }, (_, i) => ({ ...PREDICATE, name: `q${i}` })));
  await refused('We launch.', [PREDICATE, PREDICATE]); // one name twice
  await refused('We launch.', [{ ...PREDICATE, name: 'has space' }]);
  await refused('We launch.', [{ ...PREDICATE, type: 'essay' }]);
  await refused('We launch.', [{ ...PREDICATE, instructions: '' }]);
  await refused('We launch.', [{ ...PREDICATE, instructions: 'x'.repeat(2001) }]);
  await refused('We launch.', [{ ...CHOICE, choices: [] }]);
  await refused('We launch.', [{ ...CHOICE, choices: [{ value: 'only' }] }]);
  await refused('We launch.', [{ ...CHOICE, choices: [{ value: 'a' }, { value: 'a' }] }]);
  await refused('We launch.', [{ ...CHOICE, choices: [{ value: 'a' }, { value: '' }] }]);
  await refused('We launch.', [{ ...CHOICE, choices: [{ value: 'a' }, { value: 'b', description: 7 }] }]);
  await refused('We launch.', [{ ...CHOICE, choices: undefined }]);
  assert.equal(calls.length, 0);
});

test('what Zoom answers to a decision is rebuilt: known questions, numbers from 0 to 1, offered values', async () => {
  const ask = async (answers, questions = [PREDICATE, CHOICE]) => {
    const { zoomAi } = setup(() => json(200, typeof answers === 'string' ? answers : { answers }));
    return zoomAi.decide('We launch the walrus.', questions);
  };
  // A refusal is an answer of its own
  assert.deepEqual(await ask([{ type: 'refusal', name: 'is_decision', probability: 0.99, why: 'zeppelin' }, { type: 'choice', name: 'kind', choice: 'question', probabilities: [] }]), {
    ok: true,
    answers: [{ type: 'refusal', name: 'is_decision' }, { type: 'choice', name: 'kind', choice: 'question', probabilities: [] }],
  });
  // Dropped: an unknown name, a second answer to one question, a wrong type for
  // the question, a probability that is not one, a choice that was not offered
  assert.deepEqual(await ask([
    { type: 'predicate', name: 'other', probability: 1 },
    { type: 'predicate', name: 'is_decision', probability: 0.4, text: 'walrus' },
    { type: 'predicate', name: 'is_decision', probability: 0.99 },
    { type: 'predicate', name: 'kind', probability: 0.99 },
  ]), { ok: true, answers: [{ type: 'predicate', name: 'is_decision', probability: 0.4 }] });
  for (const probability of [1.01, -0.1, '0.9', null, Number.NaN, undefined, true]) {
    assert.deepEqual(await ask([{ type: 'predicate', name: 'is_decision', probability }]), { ok: true, answers: [] }, String(probability));
  }
  assert.deepEqual(await ask([{ type: 'choice', name: 'kind', choice: 'zeppelin', probabilities: [] }]), { ok: true, answers: [] });
  assert.deepEqual(await ask([{
    type: 'choice', name: 'kind', choice: 'decision', probabilities: [{ value: 'decision', probability: 0.7 }, { value: 'zeppelin', probability: 0.2 }, { value: 'question', probability: 9 }, 'x', { value: 'decision', probability: 0.1 }],
  }]), { ok: true, answers: [{ type: 'choice', name: 'kind', choice: 'decision', probabilities: [{ value: 'decision', probability: 0.7 }] }] });
  // Not an answer at all
  for (const body of ['not json', 'null', '{}', '{"answers":"yes"}', '{"answers":{"0":{}}}']) {
    assert.deepEqual(await ask(body), { ok: false, code: 'bad_response' }, body);
  }
  assert.deepEqual(await ask(Array.from({ length: 200 }, () => 'x')), { ok: true, answers: [] });
});

test('nothing printed the key or a word of the text', () => {
  printed.restore();
  const all = printed.text();
  for (const secret of [KEY, ...WORDS]) assert.equal(all.includes(secret), false);
});
