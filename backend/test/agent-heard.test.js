// What Arlo heard of a spoken request it could do nothing with (`heard` on a
// stored action): kept for the owners only, never on a public action, never
// in a log line. And what the log says instead: codes and counts.
require('./helpers').setTestEnv();

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../src/services/agent/agent');
const { createApprovals } = require('../src/services/approvals');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const { cleanLine } = require('../src/services/agent/texts');

const M = 'MEETING-HEARD==';
const PRIVATE = { tool: 'none', label: 'Could not understand a request', askedBy: 'Ben', channel: 'voice', status: 'failed', public: false };
const BEN_SPEAKING = { speakerId: '8', speakerLabel: 'Ben' };

function heldStore() {
  const store = createMemoryMeetingStore({ now: () => 1000 });
  store.appendSegment(M, { text: 'hello' });
  return store;
}

// --- the store ---------------------------------------------------------------------

test('the store keeps `heard` on an action that is not public, cleaned to one line', () => {
  const store = heldStore();
  const stored = store.appendAction(M, { ...PRIVATE, heard: '  share the\u0000 notes\nwith‮ everyone ​ ' });
  assert.equal(stored.heard, 'share the notes with everyone');
  assert.deepEqual(Object.keys(stored), ['id', 'at', 'tool', 'label', 'askedBy', 'channel', 'status', 'public', 'heard']);
  assert.deepEqual(store.listActions(M), [stored]);
  // exactly 200 characters is kept
  assert.equal(store.appendAction(M, { ...PRIVATE, heard: 'x'.repeat(200) }).heard.length, 200);
});

test('the store has no `heard` when it is not such a line: the action is stored without it', () => {
  const store = heldStore();
  for (const heard of [undefined, null, '', '   ', '\n\u0000\t', '​', 5, true, {}, ['share the notes'], 'x'.repeat(201)]) {
    const stored = store.appendAction(M, { ...PRIVATE, heard });
    assert.notEqual(stored, null, JSON.stringify(heard));
    assert.equal('heard' in stored, false, JSON.stringify(heard));
  }
  assert.equal(store.listActions(M).some((action) => 'heard' in action), false);
});

test('a public action never carries `heard`, whatever is given', () => {
  const store = heldStore();
  const stored = store.appendAction(M, { ...PRIVATE, public: true, heard: 'share the notes' });
  assert.equal(stored.public, true);
  assert.equal('heard' in stored, false);
  assert.equal(JSON.stringify(store.listActions(M)).includes('share the notes'), false);
});

test('updateAction cannot set, change or remove `heard`', () => {
  const store = heldStore();
  const withHeard = store.appendAction(M, { ...PRIVATE, status: 'pending', heard: 'share the notes' });
  const without = store.appendAction(M, { ...PRIVATE, status: 'pending' });
  // alone it is nothing to change
  assert.equal(store.updateAction(M, withHeard.id, { heard: 'something else' }), null);
  assert.equal(store.updateAction(M, without.id, { heard: 'something else' }), null);
  // with a real change it is ignored
  assert.equal(store.updateAction(M, withHeard.id, { status: 'failed', heard: 'something else' }).heard, 'share the notes');
  assert.equal('heard' in store.updateAction(M, without.id, { status: 'failed', heard: 'something else', public: true }), false);
  assert.deepEqual(store.listActions(M).map((action) => action.heard), ['share the notes', undefined]);
});

// --- the agent ---------------------------------------------------------------------

function setup({ owners = ['user-ana'], wrapStore = (store) => store } = {}) {
  const now = () => 1_000_000;
  const schedule = () => () => {};
  const real = createMemoryMeetingStore({ now });
  real.appendSegment(M, { text: 'We ship on Friday.', speakerId: '7', speakerLabel: 'Ana' });
  const store = wrapStore(real);
  const t = {
    choose: async () => ({ tool: 'none', why: 'no_call' }), lines: [], did: [], thinking: [], approval: [], chosen: [], answered: [], handed: [],
  };
  const agent = createAgent({
    store,
    presence: { ownerUserIds: () => [...owners], isOwner: (meetingId, userId) => owners.includes(userId) },
    approvals: createApprovals({ now, schedule }),
    hands: { run: async (meetingId, call) => { t.handed.push(call); return { ok: true }; }, whoCan: () => [...owners] },
    choose: (input) => { t.chosen.push(input.request); return t.choose(input); },
    answer: async (input) => { t.answered.push(input); return 'On Friday.'; },
    hasOwnerPanel: () => true,
    send: {
      thinking: (...args) => t.thinking.push(args),
      did: (meetingId, action, audience) => t.did.push({ action, audience }),
      approval: (meetingId, userIds, data) => t.approval.push({ userIds, data }),
    },
    now,
    schedule,
    log: { log: (line) => t.lines.push(String(line)), warn: (line) => t.lines.push(String(line)) },
  });
  const said = (text, closedBy) => agent.handle(M, {
    text, channel: 'voice', askedBy: BEN_SPEAKING, ...(closedBy !== undefined && { closedBy }),
  });
  return { t, agent, store: real, said };
}

/** No word of what was said is in the text. */
function assertNoWordOf(request, text, message) {
  for (const word of request.match(/[\p{L}\p{N}]+/gu)) {
    assert.equal(new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'iu').test(text), false, `${message ?? ''} "${word}"`);
  }
}

test('a spoken request no tool fits is stored with what Arlo heard, and told to the owners only', async () => {
  const s = setup({ owners: ['user-ana', 'user-cy'] });
  const res = await s.said('  Zebra\u0000 quokka\nmarmalade   xylophone?  ', 'sentence');
  assert.deepEqual([res.status, res.code], ['failed', 'no_tool']);
  assert.equal(res.action.heard, 'Zebra quokka marmalade xylophone?');
  assert.equal(res.action.public, false);
  assert.deepEqual(s.store.listActions(M), [res.action]);
  assert.deepEqual(s.t.did, [{ action: res.action, audience: { everyone: false, userIds: ['user-ana', 'user-cy'] } }]);
  // not in a step, a sheet, or anything a panel was asked to do
  assert.equal(JSON.stringify([s.t.thinking, s.t.approval, s.t.handed]).includes('quokka'), false);
  // no model after the one that picks (which is given the request, as ever)
  assert.deepEqual([s.t.chosen.length, s.t.answered.length], [1, 0]);
});

test('a spoken request the picking model could not be asked about is stored with what Arlo heard too', async () => {
  const s = setup();
  s.t.choose = async () => { throw Object.assign(new Error('upstream said: zebra quokka'), { code: 'rate_limited' }); };
  const res = await s.said('zebra quokka marmalade', 'quiet');
  assert.deepEqual([res.status, res.code], ['failed', 'chooser']);
  assert.equal(res.action.heard, 'zebra quokka marmalade');
  assert.deepEqual(s.t.did, [{ action: res.action, audience: { everyone: false, userIds: ['user-ana'] } }]);
  assert.deepEqual(s.t.lines, ['Arlo agent: no tool could be picked (rate_limited) (voice)']);
});

test('what Arlo heard is the text a sheet would show as what was asked: at most 200 characters, cut at a word', async () => {
  const s = setup();
  const long = `zebra ${'quokka '.repeat(80)}`;
  const res = await s.said(long, 'max_chars');
  assert.equal(res.action.heard, cleanLine(long, 200));
  assert.ok(res.action.heard.length <= 200 && res.action.heard.endsWith('…'));
});

test('nothing else gets `heard`: a typed request, a spoken one that gets a sheet, declined or done', async () => {
  const s = setup();
  // typed, no tool fits: answered from the transcript, a private action without it
  const typed = await s.agent.handle(M, { text: 'zebra quokka marmalade', channel: 'panel', askedBy: { userId: 'user-ana', name: 'Ana' } });
  assert.equal(typed.status, 'answered');
  // spoken, a tool fits: a sheet, a public action
  s.t.choose = async () => ({ tool: 'share_notes', args: {} });
  assert.equal((await s.said('zebra quokka share the notes')).status, 'waiting_approval');
  assert.equal(s.store.listActions(M).length, 2);
  assert.equal(s.store.listActions(M).some((action) => 'heard' in action), false);
  assert.equal(s.t.did.some((told) => 'heard' in told.action), false);
});

test('the log says why without a word of the request: a code, a word count, what closed the hearing', async () => {
  const request = 'zebra quokka marmalade xylophone';
  for (const [pick, closedBy, line] of [
    [{ tool: 'none', why: 'no_call' }, 'sentence', '(no tool fits: no_call; 4 words, closed by sentence)'],
    [{ tool: 'none', why: 'unknown_tool' }, 'quiet', '(no tool fits: unknown_tool; 4 words, closed by quiet)'],
    [{ tool: 'none', why: 'bad_args' }, 'other_speaker', '(no tool fits: bad_args; 4 words, closed by other_speaker)'],
    [{ tool: 'none', why: 'no_call' }, 'again', '(no tool fits: no_call; 4 words, closed by again)'],
    [{ tool: 'none', why: 'no_call' }, 'max_time', '(no tool fits: no_call; 4 words, closed by max_time)'],
    [{ tool: 'none', why: 'no_call' }, 'max_chars', '(no tool fits: no_call; 4 words, closed by max_chars)'],
    // a tool of ours with arguments that are not allowed: its name and the same tail
    [{ tool: 'post_to_chat', args: { message: 'zebra', to: 'quokka' } }, 'sentence', '(invalid call of post_to_chat; 4 words, closed by sentence)'],
    // anything that is not one of the known words is "unknown", never printed
    [{ tool: 'none', why: 'zebra quokka' }, 'marmalade', '(no tool fits: unknown; 4 words, closed by unknown)'],
    [{ tool: 'none', why: 5 }, { toString: () => 'xylophone' }, '(no tool fits: unknown; 4 words, closed by unknown)'],
    [{ tool: 'none' }, undefined, '(no tool fits: unknown; 4 words, closed by unknown)'],
    [{ tool: 'zebra', args: {}, why: 'unknown_tool' }, 'toString', '(no tool fits: unknown_tool; 4 words, closed by unknown)'],
    [null, 'quiet', '(no tool fits: unknown; 4 words, closed by quiet)'],
  ]) {
    const s = setup();
    s.t.choose = async () => pick;
    const res = await s.said(request, closedBy);
    assert.equal(res.code, 'no_tool', line);
    assert.deepEqual(s.t.lines, [`Arlo agent: nothing to do for a spoken request ${line}`]);
    assertNoWordOf(request, s.t.lines.join('\n'), line);
    assert.equal(res.action.heard, request);
  }
});

test('the word count is of the cleaned request, in any script, and says nothing else', async () => {
  for (const [text, count] of [['Arlo-san, übernimm das, 42!', 5], ['会議 を まとめて', 3], ['?!', 0], ["don't", 2]]) {
    const s = setup();
    await s.said(text, 'quiet');
    assert.deepEqual(s.t.lines, [`Arlo agent: nothing to do for a spoken request (no tool fits: no_call; ${count} words, closed by quiet)`], text);
  }
});

// --- who can read it ---------------------------------------------------------------

test('actionsFor gives `heard` to owners only: a participant, a guest and a stranger have no such action', async () => {
  const s = setup({ owners: ['user-ana', 'user-cy'] });
  const res = await s.said('zebra quokka marmalade', 'quiet');
  for (const owner of ['user-ana', 'user-cy']) assert.deepEqual(s.agent.actionsFor(M, owner), [res.action]);
  for (const other of ['user-ben', null, undefined, '', 5]) {
    assert.deepEqual(s.agent.actionsFor(M, other), [], String(other));
  }
});

test('whatever a store hands out, `heard` leaves the agent only on a private action and only to an owner', async () => {
  // A store that (wrongly) has `heard` on every action, public ones too
  const leaky = (store) => ({
    ...store,
    appendAction: (meetingId, raw) => { const stored = store.appendAction(meetingId, raw); return stored && { ...stored, heard: 'zebra quokka' }; },
    updateAction: (meetingId, id, patch) => { const stored = store.updateAction(meetingId, id, patch); return stored && { ...stored, heard: 'zebra quokka' }; },
    listActions: (meetingId) => store.listActions(meetingId).map((action) => ({ ...action, heard: 'zebra quokka' })),
  });
  const s = setup({ wrapStore: leaky });
  s.t.choose = async () => ({ tool: 'share_notes', args: {} });
  assert.equal((await s.said('share the notes')).status, 'waiting_approval'); // public, waiting
  s.t.choose = async () => ({ tool: 'answer_from_meeting', args: { question: 'When?' } });
  assert.equal((await s.said('when do we ship')).status, 'waiting_approval'); // public, answer written
  s.t.choose = async () => ({ tool: 'none', why: 'no_call' });
  assert.equal((await s.said('zebra quokka')).code, 'no_tool'); // private
  // everyone's list: the public ones, without it
  for (const other of ['user-ben', null]) {
    const seen = s.agent.actionsFor(M, other);
    assert.equal(seen.length, 2);
    assert.equal(JSON.stringify(seen).includes('zebra'), false);
  }
  // an owner's list: only the private one has it
  assert.deepEqual(s.agent.actionsFor(M, 'user-ana').map((action) => [action.public, 'heard' in action]), [[true, false], [true, false], [false, true]]);
  // told to everyone: never with it
  for (const told of s.t.did) assert.equal(told.audience.everyone === true && 'heard' in told.action, false);
  assert.equal(s.t.did.filter((told) => 'heard' in told.action).length, 1);
});
