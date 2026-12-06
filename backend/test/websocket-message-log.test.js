// What the server writes to its log about a message a panel sent on the
// socket: the type only when it is one the server knows, and never the
// panel's own text. Nothing here touches the network.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9' });

const test = require('node:test');
const assert = require('node:assert/strict');
const { messageTypeForLog } = require('../src/services/websocket');

test('a known message type is named in the log', () => {
  for (const type of ['subscribe', 'unsubscribe', 'arlo.hands', 'ping']) {
    assert.equal(messageTypeForLog(type), type);
  }
});

test('a type the server does not know is never written out', () => {
  for (const type of ['x\nArlo agent: forged line', 'a'.repeat(5000), 'Subscribe', '', '__proto__', 'constructor', 'toString']) {
    assert.equal(messageTypeForLog(type), 'unknown');
  }
});

test('what is not a string is unknown', () => {
  for (const type of [undefined, null, 7, {}, ['ping'], { toString: () => 'ping' }]) {
    assert.equal(messageTypeForLog(type), 'unknown');
  }
});

test('an indicator report writes no line of its own here: its events are its lines, under their cap', () => {
  assert.equal(messageTypeForLog('arlo.indicator.report'), null);
});
