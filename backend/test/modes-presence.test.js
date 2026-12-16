// Modes belong to demo mode: a deployment that does not offer them says
// nothing of them and takes no choice.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const { createArloPresence } = require('../src/services/arloPresence');

const M = 'MEETING-1==';
function setup(options) {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'Hello', speakerLabel: 'Ana' });
  const streams = {
    operators: () => ['z-ana'],
    liveOperators: () => ['z-ana'],
    pauseState: () => ({ operators: [] }),
  };
  const presence = createArloPresence({
    store, streams, streamStatus: () => 'rtms_started',
    findUserByZoomId: (zoomUserId) => (zoomUserId === 'z-ana' ? { id: 'u-ana', displayName: 'Ana' } : null),
    ...options,
  });
  return { store, presence };
}

test('where modes are not offered the state has neither, nobody sets one, and every meeting is general', () => {
  const { store, presence } = setup();
  assert.equal(presence.isOwner(M, 'u-ana'), true);
  const state = presence.stateFor(M, 'u-ana');
  assert.equal('mode' in state, false);
  assert.equal('modes' in state, false);
  assert.equal(presence.setMode(M, 'u-ana', 'sales'), 'refused');
  assert.equal(store.getMeta(M).mode, 'general');
  store.setMeta(M, { mode: 'sales' }); // however it got there
  assert.equal(presence.modeOf(M), 'general');
});

test('where they are offered an owner sets one, and nobody else', () => {
  const { store, presence } = setup({ modesOffered: true });
  assert.equal(presence.setMode(M, 'u-ben', 'sales'), 'refused');
  assert.equal(presence.setMode(M, null, 'sales'), 'refused');
  assert.equal(presence.setMode(M, 'u-ana', 'Sales'), 'refused');
  assert.equal(presence.setMode(M, 'u-ana', 'sales'), 'changed');
  assert.equal(presence.setMode(M, 'u-ana', 'sales'), 'unchanged');
  assert.equal(presence.modeOf(M), 'sales');
  assert.equal(presence.stateFor(M, 'u-ana').mode, 'sales');
  assert.equal('mode' in presence.stateFor(M, 'u-ben'), false);
  assert.equal(presence.stateFor(M, 'u-ben').modes.length, 6);
  store.deleteMeeting(M);
  assert.equal(presence.modeOf(M), 'general');
});
