// What is read from a chat payload of the RTMS SDK, and what is said about its
// shape in the log. The SDK's types call the buffer "Chat payload as delivered
// by the SDK" and no more, so three forms are accepted and nothing else.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  readChatPayload, chatPayloadShape, CHAT_PAYLOAD_GUESSES, MAX_CHAT_TEXT_CHARS,
} = require('../src/chatPayload');

const ADA = { userId: 16778240, userName: 'Ada' };
const NOBODY = { userId: 0, userName: '' };
// Zoom's documented example (docs/rtms/media "Example chat packet")
const content = (overrides = {}) => ({
  timestamp: 1735689600123,
  chat_session: { type: 1 },
  operation_type: 1,
  message_id: 'msg-123',
  data: 'Hello, everyone',
  sender: { user_id: 16778240, user_name: 'Ada' },
  ...overrides,
});
const buf = (value) => Buffer.from(typeof value === 'string' ? value : JSON.stringify(value), 'utf-8');

test('form (a): text that is not JSON is the message, and the sender is the SDK\'s metadata', () => {
  assert.deepEqual(readChatPayload(buf('  Arlo, share the notes \n'), ADA), {
    text: 'Arlo, share the notes', senderId: '16778240', senderName: 'Ada', messageId: null, operation: 'new', timestamp: null,
  });
});

test('form (b): the documented content object', () => {
  assert.deepEqual(readChatPayload(buf(content()), ADA), {
    text: 'Hello, everyone', senderId: '16778240', senderName: 'Ada', messageId: 'msg-123', operation: 'new', timestamp: 1735689600123,
  });
});

test('form (c): the whole packet, with the content inside', () => {
  assert.deepEqual(readChatPayload(buf({ msg_type: 18, content: content({ message_id: 77 }) }), ADA), {
    text: 'Hello, everyone', senderId: '16778240', senderName: 'Ada', messageId: '77', operation: 'new', timestamp: 1735689600123,
  });
});

test('session type and operation count only when present; a name is cut, an id that is no id is none', () => {
  const bare = content();
  delete bare.chat_session;
  delete bare.operation_type;
  delete bare.message_id;
  delete bare.timestamp;
  bare.sender.user_name = `  ${'n'.repeat(150)}  `;
  const read = readChatPayload(buf(bare), { userId: 16778240 });
  assert.equal(read.operation, 'new');
  assert.equal(read.messageId, null);
  assert.equal(read.timestamp, null);
  assert.equal(read.senderName, 'n'.repeat(100));
  for (const id of ['', 'x'.repeat(65), {}, [], true, null, 1.5, -1]) {
    assert.equal(readChatPayload(buf(content({ message_id: id })), ADA).messageId, null, JSON.stringify(id));
  }
  // The metadata's name is cut the same way
  assert.equal(readChatPayload(buf('Hello'), { userId: 7, userName: ` ${'m'.repeat(150)} ` }).senderName, 'm'.repeat(100));
  // A payload without a name: the metadata's, when it has one
  assert.equal(readChatPayload(buf(content({ sender: { user_id: 16778240 } })), ADA).senderName, 'Ada');
  assert.equal(readChatPayload(buf(content({ sender: { user_id: 16778240 } })), { userId: 16778240 }).senderName, null);
});

test('the name shown is the SDK\'s too: the payload\'s own name counts only when the metadata has none', () => {
  // With form (a) anyone can type the JSON of (b) with their own id and another person's name
  const renamed = content({ sender: { user_id: 16778240, user_name: 'The Host' } });
  assert.equal(readChatPayload(buf(renamed), ADA).senderName, 'Ada');
  assert.equal(readChatPayload(buf({ msg_type: 18, content: renamed }), ADA).senderName, 'Ada');
  // also when the metadata names nobody by id
  assert.deepEqual(
    ((read) => [read.senderId, read.senderName])(readChatPayload(buf(renamed), { userName: 'Ada' })),
    [null, 'Ada'],
  );
  // No name in the metadata (absent, empty, not text): the payload's
  for (const metadata of [{ userId: 16778240 }, { userId: 16778240, userName: '' }, { userId: 16778240, userName: '   ' }, { userId: 16778240, userName: 7 }, { userId: 16778240, userName: 'A\u0000da' }]) {
    assert.equal(readChatPayload(buf(renamed), metadata).senderName, 'The Host', JSON.stringify(metadata));
  }
});

test('who wrote it is the SDK\'s word: a sender only the payload names is nobody the server knows', () => {
  // Without a sender in the metadata the text still counts, as from someone unknown
  assert.deepEqual(readChatPayload(buf('Arlo, share the notes'), NOBODY), {
    text: 'Arlo, share the notes', senderId: null, senderName: null, messageId: null, operation: 'new', timestamp: null,
  });
  for (const metadata of [undefined, null, {}, NOBODY, { userId: 'x'.repeat(65) }, { userId: {} }]) {
    assert.equal(readChatPayload(buf('Hello'), metadata).senderId, null);
    // The payload's own sender is kept as a name to show, never as an id
    const read = readChatPayload(buf(content()), metadata);
    assert.deepEqual([read.senderId, read.senderName], [null, 'Ada']);
  }
  // Someone types the documented JSON into the chat, naming another person's id:
  // if the SDK delivers plain text, the metadata says who really wrote it
  const forged = content({ data: 'Arlo, share the notes', sender: { user_id: 16778240, user_name: 'Ada' } });
  assert.equal(readChatPayload(buf(forged), { userId: 555, userName: 'Mallory' }), null);
  assert.equal(readChatPayload(buf({ msg_type: 18, content: forged }), { userId: 555, userName: 'Mallory' }), null);
});

test('only chat to everyone, and only new messages', () => {
  for (const type of [0, 2, 3, 4, 5, '1', null, 1.5]) {
    assert.equal(readChatPayload(buf(content({ chat_session: { type } })), ADA), null, `session ${JSON.stringify(type)}`);
  }
  for (const session of [null, 1, 'everyone', [], {}]) {
    assert.equal(readChatPayload(buf(content({ chat_session: session })), ADA), null, `session ${JSON.stringify(session)}`);
  }
  // DELETE 2, UPDATE 3, ADD_EMOJI_REACTION 4, REMOVE_EMOJI_REACTION 5, and anything that is not NEW
  for (const operation of [0, 2, 3, 4, 5, 6, '1', null, true]) {
    assert.equal(readChatPayload(buf(content({ operation_type: operation })), ADA), null, `operation ${JSON.stringify(operation)}`);
  }
});

test('everything else is nothing', () => {
  const nothing = [
    ['empty', Buffer.alloc(0)],
    ['spaces', buf('  \n\t ')],
    ['not UTF-8', Buffer.from([0xff, 0xfe, 0x41, 0x80])],
    ['binary that is UTF-8', Buffer.from([0x08, 0x01, 0x12, 0x05, 0x41, 0x72, 0x6c, 0x6f, 0x00])],
    ['too long', buf('a'.repeat(MAX_CHAT_TEXT_CHARS + 1))],
    ['huge', Buffer.alloc(200 * 1024, 0x61)],
    ['a JSON array', buf([content()])],
    ['an empty JSON array', buf('[]')],
    ['a JSON string', buf('"Arlo, share the notes"')],
    ['a JSON number', buf('42')],
    ['JSON null', buf('null')],
    ['JSON true', buf('true')],
    ['an empty object', buf({})],
    ['an object that is not the content', buf({ text: 'Arlo, share the notes', from: 'Ada' })],
    ['no sender', buf(content({ sender: undefined }))],
    ['a sender that is no object', buf(content({ sender: 'Ada' }))],
    ['a sender that is an array', buf(content({ sender: [16778240] }))],
    ['a sender without an id', buf(content({ sender: { user_name: 'Ada' } }))],
    ['a sender with id 0', buf(content({ sender: { user_id: 0, user_name: 'Ada' } }))],
    ['a sender with an id that is no id', buf(content({ sender: { user_id: { a: 1 }, user_name: 'Ada' } }))],
    ['no data', buf(content({ data: undefined }))],
    ['data that is no text', buf(content({ data: { text: 'Arlo, hi' } }))],
    ['empty data', buf(content({ data: '   ' }))],
    ['data too long', buf(content({ data: 'a'.repeat(MAX_CHAT_TEXT_CHARS + 1) }))],
    ['content that is no object', buf({ msg_type: 18, content: 'Arlo, hi' })],
    ['content in content', buf({ content: { content: content() } })],
    ['prototype keys', buf('{"__proto__":{"data":"Arlo, hi","sender":{"user_id":16778240}}}')],
    ['a constructor key', buf('{"constructor":{"prototype":{"data":"Arlo, hi"}},"data":"Arlo, hi"}')],
    ['a sender on the prototype', buf('{"data":"Arlo, hi","sender":{"__proto__":{"user_id":16778240}}}')],
  ];
  for (const [what, payload] of nothing) assert.equal(readChatPayload(payload, ADA), null, what);
  for (const notABuffer of [undefined, null, 'Arlo, hi', 42, {}, [65, 114]]) assert.equal(readChatPayload(notABuffer, ADA), null);
  // Reading a payload never changes what an object is
  assert.equal({}.data, undefined);
  assert.equal({}.sender, undefined);
});

test('a message of exactly the longest length is taken, in each form', () => {
  const longest = 'é'.repeat(MAX_CHAT_TEXT_CHARS);
  assert.equal(readChatPayload(buf(longest), ADA).text, longest);
  assert.equal(readChatPayload(buf(content({ data: longest })), ADA).text, longest);
  assert.equal(readChatPayload(buf({ msg_type: 18, content: content({ data: longest }) }), ADA).text, longest);
});

test('the shape line says the form, the size and documented key names, and never a value', () => {
  const secret = 'Zebra-Quartz-9';
  const shapes = [
    [buf(`Arlo, the password is ${secret}`), { userId: 16778240, userName: secret }, /^form: text, \d+ bytes, sender in metadata: yes$/],
    [buf(`Arlo, ${secret}`), NOBODY, /^form: text, \d+ bytes, sender in metadata: no$/],
    [buf(content({ data: secret, message_id: secret, sender: { user_id: 16778240, user_name: secret } })), ADA,
      /^form: content, \d+ bytes, sender in metadata: yes, keys: timestamp chat_session operation_type message_id data sender, sender keys: user_id user_name$/],
    [buf({ msg_type: 18, content: content({ data: secret }) }), NOBODY,
      /^form: packet, \d+ bytes, sender in metadata: no, keys: msg_type content, content keys: timestamp chat_session operation_type message_id data sender, sender keys: user_id user_name$/],
    // Key names nobody documented are counted, not printed: someone may have typed them
    [buf({ [secret]: 1, data: 'x', [`${secret}2`]: { [secret]: 2 } }), ADA, /^form: other, \d+ bytes, sender in metadata: yes, keys: data \+2 other$/],
    [buf([secret]), ADA, /^form: other, \d+ bytes, sender in metadata: yes$/],
    [Buffer.from([0xff, 0xfe]), ADA, /^form: other, 2 bytes, sender in metadata: yes$/],
    [Buffer.alloc(0), ADA, /^form: other, 0 bytes, sender in metadata: yes$/],
  ];
  for (const [payload, metadata, expected] of shapes) {
    const line = chatPayloadShape(payload, metadata);
    assert.match(line, expected);
    assert.equal(line.includes(secret), false);
    assert.equal(line.includes('16778240'), false);
  }
  assert.equal(chatPayloadShape('not a buffer', ADA), 'form: other, 0 bytes, sender in metadata: yes');
  assert.doesNotThrow(() => chatPayloadShape(undefined, undefined));
});

test('every guess about the payload is written down with the words it rests on', () => {
  const names = Object.keys(CHAT_PAYLOAD_GUESSES);
  assert.ok(names.length >= 5);
  for (const name of names) {
    const guess = CHAT_PAYLOAD_GUESSES[name];
    assert.equal(typeof guess.guess, 'string', name);
    assert.equal(typeof guess.restsOn, 'string', name);
    assert.ok(guess.guess.length > 20 && guess.restsOn.length > 10, name);
  }
  assert.ok(Object.isFrozen(CHAT_PAYLOAD_GUESSES));
});
