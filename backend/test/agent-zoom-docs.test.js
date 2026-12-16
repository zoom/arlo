// "Arlo, open the notes as a doc" / "share these notes as a doc": the tool
// zoom_save_notes in the agent. Who gets the sheet, whose Zoom account the
// document is created in, the order of what happens after approval, where
// the link goes, and what the record, the steps and the logs never hold.
// Zoom is a made-up connector; the models, the clock, the hands and the
// sockets are the tests'. Nothing here touches the network.
const h = require('./helpers');

h.setTestEnv({ RTMS_SERVICE_URL: 'http://127.0.0.1:9' });
delete process.env.WEB_SEARCH_ENABLED;

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAgent } = require('../src/services/agent/agent');
const { createApprovals, isFor } = require('../src/services/approvals');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');
const {
  toolNames, getTool, validateToolCall, listTools, PANEL_TOOL_NAMES, HOST_TOOL_NAMES, ALL_TOOL_NAMES,
} = require('../src/services/agent/tools');
const { decide, typedRequestCovers } = require('../src/services/agent/policy');
const {
  TOOL_TEXTS, toolStep, noHands, failedReply, zoomFailure, DOC_LINK_LINE, chatText, MAX_CHAT_ANSWER_CHARS, MAX_CHAT_MESSAGE_CHARS,
} = require('../src/services/agent/texts');
const {
  createHands, readHandsAnnouncement, handNames, HAND_ONLY, RESULT_CODES,
} = require('../src/services/agent/hands');
const { notesToText } = require('../src/lib/notesText');

const NAME = 'zoom_save_notes';
const ON = { zoomDocs: true };
const M = 'MEETING-ZOOM-DOCS==';
const ANA = { userId: 'user-ana', name: 'Ana Ruiz' }; // an owner whose Zoom sign-in may write to Zoom Docs
const CY = { userId: 'user-cy', name: 'Cy Young' }; // an owner too, where a test says so
const BEN = { userId: 'user-ben', name: 'Ben Okafor' }; // signed in, not an owner
const BEN_SPEAKING = { speakerId: '8', speakerLabel: 'Ben' };

const LINK = 'https://us01docs.zoom.us/doc/SeCrEtDocId-771';
const TITLE = 'Roadmap sync Quokka';
const NOTES = Object.freeze({
  summary: 'The Pelican launch moves to March.', decisions: ['Pelican ships in March'], actionItems: [{ text: 'Tell the Heron team', owner: 'Priya' }], throughSeqNo: 1,
});
// Nothing of the document or the notes may be where everyone, another owner, or a log reader sees it
const OF_THE_DOC = /SeCrEtDocId|us01docs|zoom\.us|Quokka|Roadmap|Pelican|Heron|Priya|Meeting notes, \d{4}/i;

const ASKED = 'Asked to save the notes to Zoom Docs';
const Q_SHOW = 'Save the notes as a Zoom Doc in your account, open it and share your screen?';
const Q_CHAT = 'Save the notes as a Zoom Doc in your account and post its link in the meeting chat? People can open it once you give them access in Zoom Docs.';
const NOBODY_LABEL = 'Asked to save the notes to Zoom Docs. Nobody who brought Arlo in has given Arlo access to Zoom Docs.';
const NO_NOTES_LABEL = 'Asked to save the notes to Zoom Docs. There are no notes yet.';
const NO_ACCESS_LABEL = 'Asked to save the notes to Zoom Docs. Arlo doesn\'t have access to Zoom Docs.';
const NOT_CONFIRMED = 'Zoom didn\'t confirm. Check Zoom Docs for the document.';

const withoutIds = (value) => JSON.stringify(value, (key, one) => (key === 'id' || key === 'actionId' ? undefined : one));

function setup(options = {}) {
  let clock = Date.UTC(2026, 10, 29, 23, 30, 0);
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
  store.appendSegment(M, { text: 'We move the launch to March.', speakerId: '7', speakerLabel: 'Ana' });
  if (options.notes !== null) store.setNotes(M, options.notes || NOTES);
  const t = {
    owners: ['user-ana'],
    docs: ['user-ana'],
    // which owners have a panel that announced which hand
    can: { open_doc: ['user-ana', 'user-cy'], post_to_chat: ['user-ana', 'user-cy'] },
    choose: async () => ({ tool: NAME, args: { then: 'show' } }),
    save: async ({ title }) => ({ ok: true, result: { kind: 'zoom_doc_created', title, url: LINK } }),
    hand: () => ({ ok: true }),
    events: [], // the order of what happened: 'save', 'result', 'hand:<tool>', 'did'
    chosen: [],
    saves: [],
    handed: [],
    thinking: [],
    did: [],
    approval: [],
    results: [],
    logged: [],
  };
  const presence = {
    ownerUserIds: (meetingId) => (store.has(meetingId) ? [...t.owners] : []),
    isOwner: (meetingId, userId) => store.has(meetingId) && t.owners.includes(userId),
  };
  const approvals = createApprovals({ now, schedule });
  const agent = createAgent({
    store,
    presence,
    approvals,
    hands: {
      run: (meetingId, call) => { t.handed.push({ meetingId, ...call }); t.events.push(`hand:${call.tool}`); return t.hand(call); },
      whoCan: (meetingId, tool) => [...(t.can[tool] || [])],
    },
    choose: (input) => { const { signal, ...given } = input; t.chosen.push(given); return t.choose(input); },
    answer: () => assert.fail('no model writes anything for a Zoom Doc'),
    hasOwnerPanel: () => true,
    zoom: {
      hasDocsAccess: (userId) => t.docs.includes(userId),
      saveNotes: (input) => { t.saves.push(input); t.events.push('save'); return t.save(input); },
    },
    send: {
      thinking: (meetingId, userIds, on, detail) => t.thinking.push({ meetingId, userIds, on, ...(detail || {}) }),
      did: (meetingId, action, audience) => { t.did.push({ meetingId, action, audience }); t.events.push(`did:${action.status}`); },
      approval: (meetingId, userIds, data) => t.approval.push({ meetingId, userIds, data }),
      result: (meetingId, userId, data) => { t.results.push({ meetingId, userId, ...data }); t.events.push('result'); },
    },
    toolOptions: ON,
    now,
    schedule,
    log: { log: (line) => t.logged.push(String(line)), warn: (line) => t.logged.push(String(line)) },
    ...options.agent,
  });
  const typed = (text, askedBy = ANA) => agent.handle(M, { text, channel: 'panel', askedBy });
  const said = (text, askedBy = BEN_SPEAKING) => agent.handle(M, { text, channel: 'voice', askedBy });
  const picks = (args) => { t.choose = async () => ({ tool: NAME, args }); };
  const sheet = () => t.approval.at(-1).data;
  const answer = async (byUserId, approve) => {
    const outcome = approvals.answer(M, sheet().id, { byUserId, approve, ...(approve && { done: true }) });
    await agent.whenIdle(M);
    return outcome;
  };
  return {
    t, agent, store, approvals, advance, typed, said, picks, sheet, approve: (by = 'user-ana') => answer(by, true), decline: (by = 'user-ana') => answer(by, false),
  };
}

/** Everything that people other than the one owner could see or read: the record, what panels were told, the steps, the logs. */
const everyoneSees = (s) => `${withoutIds(s.store.listActions(M))} ${withoutIds(s.t.did)} ${JSON.stringify(s.t.thinking)} ${s.t.logged.join('\n')}`;
const record = (s) => s.store.listActions(M).map((action) => [action.tool, action.status, action.label, action.public]);

// --- the table -------------------------------------------------------------------------

test('zoom_save_notes is in the table only with ZOOM_MCP_ENABLED: a server\'s tool that changes the meeting, as one person', () => {
  assert.equal(toolNames().includes(NAME), false);
  assert.equal(getTool(NAME), null);
  assert.equal(getTool(NAME, { zoomDocs: false }), null);
  assert.deepEqual(validateToolCall(NAME, { then: 'show' }), { ok: false });
  assert.equal(ALL_TOOL_NAMES.includes(NAME), true);
  assert.deepEqual(toolNames(ON).at(-1), NAME);

  const tool = getTool(NAME, ON);
  assert.deepEqual([tool.runs, tool.changesMeeting, tool.connector, tool.needsHost, tool.changesOutside], ['server', true, 'zoom', undefined, undefined]);
  assert.equal(PANEL_TOOL_NAMES.includes(NAME), false);
  assert.equal(HOST_TOOL_NAMES.includes(NAME), false);
  // a model gives a title (or none) and what happens next, and nothing else
  assert.deepEqual(Object.keys(tool.parameters.properties), ['title', 'then']);
  assert.deepEqual(tool.parameters.required, ['then']);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.properties.then.enum, ['show', 'chat']);
  assert.equal(tool.parameters.properties.title.maxLength, 120);
  // the model is told what it is, and what it is not
  assert.match(tool.description, /Zoom Doc/);
  assert.match(tool.description, /only when a doc, a document or a Zoom Doc/i);
  assert.match(tool.description, /not for sharing the notes without a document/i);
  assert.match(tool.description, /not for opening the notes for everyone/i);
  assert.match(tool.description, /not for posting a message/i);
  assert.match(tool.parameters.properties.then.description, /show when asked to open, show or put up/);
  assert.match(tool.parameters.properties.then.description, /chat when asked to share, send or post/);
});

test('a model\'s call: `then` and a title or none; never the notes, a URL, a folder or a file id', () => {
  const call = (args) => validateToolCall(NAME, args, ON);
  assert.deepEqual(call({ then: 'show' }), { ok: true, args: { title: null, then: 'show' } });
  assert.deepEqual(call({ then: 'chat', title: '  Q3\nplanning ' }), { ok: true, args: { title: 'Q3 planning', then: 'chat' } });
  assert.deepEqual(call({ then: 'show', title: '' }), { ok: true, args: { title: null, then: 'show' } });
  for (const args of [
    {}, { title: 'Q3 planning' }, { then: 'both' }, { then: 'SHOW' }, { then: true }, { then: 'show', title: 'ab' }, { then: 'show', title: 'x'.repeat(121) },
    { then: 'show', title: 5 }, { then: 'show', content: '# pwned' }, { then: 'show', url: LINK }, { then: 'show', parent_id: 'folder' },
    { then: 'show', file_id: 'f' }, { then: 'show', share: true }, { then: 'chat', message: 'hi' }, null, [], 'show',
  ]) {
    assert.deepEqual(call(args), { ok: false }, JSON.stringify(args));
  }
});

test('always the sheet: for speech, for someone who is not an owner, and never covered by what an owner typed', () => {
  for (const asker of ['owner', 'other']) {
    for (const whoCanAsk of ['owner', 'anyone']) {
      assert.equal(decide({ channel: 'voice', asker, whoCanAsk, toolKind: 'change', ownerPanelOpen: true }), 'sheet');
      assert.equal(decide({ channel: 'voice', asker, whoCanAsk, toolKind: 'change', ownerPanelOpen: false }), 'silent');
    }
  }
  assert.equal(decide({ channel: 'panel', asker: 'other', whoCanAsk: 'anyone', toolKind: 'change' }), 'sheet');
  assert.equal(decide({ channel: 'panel', asker: 'other', whoCanAsk: 'owner', toolKind: 'change' }), 'refuse');
  for (const typed of [
    'open the notes as a doc', 'Arlo, open the notes for this meeting as a doc please', 'share these notes as a doc', 'save the notes to Zoom Docs',
    'OPEN THE NOTES AS A DOC', 'what did we decide?', '', 5, null,
  ]) {
    for (const args of [{ then: 'show', title: null }, { then: 'chat', title: 'Q3 planning' }]) assert.equal(typedRequestCovers(typed, NAME, args), false, String(typed));
  }
});

test('what the record, the sheet, the step and the asker\'s panel say', () => {
  const texts = TOOL_TEXTS[NAME];
  const show = { then: 'show', title: TITLE };
  const chat = { then: 'chat', title: TITLE };
  assert.deepEqual([texts.asked(show), texts.asked(chat)], [ASKED, ASKED]);
  assert.deepEqual([texts.question(show), texts.primary(show), texts.done(show)], [Q_SHOW, 'Save and open', 'Saved the notes to Zoom Docs and opened the share dialog']);
  assert.deepEqual([texts.question(chat), texts.primary(chat), texts.done(chat)], [Q_CHAT, 'Save and post', 'Saved the notes to Zoom Docs and posted the link']);
  assert.deepEqual([texts.reply(show), texts.reply(chat)], ['Done: saved the notes to Zoom Docs and opened the share dialog.', 'Done: saved the notes to Zoom Docs and posted the link.']);
  // the title is in none of them: everyone reads the record
  for (const args of [show, chat]) {
    for (const key of ['asked', 'done', 'question', 'primary', 'reply']) assert.equal(/Quokka|Roadmap/.test(texts[key](args)), false, key);
  }
  assert.equal(toolStep(NAME, show), 'Saving the notes to Zoom Docs');
  assert.equal(toolStep(NAME, chat), 'Saving the notes to Zoom Docs');
  assert.equal(noHands(NAME), 'Open Arlo to let it do that.');
  assert.equal(failedReply(NAME, 'sdk_error', show), null);
  assert.equal(DOC_LINK_LINE, 'Meeting notes as a Zoom Doc: ');

  // how a failure is said
  assert.deepEqual(zoomFailure('no_zoom_access', show, { ownerTyped: true }), { label: NOBODY_LABEL, reply: 'Add Zoom Docs access in Settings to let Arlo do that.' });
  assert.deepEqual(zoomFailure('no_zoom_access', show), { label: NOBODY_LABEL, reply: 'Nobody who brought Arlo in has given Arlo access to Zoom Docs.' });
  assert.deepEqual(zoomFailure('no_notes', show), { label: NO_NOTES_LABEL, reply: null });
  for (const code of ['forbidden', 'not_signed_in', 'unauthorized']) assert.equal(zoomFailure(code, show).label, NO_ACCESS_LABEL, code);
  for (const code of ['timeout', 'unreachable', 'bad_response', 'error']) assert.equal(zoomFailure(code, chat).label, NOT_CONFIRMED, code);
  for (const code of ['no_hands', 'not_allowed', 'unsupported', 'gone']) assert.deepEqual(zoomFailure(code, show), { label: null, reply: null }, code);
  // No room for the call: nothing was sent, and the record says so in its own words
  const busy = 'Asked to save the notes to Zoom Docs. Zoom is busy right now. Try again in a moment.';
  assert.deepEqual(zoomFailure('busy', show), { label: busy, reply: busy });
  // the document exists and the second half was not done: whatever the code
  for (const code of ['share_failed', 'sdk_error', 'timeout', 'no_hands', 'not_allowed', 'empty', 'error']) {
    assert.equal(zoomFailure(code, show, { created: true }).label, 'Saved the notes to Zoom Docs. Couldn\'t open it.', code);
    assert.equal(zoomFailure(code, chat, { created: true }).label, 'Saved the notes to Zoom Docs. Couldn\'t post the link.', code);
  }
});

// --- the hands -------------------------------------------------------------------------

test('open_doc is a hand and no tool: announced and run only where notes are saved to Zoom Docs', () => {
  assert.deepEqual(HAND_ONLY, ['open_doc']);
  assert.equal(ALL_TOOL_NAMES.includes('open_doc'), false);
  assert.deepEqual(handNames(ON), [...PANEL_TOOL_NAMES, 'open_doc']);
  assert.deepEqual(handNames({ zoomDocs: false }), [...PANEL_TOOL_NAMES]);
  assert.deepEqual(handNames(), [...PANEL_TOOL_NAMES]);
  assert.deepEqual(readHandsAnnouncement({ zoomRole: 'attendee', can: ['open_doc'] }, ON), { zoomRole: 'attendee', can: ['open_doc'], state: null, timeZone: null });
  // the flag is off in this process: the name is not one, and the announcement is refused as a whole
  assert.equal(readHandsAnnouncement({ zoomRole: 'attendee', can: ['post_to_chat', 'open_doc'] }), null);
  assert.equal(readHandsAnnouncement({ zoomRole: 'attendee', can: ['open_doc'] }, { zoomDocs: false }), null);
  // a host's panel with everything announces twenty names, and all twenty are taken
  const all = [
    'post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'open_notes_for_everyone', 'close_notes_for_everyone', 'send_reaction',
    'mute_participant', 'unmute_participant', 'mute_everyone', 'open_issue', 'set_timer', 'extend_timer', 'stop_timer', 'stop_screen_share',
    'pause_arlo', 'resume_arlo', 'remove_arlo', 'create_breakout_rooms', 'close_breakout_rooms', 'open_doc',
  ];
  assert.equal(all.length, 20);
  assert.deepEqual([...all].sort(), [...handNames(ON)].sort());
  assert.deepEqual(readHandsAnnouncement({ zoomRole: 'host', can: all }, ON), { zoomRole: 'host', can: all, state: null, timeZone: null });
  // 24 names at most
  assert.notEqual(readHandsAnnouncement({ zoomRole: 'host', can: [...all, ...all.slice(0, 4)] }, ON), null);
  assert.equal(readHandsAnnouncement({ zoomRole: 'host', can: [...all, ...all.slice(0, 5)] }, ON), null);
  assert.equal(readHandsAnnouncement({ zoomRole: 'host', can: [...all.slice(0, 11), 'zoom_save_notes'] }, ON), null);
  // the panel reports as for opening an issue
  assert.equal(RESULT_CODES.includes('share_failed'), true);
});

test('the hands send open_doc only to a panel of that owner that announced it, attendee or host', async () => {
  const sent = [];
  const panel = (userId, can, zoomRole = 'attendee') => ({
    userId, zoomRole, can, since: 1, send: (message) => { sent.push({ userId, message }); return true; },
  });
  let panels = [panel('user-ana', ['post_to_chat']), panel('user-cy', ['open_doc'])];
  const make = (toolOptions) => createHands({ panels: () => panels, isOwner: (meetingId, userId) => userId !== 'user-ben', toolOptions });
  const hands = make(ON);
  assert.deepEqual(hands.whoCan(M, 'open_doc'), ['user-cy']);
  // Ana's panel did not announce it; Cy's is never used for her
  assert.deepEqual(await hands.run(M, { tool: 'open_doc', args: { url: LINK, share: true }, userId: 'user-ana' }), { ok: false, code: 'no_hands' });
  assert.deepEqual(sent, []);
  panels = [panel('user-ana', ['open_doc']), panel('user-ben', ['open_doc'])];
  const running = hands.run(M, { tool: 'open_doc', args: { url: LINK, share: true }, userId: 'user-ana' });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].userId, 'user-ana');
  const { data } = sent[0].message;
  assert.deepEqual([sent[0].message.type, data.meetingId, data.tool, data.args], ['arlo.action', M, 'open_doc', { url: LINK, share: true }]);
  assert.equal(hands.result(M, data.actionId, 'user-ana', { ok: false, code: 'share_failed' }), true);
  assert.deepEqual(await running, { ok: false, code: 'share_failed' });
  // someone who is not an owner has no hands
  assert.deepEqual(await hands.run(M, { tool: 'open_doc', args: { url: LINK, share: true }, userId: 'user-ben' }), { ok: false, code: 'no_hands' });
  // with the flag off there is no such hand
  const off = make({ zoomDocs: false });
  assert.deepEqual(off.whoCan(M, 'open_doc'), []);
  assert.deepEqual(await off.run(M, { tool: 'open_doc', args: { url: LINK, share: true }, userId: 'user-ana' }), { ok: false, code: 'unsupported' });
});

// --- the sheet -------------------------------------------------------------------------

test('an owner types "open the notes as a doc": the sheet, on their own panel, with the title and the start of the notes', async () => {
  const s = setup();
  const result = await s.typed('open the notes for this meeting as a doc');
  assert.deepEqual([result.status, result.tool, result.askerIsAsked], ['waiting_approval', NAME, true]);
  // nothing was created, and nothing sent to a panel
  assert.deepEqual([s.t.saves, s.t.handed, s.t.results], [[], [], []]);
  const { data, userIds } = s.t.approval.at(-1);
  assert.deepEqual(userIds, ['user-ana']);
  assert.deepEqual([data.kind, data.question, data.primaryLabel, data.channel, data.askerVerified], ['agent_action', Q_SHOW, 'Save and open', 'panel', true]);
  // the title nobody gave is the server's, with the day in UTC
  assert.equal(data.body, `Meeting notes, 2026-11-29\n\n${notesToText(NOTES)}`);
  assert.equal(data.request, 'open the notes for this meeting as a doc');
  assert.deepEqual(record(s), [[NAME, 'waiting_approval', ASKED, true]]);
  // the model that picks got the request and nothing of the notes
  assert.deepEqual(s.t.chosen, [{
    request: 'open the notes for this meeting as a doc',
    state: ['The notes are not shared.', 'Not known: whether the notes are open as a document, a screen is shared or a timer runs.'],
  }]);
  assert.equal(OF_THE_DOC.test(everyoneSees(s)), false);
});

test('the sheet\'s body is cut to 500 characters at a word, and what a model gave as the title is on it', async () => {
  const long = { summary: 'Pelican '.repeat(200), decisions: ['d'], actionItems: [], throughSeqNo: 1 };
  const s = setup({ notes: long });
  s.picks({ then: 'chat', title: TITLE });
  await s.said('Arlo, share these notes as a doc called Roadmap sync Quokka');
  const { data } = s.t.approval.at(-1);
  assert.deepEqual([data.question, data.primaryLabel, data.channel, data.askedBy, data.askerVerified], [Q_CHAT, 'Save and post', 'voice', 'Ben', false]);
  assert.equal(data.body.length <= 500, true);
  assert.equal(data.body.startsWith(`${TITLE}\n\nSummary\nPelican Pelican`), true);
  assert.match(data.body, /Pelican…$/);
  // the record has neither the title nor the notes
  assert.deepEqual(record(s), [[NAME, 'waiting_approval', ASKED, true]]);
  assert.equal(OF_THE_DOC.test(everyoneSees(s)), false);
});

test('notes with control and invisible characters are shown on the sheet as plain lines', async () => {
  const s = setup({ notes: { summary: 'One\u202E two\u0007\u200B', decisions: ['a\nb'], actionItems: [], throughSeqNo: 1 } });
  await s.typed('open the notes as a doc');
  assert.equal(s.sheet().body, 'Meeting notes, 2026-11-29\n\nSummary\nOne two\n\nDecisions\n- a b');
});

test('the sheet goes only to the owners whose Zoom sign-in may write to Zoom Docs', async () => {
  const s = setup();
  s.t.owners = ['user-ana', 'user-cy'];
  s.t.docs = ['user-cy', 'user-ben'];
  // Ana typed it, and it is Cy who is asked
  const result = await s.typed('open the notes as a doc');
  assert.deepEqual([result.status, result.askerIsAsked], ['waiting_approval', false]);
  assert.deepEqual(s.t.approval.at(-1).userIds, ['user-cy']);
  const approval = s.approvals.get(M, s.sheet().id);
  assert.deepEqual([isFor(approval, 'user-cy'), isFor(approval, 'user-ana'), isFor(approval, 'user-ben')], [true, false, false]);
  // (the route lets only Cy answer it, test/agent-zoom-docs-routes.test.js)
  await s.approve('user-cy');
  // as Cy, in Cy's account, on Cy's panel
  assert.deepEqual(s.t.saves.map((save) => save.userId), ['user-cy']);
  assert.deepEqual(s.t.results.map((one) => one.userId), ['user-cy']);
  assert.deepEqual(s.t.handed.map((one) => [one.tool, one.userId]), [['open_doc', 'user-cy']]);
});

test('nobody who brought Arlo in has the scope: no sheet, and it says so', async () => {
  const s = setup();
  s.t.docs = ['user-ben'];
  const owner = await s.typed('open the notes as a doc');
  assert.deepEqual([owner.status, owner.code, owner.reply], ['failed', 'no_zoom_access', 'Add Zoom Docs access in Settings to let Arlo do that.']);
  assert.deepEqual(record(s), [[NAME, 'failed', NOBODY_LABEL, true]]);
  // someone who is not an owner cannot add it
  s.store.setMeta(M, { whoCanAsk: 'anyone' });
  const other = await s.typed('open the notes as a doc', BEN);
  assert.deepEqual([other.status, other.code, other.reply], ['failed', 'no_zoom_access', 'Nobody who brought Arlo in has given Arlo access to Zoom Docs.']);
  const spoken = await s.said('Arlo, open the notes as a doc');
  assert.deepEqual([spoken.status, spoken.code], ['failed', 'no_zoom_access']);
  assert.deepEqual([s.t.approval, s.t.saves, s.t.handed], [[], [], []]);
  assert.deepEqual(s.t.logged.filter((line) => /zoom_save_notes/.test(line)), [
    'Arlo agent: zoom_save_notes failed (no_zoom_access) (panel)', 'Arlo agent: zoom_save_notes failed (no_zoom_access) (panel)', 'Arlo agent: zoom_save_notes failed (no_zoom_access) (voice)',
  ]);
});

test('no notes yet: no sheet', async () => {
  for (const notes of [null, { summary: ' ', decisions: [], actionItems: [], throughSeqNo: 1 }]) {
    const s = setup({ notes });
    // eslint-disable-next-line no-await-in-loop
    const result = await s.typed('open the notes as a doc');
    assert.deepEqual([result.status, result.code, result.reply], ['failed', 'no_notes', undefined]);
    assert.deepEqual(record(s), [[NAME, 'failed', NO_NOTES_LABEL, true]]);
    assert.deepEqual([s.t.approval, s.t.saves], [[], []]);
  }
});

test('declined or no answer: nothing is created, and the record says only what was asked', async () => {
  const s = setup();
  await s.typed('open the notes as a doc');
  assert.equal(await s.decline(), 'declined');
  await s.typed('open the notes as a doc');
  s.advance(61_000);
  await s.agent.whenIdle(M);
  assert.deepEqual(record(s), [[NAME, 'declined', ASKED, true], [NAME, 'expired', ASKED, true]]);
  assert.deepEqual([s.t.saves, s.t.handed, s.t.results], [[], [], []]);
});

// --- after approval --------------------------------------------------------------------

test('show: the document is created as the owner who agreed, they get the link first, then their panel opens it', async () => {
  const s = setup();
  s.picks({ then: 'show', title: TITLE });
  await s.said('Arlo, open the notes as a doc called Roadmap sync Quokka');
  // the notes change while the sheet waits: what is saved is the notes as they are when the owner agrees
  const later = { ...NOTES, summary: 'The Pelican launch moves to April.' };
  s.store.setNotes(M, later);
  assert.equal(await s.approve(), 'approved');

  assert.equal(s.t.saves.length, 1);
  assert.deepEqual([s.t.saves[0].userId, s.t.saves[0].title, s.t.saves[0].notes.summary], ['user-ana', TITLE, 'The Pelican launch moves to April.']);
  assert.deepEqual(Object.keys(s.t.saves[0]), ['userId', 'title', 'notes']);
  const [action] = s.store.listActions(M);
  assert.deepEqual(s.t.results, [{ meetingId: M, userId: 'user-ana', actionId: action.id, result: { kind: 'zoom_doc_created', title: TITLE, url: LINK } }]);
  assert.deepEqual(s.t.handed, [{ meetingId: M, tool: 'open_doc', args: { url: LINK, share: true }, userId: 'user-ana' }]);
  // the order: created, the owner told, the panel asked, then how it ended
  assert.deepEqual(s.t.events, ['save', 'result', 'hand:open_doc', 'did:done']);
  assert.deepEqual(record(s), [[NAME, 'done', 'Saved the notes to Zoom Docs and opened the share dialog', true]]);
  // the owners were told what Arlo is doing, in the server's words: the two halves
  assert.deepEqual(s.t.thinking.filter((one) => one.on).map((one) => one.step).slice(-2), ['Saving the notes to Zoom Docs', 'Opening the Zoom Doc']);
  assert.equal(s.t.logged.at(-1), 'Arlo agent: zoom_save_notes done (voice)');
  assert.equal(OF_THE_DOC.test(everyoneSees(s)), false);
});

test('chat: the one fixed sentence and the link, posted from the panel of the owner who agreed', async () => {
  const s = setup();
  s.picks({ then: 'chat' });
  await s.typed('share these notes as a doc');
  await s.approve();
  assert.deepEqual(s.t.events, ['save', 'result', 'hand:post_to_chat', 'did:done']);
  assert.deepEqual(s.t.handed, [{
    meetingId: M, tool: 'post_to_chat', args: { message: `Arlo: Meeting notes as a Zoom Doc: ${LINK}` }, userId: 'user-ana',
  }]);
  assert.deepEqual(s.t.results.map((one) => [one.userId, one.result]), [['user-ana', { kind: 'zoom_doc_created', title: 'Meeting notes, 2026-11-29', url: LINK }]]);
  assert.deepEqual(record(s), [[NAME, 'done', 'Saved the notes to Zoom Docs and posted the link', true]]);
  assert.equal(OF_THE_DOC.test(everyoneSees(s)), false);
});

test('the sentence and a link of 300 characters fit in what may be posted, unchanged', () => {
  const longest = `https://us01docs.zoom.us/doc/${'A'.repeat(300 - 29)}`;
  assert.equal(longest.length, 300);
  const line = `${DOC_LINK_LINE}${longest}`;
  assert.equal(line.length, 329);
  // longer than a post_to_chat message may be, and within what an approved answer may be
  assert.equal(line.length > MAX_CHAT_MESSAGE_CHARS, true);
  assert.equal(chatText(line, MAX_CHAT_ANSWER_CHARS), line);
  assert.notEqual(chatText(line, MAX_CHAT_MESSAGE_CHARS), line);
  for (const link of [LINK, 'https://zoom.us/d/a?x=1&y=%20#frag', 'https://docs.zoom.us/~!$&\'()*+,;=:@-._/x']) {
    assert.equal(chatText(`${DOC_LINK_LINE}${link}`, MAX_CHAT_ANSWER_CHARS), `${DOC_LINK_LINE}${link}`, link);
  }
});

test('a link of 300 characters is posted whole', async () => {
  const longest = `https://us01docs.zoom.us/doc/${'A'.repeat(300 - 29)}`;
  const s = setup();
  s.picks({ then: 'chat' });
  s.t.save = async ({ title }) => ({ ok: true, result: { kind: 'zoom_doc_created', title, url: longest } });
  await s.typed('share these notes as a doc');
  await s.approve();
  assert.deepEqual(s.t.handed.map((one) => one.args.message), [`Arlo: Meeting notes as a Zoom Doc: ${longest}`]);
  assert.equal(record(s)[0][1], 'done');
});

test('the owner who agreed has no panel that can do the second half: nothing is created', async () => {
  for (const [then, hand] of [['show', 'open_doc'], ['chat', 'post_to_chat']]) {
    const s = setup();
    s.picks({ then });
    // another owner's panel could; it is never used
    s.t.owners = ['user-ana', 'user-cy'];
    s.t.can[hand] = ['user-cy'];
    // eslint-disable-next-line no-await-in-loop
    await s.typed('open the notes as a doc');
    // eslint-disable-next-line no-await-in-loop
    await s.approve();
    assert.deepEqual([s.t.saves, s.t.handed, s.t.results], [[], [], []], then);
    assert.deepEqual(record(s), [[NAME, 'failed', 'Open Arlo to let it do that.', true]], then);
    assert.equal(s.t.logged.at(-1), 'Arlo agent: zoom_save_notes failed (no_hands) (panel)');
  }
});

test('the scope is asked again when the owner agrees: without it nothing is sent', async () => {
  const s = setup();
  await s.typed('open the notes as a doc');
  s.t.docs = [];
  await s.approve();
  assert.deepEqual([s.t.saves, s.t.handed, s.t.results], [[], [], []]);
  assert.deepEqual(record(s), [[NAME, 'failed', NO_ACCESS_LABEL, true]]);
  assert.equal(s.t.logged.at(-1), 'Arlo agent: zoom_save_notes failed (forbidden) (panel)');
});

test('an answer from an owner the sheet was not for creates nothing: the scope is theirs to have', async () => {
  const s = setup();
  s.t.owners = ['user-ana', 'user-cy'];
  await s.typed('open the notes as a doc');
  // the approval routes refuse Cy; even past them, the run asks for the scope of whoever agreed
  await s.approve('user-cy');
  assert.deepEqual([s.t.saves, s.t.handed, s.t.results], [[], [], []]);
  assert.deepEqual(record(s), [[NAME, 'failed', NO_ACCESS_LABEL, true]]);
});

test('the notes went while the sheet waited: nothing is created', async () => {
  const s = setup();
  await s.typed('open the notes as a doc');
  s.store.setNotes(M, { summary: '', decisions: [], actionItems: [], throughSeqNo: 2 });
  await s.approve();
  assert.deepEqual([s.t.saves, s.t.handed], [[], []]);
  assert.deepEqual(record(s), [[NAME, 'failed', NO_NOTES_LABEL, true]]);
});

test('someone who is no longer an owner when the run starts creates nothing', async () => {
  const s = setup();
  s.t.owners = ['user-ana', 'user-cy'];
  s.t.docs = ['user-ana', 'user-cy'];
  await s.typed('open the notes as a doc');
  s.t.owners = ['user-ana'];
  s.approvals.answer(M, s.sheet().id, { byUserId: 'user-cy', approve: true, done: true });
  await s.agent.whenIdle(M);
  assert.deepEqual([s.t.saves, s.t.handed, s.t.results], [[], [], []]);
  assert.equal(record(s)[0][1], 'failed');
});

test('Zoom refuses, or does not confirm: the record says which, and the create is never sent again', async () => {
  for (const [code, label] of [
    ['forbidden', NO_ACCESS_LABEL], ['not_signed_in', NO_ACCESS_LABEL], ['unauthorized', NO_ACCESS_LABEL],
    ['timeout', NOT_CONFIRMED], ['unreachable', NOT_CONFIRMED], ['bad_response', NOT_CONFIRMED],
  ]) {
    const s = setup();
    s.t.save = async () => ({ ok: false, code });
    // eslint-disable-next-line no-await-in-loop
    await s.typed('open the notes as a doc');
    // eslint-disable-next-line no-await-in-loop
    await s.approve();
    assert.equal(s.t.saves.length, 1, code);
    assert.deepEqual([s.t.handed, s.t.results], [[], []], code);
    assert.deepEqual(record(s), [[NAME, 'failed', label, true]], code);
    assert.equal(s.t.logged.at(-1), `Arlo agent: zoom_save_notes failed (${code}) (panel)`);
  }
});

test('a connector that throws, answers nonsense, or gives a link that is not Zoom\'s: not confirmed, nothing opened or posted', async () => {
  for (const save of [
    async () => { throw new Error(`boom ${LINK}`); },
    async () => null,
    async () => ({ ok: true }),
    async () => ({ ok: true, result: { kind: 'zoom_doc_created', title: TITLE, url: 'https://evil.example/doc' } }),
    async () => ({ ok: true, result: { kind: 'zoom_doc_created', title: TITLE, url: `${LINK}\u202E` } }),
    async () => ({ ok: true, result: { kind: 'zoom_doc_created', title: 'x'.repeat(121), url: LINK } }),
    async () => ({ ok: false, code: `leak ${LINK}` }),
  ]) {
    const s = setup();
    s.t.save = save;
    // eslint-disable-next-line no-await-in-loop
    await s.typed('open the notes as a doc');
    // eslint-disable-next-line no-await-in-loop
    await s.approve();
    assert.deepEqual([s.t.handed, s.t.results], [[], []]);
    assert.deepEqual(record(s), [[NAME, 'failed', NOT_CONFIRMED, true]]);
    assert.equal(OF_THE_DOC.test(everyoneSees(s)), false);
  }
});

test('no answer from Zoom in time: not confirmed, and a late answer does nothing', async () => {
  const s = setup();
  let finish;
  s.t.save = () => new Promise((resolve) => { finish = resolve; });
  await s.typed('open the notes as a doc');
  s.approvals.answer(M, s.sheet().id, { byUserId: 'user-ana', approve: true, done: true });
  await new Promise((resolve) => { setImmediate(resolve); });
  // 20 seconds is the limit of other steps; creating has room for a connect and a call
  s.advance(20_000);
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.equal(record(s)[0][1], 'pending');
  s.advance(10_000);
  await s.agent.whenIdle(M);
  assert.deepEqual(record(s), [[NAME, 'failed', NOT_CONFIRMED, true]]);
  finish({ ok: true, result: { kind: 'zoom_doc_created', title: TITLE, url: LINK } });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual([s.t.saves.length, s.t.handed, s.t.results], [1, [], []]);
});

test('created, then the panel did not open it or post the link: failed, saying both, and the owner has the link', async () => {
  for (const [then, label] of [['show', 'Saved the notes to Zoom Docs. Couldn\'t open it.'], ['chat', 'Saved the notes to Zoom Docs. Couldn\'t post the link.']]) {
    for (const code of ['share_failed', 'sdk_error', 'not_allowed', 'timeout', 'no_hands', 'something_else']) {
      const s = setup();
      s.picks({ then });
      s.t.hand = () => ({ ok: false, code });
      // eslint-disable-next-line no-await-in-loop
      await s.typed('open the notes as a doc');
      // eslint-disable-next-line no-await-in-loop
      await s.approve();
      assert.equal(s.t.saves.length, 1);
      assert.deepEqual(s.t.results.map((one) => [one.userId, one.result.url]), [['user-ana', LINK]]);
      assert.deepEqual(s.t.events, ['save', 'result', `hand:${then === 'show' ? 'open_doc' : 'post_to_chat'}`, 'did:failed']);
      assert.deepEqual(record(s), [[NAME, 'failed', label, true]], `${then} ${code}`);
      assert.equal(OF_THE_DOC.test(everyoneSees(s)), false);
    }
  }
});

test('the meeting\'s data goes while Zoom is asked: nothing is told, opened or posted', async () => {
  const s = setup();
  let finish;
  s.t.save = () => new Promise((resolve) => { finish = resolve; });
  await s.typed('open the notes as a doc');
  s.approvals.answer(M, s.sheet().id, { byUserId: 'user-ana', approve: true, done: true });
  await new Promise((resolve) => { setImmediate(resolve); });
  s.store.deleteMeeting(M);
  s.agent.forget(M);
  finish({ ok: true, result: { kind: 'zoom_doc_created', title: TITLE, url: LINK } });
  await new Promise((resolve) => { setImmediate(resolve); });
  await new Promise((resolve) => { setImmediate(resolve); });
  assert.deepEqual([s.t.handed, s.t.results], [[], []]);
});

test('someone who is not an owner asks under "anyone can ask": the sheet for an owner, the document in that owner\'s account, nothing for the asker', async () => {
  const s = setup();
  s.store.setMeta(M, { whoCanAsk: 'anyone' });
  s.t.docs = ['user-ana', 'user-ben'];
  const result = await s.typed('open the notes as a doc', BEN);
  assert.deepEqual([result.status, result.askerIsAsked], ['waiting_approval', false]);
  assert.deepEqual(s.t.approval.at(-1).userIds, ['user-ana']);
  await s.approve();
  assert.deepEqual(s.t.saves.map((save) => save.userId), ['user-ana']);
  assert.deepEqual(s.t.results.map((one) => one.userId), ['user-ana']);
  assert.deepEqual(s.t.handed.map((one) => one.userId), ['user-ana']);
  // under "only I", someone who is not an owner is refused before anything
  s.store.setMeta(M, { whoCanAsk: 'owner' });
  assert.deepEqual(await s.typed('open the notes as a doc', BEN), { status: 'refused', reason: 'not_allowed' });
});

test('with the flag off there is no such tool: a model that names it has picked nothing', async () => {
  const s = setup({ agent: { toolOptions: { zoomDocs: false }, answer: async () => 'In March.' } });
  const result = await s.typed('open the notes as a doc');
  // a typed request no tool fits is a question about the meeting
  assert.deepEqual([result.status, result.tool], ['answered', 'answer_from_meeting']);
  assert.deepEqual([s.t.approval, s.t.saves], [[], []]);
  assert.equal(listTools({ zoomDocs: false }).some((tool) => tool.connector === 'zoom'), false);
});

test('an agent without a Zoom connector asks nobody and creates nothing', async () => {
  const s = setup({ agent: { zoom: undefined } });
  const result = await s.typed('open the notes as a doc');
  assert.deepEqual([result.status, result.code], ['failed', 'no_zoom_access']);
});
