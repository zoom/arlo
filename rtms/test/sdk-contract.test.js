// What this service relies on in the real @zoom/rtms module (1.2). The session
// rules are tested with a fake client (sessions.test.js); this file checks that
// the fake and the constants in sessions.js still match the installed SDK. It
// loads the native module but never joins a stream and needs no credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const rtms = require('@zoom/rtms').default;
const { version } = require('@zoom/rtms/package.json');

// Read before any test joins: loading the module must not initialize the SDK
const initializedAtLoad = typeof rtms.isInitialized === 'function' ? rtms.isInitialized() : undefined;

// Every client method src/sessions.js calls (the same list the fake client has)
const CLIENT_METHODS = [
  'onTranscriptData', 'onJoinConfirm', 'onLeave', 'onSessionUpdate',
  'onMediaConnectionInterrupted', 'onParticipantEvent', 'join', 'leave',
];

const [major, minor] = version.split('.').map(Number);
const supported = major === 1 && minor >= 2;

test('the installed SDK is 1.2 or a later 1.x', () => {
  assert.ok(supported, `@zoom/rtms ${version} is installed: run npm install`);
});

// The checks below crash the process on 1.1 (a second leave() is a segfault
// there), so with an older install only the version check above reports.
const test12 = (name, fn) => test(name, { skip: !supported && 'needs @zoom/rtms 1.2' }, fn);

test12('a client has every method the session rules call', () => {
  const client = new rtms.Client();
  try {
    for (const name of CLIENT_METHODS) {
      assert.equal(typeof client[name], 'function', `Client.${name}`);
    }
  } finally {
    client.release();
  }
});

// Asked for only where SdkFeatures.CHAT is 1 (src/index.js); the methods are
// there on every platform, and are not called here: this client never joins
test12('a client has the two chat methods the session rules call where chat is delivered', () => {
  const client = new rtms.Client();
  try {
    for (const name of ['onChatData', 'enableChat']) assert.equal(typeof client[name], 'function', `Client.${name}`);
  } finally {
    client.release();
  }
});

test12('pause and resume have the numbers sessions.js is written with', () => {
  assert.equal(rtms.SESSION_EVENT_PAUSE, 3);
  assert.equal(rtms.SESSION_EVENT_RESUME, 4);
});

test12('the SDK says what its platform supports', () => {
  assert.match(rtms.SDK_PLATFORM, /^(linux-x64|darwin-arm64)$/);
  for (const feature of ['SRT', 'PROTOBUF', 'CHAT', 'CHANNEL_ID']) {
    assert.ok([0, 1].includes(rtms.SdkFeatures[feature]), `SdkFeatures.${feature}`);
  }
});

test12('the SDK hands its log records to a sink instead of printing them', () => {
  const records = [];
  rtms.configureLogger({ sink: (record) => records.push(record) });
  try {
    new rtms.Client().leave(); // logs "Leaving meeting" at info
  } finally {
    rtms.configureLogger({ sink: null });
  }
  assert.ok(records.length > 0, 'no record reached the sink');
  for (const record of records) {
    assert.equal(typeof record.message, 'string');
    assert.equal(typeof record.component, 'string');
    assert.match(record.levelName, /^(error|warn|info|debug|trace)$/);
  }
});

test12('leaving a client twice is safe: a session can be let go from two places', () => {
  const client = new rtms.Client();
  assert.doesNotThrow(() => { client.leave(); client.leave(); });
});

test12('a client that was left cannot join again: every reconnect needs a new client', () => {
  // join() signs the request before anything else: throwaway values, never used
  process.env.ZM_RTMS_CLIENT ||= 'contract-test-client';
  process.env.ZM_RTMS_SECRET ||= 'contract-test-secret';
  const client = new rtms.Client();
  client.leave();
  assert.throws(
    () => client.join({ meeting_uuid: 'MEETING-1==', rtms_stream_id: 'stream-1', server_urls: 'wss://rtms.zoom.us' }),
    /client has been released/,
  );
});

// Last: this one initializes the SDK, which cannot be undone within a process.
test12('once a join has initialized the SDK, a client that never joins can be polled', () => {
  // Polling before the SDK is initialized crashes the process (seen on
  // linux-x64 1.2.0), so sdkGlue.js waits for isInitialized().
  assert.equal(initializedAtLoad, false);
  process.env.ZM_RTMS_CLIENT ||= 'contract-test-client';
  process.env.ZM_RTMS_SECRET ||= 'contract-test-secret';
  process.env.ZM_RTMS_ALLOW_ANY_SERVER_URL = 'true';
  const joined = new rtms.Client();
  const idle = new rtms.Client();
  try {
    // A local address nothing listens on: the join initializes the SDK and no more
    joined.join({ meeting_uuid: 'MEETING-1==', rtms_stream_id: 'stream-1', server_urls: 'wss://127.0.0.1:1' });
    assert.equal(rtms.isInitialized(), true);
    assert.doesNotThrow(() => { idle.poll(); idle.poll(); });
  } finally {
    joined.leave();
    idle.leave();
  }
});
