import { isPublicChannel, readChannel } from './channel';
import { readThinkingChannel } from './thinkingStep';
import {
  parseAction, recordLine, spokenFailureOf, notUnderstoodOf,
} from './arloDid';
import { parseApproval, approvalTexts } from './approvalKinds';

// How a request reached Arlo (`channel`): said in the meeting, written in the
// meeting chat, or typed in a panel. The first two are public: everyone
// could hear or read them. Untrusted input from the server.

const NOT_CHANNELS = [undefined, null, '', 'Chat', 'CHAT', ' chat', 'radio', 'constructor', 1, true, ['chat'], { chat: true }];

describe('readChannel', () => {
  test('one of the three, otherwise null', () => {
    expect(readChannel('voice')).toBe('voice');
    expect(readChannel('chat')).toBe('chat');
    expect(readChannel('panel')).toBe('panel');
    NOT_CHANNELS.forEach((value) => expect(readChannel(value)).toBeNull());
  });
});

describe('isPublicChannel', () => {
  test('said aloud or written in the chat: public', () => {
    expect(isPublicChannel('voice')).toBe(true);
    expect(isPublicChannel('chat')).toBe(true);
  });

  test('typed in a panel, and anything else: not', () => {
    expect(isPublicChannel('panel')).toBe(false);
    NOT_CHANNELS.forEach((value) => expect(isPublicChannel(value)).toBe(false));
  });
});

describe('`arlo.thinking`: the channel', () => {
  test('"chat" is one; anything else is still null', () => {
    expect(readThinkingChannel('chat')).toBe('chat');
    NOT_CHANNELS.forEach((value) => expect(readThinkingChannel(value)).toBeNull());
  });
});

describe('an action of a request written in the chat', () => {
  const WRITTEN = {
    id: 'a1', at: 1000, tool: 'none', label: 'Could not understand a request', askedBy: 'Ben', channel: 'chat', status: 'failed', public: false,
  };

  test('the channel is kept; one that is not known is null', () => {
    expect(parseAction(WRITTEN).channel).toBe('chat');
    expect(parseAction({ ...WRITTEN, channel: 'voice' }).channel).toBe('voice');
    expect(parseAction({ ...WRITTEN, channel: 'panel' }).channel).toBe('panel');
    NOT_CHANNELS.forEach((channel) => expect(parseAction({ ...WRITTEN, channel }).channel).toBeNull());
  });

  test('the record says what was written in the chat where it says what Arlo heard', () => {
    expect(recordLine(parseAction({ ...WRITTEN, heard: 'share the nodes' })))
      .toBe('Could not understand a request · written in the chat “share the nodes” · Ben asked · couldn\'t do it');
    expect(recordLine(parseAction({ ...WRITTEN, askedBy: null, heard: 'share the nodes' })))
      .toBe('Could not understand a request · written in the chat “share the nodes” · couldn\'t do it');
    // a spoken one reads as before
    expect(recordLine(parseAction({ ...WRITTEN, channel: 'voice', heard: 'share the nodes' })))
      .toBe('Could not understand a request · heard “share the nodes” · Ben asked · couldn\'t do it');
    // never with a public action, and not without the text
    expect(recordLine(parseAction({ ...WRITTEN, public: true, heard: 'share the nodes' }))).toBe('Could not understand a request · Ben asked · couldn\'t do it');
    expect(recordLine(parseAction(WRITTEN))).toBe('Could not understand a request · Ben asked · couldn\'t do it');
  });

  test('one that failed is told on the notes screen like a spoken one, with how it was asked', () => {
    expect(spokenFailureOf(parseAction({ ...WRITTEN, heard: 'share the nodes' })))
      .toEqual({ id: 'a1', label: 'Could not understand a request', heard: 'share the nodes', channel: 'chat' });
    expect(spokenFailureOf(parseAction({ ...WRITTEN, channel: 'voice', heard: 'share the nodes' })))
      .toEqual({ id: 'a1', label: 'Could not understand a request', heard: 'share the nodes', channel: 'voice' });
    expect(spokenFailureOf(parseAction({ ...WRITTEN, channel: 'panel' }))).toBeNull();
    NOT_CHANNELS.forEach((channel) => expect(spokenFailureOf(parseAction({ ...WRITTEN, channel }))).toBeNull());
    ['pending', 'waiting_approval', 'done', 'declined', 'expired'].forEach((status) => {
      expect(spokenFailureOf(parseAction({ ...WRITTEN, status }))).toBeNull();
    });
  });

  test('one no tool fits is "not understood" like a spoken one', () => {
    expect(notUnderstoodOf(parseAction({ ...WRITTEN, heard: 'share the nodes' }))).toEqual({ id: 'a1' });
    expect(notUnderstoodOf(parseAction({ ...WRITTEN, public: true }))).toBeNull();
    expect(notUnderstoodOf(parseAction({ ...WRITTEN, tool: 'mute_participant' }))).toBeNull();
    expect(notUnderstoodOf(parseAction({ ...WRITTEN, channel: 'panel' }))).toBeNull();
    NOT_CHANNELS.forEach((channel) => expect(notUnderstoodOf(parseAction({ ...WRITTEN, channel }))).toBeNull());
  });
});

describe('a sheet for a request written in the chat', () => {
  const ACTION = {
    id: 'p1', kind: 'agent_action', askedBy: 'Ben', expiresAt: 1000, channel: 'chat', question: 'Share the notes with everyone?', request: 'share the notes',
  };
  const CHOICE = {
    id: 'p2', kind: 'agent_choice', askedBy: 'Ben', expiresAt: 1000, channel: 'chat', question: 'What should Arlo do?', request: 'close it',
    options: [{ id: '0', label: 'Stop sharing the notes' }, { id: '1', label: 'Close the notes for everyone' }],
  };

  test.each([['agent_action', ACTION], ['agent_choice', CHOICE]])('%s: the channel is kept; one that is not known is null', (_kind, approval) => {
    expect(parseApproval(approval).channel).toBe('chat');
    NOT_CHANNELS.forEach((channel) => expect(parseApproval({ ...approval, channel }).channel).toBeNull());
  });

  test.each([['agent_action', ACTION], ['agent_choice', CHOICE]])('%s: who asked says "wrote in the chat", and so does what was asked', (_kind, approval) => {
    expect(approvalTexts(approval).detail).toBe('Someone shown as “Ben” wrote in the chat. Arlo can\'t confirm who wrote it.');
    expect(approvalTexts({ ...approval, askedBy: undefined }).detail).toBe('Someone in the meeting wrote in the chat.');
    expect(approvalTexts({ ...approval, askedBy: '‮​' }).detail).toBe('Someone in the meeting wrote in the chat.');
    expect(approvalTexts({ ...approval, askerVerified: true }).detail).toBe('Ben asked Arlo to do this.');
    expect(approvalTexts(approval).requestLine).toBe(`They wrote in the chat: “${approval.request}”`);
    expect(approvalTexts({ ...approval, request: undefined }).requestLine).toBeNull();
    expect(approvalTexts({ ...approval, request: '   ' }).requestLine).toBeNull();
  });

  test.each([['agent_action', ACTION], ['agent_choice', CHOICE]])('%s: a spoken or typed request, or one with no known channel, reads as before', (_kind, approval) => {
    expect(approvalTexts({ ...approval, channel: 'voice' }).detail).toBe('Someone shown as “Ben” asked by voice. Arlo can\'t confirm who spoke.');
    expect(approvalTexts({ ...approval, channel: 'voice', askedBy: undefined }).detail).toBe('Someone in the meeting asked by voice.');
    expect(approvalTexts({ ...approval, channel: 'panel' }).detail).toBe('Someone in the meeting asked.');
    for (const channel of ['voice', 'panel', 'Chat', undefined]) {
      expect(approvalTexts({ ...approval, channel }).requestLine).toBe(`They asked: “${approval.request}”`);
    }
  });

  test.each([['agent_action', ACTION], ['agent_choice', CHOICE]])('%s: with no channel, or one that is not known, nobody is said to have spoken or written', (_kind, approval) => {
    for (const channel of NOT_CHANNELS) {
      const given = { ...approval, channel };
      expect(approvalTexts(given).detail).toBe('Someone shown as “Ben” asked. Arlo can\'t confirm who.');
      expect(approvalTexts({ ...given, askedBy: undefined }).detail).toBe('Someone in the meeting asked.');
      expect(approvalTexts({ ...given, askedBy: '‮​' }).detail).toBe('Someone in the meeting asked.');
      // Someone the server knows is named as ever
      expect(approvalTexts({ ...given, askerVerified: true }).detail).toBe('Ben asked Arlo to do this.');
    }
  });

  test('a kind with no request has no line for it', () => {
    expect(approvalTexts({ id: 'p3', kind: 'share_notes', askedBy: 'Ben', expiresAt: 1000 }).requestLine).toBeNull();
  });
});
