// Meeting controls, the rest of stage 1: unmute one person, mute everyone,
// add time to the timer, pause / resume / remove Arlo, create and close
// breakout rooms, and a reaction that an owner's own voice sends without the
// sheet. The table, the checks on a model's call, the words that run a typed
// request at once, the sentences, and what is handed to whose panel.
// Models and panels are the tests'. Nothing here touches the network.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9' });
delete process.env.WEB_SEARCH_ENABLED;
delete process.env.GITHUB_DEFAULT_REPO;

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../src/services/agent/agent');
const { createApprovals } = require('../src/services/approvals');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const { createSpeakerMatch } = require('../src/services/agent/speakerMatch');
const {
  listTools, getTool, validateToolCall, applies, PANEL_TOOL_NAMES, HOST_TOOL_NAMES,
} = require('../src/services/agent/tools');
const { typedRequestCovers, spokenSendsReaction } = require('../src/services/agent/policy');
const {
  TOOL_TEXTS, STEPS, FIXED_STEPS, toolStep, publicToolStep, indicatorToolStep, isFixedStep, noHands, choiceLabel, failedReply, notRunning,
  NEEDS_HOST_PANEL, ROOMS_NOT_OPENED,
} = require('../src/services/agent/texts');
const { readHandsAnnouncement, createHands, RESULT_CODES, handNames } = require('../src/services/agent/hands');
const { buildState, isStateLine, LAST_DID } = require('../src/services/agent/meetingState');

const NEW = ['unmute_participant', 'mute_everyone', 'extend_timer', 'pause_arlo', 'resume_arlo', 'remove_arlo', 'create_breakout_rooms', 'close_breakout_rooms'];
const HOSTS_ONLY = ['unmute_participant', 'mute_everyone', 'create_breakout_rooms', 'close_breakout_rooms'];
const ARLO_TOOLS = ['pause_arlo', 'resume_arlo', 'remove_arlo'];
const NO_ARGS = ['mute_everyone', 'pause_arlo', 'resume_arlo', 'remove_arlo', 'close_breakout_rooms'];
const OWN_STREAM = 'Only someone whose own Arlo is transcribing can do that, from their panel.';

const M = 'MEETING-CONTROLS==';
const ANA_SPEAKING = { speakerId: '16778240', speakerLabel: 'Renamed' };
const CY_SPEAKING = { speakerId: '16779999', speakerLabel: 'Cy' };
const BEN_SPEAKING = { speakerId: '8', speakerLabel: 'Ana Ruiz' }; // Ana's name, another id: not her

function setup() {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'We ship on Friday.', speakerId: '7', speakerLabel: 'Ana' });
  store.setIdentity(M, 'user-ana', { participantId: '16778240', screenName: 'Ana Ruiz' });
  store.setIdentity(M, 'user-cy', { participantId: '16779999', screenName: 'Cy' });
  const t = {
    owners: ['user-ana', 'user-cy'],
    voiceOff: [],
    // tool name -> the owners whose panel cannot run it (no host, or did not announce it)
    cannot: {},
    // what the panel reports
    report: () => ({ ok: true }),
    choose: async () => ({ tool: 'none', why: 'no_call' }),
    handed: [], approval: [], results: [], did: [], logged: [], thinking: [], indicator: [],
  };
  const able = (tool) => t.owners.filter((id) => !(t.cannot[tool] || []).includes(id));
  const approvals = createApprovals({ onClosed: () => {} });
  const agent = createAgent({
    store,
    presence: {
      ownerUserIds: (meetingId) => (store.has(meetingId) ? [...t.owners] : []),
      isOwner: (meetingId, userId) => store.has(meetingId) && t.owners.includes(userId),
    },
    approvals,
    hands: {
      run: (meetingId, call) => {
        if (!able(call.tool).includes(call.userId)) return { ok: false, code: 'no_hands' };
        t.handed.push(call);
        return t.report(call);
      },
      whoCan: (meetingId, tool) => able(tool),
    },
    choose: (input) => t.choose(input),
    answer: () => 'On Friday.',
    shareNotes: () => true,
    stopSharingNotes: () => true,
    hasOwnerPanel: () => true,
    speakerOwnerId: createSpeakerMatch({ store }),
    actsOnVoice: (userId) => !t.voiceOff.includes(userId),
    send: {
      thinking: (meetingId, userIds, on, data) => t.thinking.push({ userIds, on, ...data }),
      indicator: (meetingId, userIds, on, step) => t.indicator.push({ on, step }),
      did: (meetingId, action, audience) => t.did.push({ action, audience }),
      approval: (meetingId, userIds, data) => t.approval.push({ userIds, data }),
      result: (meetingId, userId, data) => t.results.push({ userId, ...data }),
    },
    log: { log: (line) => t.logged.push(String(line)), warn: (line) => t.logged.push(String(line)) },
  });
  const sheet = () => t.approval.at(-1).data;
  return {
    t,
    agent,
    store,
    approvals,
    sheet,
    said: (text, askedBy = ANA_SPEAKING) => agent.handle(M, { text, channel: 'voice', askedBy }),
    typed: (text, userId = 'user-ana') => agent.handle(M, { text, channel: 'panel', askedBy: { userId, name: 'Ana Ruiz' } }),
    picks: (tool, args = {}, also) => { t.choose = async () => ({ tool, args, ...(also && { also }) }); },
    agree: async (byUserId = 'user-ana', option) => {
      const outcome = approvals.answer(M, sheet().id, {
        byUserId, approve: true, done: true, ...(option !== undefined && { option }),
      });
      // the approved run is a turn of its own
      await agent.whenIdle(M);
      return outcome;
    },
    labels: () => store.listActions(M).map((action) => [action.tool, action.status, action.label]),
  };
}

// --- the table -----------------------------------------------------------------------

test('the eight tools are in every deployment\'s table: a panel\'s, they change the meeting, and their shape is exact', () => {
  const shape = (name) => {
    const tool = getTool(name);
    return [tool.runs, tool.changesMeeting, tool.needsHost === true, tool.spoken === true, Object.keys(tool.parameters.properties), tool.parameters.required, tool.connector];
  };
  assert.deepEqual(shape('unmute_participant'), ['panel', true, true, false, ['name'], ['name'], undefined]);
  assert.deepEqual(shape('mute_everyone'), ['panel', true, true, false, [], [], undefined]);
  assert.deepEqual(shape('extend_timer'), ['panel', true, false, true, ['minutes'], ['minutes'], undefined]);
  assert.deepEqual(shape('pause_arlo'), ['panel', true, false, true, [], [], undefined]);
  assert.deepEqual(shape('resume_arlo'), ['panel', true, false, false, [], [], undefined]);
  assert.deepEqual(shape('remove_arlo'), ['panel', true, false, false, [], [], undefined]);
  assert.deepEqual(shape('create_breakout_rooms'), ['panel', true, true, false, ['count'], ['count'], undefined]);
  assert.deepEqual(shape('close_breakout_rooms'), ['panel', true, true, false, [], [], undefined]);
  const minutes = getTool('extend_timer').parameters.properties.minutes;
  assert.deepEqual([minutes.type, minutes.minimum, minutes.maximum], ['integer', 1, 60]);
  const count = getTool('create_breakout_rooms').parameters.properties.count;
  assert.deepEqual([count.type, count.minimum, count.maximum], ['integer', 1, 50]);
  assert.deepEqual(getTool('unmute_participant').parameters.properties.name.maxLength, 100);
  for (const name of NEW) {
    assert.equal(PANEL_TOOL_NAMES.includes(name), true, name);
    assert.equal(HOST_TOOL_NAMES.includes(name), HOSTS_ONLY.includes(name), name);
    assert.equal(getTool(name).parameters.additionalProperties, false, name);
    assert.equal(getTool(name).description.length > 40, true, name);
  }
  assert.deepEqual([...HOST_TOOL_NAMES].sort(), ['admit_from_waiting_room', ...HOSTS_ONLY, 'mute_participant'].sort());
  assert.deepEqual([...NEEDS_HOST_PANEL].sort(), [...HOST_TOOL_NAMES].sort());
  // each behind the tool it is nearest to
  const names = listTools().map((tool) => tool.name);
  const after = (name) => names[names.indexOf(name) + 1];
  assert.deepEqual(
    [after('mute_participant'), after('unmute_participant'), after('set_timer'), after('extend_timer')],
    ['unmute_participant', 'mute_everyone', 'extend_timer', 'stop_timer'],
  );
  // nineteen tools of the panel now
  assert.equal(PANEL_TOOL_NAMES.length, 19);
  // the old tool no longer says that nothing unmutes
  assert.equal(/can never unmute/.test(getTool('mute_participant').description), false);
});

test('each description names its neighbours, so the model that picks can tell them apart', () => {
  const says = (name, pattern) => assert.match(getTool(name).description, pattern, name);
  says('mute_participant', /unmut/i);
  says('mute_participant', /everyone/i);
  says('unmute_participant', /not for muting/i);
  says('mute_everyone', /one (named )?person/i);
  says('set_timer', /add/i);
  says('extend_timer', /Applies while a timer runs/);
  says('extend_timer', /new timer/i);
  says('pause_arlo', /timer/i);
  says('pause_arlo', /shar/i);
  says('pause_arlo', /remov/i);
  says('remove_arlo', /paus/i);
  says('resume_arlo', /paused/i);
  says('close_breakout_rooms', /bring/i);
  says('create_breakout_rooms', /how many/i);
});

test('extend_timer applies as stop_timer does: yes while a timer is known to run, otherwise maybe, never no', () => {
  const facts = (timerRunning) => ({ notesShared: false, collaborate: false, sharingScreen: false, sharingArlo: false, timerRunning });
  assert.equal(applies(getTool('extend_timer'), facts(true)), 'yes');
  assert.equal(applies(getTool('extend_timer'), facts(false)), 'maybe');
  assert.equal(applies(getTool('extend_timer'), facts(null)), 'maybe');
  assert.equal(applies(getTool('extend_timer'), null), 'maybe');
  for (const name of NEW.filter((one) => one !== 'extend_timer')) assert.equal(applies(getTool(name), facts(true)), 'open', name);
});

// --- a model's call ----------------------------------------------------------------------

test('a call of extend_timer: whole minutes from 1 to 60; of create_breakout_rooms: a whole count from 1 to 50', () => {
  for (const minutes of [1, 2, 30, 60]) assert.deepEqual(validateToolCall('extend_timer', { minutes }), { ok: true, args: { minutes } });
  assert.deepEqual(validateToolCall('extend_timer', { minutes: '5' }), { ok: true, args: { minutes: 5 } });
  for (const count of [1, 4, 50]) assert.deepEqual(validateToolCall('create_breakout_rooms', { count }), { ok: true, args: { count } });
  assert.deepEqual(validateToolCall('create_breakout_rooms', { count: '4' }), { ok: true, args: { count: 4 } });
  const hostile = [
    0, -1, 5.5, 1e3, NaN, Infinity, '5.5', 'four', '', ' 4', '4 ', '04', '0', '1e1', '+4', '-4', '4 rooms', '٤', true, null, undefined, [4], { value: 4 },
    'https://evil.example/4', '4; drop',
  ];
  for (const value of [...hostile, 61, '61', 120]) {
    assert.deepEqual(validateToolCall('extend_timer', { minutes: value }), { ok: false }, `minutes ${JSON.stringify(value) ?? String(value)}`);
  }
  for (const value of [...hostile, 51, '51', 100]) {
    assert.deepEqual(validateToolCall('create_breakout_rooms', { count: value }), { ok: false }, `count ${JSON.stringify(value) ?? String(value)}`);
  }
  for (const args of [{}, { minutes: 5, sound: true }, { seconds: 300 }, { count: 4 }, null, [5]]) assert.deepEqual(validateToolCall('extend_timer', args), { ok: false }, JSON.stringify(args));
  for (const args of [{}, { count: 4, names: ['A'] }, { count: 4, assign: 'manually' }, { numberOfRooms: 4 }, { minutes: 4 }, null, [4]]) {
    assert.deepEqual(validateToolCall('create_breakout_rooms', args), { ok: false }, JSON.stringify(args));
  }
});

test('a call of unmute_participant takes a name as muting does; the tools without arguments take none', () => {
  assert.deepEqual(validateToolCall('unmute_participant', { name: '  Ben Okafor ' }), validateToolCall('mute_participant', { name: '  Ben Okafor ' }));
  assert.deepEqual(validateToolCall('unmute_participant', { name: 'Ben Okafor' }), { ok: true, args: { name: 'Ben Okafor' } });
  for (const name of ['', '   ', '...', 'x'.repeat(101), 'Ben‮Okafor', 'Ben\nOkafor', 5, null, undefined, ['Ben'], { first: 'Ben' }]) {
    assert.deepEqual(validateToolCall('unmute_participant', { name }), { ok: false }, JSON.stringify(name));
    assert.deepEqual(validateToolCall('mute_participant', { name }), { ok: false }, JSON.stringify(name));
  }
  for (const args of [{}, { name: 'Ben', all: true }, { participantUUID: 'x' }, null, []]) assert.deepEqual(validateToolCall('unmute_participant', args), { ok: false }, JSON.stringify(args));
  for (const name of NO_ARGS) {
    assert.deepEqual(validateToolCall(name, {}), { ok: true, args: {} }, name);
    for (const args of [{ all: true }, { name: 'Ben' }, { except: 'Ben' }, { minutes: 5 }, null, 'now', []]) assert.deepEqual(validateToolCall(name, args), { ok: false }, `${name} ${JSON.stringify(args)}`);
  }
});

// --- the sentences -----------------------------------------------------------------------

test('the sheet, the record and the typed answer of each tool, word for word', () => {
  const all = (name, args) => {
    const texts = TOOL_TEXTS[name];
    return [texts.question(args), texts.primary(args), texts.asked(args), texts.done(args), texts.reply(args)];
  };
  assert.deepEqual(all('unmute_participant', { name: 'Ben' }), [
    'Ask Ben to unmute?', 'Ask to unmute', 'Asked to unmute a participant', 'Asked a participant to unmute', 'Done: asked Ben to unmute.',
  ]);
  assert.deepEqual(all('mute_everyone', {}), [
    'Mute everyone in the meeting?', 'Mute everyone', 'Asked to mute everyone', 'Muted everyone', 'Done: muted everyone.',
  ]);
  assert.deepEqual(all('extend_timer', { minutes: 5 }), [
    'Add 5 minutes to the timer?', 'Add time', 'Asked to add time to the timer', 'Added time to the timer', 'Done: added 5 minutes to the timer.',
  ]);
  assert.equal(TOOL_TEXTS.extend_timer.question({ minutes: 1 }), 'Add 1 minute to the timer?');
  assert.equal(TOOL_TEXTS.extend_timer.reply({ minutes: 1 }), 'Done: added 1 minute to the timer.');
  assert.deepEqual(all('pause_arlo', {}), [
    'Pause your Arlo? It stops listening to your stream until you resume it from the Arlo panel.', 'Pause', 'Asked to pause Arlo', 'Paused their Arlo', 'Done: paused your Arlo.',
  ]);
  assert.deepEqual(all('resume_arlo', {}), ['Resume your Arlo?', 'Resume', 'Asked to resume Arlo', 'Resumed their Arlo', 'Done: resumed your Arlo.']);
  assert.deepEqual(all('remove_arlo', {}), [
    'Remove your Arlo from this meeting? Your transcript stops.', 'Remove Arlo', 'Asked to remove Arlo', 'Removed their Arlo', 'Done: removed your Arlo.',
  ]);
  assert.deepEqual(all('create_breakout_rooms', { count: 4 }), [
    'Create 4 breakout rooms and open them? Any rooms that exist are replaced. People are assigned automatically.', 'Create rooms',
    'Asked to create breakout rooms', 'Created breakout rooms', 'Done: created 4 breakout rooms and opened them.',
  ]);
  assert.equal(
    TOOL_TEXTS.create_breakout_rooms.question({ count: 1 }),
    'Create 1 breakout room and open it? Any rooms that exist are replaced. People are assigned automatically.',
  );
  assert.deepEqual(all('close_breakout_rooms', {}), [
    'Close the breakout rooms and bring everyone back?', 'Close rooms', 'Asked to close the breakout rooms', 'Closed the breakout rooms', 'Done: closed the breakout rooms.',
  ]);
  // an amount that is not the tool table's is in no sentence
  for (const args of [null, {}, { minutes: '5' }, { minutes: 5.5 }, { minutes: 0 }, { minutes: 61 }, { minutes: 'Buy now' }]) {
    assert.equal(TOOL_TEXTS.extend_timer.question(args), 'Add time to the timer?', JSON.stringify(args));
    assert.equal(TOOL_TEXTS.extend_timer.reply(args), 'Done: added time to the timer.', JSON.stringify(args));
  }
  for (const args of [null, {}, { count: '4' }, { count: 4.5 }, { count: 0 }, { count: 51 }, { count: 'Buy now' }]) {
    assert.equal(TOOL_TEXTS.create_breakout_rooms.question(args), 'Create breakout rooms and open them? Any rooms that exist are replaced. People are assigned automatically.', JSON.stringify(args));
    assert.equal(TOOL_TEXTS.create_breakout_rooms.reply(args), 'Done: created breakout rooms and opened them.', JSON.stringify(args));
  }
});

test('no name, number or count is in a record label of the eight tools, whatever the arguments', () => {
  const loud = { name: 'Ben Okafor', minutes: 7, count: 9 };
  for (const name of NEW) {
    for (const label of [TOOL_TEXTS[name].asked(loud), TOOL_TEXTS[name].done(loud)]) {
      assert.equal(/Ben|Okafor|\d|undefined|null/.test(label), false, `${name}: ${label}`);
    }
  }
});

test('the fixed steps are 31 sentences: the 23 there were and one per new tool; four of the new tools put none on the indicator', () => {
  assert.deepEqual(FIXED_STEPS, [
    'Heard a request', 'Working out what was asked', 'Writing an answer', 'Writing a summary', 'Posting to the meeting chat', 'Sharing the notes with everyone',
    'Admitting someone from the waiting room', 'Inviting everyone to open Arlo', 'Opening the notes for everyone', 'Sending a reaction', 'Muting someone',
    'Opening an issue', 'Looking at GitHub issues', 'Creating a GitHub issue', 'Starting a timer', 'Stopping the timer', 'Saving the notes to Zoom Docs',
    'Opening the Zoom Doc', 'Posting the notes link to the chat', 'Looking at past meetings', 'Ending note sharing', 'Stopping the screen share',
    'Closing the notes for everyone',
    'Asking someone to unmute', 'Muting everyone', 'Adding time to the timer', 'Pausing Arlo', 'Resuming Arlo', 'Removing Arlo', 'Creating breakout rooms',
    'Closing the breakout rooms',
  ]);
  assert.equal(FIXED_STEPS.length, 31);
  assert.equal(Object.values(STEPS).length, 31);
  const expected = {
    unmute_participant: 'Asking someone to unmute',
    mute_everyone: 'Muting everyone',
    extend_timer: 'Adding time to the timer',
    pause_arlo: 'Pausing Arlo',
    resume_arlo: 'Resuming Arlo',
    remove_arlo: 'Removing Arlo',
    create_breakout_rooms: 'Creating breakout rooms',
    close_breakout_rooms: 'Closing the breakout rooms',
  };
  const loud = { name: 'Ben Okafor', minutes: 7, count: 9 };
  for (const name of NEW) {
    assert.equal(publicToolStep(name, loud), expected[name], name);
    assert.equal(isFixedStep(publicToolStep(name)), true, name);
    const none = ['extend_timer', 'pause_arlo', 'resume_arlo', 'remove_arlo'].includes(name);
    assert.equal(indicatorToolStep(name), none ? null : expected[name], name);
    // the status line's step: only the unmute carries anything of the request, the name
    if (name !== 'unmute_participant') assert.equal(toolStep(name, loud), expected[name], name);
  }
  assert.equal(toolStep('unmute_participant', { name: 'Ben' }), 'Asking Ben to unmute');
  for (const args of [null, undefined, {}, { name: '...' }, { name: 5 }]) assert.equal(toolStep('unmute_participant', args), 'Asking someone to unmute');
  assert.equal(toolStep('unmute_participant', { name: 'D'.repeat(500) }), `Asking ${'D'.repeat(60)} to unmute`);
});

test('what is said when no panel can do it, when nothing runs, and when the rooms were created and not opened', () => {
  for (const name of HOSTS_ONLY) assert.equal(noHands(name), 'Arlo needs the host\'s panel for that.', name);
  for (const name of ARLO_TOOLS) assert.equal(noHands(name), OWN_STREAM, name);
  assert.equal(noHands('extend_timer'), 'Open Arlo to let it do that.');
  // the server cannot know that no timer runs: another owner's panel, or a reloaded one, may have started it
  assert.deepEqual(notRunning('extend_timer'), {
    reply: 'I couldn\'t add time: no timer was started from your Arlo panel.', label: 'Asked to add time to the timer. That panel has no timer.',
  });
  assert.deepEqual(notRunning('close_breakout_rooms'), { reply: 'The breakout rooms aren\'t open.', label: 'Asked to close the breakout rooms. They aren\'t open.' });
  assert.equal(failedReply('extend_timer', 'not_running', { minutes: 5 }), 'I couldn\'t add time: no timer was started from your Arlo panel.');
  assert.equal(failedReply('close_breakout_rooms', 'not_running', {}), 'The breakout rooms aren\'t open.');
  assert.equal(ROOMS_NOT_OPENED, 'Created the rooms. Couldn\'t open them.');
  assert.equal(failedReply('create_breakout_rooms', 'not_opened', { count: 4 }), ROOMS_NOT_OPENED);
  assert.equal(failedReply('unmute_participant', 'not_found', { name: 'Ben' }), 'I couldn\'t find Ben in the meeting.');
  assert.equal(failedReply('unmute_participant', 'several_match', { name: 'Ben' }), 'Several people in the meeting match Ben. Ask again with the full name.');
});

test('three of the eight can be a button on a choice sheet, and removing Arlo is never one', () => {
  assert.equal(choiceLabel('mute_everyone'), 'Mute everyone');
  assert.equal(choiceLabel('pause_arlo'), 'Pause Arlo');
  assert.equal(choiceLabel('close_breakout_rooms'), 'Close the breakout rooms');
  for (const name of ['unmute_participant', 'extend_timer', 'resume_arlo', 'remove_arlo', 'create_breakout_rooms']) assert.equal(choiceLabel(name), null, name);
});

test('the last thing Arlo did has a sentence for five of them, without an argument', () => {
  assert.deepEqual(
    ['mute_everyone', 'pause_arlo', 'create_breakout_rooms', 'close_breakout_rooms', 'extend_timer'].map((name) => LAST_DID[name]),
    ['Muted everyone', 'Paused one person\'s Arlo', 'Opened breakout rooms', 'Closed the breakout rooms', 'Added time to the timer'],
  );
  for (const name of ['unmute_participant', 'resume_arlo', 'remove_arlo']) assert.equal(Object.prototype.hasOwnProperty.call(LAST_DID, name), false, name);
  const { lines } = buildState({ notesShared: false, panels: [], lastAction: { tool: 'create_breakout_rooms', at: 1000 }, now: 61_000 });
  assert.equal(lines.includes('The last thing Arlo did: Opened breakout rooms, 1 minute ago.'), true);
  assert.equal(isStateLine('The last thing Arlo did: Muted everyone, less than a minute ago.'), true);
  assert.equal(isStateLine('The last thing Arlo did: Muted Ben, less than a minute ago.'), false);
});

// --- the words that run a typed request at once ----------------------------------------------

test('"mute everyone", "mute all", "mute everybody" and nothing else is an owner\'s own request to mute everyone', () => {
  const covers = (typed) => typedRequestCovers(typed, 'mute_everyone', {});
  for (const typed of ['mute everyone', 'Mute all', 'mute everybody', 'Arlo, mute everyone please', 'can you mute everyone?', 'Hey Arlo, could you please mute all.', 'ｍｕｔｅ everyone']) {
    assert.equal(covers(typed), true, typed);
  }
  for (const typed of [
    'mute everyone except Ben', 'mute everyone but me', 'unmute everyone', 'un­mute everyone', 'don\'t mute everyone', 'dont mute everyone', 'mute everyone?',
    'should I mute everyone?', 'mute everyone in five minutes', 'mute everyone and Ben', 'mute', 'mute them all', 'mute all notifications', 'is everyone muted',
    'mute everyone else', 'never mute everyone', 'mute Ben',
  ]) assert.equal(covers(typed), false, typed);
  assert.equal(typedRequestCovers('mute everyone', 'mute_everyone', null), false);
});

test('"unmute <name>" and nothing else is an owner\'s own request to unmute; muting and unmuting never cover each other', () => {
  const covers = (typed, name, tool = 'unmute_participant') => typedRequestCovers(typed, tool, { name });
  for (const [typed, name] of [
    ['unmute Ben', 'Ben'], ['Unmute Danny Lee', 'Danny Lee'], ['Arlo, unmute Ben please', 'Ben'], ['could you unmute Ben?', 'Ben'], ['ｕｎｍｕｔｅ Ben.', 'Ben'],
  ]) assert.equal(covers(typed, name), true, typed);
  for (const [typed, name] of [
    ['unmute Danny Lee', 'Danny'], ['unmute Danny', 'Danny Lee'], ['mute Ben', 'Ben'], ['don\'t unmute Ben', 'Ben'], ['unmute Ben and Sam', 'Ben'],
    ['unmute everyone except Ben', 'Ben'], ['is Ben unmuted?', 'Ben'], ['unmute Ben?', 'Ben'], ['unmute Ben in a minute', 'Ben'], ['unmute', ''], ['unmute Ben', 5],
    ['unmute Ben', undefined], ['ask Ben to unmute', 'Ben'], ['never unmute Ben', 'Ben'],
  ]) assert.equal(covers(typed, name), false, `${typed} / ${name}`);
  // the two tools are told apart by the whole word
  assert.equal(covers('unmute Ben', 'Ben', 'mute_participant'), false);
  assert.equal(covers('un​mute Ben', 'Ben', 'mute_participant'), false);
  assert.equal(covers('mute Ben', 'Ben', 'mute_participant'), true);
});

test('an owner\'s typed "add 5 minutes to the timer": one of a few whole sentences, with the one amount that is the tool\'s minutes', () => {
  const covers = (typed, minutes) => typedRequestCovers(typed, 'extend_timer', { minutes });
  for (const [typed, minutes] of [
    ['add 5 minutes to the timer', 5],
    ['Add five minutes to the timer', 5],
    ['extend the timer by 2 minutes', 2],
    ['Arlo, add 10 more minutes to the timer please', 10],
    ['can you extend the timer by one minute?', 1],
    ['add an hour to the timer', 60],
    ['add half an hour to the timer.', 30],
    ['please add two minutes to the timer', 2],
    ['can you add 5 minutes to the timer?', 5],
    ['add 5 minutes on the timer', 5],
    ['extend 5 minutes onto the timer', 5],
    ['add 5 minutes', 5],
    ['add 5 more minutes', 5],
    ['add 5 minutes more', 5],
    ['extend the timer 15 min', 15],
    ['extend the timer for 5 more minutes', 5],
    ['5 more minutes', 5],
    ['five minutes more on the timer', 5],
    ['give us 5 more minutes', 5],
    ['Arlo, give me two more minutes on the timer please.', 2],
  ]) assert.equal(covers(typed, minutes), true, typed);
  for (const [typed, minutes] of [
    ['add 5 minutes to the timer', 10], // another number
    ['add 5 minutes to the timer', 50],
    ['add 15 minutes to the timer', 5],
    ['extend timer 15 min', 15], // not one of the sentences
    ['5 minutes', 5],
    ['give us 5 minutes', 5],
    ['give them 5 more minutes', 5],
    ['add 5 more minutes more', 5],
    ['add 5 minutes to the timers', 5],
    ['add time to the timer', 5], // no amount
    ['add 5 to the timer', 5],
    ['add 2 hours to the timer', 60], // more than the tool takes
    ['add 2 hours to the timer', 120],
    ['add 90 minutes to the timer', 90],
    ['add 30 seconds to the timer', 30],
    ['add 5 minutes to the timer, or 10 minutes', 5], // two amounts
    ['add 5 minutes to the 10 minute timer', 5],
    ['add twenty five minutes to the timer', 5],
    ['add 1.5 minutes to the timer', 5],
    ['don\'t add 5 minutes to the timer', 5], // turned around, or not a request
    ['dont extend the timer by 5 minutes', 5],
    ['never add 5 minutes to the timer', 5],
    ['should I add 5 minutes to the timer?', 5],
    ['add 5 minutes to the timer?', 5],
    ['did Sam add 5 minutes to the timer', 5],
    ['we should add 5 minutes to the timer', 5],
    ['add 5 minutes to the timer unless Sam objects', 5],
    ['set a 5 minute timer', 5], // another tool's request
    ['start a 5 minute timer and add 5 minutes', 5],
    ['add a 5 minute timer', 5],
    ['add another 5 minute timer', 5],
    ['add 5 minutes to the timer and stop it', 5],
    ['add 5 minutes to the timer then cancel the timer', 5],
    ['take 5 minutes off the timer', 5],
    ['remove 5 minutes from the timer', 5],
    // the words of a request, in a sentence that is another one
    ['add 5 minutes to the agenda timer discussion', 5],
    ['add 5 minutes to my calendar for a timer review', 5],
    ['extend the meeting by 10 minutes, the timer is annoying', 10],
    ['add 5 minutes to the timer if Ben agrees', 5],
    ['add 5 minutes to the timer when ben is back', 5],
    ['add 5 minutes to the timer after this one ends', 5],
    ['add 5 minutes to the timer, then mute everyone', 5],
    ['add minus 5 minutes to the timer', 5],
    ['add -5 minutes to the timer', 5],
    ['add 5 minutes less to the timer', 5],
    ['extend the timer by 5 minutes fewer', 5],
    ['add 5 minutes to the timer, wait, make it 5 minutes shorter', 5],
    ['extend ben\'s timer by 5 minutes', 5],
    ['add timer item: 5 minutes for Q&A', 5],
    ['add 5 minutes to the timer', '5'], // not what the tool table gives
    ['add 5 minutes to the timer', 5.5],
    ['add 0 minutes to the timer', 0],
    ['add 5 minutes to the timer', undefined],
  ]) assert.equal(covers(typed, minutes), false, `${typed} / ${minutes}`);
  // a request to add time never starts a timer, and the other way round
  assert.equal(typedRequestCovers('add 5 minutes to the timer', 'set_timer', { minutes: 5 }), false);
  assert.equal(typedRequestCovers('set a 5 minute timer', 'extend_timer', { minutes: 5 }), false);
});

test('pausing, resuming and removing Arlo, and closing the breakout rooms: short lists of whole sentences', () => {
  const lists = {
    pause_arlo: {
      yes: ['pause', 'Pause Arlo', 'pause the transcript', 'pause transcription', 'pause the notes', 'Arlo, pause', 'Arlo, pause please', 'can you pause?', 'Hey Arlo, pause Arlo.'],
      no: [
        'don\'t pause', 'dont pause', 'do not pause arlo', 'unpause', 'unpause arlo', 'un­pause', 'pause the timer', 'pause the recording', 'pause the meeting', 'pause the screen share',
        'pause for five minutes', 'pause arlo in a minute', 'pause?', 'should I pause Arlo?', 'pause and resume', 'never pause', 'is Arlo paused', 'paused', 'pause it',
        'resume', 'stop transcribing', 'remove arlo', 'pause the notes for everyone', 'pause everything',
      ],
    },
    resume_arlo: {
      yes: ['resume', 'Resume Arlo', 'resume the transcript', 'unpause', 'Arlo, resume please', 'could you resume?'],
      no: ['don\'t resume', 'resume the timer', 'resume the recording', 'resume later', 'resume?', 'pause', 'is Arlo resumed', 'resume my screen share', 'never unpause', 'resume it'],
    },
    remove_arlo: {
      yes: ['remove Arlo', 'remove Arlo from the meeting', 'Remove Arlo from this meeting', 'Arlo, remove Arlo from the meeting please', 'can you remove Arlo?'],
      no: [
        'don\'t remove Arlo', 'dont stop transcribing', 'remove Ben', 'remove Arlo from the chat', 'stop', 'stop Arlo', 'stop the notes', 'stop sharing', 'stop the timer',
        'remove Arlo?', 'should I remove Arlo?', 'remove Arlo after this', 'stop transcribing Ben', 'pause Arlo', 'remove', 'never stop the transcript', 'remove Arlo and Ben',
        // words that can mean a pause no longer run it at once
        'stop transcribing', 'stop the transcript', 'Arlo, stop transcribing please', 'remove Arlo from the meeting notes', 'remove Arlo from that meeting',
      ],
    },
    close_breakout_rooms: {
      yes: [
        'close the breakout rooms', 'end the breakout rooms', 'bring everyone back', 'bring everyone back from the breakout rooms', 'Arlo, close the breakout rooms please',
        'can you bring everyone back?',
      ],
      no: [
        'don\'t close the breakout rooms', 'close the breakout rooms in five minutes', 'close the notes', 'close the rooms', 'bring everyone back except Ben',
        'bring Ben back', 'open the breakout rooms', 'create breakout rooms', 'close the breakout rooms?', 'should we end the breakout rooms', 'close breakout room 2',
        'bring everyone back to the agenda', 'never bring everyone back',
      ],
    },
  };
  for (const [name, { yes, no }] of Object.entries(lists)) {
    for (const typed of yes) assert.equal(typedRequestCovers(typed, name, {}), true, `${name}: ${typed}`);
    for (const typed of no) assert.equal(typedRequestCovers(typed, name, {}), false, `${name}: ${typed}`);
  }
  // none of these words runs another of the tools
  assert.equal(typedRequestCovers('pause', 'remove_arlo', {}), false);
  assert.equal(typedRequestCovers('stop transcribing', 'pause_arlo', {}), false);
  assert.equal(typedRequestCovers('pause the timer', 'stop_timer', {}), false);
  assert.equal(typedRequestCovers('unmute', 'pause_arlo', {}), false);
});

test('no words create breakout rooms without the sheet', () => {
  for (const typed of ['create 4 breakout rooms', 'create four breakout rooms', 'Arlo, create 4 breakout rooms please', 'open 4 breakout rooms', '4 breakout rooms']) {
    assert.equal(typedRequestCovers(typed, 'create_breakout_rooms', { count: 4 }), false, typed);
  }
});

// --- typed by an owner ---------------------------------------------------------------------------

test('an owner types each listed form: it runs at once on that owner\'s own panel, with exactly these arguments, and the record has no name or number', async () => {
  const runs = [
    ['mute everyone', 'mute_everyone', {}, {}, 'Done: muted everyone.', 'Muted everyone'],
    ['unmute Ben Okafor', 'unmute_participant', { name: 'Ben Okafor' }, { name: 'Ben Okafor' }, 'Done: asked Ben Okafor to unmute.', 'Asked a participant to unmute'],
    ['add 7 minutes to the timer', 'extend_timer', { minutes: 7 }, { minutes: 7 }, 'Done: added 7 minutes to the timer.', 'Added time to the timer'],
    ['pause', 'pause_arlo', {}, {}, 'Done: paused your Arlo.', 'Paused their Arlo'],
    ['resume', 'resume_arlo', {}, {}, 'Done: resumed your Arlo.', 'Resumed their Arlo'],
    ['remove Arlo', 'remove_arlo', {}, {}, 'Done: removed your Arlo.', 'Removed their Arlo'],
    ['bring everyone back', 'close_breakout_rooms', {}, {}, 'Done: closed the breakout rooms.', 'Closed the breakout rooms'],
  ];
  for (const [text, tool, args, sent, reply, label] of runs) {
    const s = setup();
    s.picks(tool, args);
    const res = await s.typed(text, 'user-cy');
    assert.deepEqual([res.status, res.tool, res.reply], ['done', tool, reply], text);
    assert.deepEqual(s.t.handed, [{ tool, args: sent, userId: 'user-cy' }], text);
    assert.deepEqual(s.t.approval, [], text);
    assert.deepEqual(s.labels(), [[tool, 'done', label]], text);
    const seenByAll = JSON.stringify([s.store.listActions(M).map((one) => one.label), s.t.logged, s.t.indicator, s.t.thinking.map((one) => one.publicStep)]);
    assert.equal(/Ben|Okafor|\b7\b/.test(seenByAll), false, text);
  }
});

test('near misses of an owner\'s typed request get the sheet, for whatever the model picked', async () => {
  const sheets = [
    ['mute everyone except Ben', 'mute_everyone', {}, 'Mute everyone in the meeting?'],
    ['unmute', 'pause_arlo', {}, 'Pause your Arlo? It stops listening to your stream until you resume it from the Arlo panel.'],
    ['don\'t pause', 'pause_arlo', {}, 'Pause your Arlo? It stops listening to your stream until you resume it from the Arlo panel.'],
    ['pause the timer', 'pause_arlo', {}, 'Pause your Arlo? It stops listening to your stream until you resume it from the Arlo panel.'],
    ['pause the timer', 'stop_timer', {}, 'Stop the timer?'],
    ['unmute Ben and Sam', 'unmute_participant', { name: 'Ben' }, 'Ask Ben to unmute?'],
    ['mute Ben', 'unmute_participant', { name: 'Ben' }, 'Ask Ben to unmute?'],
    ['unmute Ben', 'mute_participant', { name: 'Ben' }, 'Mute Ben?'],
    ['unmute everyone', 'mute_everyone', {}, 'Mute everyone in the meeting?'],
    ['add 5 minutes to the timer', 'extend_timer', { minutes: 50 }, 'Add 50 minutes to the timer?'],
    ['add 5 minutes to the timer', 'set_timer', { minutes: 5 }, 'Start a 5 minute timer for everyone?'],
    ['stop Arlo', 'remove_arlo', {}, 'Remove your Arlo from this meeting? Your transcript stops.'],
    ['stop transcribing', 'remove_arlo', {}, 'Remove your Arlo from this meeting? Your transcript stops.'],
    ['stop the transcript', 'remove_arlo', {}, 'Remove your Arlo from this meeting? Your transcript stops.'],
    ['resume the timer', 'resume_arlo', {}, 'Resume your Arlo?'],
    ['close the rooms in five minutes', 'close_breakout_rooms', {}, 'Close the breakout rooms and bring everyone back?'],
  ];
  for (const [text, tool, args, question] of sheets) {
    const s = setup();
    s.picks(tool, args);
    const res = await s.typed(text);
    assert.deepEqual([res.status, res.tool, res.askerIsAsked], ['waiting_approval', tool, true], text);
    assert.deepEqual(s.t.handed, [], text);
    assert.equal(s.sheet().question, question, text);
  }
});

test('creating breakout rooms is always the sheet, whoever typed what; agreeing sends the count to that owner\'s panel', async () => {
  for (const text of ['create 4 breakout rooms', 'create four breakout rooms', 'Arlo, create 4 breakout rooms please']) {
    const s = setup();
    s.picks('create_breakout_rooms', { count: 4 });
    const res = await s.typed(text);
    assert.deepEqual([res.status, res.tool, res.askerIsAsked], ['waiting_approval', 'create_breakout_rooms', true], text);
    assert.deepEqual(s.t.handed, [], text);
    const sheet = s.sheet();
    assert.deepEqual(
      [sheet.question, sheet.primaryLabel, sheet.body ?? null],
      ['Create 4 breakout rooms and open them? Any rooms that exist are replaced. People are assigned automatically.', 'Create rooms', null],
    );
    assert.deepEqual(s.labels(), [['create_breakout_rooms', 'waiting_approval', 'Asked to create breakout rooms']]);
    assert.equal(await s.agree('user-ana'), 'approved');
    assert.deepEqual(s.t.handed, [{ tool: 'create_breakout_rooms', args: { count: 4 }, userId: 'user-ana' }]);
    assert.deepEqual(s.labels(), [['create_breakout_rooms', 'done', 'Created breakout rooms']]);
    assert.equal(/\b4\b/.test(JSON.stringify([s.store.listActions(M).map((one) => one.label), s.t.logged, s.t.indicator])), false);
  }
  // spoken by a verified owner with "Act on my voice": the sheet as well
  const s = setup();
  s.picks('create_breakout_rooms', { count: 4 });
  const res = await s.said('Arlo, create 4 breakout rooms');
  assert.equal(res.status, 'waiting_approval');
  assert.deepEqual(s.t.handed, []);
});

// --- who can do it ---------------------------------------------------------------------------

test('a tool that needs a host: the sheet goes only to owners with a host\'s panel, and an owner without one who types it is told so', async () => {
  for (const [tool, args, typed] of [
    ['unmute_participant', { name: 'Ben' }, 'unmute Ben'], ['mute_everyone', {}, 'mute everyone'],
    ['create_breakout_rooms', { count: 4 }, 'create 4 breakout rooms'], ['close_breakout_rooms', {}, 'close the breakout rooms'],
  ]) {
    // spoken: only Cy has a host's panel, so only Cy is asked
    const s = setup();
    s.t.cannot[tool] = ['user-ana'];
    s.picks(tool, args);
    const spoken = await s.said(`Arlo, ${typed}`, BEN_SPEAKING);
    assert.equal(spoken.status, 'waiting_approval', tool);
    assert.deepEqual(s.t.approval.map((one) => one.userIds), [['user-cy']], tool);
    // typed by the owner whose panel is not a host's
    const own = setup();
    own.t.cannot[tool] = ['user-ana'];
    own.picks(tool, args);
    const res = await own.typed(typed, 'user-ana');
    if (tool === 'create_breakout_rooms') {
      // always the sheet: it goes to the owner who can, and the asker is not among them
      assert.deepEqual([res.status, res.askerIsAsked], ['waiting_approval', false], tool);
      assert.deepEqual(own.t.approval.map((one) => one.userIds), [['user-cy']], tool);
    } else {
      assert.deepEqual([res.status, res.code, res.reply ?? null], ['failed', 'no_hands', null], tool);
      assert.deepEqual(own.labels(), [[tool, 'failed', 'Arlo needs the host\'s panel for that.']], tool);
    }
    assert.deepEqual(own.t.handed, [], tool);
    // nobody has a host's panel: no sheet, failed at once
    const none = setup();
    none.t.cannot[tool] = ['user-ana', 'user-cy'];
    none.picks(tool, args);
    const dropped = await none.said(`Arlo, ${typed}`, BEN_SPEAKING);
    assert.deepEqual([dropped.status, dropped.code], ['failed', 'no_hands'], tool);
    assert.deepEqual(none.t.approval, [], tool);
    assert.deepEqual(none.labels(), [[tool, 'failed', 'Arlo needs the host\'s panel for that.']], tool);
  }
});

test('pausing, resuming and removing Arlo run only on a panel that announced them', async () => {
  for (const [tool, typed] of [['pause_arlo', 'pause'], ['resume_arlo', 'resume'], ['remove_arlo', 'remove Arlo']]) {
    const s = setup();
    s.t.cannot[tool] = ['user-ana'];
    s.picks(tool, {});
    const res = await s.typed(typed, 'user-ana');
    assert.deepEqual([res.status, res.tool, res.code], ['failed', tool, 'no_hands'], tool);
    assert.deepEqual(s.t.handed, [], tool);
    assert.deepEqual(s.labels(), [[tool, 'failed', OWN_STREAM]], tool);
    // after a sheet, the owner who agrees is the one whose panel is asked: never another owner's.
    // Ana's stream went between the sheet and her press
    const sheet = setup();
    sheet.picks(tool, {});
    await sheet.said(`Arlo, ${typed}`, BEN_SPEAKING);
    sheet.t.cannot[tool] = ['user-ana'];
    await sheet.agree('user-ana');
    assert.deepEqual(sheet.t.handed, [], tool);
    assert.deepEqual(sheet.labels(), [[tool, 'failed', OWN_STREAM]], tool);
  }
});

test('the sheet to pause, resume or remove Arlo goes only to owners whose panel announced it; with none there is no sheet', async () => {
  for (const [tool, words, nearMiss] of [['pause_arlo', 'pause', 'pause the timer'], ['resume_arlo', 'resume', 'resume the timer'], ['remove_arlo', 'remove Arlo', 'stop Arlo']]) {
    // spoken: only Cy's own stream can take it, so only Cy is asked
    const s = setup();
    s.t.cannot[tool] = ['user-ana'];
    s.picks(tool, {});
    const spoken = await s.said(`Arlo, ${words}`, BEN_SPEAKING);
    assert.equal(spoken.status, 'waiting_approval', tool);
    assert.deepEqual(s.t.approval.map((one) => one.userIds), [['user-cy']], tool);
    assert.equal(await s.agree('user-cy'), 'approved', tool);
    assert.deepEqual(s.t.handed, [{ tool, args: {}, userId: 'user-cy' }], tool);
    // typed by an owner who has no such panel, in words that need the sheet: it is not on their own panel
    const own = setup();
    own.t.cannot[tool] = ['user-ana'];
    own.picks(tool, {});
    const res = await own.typed(nearMiss, 'user-ana');
    assert.deepEqual([res.status, res.askerIsAsked], ['waiting_approval', false], tool);
    assert.deepEqual(own.t.approval.map((one) => one.userIds), [['user-cy']], tool);
    // nobody's panel announced it: no sheet, failed at once, typed or spoken
    for (const ask of [(n) => n.said(`Arlo, ${words}`, BEN_SPEAKING), (n) => n.typed(nearMiss, 'user-ana')]) {
      const none = setup();
      none.t.cannot[tool] = ['user-ana', 'user-cy'];
      none.picks(tool, {});
      const dropped = await ask(none);
      assert.deepEqual([dropped.status, dropped.code], ['failed', 'no_hands'], tool);
      assert.deepEqual(none.t.approval, [], tool);
      assert.deepEqual(none.t.handed, [], tool);
      assert.deepEqual(none.labels(), [[tool, 'failed', OWN_STREAM]], tool);
    }
  }
});

test('a choice with "Pause Arlo" on it goes only to owners whose panel announced pausing; with none nothing is asked', async () => {
  // spoken: Ana's panel did not announce it, so the choice is Cy's alone
  const s = setup();
  s.t.cannot.pause_arlo = ['user-ana'];
  s.picks('stop_timer', {}, [{ tool: 'pause_arlo', args: {} }]);
  const res = await s.said('Arlo, pause it', BEN_SPEAKING);
  assert.deepEqual([res.status, res.tool], ['waiting_approval', 'none']);
  assert.deepEqual(s.t.approval.map((one) => one.userIds), [['user-cy']]);
  assert.equal(await s.agree('user-cy', '1'), 'approved');
  assert.deepEqual(s.t.handed, [{ tool: 'pause_arlo', args: {}, userId: 'user-cy' }]);
  // typed by an owner whose panel did not announce it: their choice is theirs alone, so nobody is asked
  const own = setup();
  own.t.cannot.pause_arlo = ['user-ana'];
  own.picks('stop_timer', {}, [{ tool: 'pause_arlo', args: {} }]);
  const typed = await own.typed('pause it', 'user-ana');
  assert.deepEqual([typed.status, typed.tool, typed.code, typed.reply], ['failed', 'none', 'no_hands', OWN_STREAM]);
  assert.deepEqual(own.t.approval, []);
  assert.deepEqual(own.labels(), [['none', 'failed', OWN_STREAM]]);
  // nobody's panel announced it
  const none = setup();
  none.t.cannot.pause_arlo = ['user-ana', 'user-cy'];
  none.picks('mute_everyone', {}, [{ tool: 'pause_arlo', args: {} }]);
  const dropped = await none.said('Arlo, quiet everything down', BEN_SPEAKING);
  assert.deepEqual([dropped.status, dropped.code], ['failed', 'no_hands']);
  assert.deepEqual(none.t.approval, []);
  assert.deepEqual(none.labels(), [['none', 'failed', OWN_STREAM]]);
  // a choice without it is asked of the owners as before
  const other = setup();
  other.t.cannot.pause_arlo = ['user-ana', 'user-cy'];
  other.picks('stop_timer', {}, [{ tool: 'mute_everyone', args: {} }]);
  await other.said('Arlo, quiet everything down', BEN_SPEAKING);
  assert.deepEqual(other.t.approval.map((one) => one.userIds), [['user-ana', 'user-cy']]);
});

test('the hands: a host tool only on a host\'s panel of that owner, an Arlo tool only on a panel that listed it, and the two new codes are taken', async () => {
  assert.equal(RESULT_CODES.includes('not_running'), true);
  assert.equal(RESULT_CODES.includes('not_opened'), true);
  const sent = [];
  const panel = (userId, zoomRole, can) => ({
    userId, zoomRole, can, state: null, timeZone: null, since: 1, send: (message) => { sent.push({ userId, message }); return true; },
  });
  let panels = [panel('user-ana', 'attendee', [...PANEL_TOOL_NAMES]), panel('user-cy', 'host', PANEL_TOOL_NAMES.filter((name) => name !== 'pause_arlo'))];
  const hands = createHands({ panels: () => panels, isOwner: () => true, schedule: () => () => {} });
  for (const tool of HOSTS_ONLY) {
    assert.deepEqual(hands.whoCan(M, tool), ['user-cy'], tool);
    assert.deepEqual(await hands.run(M, { tool, args: {}, userId: 'user-ana' }), { ok: false, code: 'no_hands' }, tool);
  }
  assert.deepEqual(hands.whoCan(M, 'pause_arlo'), ['user-ana']);
  assert.deepEqual(await hands.run(M, { tool: 'pause_arlo', args: {}, userId: 'user-cy' }), { ok: false, code: 'no_hands' });
  assert.deepEqual(sent, []);
  // what a panel may answer: the two new codes arrive as they are, anything unknown is Zoom's refusal
  for (const [code, got] of [['not_running', 'not_running'], ['not_opened', 'not_opened'], ['rooms_exploded', 'sdk_error']]) {
    const running = hands.run(M, { tool: 'close_breakout_rooms', args: {}, userId: 'user-cy' });
    const { actionId, tool, args } = sent.at(-1).message.data;
    assert.deepEqual([tool, args], ['close_breakout_rooms', {}]);
    assert.equal(hands.result(M, actionId, 'user-cy', { ok: false, code }), true);
    assert.deepEqual(await running, { ok: false, code: got });
  }
  panels = [];
});

test('a panel may announce 24 names and not 25; every panel tool there is fits in one announcement', () => {
  const names = handNames({ zoomDocs: true });
  assert.equal(names.length, 20);
  assert.deepEqual(readHandsAnnouncement({ zoomRole: 'host', can: names }, { zoomDocs: true }).can, names);
  assert.deepEqual(readHandsAnnouncement({ zoomRole: 'host', can: [...PANEL_TOOL_NAMES] }).can, [...PANEL_TOOL_NAMES]);
  assert.notEqual(readHandsAnnouncement({ zoomRole: 'host', can: new Array(24).fill('pause_arlo') }), null);
  assert.equal(readHandsAnnouncement({ zoomRole: 'host', can: new Array(25).fill('pause_arlo') }), null);
  for (const name of NEW) assert.deepEqual(readHandsAnnouncement({ zoomRole: 'attendee', can: [name] }).can, [name], name);
  for (const name of ['close_current', 'unmute_everyone', 'open_breakout_rooms', 'stop_arlo']) assert.equal(readHandsAnnouncement({ zoomRole: 'host', can: [name] }), null, name);
});

// --- what a panel answers --------------------------------------------------------------------

test('a panel that finds no timer, or no open rooms, or could not open the rooms it created: said as what happened', async () => {
  const timer = setup();
  timer.t.report = () => ({ ok: false, code: 'not_running' });
  timer.picks('extend_timer', { minutes: 5 });
  const none = await timer.typed('add 5 minutes to the timer');
  assert.deepEqual([none.status, none.code, none.reply], ['failed', 'not_running', 'I couldn\'t add time: no timer was started from your Arlo panel.']);
  assert.deepEqual(timer.t.handed, [{ tool: 'extend_timer', args: { minutes: 5 }, userId: 'user-ana' }]);
  assert.deepEqual(timer.labels(), [['extend_timer', 'failed', 'Asked to add time to the timer. That panel has no timer.']]);

  const rooms = setup();
  rooms.t.report = () => ({ ok: false, code: 'not_running' });
  rooms.picks('close_breakout_rooms', {});
  const closed = await rooms.typed('close the breakout rooms');
  assert.deepEqual([closed.status, closed.code, closed.reply], ['failed', 'not_running', 'The breakout rooms aren\'t open.']);
  assert.deepEqual(rooms.labels(), [['close_breakout_rooms', 'failed', 'Asked to close the breakout rooms. They aren\'t open.']]);

  const half = setup();
  half.t.report = () => ({ ok: false, code: 'not_opened' });
  half.picks('create_breakout_rooms', { count: 3 });
  await half.typed('create 3 breakout rooms');
  await half.agree('user-ana');
  assert.deepEqual(half.labels(), [['create_breakout_rooms', 'failed', 'Created the rooms. Couldn\'t open them.']]);

  const who = setup();
  who.t.report = () => ({ ok: false, code: 'not_found' });
  who.picks('unmute_participant', { name: 'Ben' });
  const missing = await who.typed('unmute Ben');
  assert.deepEqual([missing.status, missing.code, missing.reply], ['failed', 'not_found', 'I couldn\'t find Ben in the meeting.']);
  // the record keeps what was asked, without the name
  assert.deepEqual(who.labels(), [['unmute_participant', 'failed', 'Asked to unmute a participant']]);
});

test('a panel\'s "nothing to do it to" is taken only for a tool that has a sentence for it; for any other it is Zoom\'s refusal', async () => {
  for (const [tool, args, typed, label] of [
    ['mute_everyone', {}, 'mute everyone', 'Asked to mute everyone'],
    ['pause_arlo', {}, 'pause', 'Asked to pause Arlo'],
    ['unmute_participant', { name: 'Ben' }, 'unmute Ben', 'Asked to unmute a participant'],
  ]) {
    const s = setup();
    s.t.report = () => ({ ok: false, code: 'not_running' });
    s.picks(tool, args);
    const res = await s.typed(typed);
    assert.deepEqual([res.status, res.code, res.reply ?? null], ['failed', 'sdk_error', null], tool);
    assert.deepEqual(s.labels(), [[tool, 'failed', label]], tool);
  }
});

// --- spoken ------------------------------------------------------------------------------------

test('spoken by someone the server does not know: every one of the eight gets the sheet, and nothing is handed to a panel', async () => {
  const asks = [
    ['unmute_participant', { name: 'Ben' }, 'Arlo, unmute Ben', 'Ask Ben to unmute?', 'Ask to unmute'],
    ['mute_everyone', {}, 'Arlo, mute everyone', 'Mute everyone in the meeting?', 'Mute everyone'],
    ['extend_timer', { minutes: 5 }, 'Arlo, add 5 minutes to the timer', 'Add 5 minutes to the timer?', 'Add time'],
    ['pause_arlo', {}, 'Arlo, pause', 'Pause your Arlo? It stops listening to your stream until you resume it from the Arlo panel.', 'Pause'],
    ['resume_arlo', {}, 'Arlo, resume', 'Resume your Arlo?', 'Resume'],
    ['remove_arlo', {}, 'Arlo, stop transcribing', 'Remove your Arlo from this meeting? Your transcript stops.', 'Remove Arlo'],
    ['create_breakout_rooms', { count: 4 }, 'Arlo, create four breakout rooms', 'Create 4 breakout rooms and open them? Any rooms that exist are replaced. People are assigned automatically.', 'Create rooms'],
    ['close_breakout_rooms', {}, 'Arlo, bring everyone back', 'Close the breakout rooms and bring everyone back?', 'Close rooms'],
  ];
  for (const [tool, args, text, question, primary] of asks) {
    const s = setup();
    s.picks(tool, args);
    const res = await s.said(text, BEN_SPEAKING);
    assert.deepEqual([res.status, res.tool], ['waiting_approval', tool], tool);
    assert.deepEqual(s.t.handed, [], tool);
    const sheet = s.sheet();
    assert.deepEqual([sheet.question, sheet.primaryLabel, sheet.body ?? null, sheet.askerVerified], [question, primary, null, false], tool);
    assert.equal(/Ben|\d/.test(JSON.stringify([s.store.listActions(M).map((one) => one.label), s.t.logged])), false, tool);
    // the owner who agrees is the one whose panel does it
    await s.agree('user-cy');
    assert.deepEqual(s.t.handed.map((call) => [call.tool, call.userId]), [[tool, 'user-cy']], tool);
  }
});

test('a verified owner\'s voice: only adding time and pausing Arlo run at once, with their exact words; the other six get the sheet', async () => {
  const add = setup();
  add.picks('extend_timer', { minutes: 5 });
  const added = await add.said('Arlo, add five minutes to the timer', CY_SPEAKING);
  assert.deepEqual([added.status, added.tool], ['done', 'extend_timer']);
  assert.deepEqual(add.t.handed, [{ tool: 'extend_timer', args: { minutes: 5 }, userId: 'user-cy' }]);
  assert.deepEqual(add.t.approval, []);

  const pause = setup();
  pause.picks('pause_arlo', {});
  const paused = await pause.said('Arlo, pause', CY_SPEAKING);
  assert.deepEqual([paused.status, paused.tool], ['done', 'pause_arlo']);
  assert.deepEqual(pause.t.handed, [{ tool: 'pause_arlo', args: {}, userId: 'user-cy' }]);
  assert.deepEqual(pause.labels(), [['pause_arlo', 'done', 'Paused their Arlo']]);

  // not their words, the setting off, or a speaker the server does not know: the sheet
  for (const [tool, args, text, speaker, voiceOff] of [
    ['extend_timer', { minutes: 50 }, 'Arlo, add five minutes to the timer', CY_SPEAKING, false],
    ['extend_timer', { minutes: 5 }, 'Arlo, we need more time', CY_SPEAKING, false],
    ['extend_timer', { minutes: 5 }, 'Arlo, add five minutes to the timer', CY_SPEAKING, true],
    ['extend_timer', { minutes: 5 }, 'Arlo, add five minutes to the timer', BEN_SPEAKING, false],
    ['pause_arlo', {}, 'Arlo, pause the timer', CY_SPEAKING, false],
    ['pause_arlo', {}, 'Arlo, don\'t pause', CY_SPEAKING, false],
    ['pause_arlo', {}, 'Arlo, pause', CY_SPEAKING, true],
    ['pause_arlo', {}, 'Arlo, pause', BEN_SPEAKING, false],
    // not marked `spoken`, however plainly said
    ['unmute_participant', { name: 'Ben' }, 'Arlo, unmute Ben', CY_SPEAKING, false],
    ['mute_everyone', {}, 'Arlo, mute everyone', CY_SPEAKING, false],
    ['resume_arlo', {}, 'Arlo, resume', CY_SPEAKING, false],
    ['remove_arlo', {}, 'Arlo, remove Arlo', CY_SPEAKING, false],
    ['create_breakout_rooms', { count: 4 }, 'Arlo, create 4 breakout rooms', CY_SPEAKING, false],
    ['close_breakout_rooms', {}, 'Arlo, close the breakout rooms', CY_SPEAKING, false],
  ]) {
    const s = setup();
    if (voiceOff) s.t.voiceOff = ['user-cy'];
    s.picks(tool, args);
    const res = await s.said(text, speaker);
    assert.deepEqual([res.status, res.tool], ['waiting_approval', tool], `${tool}: ${text}`);
    assert.deepEqual(s.t.handed, [], `${tool}: ${text}`);
  }
});

test('a reaction asked aloud by an owner the server knows to be speaking is sent at once, from their own panel and nobody else\'s', async () => {
  assert.equal(getTool('send_reaction').spoken, true);
  for (const [text, reaction] of [['Arlo, send a thumbs up', 'thumbs_up'], ['Arlo, react with applause', 'clap'], ['Arlo, send a heart', 'heart'], ['Arlo, thumbs up', 'thumbs_up']]) {
    const s = setup();
    s.picks('send_reaction', { reaction });
    const res = await s.said(text, CY_SPEAKING);
    assert.deepEqual([res.status, res.tool], ['done', 'send_reaction'], text);
    assert.deepEqual(s.t.handed, [{ tool: 'send_reaction', args: { reaction }, userId: 'user-cy' }], text);
    assert.deepEqual(s.t.approval, [], text);
    assert.deepEqual(s.store.listActions(M).map((one) => [one.status, one.public, one.channel]), [['done', true, 'voice']], text);
  }
  // their panel did not announce it: nothing is sent from another owner's
  const closed = setup();
  closed.t.cannot.send_reaction = ['user-cy'];
  closed.picks('send_reaction', { reaction: 'thumbs_up' });
  const res = await closed.said('Arlo, send a thumbs up', CY_SPEAKING);
  assert.deepEqual([res.status, res.code], ['failed', 'no_hands']);
  assert.deepEqual(closed.t.handed, []);
});

test('a spoken reaction keeps the sheet when the setting is off, the speaker is not known, or the reaction\'s word is missing or turned around', async () => {
  for (const [text, reaction, speaker, voiceOff] of [
    ['Arlo, send a thumbs up', 'thumbs_up', CY_SPEAKING, true],
    ['Arlo, send a thumbs up', 'thumbs_up', BEN_SPEAKING, false],
    ['Arlo, send a thumbs up', 'thumbs_up', { speakerId: null, speakerLabel: 'Cy' }, false],
    ['Arlo, send a thumbs up', 'heart', CY_SPEAKING, false], // the model's reaction is not the one that was said
    ['Arlo, react to that', 'thumbs_up', CY_SPEAKING, false], // no word of the reaction
    ['Arlo, don\'t send a thumbs up', 'thumbs_up', CY_SPEAKING, false],
    ['Arlo, no thumbs up yet', 'thumbs_up', CY_SPEAKING, false],
    ['Arlo, that thumbnail is great', 'thumbs_up', CY_SPEAKING, false],
    // the reaction's word in a sentence that is not a request to send it: fine for a typed request, not for speech
    ['Arlo, that deserves a thumbs up', 'thumbs_up', CY_SPEAKING, false],
    ['Arlo, thumbs up if you can hear me', 'thumbs_up', CY_SPEAKING, false],
    ['Arlo, give that a round of applause', 'clap', CY_SPEAKING, false],
    ['Arlo, i love that idea', 'heart', CY_SPEAKING, false],
    ['Arlo, ask joy to send the deck', 'joy', CY_SPEAKING, false],
    ['Arlo, is the party on friday', 'tada', CY_SPEAKING, false],
  ]) {
    const s = setup();
    if (voiceOff) s.t.voiceOff = ['user-cy'];
    s.picks('send_reaction', { reaction });
    const res = await s.said(text, speaker);
    assert.deepEqual([res.status, res.tool], ['waiting_approval', 'send_reaction'], text);
    assert.deepEqual(s.t.handed, [], text);
    assert.equal(s.t.approval.length, 1, text);
  }
});

test('a spoken reaction runs at once only for a whole sentence that asks for it; a typed one is read as before', () => {
  for (const [said, reaction] of [
    ['send a thumbs up', 'thumbs_up'], ['give us a thumbs up', 'thumbs_up'], ['thumbs up', 'thumbs_up'], ['Thumbs-up, please.', 'thumbs_up'],
    ['please send a thumbs up', 'thumbs_up'], ['Arlo, can you send a thumbs up?', 'thumbs_up'], ['send everyone a thumbs up emoji', 'thumbs_up'],
    ['react with applause', 'clap'], ['applause', 'clap'], ['give them a clap', 'clap'], ['do a round of applause', 'clap'],
    ['send a heart', 'heart'], ['a heart', 'heart'], ['heart emoji', 'heart'], ['drop a heart reaction', 'heart'],
    ['laugh', 'joy'], ['send a laugh', 'joy'], ['tada', 'tada'], ['add a tada', 'tada'], ['send a wow', 'open_mouth'], ['react with wow please', 'open_mouth'],
  ]) assert.equal(spokenSendsReaction(said, reaction), true, said);
  for (const [said, reaction] of [
    ['that deserves a thumbs up', 'thumbs_up'], ['thumbs up from me on that', 'thumbs_up'], ['thumbs up if you can hear me', 'thumbs_up'],
    ['who gave that a thumbs up', 'thumbs_up'], ['thumbs up?', 'thumbs_up'], ['remove the thumbs up', 'thumbs_up'], ['don\'t send a thumbs up', 'thumbs_up'],
    ['send a thumbs up and mute everyone', 'thumbs_up'], ['send a thumbs down', 'thumbs_up'], ['send a thumbs up', 'heart'], ['send a thumbs up', 'no_such'],
    ['i love that idea', 'heart'], ['the heart of the matter is cost', 'heart'], ['heart', 'heart'], ['love', 'heart'], ['send love', 'heart'],
    ['what does joy think', 'joy'], ['ask joy to send the deck', 'joy'], ['joy', 'joy'], ['send joy', 'joy'],
    ['is the party on friday', 'tada'], ['we should celebrate later', 'tada'], ['party', 'tada'], ['celebrate', 'tada'], ['send a party', 'tada'],
    ['what a surprise', 'open_mouth'], ['surprise', 'open_mouth'], ['wow', 'open_mouth'], ['send a surprise', 'open_mouth'],
    ['\u{1F44D}', 'thumbs_up'], ['', 'thumbs_up'], [null, 'thumbs_up'], ['send a thumbs up', undefined],
  ]) assert.equal(spokenSendsReaction(said, reaction), false, String(said));
  // typed, the word anywhere and no word that turns it around is still enough
  for (const [typed, reaction] of [['that deserves a thumbs up', 'thumbs_up'], ['i love that idea', 'heart'], ['\u{1F389}', 'tada'], ['give that a round of applause', 'clap']]) {
    assert.equal(typedRequestCovers(typed, 'send_reaction', { reaction }), true, typed);
  }
});

// --- the choice sheet ----------------------------------------------------------------------------

test('a choice is offered only when every candidate has a button: muting everyone, pausing Arlo and closing the rooms have one', async () => {
  const s = setup();
  s.picks('stop_timer', {}, [{ tool: 'pause_arlo', args: {} }]);
  const res = await s.typed('pause it');
  assert.deepEqual([res.status, res.tool], ['waiting_approval', 'none']);
  assert.deepEqual([s.sheet().kind, s.sheet().options.map((one) => one.label)], ['agent_choice', ['Stop the timer', 'Pause Arlo']]);
  assert.equal(await s.agree('user-ana', '1'), 'approved');
  assert.deepEqual(s.t.handed, [{ tool: 'pause_arlo', args: {}, userId: 'user-ana' }]);
  assert.deepEqual(s.labels(), [['pause_arlo', 'done', 'Paused their Arlo']]);

  const three = setup();
  three.picks('mute_everyone', {}, [{ tool: 'close_breakout_rooms', args: {} }, { tool: 'pause_arlo', args: {} }]);
  await three.said('Arlo, quiet everything down', BEN_SPEAKING);
  assert.deepEqual(three.sheet().options.map((one) => one.label), ['Mute everyone', 'Close the breakout rooms', 'Pause Arlo']);

  // removing Arlo, a name, minutes or a count among them: no choice, the first one alone and its own sheet
  for (const [first, also, text] of [
    [['pause_arlo', {}], [{ tool: 'remove_arlo', args: {} }], 'stop Arlo'],
    [['remove_arlo', {}], [{ tool: 'pause_arlo', args: {} }], 'stop Arlo'],
    [['mute_everyone', {}], [{ tool: 'unmute_participant', args: { name: 'Ben' } }], 'sort out the audio'],
    [['stop_timer', {}], [{ tool: 'extend_timer', args: { minutes: 5 } }], 'do something about the timer'],
    [['close_breakout_rooms', {}], [{ tool: 'create_breakout_rooms', args: { count: 2 } }], 'redo the rooms'],
    [['pause_arlo', {}], [{ tool: 'resume_arlo', args: {} }], 'toggle Arlo'],
  ]) {
    const one = setup();
    one.picks(first[0], first[1], also);
    const single = await one.typed(text);
    assert.deepEqual([single.status, single.tool], ['waiting_approval', first[0]], text);
    assert.equal(one.sheet().kind, 'agent_action', text);
    assert.equal(one.sheet().question, TOOL_TEXTS[first[0]].question(first[1]), text);
  }
  // the asker's own words settle it before any choice
  const own = setup();
  own.picks('stop_timer', {}, [{ tool: 'pause_arlo', args: {} }]);
  const ran = await own.typed('pause');
  assert.deepEqual([ran.status, ran.tool], ['done', 'pause_arlo']);
});
