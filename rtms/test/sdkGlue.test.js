// What sits between this service and the @zoom/rtms SDK besides the session
// rules: keeping the SDK polled between streams, and what its log lines carry.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  keepSdkPolled, sdkLogLine, chatRequestsEnabled, SDK_IDLE_POLL_MS,
} = require('../src/sdkGlue');

class IdleClient {
  constructor() { this.polls = 0; this.joins = 0; this.left = 0; }
  poll() { this.polls += 1; return true; }
  join() { this.joins += 1; }
  leave() { this.left += 1; }
}

function setup({ clientFactory, ready = { yes: true } } = {}) {
  const clients = [];
  const warnings = [];
  const timers = [];
  const every = (fn, ms) => {
    const timer = { fn, ms, stopped: false };
    timers.push(timer);
    return () => { timer.stopped = true; };
  };
  const tick = () => timers.filter((t) => !t.stopped).forEach((t) => t.fn());
  const keeper = keepSdkPolled({
    createClient: clientFactory || (() => { const c = new IdleClient(); clients.push(c); return c; }),
    isReady: () => ready.yes,
    every,
    log: { warn: (...args) => warnings.push(args.join(' ')) },
  });
  return { keeper, clients, warnings, timers, tick };
}

test('the SDK is polled all the time through a client that never joins a stream', () => {
  const { clients, timers, tick } = setup();
  assert.equal(timers.length, 1);
  assert.equal(timers[0].ms, SDK_IDLE_POLL_MS);
  tick(); tick(); tick();
  assert.equal(clients.length, 1);
  assert.equal(clients[0].polls, 3);
  assert.equal(clients[0].joins, 0);
});

test('nothing is made or polled before the SDK is initialized: polling it then crashes the process', () => {
  const ready = { yes: false };
  const { clients, warnings, tick } = setup({ ready });
  tick(); tick();
  assert.equal(clients.length, 0);
  ready.yes = true; // the first join of the process initializes the SDK
  tick();
  assert.equal(clients.length, 1);
  assert.equal(clients[0].polls, 1);
  assert.deepEqual(warnings, []);
});

test('a readiness check that throws counts as not ready', () => {
  const clients = [];
  const timers = [];
  keepSdkPolled({
    createClient: () => { const c = new IdleClient(); clients.push(c); return c; },
    isReady: () => { throw new Error('no such function'); },
    every: (fn) => { timers.push(fn); return () => {}; },
    log: { warn() {} },
  });
  assert.doesNotThrow(() => timers[0]());
  assert.equal(clients.length, 0);
});

test('the gap between two polls stays far below the SDK\'s 5 second connect timeout', () => {
  assert.ok(SDK_IDLE_POLL_MS > 0 && SDK_IDLE_POLL_MS <= 100);
});

test('an idle client whose poll throws is let go and replaced, and that is said once', () => {
  const { clients, warnings, tick } = setup();
  tick();
  clients[0].poll = () => { throw new Error('native failure'); };
  tick();
  assert.equal(clients[0].left, 1);
  tick();
  assert.equal(clients.length, 2);
  assert.equal(clients[1].polls, 1);
  clients[1].poll = () => { throw new Error('native failure'); };
  tick(); tick();
  assert.equal(warnings.length, 1);
});

test('when no idle client can be made, nothing throws and it is tried again on the next tick', () => {
  let fail = true;
  const made = [];
  const { warnings, tick } = setup({
    clientFactory: () => {
      if (fail) throw new Error('no native module');
      const c = new IdleClient(); made.push(c); return c;
    },
  });
  assert.doesNotThrow(tick);
  assert.equal(warnings.length, 1);
  fail = false;
  tick();
  assert.equal(made.length, 1);
  assert.equal(made[0].polls, 1);
});

test('stopping ends the polling and lets the idle client go', () => {
  const { keeper, clients, timers, tick } = setup();
  tick();
  keeper.stop();
  assert.equal(timers[0].stopped, true);
  assert.equal(clients[0].left, 1);
  keeper.stop();
  assert.equal(clients[0].left, 1);
});

test('an SDK log line carries the component, level and message, and never the stream id or the details', () => {
  const line = sdkLogLine({
    timestamp: '2026-12-04T14:36:35.780Z',
    level: 1,
    levelName: 'warn',
    component: 'core',
    message: 'join confirm reported failure reason=16',
    streamId: 'STREAM-ID-MUST-NOT-APPEAR',
    details: { streamId: 'STREAM-ID-MUST-NOT-APPEAR', serverUrls: 'wss://server.example' },
    source: 'native',
  });
  assert.equal(line, 'sdk core | 2026-12-04T14:36:35.780Z | WARN | join confirm reported failure reason=16');
});

test('an SDK log record of an unexpected form gives a line without its content', () => {
  assert.equal(sdkLogLine(null), 'sdk | unreadable log record');
  assert.equal(sdkLogLine({ message: { a: 1 } }), 'sdk | unreadable log record');
});

test('line breaks in an SDK message cannot start a new log line', () => {
  const line = sdkLogLine({ timestamp: 't', levelName: 'info', component: 'client', message: 'one\ntwo\r\nthree' });
  assert.equal(line, 'sdk client | t | INFO | one two three');
});

test('CHAT_REQUESTS_ENABLED turns chat off for false, 0, off and no, in any case and with spaces around; anything else leaves it on', () => {
  for (const off of ['false', 'FALSE', 'False', ' false ', '0', ' 0', 'off', 'OFF', 'Off\n', 'no', 'No', '\tNO ']) {
    assert.equal(chatRequestsEnabled(off), false, JSON.stringify(off));
  }
  for (const on of [undefined, '', '  ', 'true', 'TRUE', '1', 'on', 'yes', 'nope', 'falsey', '00', 'f', 'disabled', 'of f']) {
    assert.equal(chatRequestsEnabled(on), true, JSON.stringify(on));
  }
  // The environment only holds strings; anything else is taken as unset
  for (const other of [null, false, 0, {}, ['false']]) assert.equal(chatRequestsEnabled(other), true, JSON.stringify(other));
});
