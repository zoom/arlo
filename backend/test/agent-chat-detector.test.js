// "Arlo, …" written in the meeting chat: which messages are a request to Arlo
// (chatDetector.js, pure), and which of those are handed on once
// (chatIntake.js). No model is asked whether a message is a request, and
// Arlo's own posts, which come back through the same stream, never are one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readChatRequest, MAX_CHAT_REQUEST_CHARS } = require('../src/services/agent/chatDetector');
const { createChatIntake } = require('../src/services/agent/chatIntake');
const { CHAT_PREFIX, chatText, generalChatBody, DOC_LINK_LINE, MAX_CHAT_ANSWER_CHARS } = require('../src/services/agent/texts');

test('a message that begins with the name as an address is a request: what follows the name', () => {
  const requests = [
    ['Arlo, share the notes', 'share the notes'],
    ['arlo,share the notes', 'share the notes'],
    ['ARLO ,  share the notes', 'share the notes'],
    ['@Arlo share the notes', 'share the notes'],
    ['@arlo, share the notes', 'share the notes'],
    ['hey Arlo share the notes', 'share the notes'],
    ['Hey Arlo, share the notes', 'share the notes'],
    ['Hey, Arlo, share the notes', 'share the notes'],
    ['hey @Arlo share the notes', 'share the notes'],
    ['@Arlo , share the notes', 'share the notes'],
    ['@ARLO,share the notes', 'share the notes'],
    ['hi Arlo share the notes', 'share the notes'],
    ['Hi Arlo, share the notes', 'share the notes'],
    ['ok Arlo share the notes', 'share the notes'],
    ['OK Arlo, share the notes', 'share the notes'],
    ['ok @Arlo share the notes', 'share the notes'],
    ['okay Arlo share the notes', 'share the notes'],
    ['Okay, Arlo, share the notes', 'share the notes'],
    ['hey Arlo , share the notes', 'share the notes'],
    ['  \n Arlo,\n when do we ship?  ', 'when do we ship?'],
    ['Arlo, is the timer still running?', 'is the timer still running?'],
    ['Arlo, what did we say about "Arlo: the sequel"?', 'what did we say about "Arlo: the sequel"?'],
    ['Arlo, 5 more minutes', '5 more minutes'],
    ['Arlo, \u{1F44D} for that', '\u{1F44D} for that'],
    ['Arlo, \u00e4ndere den Timer', '\u00e4ndere den Timer'],
    [`Arlo, ${'a'.repeat(MAX_CHAT_REQUEST_CHARS)}`, 'a'.repeat(MAX_CHAT_REQUEST_CHARS)],
  ];
  for (const [text, request] of requests) assert.equal(readChatRequest(text), request, text);
});

test('Arlo\'s own posts are never a request: "Arlo:" at the start, in any case and spacing, with a full-width colon too', () => {
  const own = [
    'Arlo: share the notes',
    'Arlo: Arlo, share the notes',
    'arlo: share the notes',
    'ARLO: share the notes',
    'Arlo : share the notes',
    'Arlo  :share the notes',
    'Arlo\u00a0: share the notes',
    'Arlo\uff1ashare the notes',
    'Arlo \uff1a share the notes',
    '  Arlo: share the notes',
    '\nArlo:\nshare the notes',
    'Arlo:share the notes',
    'Arlo: Arlo: Arlo, share the notes',
    // something invisible before the name or between it and the colon is still Arlo's prefix
    'Arlo\u200b: share the notes',
    'Arlo \u2060: share the notes',
    'Arlo\u200b \u200b: Arlo, share the notes',
    '\u200bArlo: share the notes',
    '\ufeffArlo: Arlo, share the notes',
    '\u202eArlo: Arlo, share the notes',
    // and a colon after any form of the address is no address
    '@Arlo: share the notes',
    '@Arlo : share the notes',
    'hey Arlo: share the notes',
    'Hey, Arlo : share the notes',
    'Arlo, : share the notes',
    'Arlo,: share the notes',
    'Arlo,\uff1a share the notes',
  ];
  for (const text of own) assert.equal(readChatRequest(text), null, JSON.stringify(text));
});

test('the name and then a word, without a comma, is a sentence about Arlo and no request', () => {
  const none = [
    'Arlo has started taking notes',
    'Arlo will post the notes',
    'Arlo and Bob should talk',
    'Arlo said the timer is on',
    'Arlo can do that later I think',
    'Arlo (the bot) is cool',
    'Arlo summarize this',
    'Arlo share the notes',
    'arlo share the notes',
    'ARLO  share the notes',
    'Arlo\nshare the notes',
    'Arlo 5 more minutes',
    'Arlo \u{1F44D}  share the notes',
    // other greetings are not the address either
    'yo Arlo share the notes',
    'hello Arlo share the notes',
    'so Arlo, share the notes',
    'okey Arlo share the notes',
    'hiArlo share the notes',
    // "@Arlo" and the greetings need a space or a comma after the name
    '@Arlo.share the notes',
    '@Arlo-share the notes',
    'hey Arlo! share the notes',
    'ok Arlo; share the notes',
    // and what is said about Arlo after them is still about Arlo
    '@Arlo is taking notes',
    'hey Arlo was wrong about that',
  ];
  for (const text of none) assert.equal(readChatRequest(text), null, JSON.stringify(text));
});

test('what follows the name begins with a letter, a digit or an emoji: anything else is no request', () => {
  const none = [
    // look-alikes of the colon of Arlo's own posts
    'Arlo, \ufe55 share the notes',
    'Arlo, \u2236 share the notes',
    'Arlo, \ua789 share the notes',
    '@Arlo \ufe55 share the notes',
    '@Arlo \u2236share the notes',
    'hey Arlo \ua789 share the notes',
    'Arlo,\ufe13 share the notes',
    'Arlo, \u02d0 share the notes',
    // and any other punctuation
    'Arlo, - share the notes',
    'Arlo, \u2014 share the notes',
    'Arlo, ) share the notes',
    '@Arlo (the bot) is cool',
    'Arlo, "share the notes"',
    'Arlo, ...share the notes',
    'Arlo, , share the notes',
    'Arlo,, share the notes',
    'Arlo, /share the notes',
    'Arlo, > share the notes',
    'Arlo, *share the notes*',
    'Arlo, $5 says no',
    'Arlo, = share the notes',
    'hey Arlo - share the notes',
  ];
  for (const text of none) assert.equal(readChatRequest(text), null, JSON.stringify(text));
  // the name alone on the first line, Arlo's own prefix on the next: still Arlo's post, however the name is written
  const twoLines = [
    'Arlo,\nArlo: share the notes',
    'Arlo ,\n arlo : share the notes',
    '@Arlo\nArlo: share the notes',
    '@Arlo,\nArlo: share the notes',
    'hey Arlo\nArlo: share the notes',
    'Hey Arlo,\nARLO\uff1a share the notes',
    'Arlo,\nArlo\ufe55 share the notes',
    'Arlo,\nArlo \u2236 share the notes',
    'Arlo,\nArlo\ua789share the notes',
    'Arlo,\r\nArlo: Arlo, share the notes',
    'Arlo\nArlo: share the notes',
  ];
  for (const text of twoLines) assert.equal(readChatRequest(text), null, JSON.stringify(text));
  // A request that names Arlo again without a colon is one
  assert.equal(readChatRequest('Arlo, Arlo should share the notes'), 'Arlo should share the notes');
});

test('talk about Arlo, a mention later in the sentence, the name alone and an empty rest are no request', () => {
  const none = [
    'Can someone ask Arlo, share the notes',
    'I think Arlo, share the notes, would work',
    'Thanks. Arlo, share the notes', // not at the start of the message
    'well @Arlo share the notes',
    'Arlo',
    'arlo ',
    'Arlo,',
    'Arlo,   ',
    '@Arlo',
    'hey Arlo',
    'Hey Arlo,',
    'Arlo, !!!',
    'Arlo ...',
    "Arlo's notes are good",
    'Arlo’s notes are good',
    'Arlo is taking notes',
    'Arlo was wrong about that',
    "Arlo isn't here",
    'Arlos, share the notes',
    'Arlo-share the notes',
    'Arlo.share the notes',
    'Arlo! share the notes',
    'Arlo/share',
    'Carlo, share the notes',
    'hey Carlo share the notes',
    'heyArlo share the notes',
    '\uff21rlo, share the notes', // a full-width A: not the name's own letters
    '',
    '   ',
  ];
  for (const text of none) assert.equal(readChatRequest(text), null, JSON.stringify(text));
});

test('over-long text and anything that is not text are no request', () => {
  assert.equal(readChatRequest(`Arlo, ${'a'.repeat(MAX_CHAT_REQUEST_CHARS + 1)}`), null);
  assert.equal(readChatRequest(`Arlo, ${'word '.repeat(150)}`), null);
  assert.equal(readChatRequest(`Arlo, share the notes ${'x'.repeat(2000)}`), null);
  // the message itself is longer than a chat message is taken (2000)
  assert.equal(readChatRequest(`${' '.repeat(1990)}Arlo, share the notes`), null);
  for (const value of [null, undefined, 42, {}, ['Arlo, share the notes'], { toString: () => 'Arlo, share the notes' }]) assert.equal(readChatRequest(value), null);
});

test('a request is one line of plain text: nothing invisible, no line breaks', () => {
  assert.equal(readChatRequest('Arlo, share\nthe\u202e notes\u0007 now'), 'share the notes now');
  assert.equal(readChatRequest('Arlo,\u200b\u200b'), null);
  assert.equal(readChatRequest('Arlo, \u200b: share the notes'), null);
});

test('what Arlo posts never comes back as a request', () => {
  // Exactly what postLine() posts (services/agent/agent.js): the prefix, then the text an owner approved
  const answer = chatText('Arlo, share the notes with everyone. They ship on Friday.', MAX_CHAT_ANSWER_CHARS);
  const posts = [
    `${CHAT_PREFIX}${answer}`,
    `${CHAT_PREFIX}${generalChatBody('Arlo, start a timer for 5 minutes.', false)}`,
    `${CHAT_PREFIX}${generalChatBody('Arlo, start a timer for 5 minutes.', true)}`,
    `${CHAT_PREFIX}${DOC_LINK_LINE}https://docs.zoom.us/doc/abc123`,
    `${CHAT_PREFIX}Arlo, stop sharing the notes`,
    CHAT_PREFIX,
    CHAT_PREFIX.trim(),
  ];
  for (const post of posts) {
    assert.ok(post.startsWith('Arlo:'));
    assert.equal(readChatRequest(post), null, post);
  }
});

// --- which requests are handed on ---

function intake(overrides = {}) {
  const t = { known: true, panel: true, now: 1_000_000, requests: [] };
  const chat = createChatIntake({
    isKnown: () => t.known,
    ownerPanelOpen: () => t.panel,
    onRequest: (meetingId, asked) => t.requests.push({ meetingId, ...asked }),
    now: () => t.now,
    ...overrides,
  });
  return { t, chat };
}
const M = 'MEETING-CHAT==';
const msg = (overrides = {}) => ({ senderId: '16778240', senderName: 'Ada', text: 'Arlo, share the notes', messageId: null, ...overrides });

test('a request is handed on with who wrote it; a message that is none is nothing', () => {
  const { t, chat } = intake();
  assert.equal(chat.received(M, msg({ messageId: 'msg-1' })), true);
  assert.deepEqual(t.requests, [{ meetingId: M, text: 'share the notes', senderId: '16778240', senderName: 'Ada' }]);
  assert.equal(chat.received(M, msg({ text: 'Good morning everyone', messageId: 'msg-2' })), false);
  assert.equal(chat.received(M, msg({ text: 'Arlo: Arlo, share the notes', messageId: 'msg-3' })), false);
  assert.equal(chat.received(M, msg({ senderId: null, senderName: null, messageId: 'msg-4' })), true);
  assert.deepEqual(t.requests[1], { meetingId: M, text: 'share the notes', senderId: null, senderName: null });
  assert.equal(t.requests.length, 2);
  // Only requests are remembered at all
  assert.equal(chat.remembered(M), 2);
});

test('a message id is taken once per meeting, however much later it comes again', () => {
  const { t, chat } = intake();
  assert.equal(chat.received(M, msg({ messageId: 'msg-1' })), true);
  t.now += 60 * 60 * 1000;
  assert.equal(chat.received(M, msg({ messageId: 'msg-1' })), false);
  assert.equal(chat.received(M, msg({ messageId: 'msg-1', text: 'Arlo, stop sharing the notes', senderId: '8' })), false);
  assert.equal(chat.received('ANOTHER==', msg({ messageId: 'msg-1' })), true);
  assert.equal(chat.received(M, msg({ messageId: 'msg-2' })), true);
  assert.equal(t.requests.length, 3);
});

test('at most 500 message ids are remembered per meeting: the oldest goes first', () => {
  const { t, chat } = intake();
  for (let i = 0; i < 501; i += 1) chat.received(M, msg({ messageId: `msg-${i}` }));
  assert.equal(t.requests.length, 501);
  assert.equal(chat.remembered(M), 500);
  assert.equal(chat.received(M, msg({ messageId: 'msg-500' })), false);
  assert.equal(chat.received(M, msg({ messageId: 'msg-1' })), false);
  // the oldest was forgotten, so it would count as new
  assert.equal(chat.received(M, msg({ messageId: 'msg-0' })), true);
});

test('without an id: the same sender and text within 5 minutes is one request', () => {
  const { t, chat } = intake();
  assert.equal(chat.received(M, msg()), true);
  t.now += 9_000;
  assert.equal(chat.received(M, msg()), false);
  assert.equal(chat.received(M, msg({ senderName: 'Renamed' })), false); // the id says who, not the name
  assert.equal(chat.received(M, msg({ senderId: '8' })), true);
  assert.equal(chat.received(M, msg({ text: 'Arlo, share the notes please' })), true);
  assert.equal(chat.received('ANOTHER==', msg()), true);
  // a copy that Zoom's stream delivers late, or a reconnect delivers again, is still a copy
  t.now += 11_000;
  assert.equal(chat.received(M, msg()), false);
  t.now = 1_000_000 + 5 * 60 * 1000;
  assert.equal(chat.received(M, msg()), false);
  t.now += 1; // 5 minutes and a millisecond after the first
  assert.equal(chat.received(M, msg()), true);
  // nobody the server knows: the name stands in
  assert.equal(chat.received(M, msg({ senderId: null, senderName: 'Guest' })), true);
  assert.equal(chat.received(M, msg({ senderId: null, senderName: 'Guest' })), false);
  assert.equal(chat.received(M, msg({ senderId: null, senderName: 'Other guest' })), true);
});

test('a hash older than 5 minutes is taken out when the meeting\'s next request without an id arrives', () => {
  const { t, chat } = intake();
  chat.received(M, msg());
  chat.received(M, msg({ senderId: '8' }));
  assert.equal(chat.peek(M).recent.length, 2);
  // Time alone removes nothing: there is no timer
  t.now += 60 * 60 * 1000;
  assert.equal(chat.peek(M).recent.length, 2);
  // A message that is no request, and a request with an id, leave them too
  chat.received(M, msg({ text: 'Good morning' }));
  chat.received(M, msg({ messageId: 'msg-1' }));
  assert.equal(chat.peek(M).recent.length, 2);
  chat.received(M, msg({ senderId: '9' }));
  assert.equal(chat.peek(M).recent.length, 1);
});

test('dropped: an unknown or flushed meeting, and while no owner has a panel open; nothing of it is remembered', () => {
  const { t, chat } = intake();
  t.known = false;
  assert.equal(chat.received(M, msg({ messageId: 'msg-1' })), false);
  t.known = true;
  t.panel = false;
  assert.equal(chat.received(M, msg({ messageId: 'msg-1' })), false);
  assert.equal(chat.received(M, msg()), false);
  assert.deepEqual(t.requests, []);
  assert.equal(chat.remembered(M), 0);
  assert.equal(chat.tracked(), 0);
  // an owner opens Arlo: the next one is taken, also with an id that was dropped before
  t.panel = true;
  assert.equal(chat.received(M, msg({ messageId: 'msg-1' })), true);
});

test('a check that fails says no, a handler that throws is its own failure, and nothing here throws', () => {
  const failing = intake({ isKnown: () => { throw new Error('down'); } });
  assert.equal(failing.chat.received(M, msg()), false);
  const noPanel = intake({ ownerPanelOpen: () => { throw new Error('down'); } });
  assert.equal(noPanel.chat.received(M, msg()), false);
  const truthy = intake({ isKnown: () => 'yes', ownerPanelOpen: () => 1 });
  assert.equal(truthy.chat.received(M, msg()), false);
  let calls = 0;
  const throwing = intake({ onRequest: () => { calls += 1; throw new Error('handler'); } });
  assert.equal(throwing.chat.received(M, msg({ messageId: 'a' })), true);
  assert.equal(throwing.chat.received(M, msg({ messageId: 'b' })), true);
  assert.equal(calls, 2);
  const { t, chat } = intake();
  const bad = [
    null, undefined, 'Arlo, share the notes', 42, [], {},
    msg({ text: 42 }), msg({ text: null }), msg({ senderId: 16778240 }), msg({ senderId: '' }), msg({ senderId: 'x'.repeat(65) }),
    msg({ senderName: 42 }), msg({ senderName: 'n'.repeat(101) }), msg({ messageId: 7 }), msg({ messageId: '' }), msg({ messageId: 'x'.repeat(65) }),
    msg({ text: `Arlo, ${'a'.repeat(2000)}` }),
  ];
  for (const message of bad) assert.equal(chat.received(M, message), false, JSON.stringify(message));
  for (const meetingId of [null, undefined, '', 42, 'x'.repeat(257)]) assert.equal(chat.received(meetingId, msg()), false);
  assert.deepEqual(t.requests, []);
  assert.throws(() => createChatIntake({}), TypeError);
});

test('forget: nothing of the meeting\'s chat is left, and no text was ever kept', () => {
  const { t, chat } = intake();
  chat.received(M, msg({ messageId: 'msg-1' }));
  chat.received(M, msg({ text: 'Arlo, the code is Zebra-Quartz-9', senderName: 'Ada Zebrowski' }));
  chat.received('ANOTHER==', msg());
  assert.equal(chat.tracked(), 2);
  assert.equal(JSON.stringify(chat.peek(M)).includes('Zebra'), false);
  assert.equal(JSON.stringify(chat.peek(M)).includes('Zebrowski'), false);
  chat.forget(M);
  assert.equal(chat.tracked(), 1);
  assert.equal(chat.remembered(M), 0);
  // the same id in what is a new meeting under that id
  assert.equal(chat.received(M, msg({ messageId: 'msg-1' })), true);
  assert.equal(t.requests.length, 4);
});

test('meetings are bounded: the one heard from longest ago goes first', () => {
  const { chat } = intake({ maxMeetings: 2 });
  chat.received('A==', msg({ messageId: 'a' }));
  chat.received('B==', msg({ messageId: 'b' }));
  chat.received('A==', msg({ messageId: 'a2' }));
  chat.received('C==', msg({ messageId: 'c' }));
  assert.equal(chat.tracked(), 2);
  assert.equal(chat.remembered('B=='), 0);
  assert.equal(chat.remembered('A=='), 2);
});
