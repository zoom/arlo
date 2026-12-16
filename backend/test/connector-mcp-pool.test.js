// The pool of MCP clients, one per signed-in user: made-up clients, a made-up
// clock and made-up timers. Nothing here touches the network.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9' });

const test = require('node:test');
const assert = require('node:assert/strict');
const { createMcpPool, McpPoolError, POOL_CODES } = require('../src/services/connectors/mcpPool');
const { createMcpClient, McpClientError } = require('../src/services/connectors/mcpClient');

const URL_ = 'https://mcp.example.test/mcp/zoom';
const IDLE_MS = 5 * 60 * 1000;
// Made up for this run; shaped like tokens so a leak would be found by its text
const tokenOf = (label) => `${label}.${'T'.repeat(40)}`;
const OK = { isError: false, texts: ['ok'] };

const tick = () => new Promise((resolve) => { setImmediate(resolve); });

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

/**
 * A pool on made-up parts: { pool, made, tokens, asked, timers, advance, script }.
 * `made` has one record per client that was created: { options, auth, calls, closed }.
 * `tokens` maps a user id to the token `tokenFor` answers (a function is
 * called, anything else is answered as it is). `script.run(record, name, args, options)`
 * is what a call ends as.
 */
function setup(extra = {}) {
  const made = [];
  const tokens = new Map();
  const asked = [];
  const timers = [];
  const script = { run: () => OK };
  let time = 1000000;

  const createClient = (options) => {
    const record = {
      options, auth: options.headers.Authorization, calls: [], closed: 0,
    };
    made.push(record);
    return {
      callTool: async (name, args, callOptions) => {
        assert.equal(record.closed, 0, 'a call on a client that was closed');
        record.calls.push({ name, args, options: callOptions });
        return script.run(record, name, args, callOptions);
      },
      close: async () => { record.closed += 1; },
    };
  };
  const tokenFor = async (userId) => {
    asked.push(userId);
    const value = tokens.get(userId);
    return typeof value === 'function' ? value() : value;
  };
  const setTimer = (fn, ms) => {
    const timer = { fn, at: time + ms, ms, cleared: false, fired: false };
    timers.push(timer);
    return timer;
  };
  const clearTimer = (timer) => { if (timer) timer.cleared = true; };
  /** Moves the clock and runs the timers that are due. */
  async function advance(ms) {
    time += ms;
    for (const timer of [...timers]) {
      if (!timer.cleared && !timer.fired && timer.at <= time) {
        timer.fired = true;
        timer.fn();
      }
    }
    await tick();
  }
  const pool = createMcpPool({
    url: URL_, tokenFor, createClient, now: () => time, setTimer, clearTimer, ...extra,
  });
  return {
    pool, made, tokens, asked, timers, advance, script,
  };
}

/** The error a promise is rejected with; nothing of a token or the URL is in it. */
async function failure(promise) {
  try {
    await promise;
  } catch (error) {
    const shown = `${error.message} ${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`;
    assert.equal(/T{20}|mcp\.example\.test|Bearer/.test(shown), false);
    return error;
  }
  throw new assert.AssertionError({ message: 'expected a failure' });
}

const open = (made) => made.filter((record) => record.closed === 0);

test('the pool has two error codes of its own, each with a fixed sentence', () => {
  assert.deepEqual([...POOL_CODES], ['not_signed_in', 'busy']);
  const error = new McpPoolError('busy');
  assert.ok(error instanceof Error);
  assert.equal(error.name, 'McpPoolError');
  assert.equal(error.code, 'busy');
  assert.equal(new McpPoolError('not_signed_in').message, 'There is no usable sign-in for this call.');
  assert.equal(error.message, 'Too many calls are under way.');
  // a code that is not one of the two is not passed on
  assert.equal(new McpPoolError('anything').code, 'not_signed_in');
});

test('a call runs on a client made for that user with their token as the Bearer, and answers what the client answers', async () => {
  const t = setup({ timeoutMs: 4000, maxResponseBytes: 5000 });
  t.tokens.set('user-a', tokenOf('a'));
  t.script.run = () => ({ isError: true, texts: ['no such meeting'] });

  assert.deepEqual(await t.pool.call('user-a', 'list_meetings', { from: 'today' }), { isError: true, texts: ['no such meeting'] });
  assert.equal(t.made.length, 1);
  assert.deepEqual(t.made[0].options, {
    url: URL_, headers: { Authorization: `Bearer ${tokenOf('a')}` }, timeoutMs: 4000, maxResponseBytes: 5000,
  });
  // retry is on unless the caller says otherwise
  assert.deepEqual(t.made[0].calls, [{ name: 'list_meetings', args: { from: 'today' }, options: { retry: true } }]);
  assert.equal(t.pool.size(), 1);

  // the next call of the same user is on the same client; a write passes retry: false on
  await t.pool.call('user-a', 'create_meeting', { topic: 'x' }, { retry: false });
  assert.equal(t.made.length, 1);
  assert.deepEqual(t.made[0].calls[1], { name: 'create_meeting', args: { topic: 'x' }, options: { retry: false } });
});

test('without a time limit or size limit of its own, the pool leaves the client its defaults', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  await t.pool.call('user-a', 'tool', {});
  assert.deepEqual(Object.keys(t.made[0].options).sort(), ['headers', 'url']);
});

test('not_signed_in: a user id or a token that cannot be used, or a tokenFor that throws; nothing is sent', async () => {
  const t = setup();
  for (const userId of ['', undefined, null, 5, {}, ['user-a'], 'x'.repeat(201)]) {
    const error = await failure(t.pool.call(userId, 'tool', {}));
    assert.ok(error instanceof McpPoolError);
    assert.equal(error.code, 'not_signed_in');
  }
  // no token was asked for with a user id like that
  assert.deepEqual(t.asked, []);

  const unusable = [
    undefined, null, '', 5, {}, 'short', 'x'.repeat(4001), `${tokenOf('a')} b`, `${tokenOf('a')}\r\nX-Other: 1`, `${tokenOf('a')}é`,
    () => { throw new Error(`no session for ${tokenOf('secret')}`); },
    () => Promise.reject(new Error('refresh failed')),
  ];
  for (const value of unusable) {
    t.tokens.set('user-a', value);
    const error = await failure(t.pool.call('user-a', 'tool', {}));
    assert.ok(error instanceof McpPoolError);
    assert.equal(error.code, 'not_signed_in');
    assert.equal(error.message, 'There is no usable sign-in for this call.');
  }
  assert.equal(t.made.length, 0);
  assert.equal(t.pool.size(), 0);

  // a user id and a token at the limits are fine
  const longest = 'u'.repeat(200);
  t.tokens.set(longest, 'k'.repeat(4000));
  t.tokens.set('b', 'abcDEF012._~+/=-xyzw');
  assert.deepEqual(await t.pool.call(longest, 'tool', {}), OK);
  assert.deepEqual(await t.pool.call('b', 'tool', {}), OK);
});

test('a client that is held is not used once its user has no usable token any more', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  await t.pool.call('user-a', 'tool', {});
  t.tokens.set('user-a', null);
  assert.equal((await failure(t.pool.call('user-a', 'tool', {}))).code, 'not_signed_in');
  assert.equal(t.made[0].calls.length, 1);
});

test('a refreshed token: the old client is closed and the call runs on a new one made with the new token', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a1'));
  await t.pool.call('user-a', 'tool', {});
  await t.pool.call('user-a', 'tool', {});
  assert.equal(t.made.length, 1);
  // the token is asked for before every call
  assert.deepEqual(t.asked, ['user-a', 'user-a']);

  t.tokens.set('user-a', tokenOf('a2'));
  await t.pool.call('user-a', 'tool', {});
  assert.equal(t.made.length, 2);
  assert.equal(t.made[0].closed, 1);
  assert.equal(t.made[0].calls.length, 2);
  assert.equal(t.made[1].auth, `Bearer ${tokenOf('a2')}`);
  assert.equal(t.made[1].calls.length, 1);
  assert.equal(t.pool.size(), 1);
});

test('a refreshed token while a call is under way: that call ends on its client, which is closed after it', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a1'));
  const gate = deferred();
  t.script.run = (record) => (record === t.made[0] ? gate.promise : OK);
  const first = t.pool.call('user-a', 'slow', {});
  await tick();

  t.tokens.set('user-a', tokenOf('a2'));
  assert.deepEqual(await t.pool.call('user-a', 'fast', {}), OK);
  assert.equal(t.made.length, 2);
  assert.equal(t.made[0].closed, 0);
  assert.equal(t.pool.size(), 1);

  gate.resolve({ isError: false, texts: ['slow'] });
  assert.deepEqual(await first, { isError: false, texts: ['slow'] });
  await tick();
  assert.equal(t.made[0].closed, 1);
  assert.equal(t.made[1].closed, 0);
});

test('unauthorized on a read: the client is closed and forgotten, the token read again, and the call sent exactly once more on a new client', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a1'));
  await t.pool.call('user-a', 'tool', {});
  assert.deepEqual(t.asked, ['user-a']);

  // the server stopped taking the token; tokenFor has a new one by then
  t.script.run = (record) => {
    if (record === t.made[0]) {
      t.tokens.set('user-a', tokenOf('a2'));
      throw new McpClientError('unauthorized');
    }
    return { isError: false, texts: ['second try'] };
  };
  assert.deepEqual(await t.pool.call('user-a', 'tool', { n: 1 }), { isError: false, texts: ['second try'] });
  assert.equal(t.made.length, 2);
  assert.equal(t.made[0].closed, 1);
  assert.equal(t.made[1].auth, `Bearer ${tokenOf('a2')}`);
  assert.deepEqual(t.made[1].calls, [{ name: 'tool', args: { n: 1 }, options: { retry: true } }]);
  assert.deepEqual(t.asked, ['user-a', 'user-a', 'user-a']);
  assert.equal(t.pool.size(), 1);
});

test('unauthorized twice: the second refusal is the answer, after exactly two tries, and no client is kept', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  t.script.run = () => { throw new McpClientError('unauthorized'); };
  const error = await failure(t.pool.call('user-a', 'tool', {}));
  assert.ok(error instanceof McpClientError);
  assert.equal(error.code, 'unauthorized');
  // the same token again still gets a new client for the second try
  assert.equal(t.made.length, 2);
  assert.deepEqual(t.made.map((record) => record.calls.length), [1, 1]);
  assert.deepEqual(t.made.map((record) => record.closed), [1, 1]);
  assert.equal(t.pool.size(), 0);
});

test('unauthorized on a read, and no usable token afterwards: not_signed_in, nothing sent again', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  t.script.run = () => {
    t.tokens.set('user-a', undefined);
    throw new McpClientError('unauthorized');
  };
  assert.equal((await failure(t.pool.call('user-a', 'tool', {}))).code, 'not_signed_in');
  assert.equal(t.made.length, 1);
  assert.equal(t.made[0].closed, 1);
  assert.equal(t.pool.size(), 0);
});

test('unauthorized on a write: never sent again; the client is closed and forgotten and the refusal is the answer', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  t.script.run = () => { throw new McpClientError('unauthorized'); };
  const error = await failure(t.pool.call('user-a', 'create_meeting', {}, { retry: false }));
  assert.equal(error.code, 'unauthorized');
  assert.equal(t.made.length, 1);
  assert.equal(t.made[0].calls.length, 1);
  assert.equal(t.made[0].closed, 1);
  assert.equal(t.pool.size(), 0);
  assert.deepEqual(t.asked, ['user-a']);
});

test('forbidden: the refusal is the answer, nothing is sent again and the client is kept', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  t.script.run = () => { throw new McpClientError('forbidden'); };
  for (const retry of [true, false]) {
    const error = await failure(t.pool.call('user-a', 'tool', {}, { retry }));
    assert.ok(error instanceof McpClientError);
    assert.equal(error.code, 'forbidden');
  }
  assert.equal(t.made.length, 1);
  assert.equal(t.made[0].calls.length, 2);
  assert.equal(t.made[0].closed, 0);
  assert.equal(t.pool.size(), 1);

  t.script.run = () => OK;
  assert.deepEqual(await t.pool.call('user-a', 'tool', {}), OK);
  assert.equal(t.made.length, 1);
});

test('any other failure is passed on as it is: not sent again by the pool, the client kept', async () => {
  for (const code of ['unreachable', 'timeout', 'bad_response']) {
    const t = setup();
    t.tokens.set('user-a', tokenOf('a'));
    const thrown = new McpClientError(code);
    t.script.run = () => { throw thrown; };
    assert.equal(await failure(t.pool.call('user-a', 'tool', {})), thrown);
    assert.equal(t.made.length, 1);
    assert.equal(t.made[0].calls.length, 1);
    assert.equal(t.made[0].closed, 0);
    assert.equal(t.pool.size(), 1);
  }
});

test('two users at once: each call runs on the client made with that user\'s own token, however the calls interleave', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  t.tokens.set('user-b', tokenOf('b'));
  const gates = [];
  // every call waits for the test, and answers whose client it ran on
  t.script.run = (record, name) => {
    const gate = deferred();
    gates.push(gate);
    return gate.promise.then(() => ({ isError: false, texts: [record.auth, name] }));
  };
  const calls = [];
  for (let i = 0; i < 6; i += 1) {
    calls.push(['a', t.pool.call('user-a', `a-${i}`, { who: 'a' })]);
    calls.push(['b', t.pool.call('user-b', `b-${i}`, { who: 'b' })]);
  }
  await tick();
  assert.equal(gates.length, 12);
  // answered in another order than asked
  for (const index of [11, 0, 7, 3, 4, 8, 1, 10, 2, 9, 5, 6]) gates[index].resolve();

  for (const [who, promise] of calls) {
    const { texts } = await promise;
    assert.equal(texts[0], `Bearer ${tokenOf(who)}`);
    assert.ok(texts[1].startsWith(`${who}-`));
  }
  assert.equal(t.made.length, 2);
  for (const record of t.made) {
    const who = record.auth === `Bearer ${tokenOf('a')}` ? 'a' : 'b';
    assert.equal(record.calls.length, 6);
    for (const call of record.calls) {
      assert.ok(call.name.startsWith(`${who}-`));
      assert.deepEqual(call.args, { who });
    }
  }
  assert.equal(t.pool.size(), 2);
});

test('two first calls of one user at once share one client', async () => {
  const t = setup();
  const slowToken = deferred();
  t.tokens.set('user-a', () => slowToken.promise);
  const both = [t.pool.call('user-a', 'one', {}), t.pool.call('user-a', 'two', {}), t.pool.call('user-a', 'three', {})];
  await tick();
  assert.equal(t.made.length, 0);
  slowToken.resolve(tokenOf('a'));
  assert.deepEqual(await Promise.all(both), [OK, OK, OK]);
  assert.equal(t.made.length, 1);
  assert.deepEqual(t.made[0].calls.map((call) => call.name).sort(), ['one', 'three', 'two']);
  assert.equal(t.pool.size(), 1);
});

test('two calls of one user refused at once: one new client for both second tries', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  const gate = deferred();
  t.script.run = (record) => (record === t.made[0]
    ? gate.promise.then(() => { throw new McpClientError('unauthorized'); })
    : OK);
  const both = [t.pool.call('user-a', 'one', {}), t.pool.call('user-a', 'two', {})];
  await tick();
  gate.resolve();
  assert.deepEqual(await Promise.all(both), [OK, OK]);
  assert.equal(t.made.length, 2);
  assert.equal(t.made[0].closed, 1);
  assert.equal(t.made[1].closed, 0);
  assert.equal(t.made[1].calls.length, 2);
  assert.equal(t.pool.size(), 1);
});

test('idle: a client that was not used for idleMs is closed and forgotten; a use starts the time again', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  await t.pool.call('user-a', 'tool', {});
  await t.advance(IDLE_MS - 1000);
  assert.equal(t.made[0].closed, 0);
  await t.pool.call('user-a', 'tool', {});
  await t.advance(IDLE_MS - 1000);
  assert.equal(t.made[0].closed, 0);
  assert.equal(t.pool.size(), 1);
  await t.advance(1000);
  assert.equal(t.made[0].closed, 1);
  assert.equal(t.pool.size(), 0);

  // the next call gets a new client
  await t.pool.call('user-a', 'tool', {});
  assert.equal(t.made.length, 2);
  assert.equal(t.made[1].calls.length, 1);
});

test('idle: a client with a call under way is not closed; its time starts when the call ends', async () => {
  const t = setup({ idleMs: 1000 });
  t.tokens.set('user-a', tokenOf('a'));
  const gate = deferred();
  t.script.run = () => gate.promise;
  const call = t.pool.call('user-a', 'slow', {});
  await tick();
  await t.advance(5000);
  assert.equal(t.made[0].closed, 0);
  assert.equal(t.pool.size(), 1);

  gate.resolve(OK);
  await call;
  await t.advance(999);
  assert.equal(t.made[0].closed, 0);
  await t.advance(1);
  assert.equal(t.made[0].closed, 1);
  assert.equal(t.pool.size(), 0);
});

test('idle: a real timer is unref()ed, so it never keeps the process alive', async () => {
  let unrefs = 0;
  const handles = [];
  const t = setup({
    setTimer: (fn, ms) => {
      const handle = { fn, ms, unref: () => { unrefs += 1; } };
      handles.push(handle);
      return handle;
    },
    clearTimer: () => {},
  });
  t.tokens.set('user-a', tokenOf('a'));
  await t.pool.call('user-a', 'tool', {});
  assert.equal(handles.length, 1);
  assert.equal(handles[0].ms, IDLE_MS);
  assert.equal(unrefs, 1);
});

test('the cap: at max clients, one more closes the client that was used longest ago', async () => {
  const t = setup({ max: 3 });
  for (const user of ['a', 'b', 'c', 'd']) t.tokens.set(`user-${user}`, tokenOf(user));
  await t.pool.call('user-a', 'tool', {});
  await t.advance(10);
  await t.pool.call('user-b', 'tool', {});
  await t.advance(10);
  await t.pool.call('user-c', 'tool', {});
  await t.advance(10);
  // a was used again: b is the one used longest ago
  await t.pool.call('user-a', 'tool', {});
  await t.advance(10);
  assert.equal(t.pool.size(), 3);

  await t.pool.call('user-d', 'tool', {});
  assert.equal(t.pool.size(), 3);
  assert.deepEqual(t.made.map((record) => record.closed), [0, 1, 0, 0]);
  assert.equal(t.made[3].auth, `Bearer ${tokenOf('d')}`);

  // b comes back: a new client for b, and c goes
  await t.advance(10);
  await t.pool.call('user-b', 'tool', {});
  assert.equal(t.made.length, 5);
  assert.deepEqual(t.made.map((record) => record.closed), [0, 1, 1, 0, 0]);
  assert.equal(t.pool.size(), 3);
});

test('the cap: a client with a call under way is not the one closed; when all have one, the new call is busy', async () => {
  const t = setup({ max: 2 });
  for (const user of ['a', 'b', 'c']) t.tokens.set(`user-${user}`, tokenOf(user));
  const gates = { a: deferred(), b: deferred() };
  t.script.run = (record, name) => (gates[name] ? gates[name].promise : OK);
  const callA = t.pool.call('user-a', 'a', {});
  await tick();
  await t.advance(10);
  const callB = t.pool.call('user-b', 'b', {});
  await tick();

  const error = await failure(t.pool.call('user-c', 'tool', {}));
  assert.ok(error instanceof McpPoolError);
  assert.equal(error.code, 'busy');
  assert.equal(t.made.length, 2);
  assert.equal(open(t.made).length, 2);
  // a user who has a client is not turned away
  assert.deepEqual(await t.pool.call('user-a', 'more', {}), OK);

  // b ends first: b's client is the one without a call, though a's was used longer ago
  gates.b.resolve(OK);
  await callB;
  assert.deepEqual(await t.pool.call('user-c', 'tool', {}), OK);
  assert.deepEqual(t.made.map((record) => record.closed), [0, 1, 0]);
  assert.equal(t.pool.size(), 2);
  gates.a.resolve(OK);
  await callA;
});

test('close(userId): that user\'s client is closed and forgotten, others stay; never throws', async () => {
  const t = setup();
  t.tokens.set('user-a', tokenOf('a'));
  t.tokens.set('user-b', tokenOf('b'));
  await t.pool.call('user-a', 'tool', {});
  await t.pool.call('user-b', 'tool', {});
  await t.pool.close('user-a');
  assert.deepEqual(t.made.map((record) => record.closed), [1, 0]);
  assert.equal(t.pool.size(), 1);
  // its idle timer went with it
  await t.advance(IDLE_MS * 2);
  assert.deepEqual(t.made.map((record) => record.closed), [1, 1]);

  // nobody by that name, or no name at all
  for (const userId of ['user-a', 'nobody', '', undefined, null, 5, {}]) await t.pool.close(userId);

  // a client whose close fails
  const failing = setup({
    createClient: () => ({ callTool: async () => OK, close: async () => { throw new Error('close failed'); } }),
  });
  failing.tokens.set('user-a', tokenOf('a'));
  await failing.pool.call('user-a', 'tool', {});
  await failing.pool.close('user-a');
  assert.equal(failing.pool.size(), 0);
  const throwing = setup({
    createClient: () => ({ callTool: async () => OK, close: () => { throw new Error('close failed'); } }),
  });
  throwing.tokens.set('user-a', tokenOf('a'));
  await throwing.pool.call('user-a', 'tool', {});
  await throwing.pool.closeAll();
  assert.equal(throwing.pool.size(), 0);
});

test('closeAll(): every client is closed and forgotten, and the pool can be used again', async () => {
  const t = setup();
  for (const user of ['a', 'b', 'c']) {
    t.tokens.set(`user-${user}`, tokenOf(user));
    await t.pool.call(`user-${user}`, 'tool', {});
  }
  await t.pool.closeAll();
  assert.deepEqual(t.made.map((record) => record.closed), [1, 1, 1]);
  assert.equal(t.pool.size(), 0);
  // no timer is left to fire
  assert.equal(t.timers.filter((timer) => !timer.cleared && !timer.fired).length, 0);
  await t.pool.closeAll();

  await t.pool.call('user-a', 'tool', {});
  assert.equal(t.made.length, 4);
  assert.equal(t.pool.size(), 1);
});

test('what cannot be a pool is refused when it is made', () => {
  const tokenFor = async () => tokenOf('a');
  assert.throws(() => createMcpPool({ url: URL_ }), TypeError);
  assert.throws(() => createMcpPool({ url: URL_, tokenFor: 'token' }), TypeError);
  for (const max of [0, -1, 1.5, '50']) assert.throws(() => createMcpPool({ url: URL_, tokenFor, max }), TypeError);
  for (const idleMs of [0, -1, 1.5, '1000']) assert.throws(() => createMcpPool({ url: URL_, tokenFor, idleMs }), TypeError);
  assert.throws(() => createMcpPool({ url: URL_, tokenFor, createClient: null }), TypeError);
});

test('with the real client: the Bearer of each user reaches the server on that user\'s calls only', async () => {
  const seen = [];
  const json = (body) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
  const fetch = async (input, init = {}) => {
    const message = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    const method = (init.method || 'GET').toUpperCase();
    if (method === 'GET') return new Response(null, { status: 405 });
    if (method !== 'POST') return new Response(null, { status: 200 });
    if (message.id === undefined) return new Response(null, { status: 202 });
    if (message.method === 'initialize') {
      return json({
        jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'fake', version: '1' } },
      });
    }
    const authorization = new Headers(init.headers).get('authorization');
    seen.push({ authorization, who: message.params.arguments.who });
    return json({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text: authorization }] } });
  };
  const tokens = { 'user-a': tokenOf('a'), 'user-b': tokenOf('b') };
  const pool = createMcpPool({
    url: URL_, tokenFor: async (userId) => tokens[userId], timeoutMs: 2000, createClient: (options) => createMcpClient({ ...options, fetch }),
  });
  const answers = await Promise.all([
    pool.call('user-a', 'whoami', { who: 'user-a' }), pool.call('user-b', 'whoami', { who: 'user-b' }),
    pool.call('user-a', 'whoami', { who: 'user-a' }), pool.call('user-b', 'whoami', { who: 'user-b' }),
  ]);
  assert.deepEqual(answers.map((answer) => answer.texts[0]), ['a', 'b', 'a', 'b'].map((who) => `Bearer ${tokenOf(who)}`));
  assert.equal(seen.length, 4);
  for (const request of seen) assert.equal(request.authorization, `Bearer ${tokens[request.who]}`);
  assert.equal(pool.size(), 2);
  await pool.closeAll();
  assert.equal(pool.size(), 0);
});
