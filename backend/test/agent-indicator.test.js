// What a request puts on Zoom's Dynamic Indicator, which everyone in the
// meeting reads: `publicStep` beside the step of `arlo.thinking`, and
// `arlo.indicator` for a typed request that changes the meeting. Which fixed
// sentence, to whom, and that every "on" is followed by an "off". The model
// calls, the connectors, the hands, the sockets, the clock and the timers are
// the test's. Nothing here touches the network.
require('./helpers').setTestEnv();

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../src/services/agent/agent');
const { createApprovals } = require('../src/services/approvals');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const { ALL_TOOL_NAMES, getTool } = require('../src/services/agent/tools');
const { STEPS, isFixedStep, publicToolStep } = require('../src/services/agent/texts');

const M = 'MEETING-INDICATOR==';
const ON = { githubRepo: 'example-org/arlo', githubConnect: true, zoomDocs: true };
const ANA = { userId: 'user-ana', name: 'Ana Ruiz' }; // an owner
const CY = { userId: 'user-cy', name: 'Cy Young' }; // an owner too
const BEN = { userId: 'user-ben', name: 'Ben Okafor' }; // signed in, not an owner
const BEN_SPEAKING = { speakerId: '8', speakerLabel: 'Ben' };
const ANA_SPEAKING = { speakerId: '7', speakerLabel: 'Ana' };
const OWNERS = ['user-ana', 'user-cy'];
const LINK = 'https://us01docs.zoom.us/doc/SeCrEtDocId-771';
const NOTES = Object.freeze({
  summary: 'The Pelican launch moves to March.', decisions: ['Pelican ships in March'], actionItems: [], throughSeqNo: 1,
});
// What came with a request, a connector's answer or the notes: none of it may be in a public step, an indicator message or a log line
const OF_A_REQUEST = /James|Danny|Lunch|4217|\b7 minute|\b7 breakout|Quokka|Pelican|SeCrEtDocId|zoom\.us|checkout|Safari|pricing|user-|Ana|Ben|Cy\b/;

const deferred = () => {
  let resolve;
  const promise = new Promise((res) => { resolve = res; });
  return { promise, resolve };
};
const turn = () => new Promise((resolve) => { setImmediate(resolve); });

/** A request per tool that the tool table accepts: [what is typed or said, the arguments a model made of it]. */
const REQUESTS = {
  answer_from_meeting: ['When do we ship?', { question: 'When do we ship?' }],
  answer_general: ['What is the capital of France?', { question: 'What is the capital of France?' }],
  summarize_so_far: ['Summarize the meeting', {}],
  post_to_chat: ['Post Lunch at noon in the chat', { message: 'Lunch at noon' }],
  admit_from_waiting_room: ['Admit James', { name: 'James' }],
  share_notes: ['share the notes', {}],
  stop_sharing_notes: ['stop sharing the notes', {}],
  close_notes_for_everyone: ['close the notes for everyone', {}],
  invite_everyone: ['invite everyone to the notes', {}],
  open_notes_for_everyone: ['open the notes for everyone', {}],
  send_reaction: ['send a thumbs up', { reaction: 'thumbs_up' }],
  mute_participant: ['Mute Danny', { name: 'Danny' }],
  unmute_participant: ['Unmute Danny', { name: 'Danny' }],
  mute_everyone: ['mute everyone', {}],
  set_timer: ['set a 7 minute timer', { minutes: 7 }],
  extend_timer: ['add 7 minutes to the timer', { minutes: 7 }],
  stop_timer: ['stop the timer', {}],
  stop_screen_share: ['stop sharing my screen', {}],
  pause_arlo: ['pause Arlo', {}],
  resume_arlo: ['resume Arlo', {}],
  remove_arlo: ['remove Arlo', {}],
  create_breakout_rooms: ['create 7 breakout rooms', { count: 7 }],
  close_breakout_rooms: ['close the breakout rooms', {}],
  open_issue: ['open issue 4217', { number: 4217, share: true }],
  github_list_issues: ['show the open issues about checkout', { query: 'checkout' }],
  github_get_issue: ['what does issue 4217 say', { number: 4217 }],
  github_create_issue: ['file an issue: checkout fails on Safari', { title: 'Checkout fails on Safari', body: 'It fails on Safari.' }],
  zoom_save_notes: ['open the notes as a doc', { title: 'Roadmap sync Quokka', then: 'show' }],
  zoom_find_meetings: ['which meetings did I have about pricing', { query: 'pricing' }],
  zoom_meeting_summary: ['what did we decide about pricing last week', { query: 'pricing' }],
};
const NEVER_ON_THE_INDICATOR = ['send_reaction', 'set_timer', 'stop_timer', 'extend_timer', 'pause_arlo', 'resume_arlo', 'remove_arlo'];

function setup(options = {}) {
  let clock = Date.UTC(2026, 11, 4, 10, 0, 0);
  const timers = [];
  const now = () => clock;
  const schedule = (fn, ms) => {
    const timer = { fn, at: clock + ms, cancelled: false, done: false };
    timers.push(timer);
    return () => { timer.cancelled = true; };
  };
  const advance = (ms) => {
    clock += ms;
    for (const timer of [...timers]) {
      if (!timer.cancelled && !timer.done && timer.at <= clock) {
        timer.done = true;
        timer.fn();
      }
    }
  };
  const store = createMemoryMeetingStore({ now });
  store.appendSegment(M, { text: 'We ship on Friday.', speakerId: '7', speakerLabel: 'Ana' });
  store.setNotes(M, NOTES);
  // Anyone may ask, and the notes are shared: every tool has something to do
  store.setMeta(M, { whoCanAsk: 'anyone', notesShared: true });
  const t = {
    owners: [...OWNERS],
    choose: async () => ({ tool: 'answer_from_meeting', args: { question: 'When do we ship?' } }),
    hands: async () => ({ ok: true }),
    save: async ({ title }) => ({ ok: true, result: { kind: 'zoom_doc_created', title, url: LINK } }),
    // "Act on my voice" and whether the server knows who speaks: off unless a test says so
    voiceActs: false,
    // Everything the panels were told, in order: ['thinking' | 'indicator', ...the arguments as sent]
    told: [],
    thinking: [],
    indicator: [],
    approval: [],
    handed: [],
    logged: [],
  };
  const approvals = createApprovals({ now, schedule });
  const agent = createAgent({
    store,
    presence: {
      ownerUserIds: (meetingId) => (store.has(meetingId) ? [...t.owners] : []),
      isOwner: (meetingId, userId) => store.has(meetingId) && t.owners.includes(userId),
    },
    approvals,
    hands: {
      run: (meetingId, call) => { t.handed.push(call); return t.hands(call); },
      whoCan: () => [...t.owners],
    },
    choose: (input) => t.choose(input),
    answer: async () => 'On Friday.',
    answerGeneral: async () => ({ text: 'Paris.' }),
    answerPast: async () => 'You talked about pricing on Monday.',
    shareNotes: () => true,
    stopSharingNotes: () => true,
    speakerOwnerId: (meetingId, speaker) => (speaker && speaker.speakerId === '7' ? 'user-ana' : null),
    actsOnVoice: () => t.voiceActs,
    hasOwnerPanel: () => true,
    github: {
      isConnected: (userId) => t.owners.includes(userId),
      call: async (tool) => (tool === 'github_create_issue'
        ? { ok: true, result: { kind: 'github_issue_created', repo: ON.githubRepo, number: 5150, title: 'Checkout fails on Safari' } }
        : { ok: true, result: { kind: 'github_issues', repo: ON.githubRepo, issues: [] } }),
    },
    zoom: {
      hasDocsAccess: (userId) => t.owners.includes(userId),
      saveNotes: (input) => t.save(input),
      hasMeetingsAccess: (userId) => t.owners.includes(userId),
      call: async () => ({
        ok: true,
        result: { kind: 'zoom_past_meetings', meetings: [{ topic: 'Pelican pricing', startedAt: '2026-11-30T10:00:00Z', durationMinutes: 30, summary: 'Pricing stays.' }] },
      }),
    },
    send: {
      thinking: (...args) => { t.told.push(['thinking', ...args]); t.thinking.push(args); },
      indicator: (...args) => { t.told.push(['indicator', ...args]); t.indicator.push(args); },
      did: () => {},
      approval: (meetingId, userIds, data) => t.approval.push({ meetingId, userIds, data }),
      result: () => {},
      ...options.send,
    },
    toolOptions: ON,
    now,
    schedule,
    log: { log: (line) => t.logged.push(String(line)), warn: (line) => t.logged.push(String(line)) },
  });
  const picks = (tool, args = {}) => { t.choose = async () => ({ tool, args }); };
  const ask = (channel, name, askedBy) => {
    const [text, args] = REQUESTS[name];
    picks(name, args);
    return agent.handle(M, { text, channel, askedBy });
  };
  const approve = async (byUserId = 'user-ana') => {
    const outcome = approvals.answer(M, t.approval.at(-1).data.id, { byUserId, approve: true, done: true });
    await agent.whenIdle(M);
    return outcome;
  };
  return {
    t, agent, store, approvals, advance, picks, approve, ask,
    typed: (name, askedBy = ANA) => ask('panel', name, askedBy),
    said: (name, askedBy = BEN_SPEAKING) => ask('voice', name, askedBy),
    lastStatus: () => store.listActions(M).at(-1).status,
  };
}

/** What `arlo.indicator` must have been for one run of this tool from a typed request. */
function expectedIndicator(name) {
  const tool = getTool(name, ON);
  if (tool.changesMeeting !== true || NEVER_ON_THE_INDICATOR.includes(name)) return [];
  const on = (step) => [M, OWNERS, true, step];
  // Saving to Zoom Docs says its second half too
  if (name === 'zoom_save_notes') return [on(STEPS.savingToZoomDocs), on(STEPS.openingZoomDoc), [M, OWNERS, false]];
  return [on(publicToolStep(name)), [M, OWNERS, false]];
}

test('the table has a request for every tool, and each tool is switched on here', () => {
  assert.deepEqual(Object.keys(REQUESTS).sort(), [...ALL_TOOL_NAMES].sort());
  for (const name of ALL_TOOL_NAMES) assert.notEqual(getTool(name, ON), null, name);
});

test('typed by an owner: a tool that changes the meeting is on the indicator of every owner while it runs, and off after; anything else never', async () => {
  const shown = [];
  for (const name of ALL_TOOL_NAMES) {
    const s = setup();
    const res = await s.typed(name);
    if (res.status === 'waiting_approval') {
      // nothing while a tool was picked, and nothing while the sheet waits
      assert.deepEqual(s.t.indicator, [], name);
      await s.approve();
    } else {
      assert.ok(['done', 'answered'].includes(res.status), `${name}: ${res.status} ${res.code}`);
    }
    assert.equal(s.lastStatus(), 'done', name);
    assert.deepEqual(s.t.indicator, expectedIndicator(name), name);
    if (s.t.indicator.length > 0) shown.push(name);
    // nothing of the request, and nothing but a meeting, people, on, and a fixed sentence
    for (const [, , on, step] of s.t.indicator) {
      if (on) assert.equal(isFixedStep(step), true, name);
    }
    assert.equal(OF_A_REQUEST.test(JSON.stringify(s.t.indicator.map(([, , on, step]) => [on, step]))), false, name);
    assert.equal(OF_A_REQUEST.test(s.t.logged.join('\n')), false, `${name}: ${s.t.logged.join(' | ')}`);
    for (const step of Object.values(STEPS)) assert.equal(s.t.logged.join('\n').includes(step), false, name);
  }
  // the tools that showed: every one that changes the meeting but a reaction, the timer, and pausing, resuming or removing Arlo
  assert.deepEqual(shown, [
    'post_to_chat', 'admit_from_waiting_room', 'share_notes', 'stop_sharing_notes', 'close_notes_for_everyone', 'invite_everyone',
    'open_notes_for_everyone', 'mute_participant', 'unmute_participant', 'mute_everyone', 'stop_screen_share', 'create_breakout_rooms',
    'close_breakout_rooms', 'open_issue', 'zoom_save_notes',
  ]);
});

test('typed by an owner and run at once: on with the tool\'s step after the pick, off before the request is answered', async () => {
  for (const name of ['share_notes', 'post_to_chat', 'admit_from_waiting_room', 'mute_participant']) {
    const s = setup();
    const res = await s.typed(name, CY);
    assert.equal(res.status, 'done', name);
    assert.equal(s.t.approval.length, 0, name);
    // the typer's status line and the owners' indicator, in the order they were told
    assert.deepEqual(s.t.told.map(([kind, , userIds, on, detail]) => [kind, userIds, on, kind === 'thinking' ? detail && detail.step : detail]), [
      ['thinking', ['user-cy'], true, 'Working out what was asked'],
      ['indicator', OWNERS, true, publicToolStep(name)],
      ['thinking', ['user-cy'], true, { admit_from_waiting_room: 'Admitting James from the waiting room', mute_participant: 'Muting Danny' }[name] || publicToolStep(name)],
      ['indicator', OWNERS, false, undefined],
      ['thinking', ['user-cy'], false, undefined],
    ], name);
  }
});

test('typed by someone who is not an owner: nothing until an owner agreed, then on and off for every owner', async () => {
  for (const name of ['share_notes', 'mute_participant', 'summarize_so_far', 'set_timer']) {
    const s = setup();
    assert.equal((await s.typed(name, BEN)).status, name === 'summarize_so_far' ? 'answered' : 'waiting_approval', name);
    assert.deepEqual(s.t.indicator, [], name);
    if (name !== 'summarize_so_far') await s.approve('user-cy');
    assert.deepEqual(s.t.indicator, expectedIndicator(name), name);
    // the asker is not an owner: no status line anywhere, only the indicator
    assert.deepEqual(s.t.thinking.filter(([, userIds]) => userIds.length > 0), [], name);
  }
});

test('a sheet that is declined or runs out puts nothing on the indicator', async () => {
  const s = setup();
  assert.equal((await s.typed('mute_participant', BEN)).status, 'waiting_approval');
  s.approvals.answer(M, s.t.approval.at(-1).data.id, { byUserId: 'user-ana', approve: false });
  await s.agent.whenIdle(M);
  assert.equal((await s.typed('share_notes', BEN)).status, 'waiting_approval');
  s.advance(10 * 60 * 1000);
  await s.agent.whenIdle(M);
  assert.deepEqual(s.store.listActions(M).map((action) => action.status), ['declined', 'expired']);
  assert.deepEqual(s.t.indicator, []);
});

test('a spoken request never sends arlo.indicator: with the sheet, and when an owner\'s voice runs it at once', async () => {
  for (const voiceActs of [false, true]) {
    for (const name of ALL_TOOL_NAMES) {
      const s = setup();
      s.t.voiceActs = voiceActs;
      const res = await s.said(name, voiceActs ? ANA_SPEAKING : BEN_SPEAKING);
      if (res.status === 'waiting_approval') await s.approve();
      assert.equal(s.lastStatus(), 'done', `${name} ${voiceActs}: ${res.status} ${res.code}`);
      assert.deepEqual(s.t.indicator, [], name);
      // every owner has the step instead, and what everyone may read of it
      const steps = s.t.thinking.filter(([, , on]) => on);
      assert.ok(steps.length >= 3, name);
      for (const [, userIds, , detail] of steps) {
        assert.deepEqual(userIds, OWNERS, name);
        assert.equal(isFixedStep(detail.publicStep), true, name);
        assert.equal(OF_A_REQUEST.test(detail.publicStep), false, name);
      }
      assert.equal(steps.some(([, , , detail]) => detail.publicStep === publicToolStep(name)), true, name);
    }
  }
});

test('arlo.thinking carries the full step and beside it the step without its variable part', async () => {
  const on = (s) => s.t.thinking.filter(([, , told]) => told).map(([, , , detail]) => detail);
  const s = setup();
  assert.equal((await s.typed('admit_from_waiting_room')).status, 'done');
  assert.deepEqual(on(s), [
    { step: 'Working out what was asked', publicStep: 'Working out what was asked', channel: 'panel' },
    { step: 'Admitting James from the waiting room', publicStep: 'Admitting someone from the waiting room', channel: 'panel' },
  ]);
  // "off" carries nothing
  assert.deepEqual(s.t.thinking.at(-1), [M, ['user-ana'], false]);

  // spoken, with a name, a number and a length: after the approval the run says both
  const cases = [
    ['mute_participant', 'Muting Danny', 'Muting someone'],
    ['open_issue', 'Opening issue #4217', 'Opening an issue'],
    ['set_timer', 'Starting a 7 minute timer', 'Starting a timer'],
    ['stop_timer', 'Stopping the timer', 'Stopping the timer'],
  ];
  for (const [name, step, publicStep] of cases) {
    const v = setup();
    assert.equal((await v.said(name)).status, 'waiting_approval', name);
    assert.deepEqual(on(v), [
      { step: 'Heard a request', publicStep: 'Heard a request', channel: 'voice' },
      { step: 'Working out what was asked', publicStep: 'Working out what was asked', channel: 'voice' },
    ], name);
    await v.approve();
    assert.deepEqual(on(v).slice(2), [{ step, publicStep, channel: 'voice' }], name);
  }

  // a choice sheet: the option an owner pressed starts with that tool's two steps
  const c = setup();
  c.t.choose = async () => ({ tool: 'stop_screen_share', args: {}, also: [{ tool: 'stop_timer', args: {} }] });
  assert.equal((await c.agent.handle(M, { text: 'stop that', channel: 'voice', askedBy: BEN_SPEAKING })).status, 'waiting_approval');
  assert.equal(c.t.approval.at(-1).data.kind, 'agent_choice');
  c.approvals.answer(M, c.t.approval.at(-1).data.id, { byUserId: 'user-ana', approve: true, done: true, option: '0' });
  await c.agent.whenIdle(M);
  assert.deepEqual(on(c).at(-1), { step: 'Stopping the screen share', publicStep: 'Stopping the screen share', channel: 'voice' });
  assert.deepEqual(c.t.indicator, []);
});

test('a typed choice: the option an owner pressed is on the indicator while it runs, unless it is the timer', async () => {
  for (const [option, expected] of [['0', [[M, OWNERS, true, 'Stopping the screen share'], [M, OWNERS, false]]], ['1', []]]) {
    const s = setup();
    s.t.choose = async () => ({ tool: 'stop_screen_share', args: {}, also: [{ tool: 'stop_timer', args: {} }] });
    assert.equal((await s.agent.handle(M, { text: 'stop that', channel: 'panel', askedBy: ANA })).status, 'waiting_approval');
    assert.equal(s.t.approval.at(-1).data.kind, 'agent_choice');
    assert.deepEqual(s.t.indicator, []);
    s.approvals.answer(M, s.t.approval.at(-1).data.id, { byUserId: 'user-ana', approve: true, done: true, option });
    await s.agent.whenIdle(M);
    assert.deepEqual(s.store.listActions(M).map((action) => [action.tool, action.status]), [[option === '0' ? 'stop_screen_share' : 'stop_timer', 'done']]);
    assert.deepEqual(s.t.indicator, expected, option);
  }
});

test('every owner who got "on" gets "off": when the panel fails, throws, answers nonsense or never answers', async () => {
  const endings = {
    refused: async () => ({ ok: false, code: 'failed' }),
    nonsense: async () => 'done!',
    thrown: async () => { throw new Error('boom'); },
    'thrown at once': () => { throw new Error('boom'); },
  };
  for (const [how, hands] of Object.entries(endings)) {
    const s = setup();
    s.t.hands = hands;
    const res = await s.typed('mute_participant');
    assert.equal(res.status, 'failed', how);
    assert.deepEqual(s.t.indicator, [[M, OWNERS, true, 'Muting someone'], [M, OWNERS, false]], how);
  }

  // no answer in time
  const s = setup();
  s.t.hands = () => new Promise(() => {});
  const asking = s.typed('mute_participant');
  await turn();
  await turn();
  assert.deepEqual(s.t.indicator, [[M, OWNERS, true, 'Muting someone']]);
  s.advance(20000);
  const res = await asking;
  assert.deepEqual([res.status, res.code], ['failed', 'timeout']);
  assert.deepEqual(s.t.indicator, [[M, OWNERS, true, 'Muting someone'], [M, OWNERS, false]]);
});

test('the meeting is forgotten while the tool runs: "off" at once, to the owners who were told, and nothing after', async () => {
  const s = setup();
  const waits = deferred();
  s.t.hands = () => waits.promise;
  const asking = s.typed('mute_participant');
  await turn();
  await turn();
  assert.deepEqual(s.t.indicator, [[M, OWNERS, true, 'Muting someone']]);
  // someone stopped being an owner meanwhile: "off" still goes to everyone who got "on"
  s.t.owners = ['user-ana'];
  s.store.deleteMeeting(M);
  s.agent.forget(M);
  assert.deepEqual(s.t.indicator, [[M, OWNERS, true, 'Muting someone'], [M, OWNERS, false]]);
  waits.resolve({ ok: true });
  assert.equal((await asking).status, 'refused');
  await turn();
  assert.equal(s.t.indicator.length, 2);
  // forgetting a meeting that shows nothing sends nothing
  const idle = setup();
  await idle.typed('answer_from_meeting');
  idle.agent.forget(M);
  assert.deepEqual(idle.t.indicator, []);
});

test('a send that throws, or none at all, changes nothing of what is done', async () => {
  const throwing = setup({ send: { indicator: () => { throw new Error('socket'); }, thinking: () => { throw new Error('socket'); } } });
  assert.equal((await throwing.typed('share_notes')).status, 'done');
  const none = setup({ send: { indicator: undefined } });
  assert.equal((await none.typed('share_notes')).status, 'done');
  assert.equal((await none.typed('zoom_save_notes')).status, 'waiting_approval');
  await none.approve();
  assert.equal(none.lastStatus(), 'done');
});

test('the message is a meeting, the owners, on and one fixed sentence: no asker, channel, label or argument', async () => {
  const s = setup();
  await s.typed('admit_from_waiting_room', CY);
  assert.equal(s.t.indicator.length, 2);
  const [on, off] = s.t.indicator;
  assert.deepEqual(on, [M, OWNERS, true, 'Admitting someone from the waiting room']);
  assert.equal(on.length, 4);
  assert.deepEqual(off, [M, OWNERS, false]);
  assert.equal(off.length, 3);
  // the owners as they were when it went on, not the typer alone
  assert.notDeepEqual(on[1], ['user-cy']);
});

// --- saving to Zoom Docs: two halves ---

test('saving to Zoom Docs says its second half: opening the doc, or posting its link', async () => {
  const steps = (s) => s.t.thinking.filter(([, , on]) => on).map(([, userIds, , detail]) => [userIds, detail.step, detail.publicStep]);
  for (const [then, second] of [['show', 'Opening the Zoom Doc'], ['chat', 'Posting the notes link to the chat']]) {
    // spoken: every owner's panel is told, and so is the indicator through `publicStep`
    const s = setup();
    s.picks('zoom_save_notes', { title: 'Roadmap sync Quokka', then });
    assert.equal((await s.agent.handle(M, { text: 'Arlo, save the notes as a doc', channel: 'voice', askedBy: BEN_SPEAKING })).status, 'waiting_approval');
    const before = steps(s).length;
    // the second step is set after Zoom answered and before the panel is asked
    const order = [];
    s.t.save = async ({ title }) => { order.push(`save:${steps(s).at(-1)[1]}`); return { ok: true, result: { kind: 'zoom_doc_created', title, url: LINK } }; };
    s.t.hands = async (call) => { order.push(`hand:${call.tool}:${steps(s).at(-1)[1]}`); return { ok: true }; };
    await s.approve();
    assert.equal(s.lastStatus(), 'done', then);
    assert.deepEqual(steps(s).slice(before), [
      [OWNERS, 'Saving the notes to Zoom Docs', 'Saving the notes to Zoom Docs'],
      [OWNERS, second, second],
    ], then);
    assert.deepEqual(order, ['save:Saving the notes to Zoom Docs', `hand:${then === 'show' ? 'open_doc' : 'post_to_chat'}:${second}`], then);
    assert.deepEqual(s.t.indicator, [], then);
    assert.equal(OF_A_REQUEST.test(`${JSON.stringify(steps(s).map(([, step, pub]) => [step, pub]))} ${s.t.logged.join('\n')}`), false, then);

    // typed: the indicator of every owner follows the two halves
    const typed = setup();
    typed.picks('zoom_save_notes', { title: 'Roadmap sync Quokka', then });
    assert.equal((await typed.agent.handle(M, { text: 'save the notes as a doc', channel: 'panel', askedBy: ANA })).status, 'waiting_approval');
    await typed.approve();
    assert.deepEqual(typed.t.indicator, [[M, OWNERS, true, 'Saving the notes to Zoom Docs'], [M, OWNERS, true, second], [M, OWNERS, false]], then);
  }
});

test('a document that was not created never says its second half, and the indicator still goes off', async () => {
  const failures = {
    refused: async () => ({ ok: false, code: 'forbidden' }),
    thrown: async () => { throw new Error('boom'); },
    'a link that is not Zoom\'s': async ({ title }) => ({ ok: true, result: { kind: 'zoom_doc_created', title, url: 'https://example.test/doc' } }),
  };
  for (const [how, save] of Object.entries(failures)) {
    const s = setup();
    s.t.save = save;
    assert.equal((await s.typed('zoom_save_notes')).status, 'waiting_approval', how);
    await s.approve();
    assert.equal(s.lastStatus(), 'failed', how);
    assert.deepEqual(s.t.indicator, [[M, OWNERS, true, 'Saving the notes to Zoom Docs'], [M, OWNERS, false]], how);
    assert.equal(s.t.handed.length, 0, how);
  }
  // created, and the second half failed: it was said, and "off" follows
  const half = setup();
  half.t.hands = async () => ({ ok: false, code: 'failed' });
  await half.typed('zoom_save_notes');
  await half.approve();
  assert.equal(half.lastStatus(), 'failed');
  assert.deepEqual(half.t.indicator.map(([, , on, step]) => [on, step]), [[true, 'Saving the notes to Zoom Docs'], [true, 'Opening the Zoom Doc'], [false, undefined]]);
});

// --- found in review (2026-12-04) --------------------------------------------------------

test('a typed "summary in the chat": while the text an owner agreed to is posted, every owner\'s indicator says so; a spoken one sends no arlo.indicator', async () => {
  const s = setup();
  s.picks('summarize_so_far', { post: true });
  assert.equal((await s.agent.handle(M, { text: 'put a summary in the chat', channel: 'panel', askedBy: ANA })).status, 'waiting_approval');
  // written and shown on the sheet: nothing changes in the meeting yet
  assert.deepEqual(s.t.indicator, []);
  await s.approve();
  assert.deepEqual(s.t.indicator, [[M, OWNERS, true, STEPS.posting], [M, OWNERS, false]]);
  assert.equal(s.t.handed.at(-1).tool, 'post_to_chat');

  const spoken = setup();
  spoken.picks('summarize_so_far', { post: true });
  await spoken.agent.handle(M, { text: 'put a summary in the chat', channel: 'voice', askedBy: BEN_SPEAKING });
  await spoken.approve();
  assert.deepEqual(spoken.t.indicator, []);
});
