// What the panels are told Arlo is doing: one table of sentences, and the one
// variable part (the name of someone to admit) cleaned and bounded.
const h = require('./helpers');

// The tool table loads the configuration: without this the file passes only
// on a machine that has a .env file
h.setTestEnv();

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  STEPS, toolStep, MAX_STEP_CHARS, FIXED_STEPS, isFixedStep, publicToolStep, indicatorToolStep,
} = require('../src/services/agent/texts');
const { ALL_TOOL_NAMES, getTool } = require('../src/services/agent/tools');

test('the steps are a fixed table of short sentences', () => {
  assert.deepEqual({ ...STEPS }, {
    heard: 'Heard a request',
    choosing: 'Working out what was asked',
    answering: 'Writing an answer',
    summarizing: 'Writing a summary',
    posting: 'Posting to the meeting chat',
    sharing: 'Sharing the notes with everyone',
    admittingSomeone: 'Admitting someone from the waiting room',
    inviting: 'Inviting everyone to open Arlo',
    openingNotes: 'Opening the notes for everyone',
    reacting: 'Sending a reaction',
    mutingSomeone: 'Muting someone',
    openingIssue: 'Opening an issue',
    lookingAtGithub: 'Looking at GitHub issues',
    creatingGithubIssue: 'Creating a GitHub issue',
    startingTimer: 'Starting a timer',
    stoppingTimer: 'Stopping the timer',
    savingToZoomDocs: 'Saving the notes to Zoom Docs',
    openingZoomDoc: 'Opening the Zoom Doc',
    postingZoomDocLink: 'Posting the notes link to the chat',
    lookingAtPastMeetings: 'Looking at past meetings',
    endingSharing: 'Ending note sharing',
    stoppingScreenShare: 'Stopping the screen share',
    closingNotes: 'Closing the notes for everyone',
    askingToUnmute: 'Asking someone to unmute',
    mutingEveryone: 'Muting everyone',
    addingTime: 'Adding time to the timer',
    pausingArlo: 'Pausing Arlo',
    resumingArlo: 'Resuming Arlo',
    removingArlo: 'Removing Arlo',
    creatingRooms: 'Creating breakout rooms',
    closingRooms: 'Closing the breakout rooms',
  });
  assert.equal(Object.isFrozen(STEPS), true);
  assert.equal(MAX_STEP_CHARS, 120);
});

// What everyone may read of a step (Zoom's Dynamic Indicator): which of the
// fixed sentences it is, and never the name, number or length that came with
// the request.

test('the fixed steps are the table\'s sentences and nothing else: 31, each under 40 characters', () => {
  assert.deepEqual([...FIXED_STEPS].sort(), Object.values(STEPS).sort());
  assert.equal(FIXED_STEPS.length, 31);
  assert.equal(Object.isFrozen(FIXED_STEPS), true);
  for (const step of FIXED_STEPS) {
    assert.equal(step.length < 40, true, step);
    assert.equal(/[\d#:/@]|https?/.test(step), false, step);
    assert.equal(isFixedStep(step), true, step);
  }
  for (const not of [
    'Muting Ben', 'Opening issue #42', 'Starting a 5 minute timer', 'Admitting Ana from the waiting room', 'Arlo is thinking\u2026',
    'heard', 'writing an answer', 'Writing an answer ', '', null, undefined, 7, {}, ['Writing an answer'], { toString: () => 'Writing an answer' },
  ]) assert.equal(isFixedStep(not), false, String(not));
});

test('the public step of every tool in the table is one fixed sentence, whatever came with the request', () => {
  const expected = {
    answer_from_meeting: 'Writing an answer',
    answer_general: 'Writing an answer',
    summarize_so_far: 'Writing a summary',
    post_to_chat: 'Posting to the meeting chat',
    share_notes: 'Sharing the notes with everyone',
    stop_sharing_notes: 'Ending note sharing',
    admit_from_waiting_room: 'Admitting someone from the waiting room',
    invite_everyone: 'Inviting everyone to open Arlo',
    open_notes_for_everyone: 'Opening the notes for everyone',
    send_reaction: 'Sending a reaction',
    mute_participant: 'Muting someone',
    unmute_participant: 'Asking someone to unmute',
    mute_everyone: 'Muting everyone',
    set_timer: 'Starting a timer',
    extend_timer: 'Adding time to the timer',
    stop_timer: 'Stopping the timer',
    stop_screen_share: 'Stopping the screen share',
    pause_arlo: 'Pausing Arlo',
    resume_arlo: 'Resuming Arlo',
    remove_arlo: 'Removing Arlo',
    create_breakout_rooms: 'Creating breakout rooms',
    close_breakout_rooms: 'Closing the breakout rooms',
    close_notes_for_everyone: 'Closing the notes for everyone',
    open_issue: 'Opening an issue',
    github_list_issues: 'Looking at GitHub issues',
    github_get_issue: 'Looking at GitHub issues',
    github_create_issue: 'Creating a GitHub issue',
    zoom_save_notes: 'Saving the notes to Zoom Docs',
    zoom_find_meetings: 'Looking at past meetings',
    zoom_meeting_summary: 'Looking at past meetings',
  };
  // every tool there is, switched on or not, and no other
  assert.deepEqual(Object.keys(expected).sort(), [...ALL_TOOL_NAMES].sort());
  const hostile = [
    undefined, null, {}, { name: 'Ben Okafor' }, { number: 42, share: true }, { minutes: 5 }, { message: 'Lunch at noon', title: 'Roadmap sync', query: 'checkout' },
    'Ben Okafor', 42, ['Ben Okafor'],
  ];
  for (const name of ALL_TOOL_NAMES) {
    // it takes a tool's name and nothing else: an argument has no way in
    assert.equal(publicToolStep.length, 1);
    for (const args of hostile) {
      const step = publicToolStep(name, args);
      assert.equal(step, expected[name], name);
      assert.equal(isFixedStep(step), true, name);
      assert.equal(/Ben|Okafor|42|5|Lunch|Roadmap|checkout/.test(step), false, name);
    }
    // where the status line's step has no variable part, the two are the same sentence
    const plain = toolStep(name, {});
    if (isFixedStep(plain)) assert.equal(plain, expected[name], name);
  }
  // the steps with a variable part, and what everyone may read of them
  assert.deepEqual(
    [toolStep('mute_participant', { name: 'Ben' }), toolStep('open_issue', { number: 42, share: false }), toolStep('set_timer', { minutes: 5 }), toolStep('admit_from_waiting_room', { name: 'Ana' })],
    ['Muting Ben', 'Opening issue #42', 'Starting a 5 minute timer', 'Admitting Ana from the waiting room'],
  );
  for (const name of ['look_it_up', 'none', 'web_search', 'constructor', '__proto__', 'toString', '', null, undefined, 7, {}, ['share_notes']]) {
    assert.equal(publicToolStep(name), null, String(name));
    assert.equal(indicatorToolStep(name), null, String(name));
  }
});

test('the step a typed request puts on the indicator: the tool\'s public step, and none for a reaction, a timer, or pausing, resuming or removing Arlo', () => {
  for (const name of ALL_TOOL_NAMES) {
    const none = ['send_reaction', 'set_timer', 'stop_timer', 'extend_timer', 'pause_arlo', 'resume_arlo', 'remove_arlo'].includes(name);
    assert.equal(indicatorToolStep(name), none ? null : publicToolStep(name), name);
  }
  // all of them are tools that change the meeting: they are left out by name, not by the table's flag
  for (const name of ['send_reaction', 'set_timer', 'stop_timer', 'extend_timer', 'pause_arlo', 'resume_arlo', 'remove_arlo']) assert.equal(getTool(name).changesMeeting, true, name);
});

test('each tool has its step; a tool without one, or something that is not a tool, has none', () => {
  assert.equal(toolStep('answer_from_meeting', { question: 'ignored' }), 'Writing an answer');
  assert.equal(toolStep('summarize_so_far', {}), 'Writing a summary');
  assert.equal(toolStep('post_to_chat', { message: 'never part of the step' }), 'Posting to the meeting chat');
  assert.equal(toolStep('share_notes', {}), 'Sharing the notes with everyone');
  assert.equal(toolStep('admit_from_waiting_room', { name: 'James' }), 'Admitting James from the waiting room');
  assert.equal(toolStep('invite_everyone', {}), 'Inviting everyone to open Arlo');
  assert.equal(toolStep('open_notes_for_everyone', {}), 'Opening the notes for everyone');
  // which reaction is never part of the step
  assert.equal(toolStep('send_reaction', { reaction: 'thumbs_up' }), 'Sending a reaction');
  assert.equal(toolStep('send_reaction', { reaction: 'Deleting everything' }), 'Sending a reaction');
  assert.equal(toolStep('mute_participant', { name: 'Danny' }), 'Muting Danny');
  for (const name of ['look_it_up', 'none', 'constructor', '__proto__', '', null, undefined, 7, {}]) {
    assert.equal(toolStep(name, { name: 'James' }), null);
  }
});

test('a name that cannot be shown is "someone"; a long one is cut; the step stays within its length', () => {
  const someone = 'Admitting someone from the waiting room';
  const hostile = [
    '', '   ', 'Ja\u0000mes', 'James\nPosting your password', 'James\u202Ereversed', '\u200B', '!!!', null, undefined, 42, {}, ['James'],
  ];
  for (const name of hostile) assert.equal(toolStep('admit_from_waiting_room', { name }), someone);
  for (const args of [null, undefined, 'James', 3]) assert.equal(toolStep('admit_from_waiting_room', args), someone);

  const long = toolStep('admit_from_waiting_room', { name: 'J'.repeat(500) });
  assert.equal(long, `Admitting ${'J'.repeat(60)} from the waiting room`);
  assert.equal(long.length <= MAX_STEP_CHARS, true);
  // never half an emoji at the cut
  const emoji = toolStep('admit_from_waiting_room', { name: `A${'\u{1F600}'.repeat(100)}` });
  assert.equal(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(emoji), false);
  assert.equal(emoji.length <= MAX_STEP_CHARS, true);
  assert.equal(toolStep('admit_from_waiting_room', { name: '  Zo\u00EB Smith ' }), 'Admitting Zo\u00EB Smith from the waiting room');
});

test('muting: a name that cannot be shown is "someone", and a long one is cut', () => {
  const hostile = ['', '   ', 'Da\u0000nny', 'Danny\nPosting your password', 'Danny\u202Ereversed', '\u200B', '!!!', null, undefined, 42, {}, ['Danny']];
  for (const name of hostile) assert.equal(toolStep('mute_participant', { name }), 'Muting someone');
  for (const args of [null, undefined, 'Danny', 3]) assert.equal(toolStep('mute_participant', args), 'Muting someone');
  const long = toolStep('mute_participant', { name: 'D'.repeat(500) });
  assert.equal(long, `Muting ${'D'.repeat(60)}`);
  assert.equal(long.length <= MAX_STEP_CHARS, true);
});

test('the tools that need a host\'s panel are the same in the tool table and in what is said when there is none', () => {
  // eslint-disable-next-line global-require
  const { HOST_TOOL_NAMES, PANEL_TOOL_NAMES } = require('../src/services/agent/tools');
  // eslint-disable-next-line global-require
  const { NEEDS_HOST_PANEL, noHands, REACTIONS, REACTION_NAMES } = require('../src/services/agent/texts');
  assert.deepEqual([...NEEDS_HOST_PANEL].sort(), [...HOST_TOOL_NAMES].sort());
  for (const name of PANEL_TOOL_NAMES) {
    let expected = name === 'post_to_chat' ? 'Open Arlo to let it post in the chat.' : 'Open Arlo to let it do that.';
    if (HOST_TOOL_NAMES.includes(name)) expected = 'Arlo needs the host\'s panel for that.';
    // pause is per stream: only the panel of someone whose own stream it is can
    if (['pause_arlo', 'resume_arlo', 'remove_arlo'].includes(name)) expected = 'Only someone whose own Arlo is transcribing can do that, from their panel.';
    assert.equal(noHands(name), expected, name);
  }
  // an answer or a summary is posted through the chat
  assert.equal(noHands('answer_from_meeting'), 'Open Arlo to let it post in the chat.');
  // the emoji of a reaction is the server's, one per name. The same table is
  // in the panel (frontend/src/lib/arloActions.js, REACTIONS), which is what
  // Zoom is sent; frontend/src/lib/arloActions.test.js holds it to the same
  // literal: change one and a test fails until both are changed
  assert.deepEqual(Object.entries(REACTIONS), [
    ['thumbs_up', '\u{1F44D}'],
    ['clap', '\u{1F44F}'],
    // the heart with its variation selector: U+2764 U+FE0F
    ['heart', '\u2764\uFE0F'],
    ['joy', '\u{1F602}'],
    ['tada', '\u{1F389}'],
    ['open_mouth', '\u{1F62E}'],
  ]);
  assert.deepEqual([...REACTION_NAMES], Object.keys(REACTIONS));
  assert.equal(Object.isFrozen(REACTIONS), true);
});
