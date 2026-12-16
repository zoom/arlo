// A spoken request from someone the server knows to be an owner: the
// transcript line's speaker id equals the participant id that owner's panel
// reported (measured 2026-12-02: 26 of 26 lines). What then runs without the
// approval sheet, as that owner and for their panel, and what keeps the sheet
// whoever spoke. Models, Zoom, GitHub and the panels are the tests'.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9', ZOOM_MCP_ENABLED: 'true' });
delete process.env.WEB_SEARCH_ENABLED;

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../src/services/agent/agent');
const { createApprovals } = require('../src/services/approvals');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const { createSpeakerMatch } = require('../src/services/agent/speakerMatch');
const { getTool, listTools } = require('../src/services/agent/tools');

const ON = { zoomDocs: true, githubRepo: 'example-org/example-repo', githubConnect: true };
const M = 'MEETING-VOICE-OWNER==';
const ANA_SPEAKING = { speakerId: '16778240', speakerLabel: 'Renamed' }; // Ana's participant id, whatever the name
const CY_SPEAKING = { speakerId: '16779999', speakerLabel: 'Cy' }; // an owner too
const BEN_SPEAKING = { speakerId: '8', speakerLabel: 'Ana Ruiz' }; // Ana's name, another id: not her

const ISSUES = Object.freeze({ kind: 'github_issues', repo: 'example-org/example-repo', total: 0, issues: [] });
const PAST = Object.freeze({
  kind: 'zoom_past_meetings', total: 1, meetings: [{ topic: 'Pricing', startedAt: '2026-11-25T16:00:00.000Z', durationMinutes: 45, hasSummary: true, summary: 'They agreed.' }],
});

function setup() {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'We ship on Friday.', speakerId: '7', speakerLabel: 'Ana' });
  store.setIdentity(M, 'user-ana', { participantId: '16778240', participantUUID: 'UUID-ANA', screenName: 'Ana Ruiz' });
  store.setIdentity(M, 'user-cy', { participantId: '16779999', screenName: 'Cy' });
  const t = {
    owners: ['user-ana', 'user-cy'],
    voiceOff: [],
    access: { 'user-ana': true, 'user-cy': true },
    choose: async () => ({ tool: 'answer_from_meeting', args: { question: 'When do we ship?' } }),
    answered: [], pastAsked: [], handed: [], shared: [], stopped: [], zoomCalls: [], githubCalls: [], approval: [], results: [], did: [], logged: [],
  };
  const approvals = createApprovals({ onClosed: () => {} });
  const agent = createAgent({
    store,
    presence: {
      ownerUserIds: (meetingId) => (store.has(meetingId) ? [...t.owners] : []),
      isOwner: (meetingId, userId) => store.has(meetingId) && t.owners.includes(userId),
    },
    approvals,
    hands: { run: (meetingId, call) => { t.handed.push(call); return { ok: true }; }, whoCan: () => [...t.owners] },
    choose: (input) => t.choose(input),
    answer: (input) => { t.answered.push(input.question); return 'On Friday.'; },
    answerPast: (input) => { t.pastAsked.push(input.question); return 'You agreed on November 25.'; },
    shareNotes: (meetingId, userId) => { t.shared.push(userId); return true; },
    stopSharingNotes: (meetingId, userId) => { t.stopped.push(userId); return t.owners.includes(userId); },
    hasOwnerPanel: () => true,
    speakerOwnerId: createSpeakerMatch({ store }),
    actsOnVoice: (userId) => !t.voiceOff.includes(userId),
    zoom: {
      hasDocsAccess: () => true,
      saveNotes: async () => assert.fail('a document was asked for'),
      hasMeetingsAccess: (userId) => t.access[userId] === true,
      call: async (tool, args, who) => { t.zoomCalls.push(who.userId); return { ok: true, result: PAST }; },
    },
    github: {
      isConnected: (userId) => t.access[userId] === true,
      call: async (tool, args, who) => { t.githubCalls.push(who.userId); return { ok: true, result: ISSUES }; },
    },
    send: {
      thinking: () => {},
      did: (meetingId, action, audience) => t.did.push({ action, audience }),
      approval: (meetingId, userIds, data) => t.approval.push({ userIds, data }),
      result: (meetingId, userId, data) => t.results.push({ userId, ...data }),
    },
    toolOptions: ON,
    log: { log: (line) => t.logged.push(String(line)), warn: (line) => t.logged.push(String(line)) },
  });
  return {
    t,
    agent,
    store,
    approvals,
    said: (text, askedBy = ANA_SPEAKING) => agent.handle(M, { text, channel: 'voice', askedBy }),
    typed: (text, userId = 'user-ana') => agent.handle(M, { text, channel: 'panel', askedBy: { userId, name: 'Ana Ruiz' } }),
    picks: (tool, args = {}) => { t.choose = async () => ({ tool, args }); },
  };
}

// --- who is speaking ---

test('the store finds the one owner who reported a participant id, and nobody when two reported the same', () => {
  const store = createMemoryMeetingStore();
  store.appendSegment(M, { text: 'Hello.' });
  store.setIdentity(M, 'user-ana', { participantId: '16778240', participantUUID: 'UUID-ANA', screenName: 'Ana Ruiz' });
  assert.equal(store.ownerOfParticipantId(M, '16778240'), 'user-ana');
  for (const other of ['UUID-ANA', 'Ana Ruiz', '1677824', '', null, undefined, 16778240, {}]) assert.equal(store.ownerOfParticipantId(M, other), null, String(other));
  assert.equal(store.ownerOfParticipantId('ANOTHER==', '16778240'), null);
  // Two panels claim the same id: it names nobody
  store.setIdentity(M, 'user-eve', { participantId: '16778240' });
  assert.equal(store.ownerOfParticipantId(M, '16778240'), null);
  store.deleteMeeting(M);
  assert.equal(store.ownerOfParticipantId(M, '16778240'), null);
});

test('a speaker is an owner by participant id and nothing else: never by a name, a UUID, or without an id', () => {
  const { store } = setup();
  const who = createSpeakerMatch({ store });
  assert.equal(who(M, ANA_SPEAKING), 'user-ana');
  assert.equal(who(M, { speakerId: ' 16779999 ', speakerLabel: null }), 'user-cy');
  assert.equal(who(M, BEN_SPEAKING), null);
  for (const speakerId of ['UUID-ANA', 'Ana Ruiz', '', '   ', 'unknown', 'null', null, undefined, 16778240, {}, 'x'.repeat(201)]) {
    assert.equal(who(M, { speakerId, speakerLabel: 'Ana Ruiz' }), null, JSON.stringify(speakerId));
  }
  assert.equal(who(M, null), null);
  assert.equal(who('ANOTHER==', ANA_SPEAKING), null);
  assert.equal(createSpeakerMatch({ store: { ownerOfParticipantId: () => { throw new Error('down'); } } })(M, ANA_SPEAKING), null);
});

test('which tools a verified owner\'s voice runs without the sheet is in the tool table', () => {
  const spoken = listTools(ON).filter((tool) => tool.spoken === true).map((tool) => tool.name);
  assert.deepEqual(spoken, [
    'answer_from_meeting', 'answer_general', 'summarize_so_far', 'share_notes', 'stop_sharing_notes', 'close_notes_for_everyone', 'open_notes_for_everyone',
    // their own reaction, from their own panel (owner's decision 2026-12-02)
    'send_reaction', 'set_timer', 'extend_timer', 'stop_timer', 'stop_screen_share', 'pause_arlo', 'open_issue', 'github_list_issues', 'github_get_issue', 'zoom_find_meetings', 'zoom_meeting_summary',
  ]);
  for (const name of ['post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'mute_participant', 'unmute_participant', 'mute_everyone', 'resume_arlo',
    'remove_arlo', 'create_breakout_rooms', 'close_breakout_rooms', 'github_create_issue', 'zoom_save_notes']) {
    assert.notEqual(getTool(name, ON).spoken, true, name);
  }
});

// --- answers and lookups: for the speaker alone ---

test('a verified owner asks a question aloud: no sheet, the answer goes to their panel alone, and nothing is posted', async () => {
  const s = setup();
  const res = await s.said('Arlo, when do we ship?');
  assert.deepEqual([res.status, res.tool], ['done', 'answer_from_meeting']);
  assert.deepEqual(s.t.approval, []);
  assert.deepEqual(s.t.results, [{ userId: 'user-ana', actionId: res.action.id, result: { kind: 'meeting_answer', answer: 'On Friday.' } }]);
  assert.deepEqual(s.t.handed, []);
  // Spoken, so in the record for everyone, and without a word of the answer
  assert.deepEqual(s.store.listActions(M).map((action) => [action.status, action.public, action.askedBy]), [['done', true, 'Renamed']]);
  assert.equal(JSON.stringify(s.store.listActions(M)).includes('Friday'), false);
  assert.equal(s.t.logged.join('\n').includes('Friday'), false);
});

test('a summary the same way; and each owner\'s voice is their own', async () => {
  const s = setup();
  s.picks('summarize_so_far', {});
  const res = await s.said('Arlo, summarize so far', CY_SPEAKING);
  assert.equal(res.status, 'done');
  assert.deepEqual(s.t.results.map((one) => [one.userId, one.result.kind]), [['user-cy', 'meeting_answer']]);
  assert.deepEqual(s.t.approval, []);
});

test('past meetings and GitHub are asked with the speaker\'s own accounts, and the answer goes to them', async () => {
  const s = setup();
  s.picks('zoom_find_meetings', { query: 'pricing' });
  await s.said('Arlo, when did we last meet about pricing', CY_SPEAKING);
  assert.deepEqual(s.t.zoomCalls, ['user-cy']);
  assert.deepEqual(s.t.results.map((one) => [one.userId, one.result.kind]), [['user-cy', 'zoom_meetings_answer']]);
  s.picks('github_list_issues', {});
  await s.said('Arlo, show the open issues', CY_SPEAKING);
  assert.deepEqual(s.t.githubCalls, ['user-cy']);
  assert.deepEqual(s.t.results.map((one) => one.userId), ['user-cy', 'user-cy']);
  assert.deepEqual(s.t.approval, []);
});

test('a speaker whose own account cannot do it is not helped to another owner\'s without a sheet', async () => {
  const s = setup();
  s.t.access['user-cy'] = false;
  s.picks('github_list_issues', {});
  const res = await s.said('Arlo, show the open issues', CY_SPEAKING);
  assert.equal(res.status, 'waiting_approval');
  assert.deepEqual(s.t.githubCalls, []);
  assert.deepEqual(s.t.approval[0].userIds, ['user-ana']);
});

// --- fixed actions with an undo ---

test('"share the notes", a timer, stopping it, opening the notes for everyone and opening an issue run as the speaker, without a sheet', async () => {
  const s = setup();
  s.picks('share_notes', {});
  assert.equal((await s.said('Arlo, share the notes with everyone.')).status, 'done');
  assert.deepEqual(s.t.shared, ['user-ana']);
  for (const [tool, args, words] of [
    ['set_timer', { minutes: 5 }, 'Arlo, set a five minute timer'],
    ['stop_timer', {}, 'Arlo, stop the timer'],
    ['open_notes_for_everyone', {}, 'Arlo, open the notes for everyone'],
    ['open_issue', { number: 42, share: false }, 'Arlo, open issue 42'],
  ]) {
    s.picks(tool, args);
    const res = await s.said(words);
    assert.deepEqual([res.status, res.tool], ['done', tool], words);
  }
  assert.deepEqual(s.t.handed.map((call) => [call.tool, call.userId]), [
    ['set_timer', 'user-ana'], ['stop_timer', 'user-ana'], ['open_notes_for_everyone', 'user-ana'], ['open_issue', 'user-ana'],
  ]);
  assert.deepEqual(s.t.approval, []);
});

test('opening the notes for everyone is not run on words that say not to, or that are not about the notes: the sheet', async () => {
  const s = setup();
  s.picks('open_notes_for_everyone', {});
  for (const words of ['Arlo, don\'t open the notes for everyone yet', 'Arlo, stop showing the notes to everyone', 'Arlo, never open the notes for everyone', 'Arlo, open it for everyone']) {
    const res = await s.said(words);
    assert.equal(res.status, 'waiting_approval', words);
  }
  assert.deepEqual(s.t.handed, []);
  // Said in other words than the usual ones, it still runs
  assert.equal((await s.said('Arlo, let\'s all look at the notes together')).status, 'done');
  assert.deepEqual(s.t.handed.map((call) => call.tool), ['open_notes_for_everyone']);
});

test('what a model made of the words must be in the words: a timer of another length, or sharing nobody asked for, gets the sheet', async () => {
  const s = setup();
  s.picks('set_timer', { minutes: 50 });
  assert.equal((await s.said('Arlo, set a five minute timer')).status, 'waiting_approval');
  s.picks('share_notes', {});
  assert.equal((await s.said('Arlo, the notes are great, are they not')).status, 'waiting_approval');
  assert.deepEqual([s.t.handed, s.t.shared], [[], []]);
  // The sheet says the server knows who spoke
  assert.deepEqual(s.t.approval.map((one) => one.data.askerVerified), [true, true]);
});

// --- what keeps the sheet, whoever spoke ---

test('posting, muting, admitting, inviting, creating an issue and saving a doc keep the sheet for a verified owner; a reaction only when its word was not said', async () => {
  const asks = [
    ['post_to_chat', { message: 'We ship on Friday' }, 'Arlo, post we ship on Friday to the chat'],
    ['mute_participant', { name: 'Ben' }, 'Arlo, mute Ben'],
    ['admit_from_waiting_room', { name: 'Priya' }, 'Arlo, let Priya in'],
    ['invite_everyone', {}, 'Arlo, invite everyone'],
    // a reaction whose word is in the sentence is sent at once (test/agent-meeting-controls.test.js)
    ['send_reaction', { reaction: 'thumbs_up' }, 'Arlo, react to that'],
    ['github_create_issue', { title: 'Checkout fails' }, 'Arlo, create an issue: checkout fails'],
    ['zoom_save_notes', { then: 'show' }, 'Arlo, open the notes as a doc'],
  ];
  for (const [tool, args, words] of asks) {
    // A meeting of its own each time: the owners take only so many sheets at once
    const s = setup();
    s.store.setNotes(M, { summary: 'S.', decisions: [], actionItems: [], throughSeqNo: 1 });
    s.picks(tool, args);
    const res = await s.said(words);
    assert.deepEqual([res.status, res.tool], ['waiting_approval', tool], words);
    assert.equal(s.t.approval.length, 1);
    assert.deepEqual([s.t.handed, s.t.shared, s.t.githubCalls, s.t.results], [[], [], [], []]);
  }
});

test('someone else speaking, an owner who turned it off, and someone who is no longer an owner get the sheet as before', async () => {
  const s = setup();
  // Ana's name, another participant id: not her
  assert.equal((await s.said('Arlo, when do we ship?', BEN_SPEAKING)).status, 'waiting_approval');
  assert.equal(s.t.approval[0].data.askerVerified, false);
  // "Act on my voice without asking first" is off for Ana: the server still knows it is her
  s.t.voiceOff = ['user-ana'];
  assert.equal((await s.said('Arlo, when do we ship?')).status, 'waiting_approval');
  assert.equal(s.t.approval[1].data.askerVerified, true);
  // Cy has it on
  assert.equal((await s.said('Arlo, when do we ship?', CY_SPEAKING)).status, 'done');
  // No longer an owner: their participant id is nobody's
  s.t.owners = ['user-ana'];
  assert.equal((await s.said('Arlo, when do we ship?', CY_SPEAKING)).status, 'waiting_approval');
  assert.equal(s.t.approval[2].data.askerVerified, false);
  assert.equal(s.t.results.length, 1);
});

// --- stopping: "Arlo, stop sharing the notes", "Arlo, close the notes" ---

test('stop_sharing_notes: a server tool without arguments that changes the meeting, and one a verified owner\'s voice may run', () => {
  const tool = getTool('stop_sharing_notes', ON);
  assert.deepEqual([tool.runs, tool.changesMeeting, tool.spoken, Object.keys(tool.parameters.properties)], ['server', true, true, []]);
  assert.equal(getTool('stop_sharing_notes', {}).name, 'stop_sharing_notes');
});

test('an owner says or types it in their own words: sharing stops at once, as them', async () => {
  const s = setup();
  // the notes are shared: there is something to stop
  s.store.setMeta(M, { notesShared: true });
  s.picks('stop_sharing_notes', {});
  for (const words of ['stop sharing the notes', 'stop sharing notes with everyone', 'please stop sharing the notes', 'unshare the notes']) {
    const res = await s.typed(words);
    assert.deepEqual([res.status, res.tool, res.reply], ['done', 'stop_sharing_notes', 'Done: stopped sharing the notes.'], words);
  }
  const spoken = await s.said('Arlo, stop sharing the notes.');
  assert.deepEqual([spoken.status, spoken.tool], ['done', 'stop_sharing_notes']);
  assert.deepEqual(s.t.stopped, Array(5).fill('user-ana'));
  assert.deepEqual(s.t.approval, []);
  assert.deepEqual(s.store.listActions(M).at(-1).label, 'Stopped sharing the notes');
  // "close" ends what is open for everyone and the notes stay shared (owner 2026-12-02):
  // those words no longer stop the sharing without the sheet
  for (const words of ['close the notes for everyone', 'end collaborate mode']) {
    assert.equal((await s.typed(words)).status, 'waiting_approval', words);
  }
  assert.equal(s.t.stopped.length, 5);
  assert.equal(s.t.approval.length, 2);
});

test('words that are not a request to stop sharing, and anyone who is not a verified owner, get the sheet; approving stops it as the owner who agreed', async () => {
  const s = setup();
  s.store.setMeta(M, { notesShared: true });
  s.picks('stop_sharing_notes', {});
  // "stop the notes" could mean pausing Arlo: a model's reading of it is not the owner's own words
  assert.equal((await s.typed('stop the notes')).status, 'waiting_approval');
  assert.equal((await s.said('Arlo, stop sharing the notes', BEN_SPEAKING)).status, 'waiting_approval');
  assert.deepEqual(s.t.stopped, []);
  const sheet = s.t.approval[1].data;
  assert.deepEqual([sheet.question, sheet.primaryLabel], ['Stop sharing the notes with everyone? Notes that are open for everyone close too.', 'Stop sharing']);
  assert.equal(s.approvals.answer(M, sheet.id, { byUserId: 'user-cy', approve: true, done: true }), 'approved');
  await s.agent.whenIdle(M);
  assert.deepEqual(s.t.stopped, ['user-cy']);
});
