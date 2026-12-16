import { vi } from 'vitest';
import { runArloAction, handsFor, githubRepoOf, zoomDocUrl, REACTIONS, comparable } from './arloActions';
import { createIndicatorTimer } from './indicatorTimer';
import { INDICATOR_STRINGS } from './dynamicIndicator';

const sdkWith = (participants = []) => ({
  sendMessageToChat: vi.fn(async () => ({})),
  getWaitingRoomParticipants: vi.fn(async () => ({ participants })),
  admitParticipantFromWaitingRoom: vi.fn(async () => ({ message: 'Success' })),
});
const waiting = (screenName, participantUUID) => ({ screenName, participantUUID, role: 'attendee' });
const yes = () => true;
const meetingSdk = (participants = []) => ({
  sendAppInvitationToAllParticipants: vi.fn(async () => ({ invitationUUID: 'i-1' })),
  setEmojiReaction: vi.fn(async () => ({ message: 'Success' })),
  getMeetingParticipants: vi.fn(async () => ({ participants })),
  toggleParticipantMediaAudio: vi.fn(async () => ({ message: 'Success' })),
});
const person = (screenName, participantUUID, role = 'attendee') => ({ screenName, participantUUID, participantId: '1', role });
const mute = (sdk, name, zoomRole = 'host', stillAllowed = yes, extra = {}) => (
  runArloAction(sdk, { tool: 'mute_participant', args: { name } }, { zoomRole, stillAllowed, ...extra })
);
const react = (sdk, reaction) => runArloAction(sdk, { tool: 'send_reaction', args: { reaction } });
const admit = (sdk, name, zoomRole = 'host', stillAllowed = yes) => (
  runArloAction(sdk, { tool: 'admit_from_waiting_room', args: { name } }, { zoomRole, stillAllowed })
);

describe('handsFor: what a panel announces', () => {
  test('chat when the client has it; the waiting room only for a host or co-host whose client has it', () => {
    expect(handsFor({ chatSupported: true, waitingRoomSupported: true, zoomRole: 'host' })).toEqual(['post_to_chat', 'admit_from_waiting_room']);
    expect(handsFor({ chatSupported: true, waitingRoomSupported: true, zoomRole: 'coHost' })).toEqual(['post_to_chat', 'admit_from_waiting_room']);
    expect(handsFor({ chatSupported: true, waitingRoomSupported: true, zoomRole: 'attendee' })).toEqual(['post_to_chat']);
    expect(handsFor({ chatSupported: true, waitingRoomSupported: false, zoomRole: 'host' })).toEqual(['post_to_chat']);
    expect(handsFor({ chatSupported: false, waitingRoomSupported: false, zoomRole: 'host' })).toEqual([]);
  });

  test('inviting and reacting for anyone whose client has them; muting only for a host or co-host', () => {
    const all = {
      chatSupported: true, waitingRoomSupported: true, invitationSupported: true, reactionSupported: true, muteSupported: true,
    };
    expect(handsFor({ ...all, zoomRole: 'host' }))
      .toEqual(['post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'send_reaction', 'mute_participant', 'unmute_participant']);
    expect(handsFor({ ...all, zoomRole: 'coHost' }))
      .toEqual(['post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'send_reaction', 'mute_participant', 'unmute_participant']);
    expect(handsFor({ ...all, zoomRole: 'attendee' })).toEqual(['post_to_chat', 'invite_everyone', 'send_reaction']);
    expect(handsFor({ ...all, muteSupported: false, zoomRole: 'host' }))
      .toEqual(['post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'send_reaction']);
    expect(handsFor({ ...all, invitationSupported: false, zoomRole: 'attendee' })).toEqual(['post_to_chat', 'send_reaction']);
    expect(handsFor({ ...all, reactionSupported: false, zoomRole: 'attendee' })).toEqual(['post_to_chat', 'invite_everyone']);
    expect(handsFor({ invitationSupported: true, zoomRole: 'attendee' })).toEqual(['invite_everyone']);
    expect(handsFor({ reactionSupported: true, zoomRole: null })).toEqual(['send_reaction']);
    // Asking someone to unmute goes with muting: the same two APIs
    expect(handsFor({ muteSupported: true, zoomRole: 'host' })).toEqual(['mute_participant', 'unmute_participant']);
    // Only exactly `true` counts
    expect(handsFor({ invitationSupported: 'yes', reactionSupported: 1, muteSupported: {}, zoomRole: 'host' })).toEqual([]);
  });

  test('a timer, to start and to stop, when the client took the Dynamic Indicator APIs, whatever the Zoom role', () => {
    expect(handsFor({ indicatorSupported: true, zoomRole: 'attendee' })).toEqual(['set_timer', 'stop_timer']);
    expect(handsFor({ indicatorSupported: true, zoomRole: null })).toEqual(['set_timer', 'stop_timer']);
    expect(handsFor({ chatSupported: true, indicatorSupported: true, zoomRole: 'host' })).toEqual(['post_to_chat', 'set_timer', 'stop_timer']);
    for (const indicatorSupported of [false, undefined, 'yes', 1]) expect(handsFor({ indicatorSupported, zoomRole: 'host' })).toEqual([]);
  });

  test('opening the notes for everyone when the client took startCollaborate, whatever the Zoom role', () => {
    expect(handsFor({ collaborateSupported: true, zoomRole: 'attendee' })).toEqual(['open_notes_for_everyone']);
    expect(handsFor({ collaborateSupported: true, zoomRole: null })).toEqual(['open_notes_for_everyone']);
    expect(handsFor({ chatSupported: true, collaborateSupported: true, zoomRole: 'host' })).toEqual(['post_to_chat', 'open_notes_for_everyone']);
    for (const collaborateSupported of [false, undefined, 'yes', 1]) expect(handsFor({ collaborateSupported, zoomRole: 'host' })).toEqual([]);
  });

  test('closing the notes for everyone when the client took endCollaborate; stopping a screen share when it took stopShareScreen; whatever the Zoom role', () => {
    expect(handsFor({ endCollaborateSupported: true, zoomRole: 'attendee' })).toEqual(['close_notes_for_everyone']);
    expect(handsFor({ stopShareSupported: true, zoomRole: null })).toEqual(['stop_screen_share']);
    expect(handsFor({ chatSupported: true, collaborateSupported: true, endCollaborateSupported: true, stopShareSupported: true, zoomRole: 'host' }))
      .toEqual(['post_to_chat', 'open_notes_for_everyone', 'close_notes_for_everyone', 'stop_screen_share']);
    for (const value of [false, undefined, 'yes', 1]) {
      expect(handsFor({ endCollaborateSupported: value, stopShareSupported: value, zoomRole: 'host' })).toEqual([]);
    }
  });

  test('a host whose client has everything of before the meeting controls: these, in this order, and asking to unmute with muting', () => {
    const all = {
      chatSupported: true, waitingRoomSupported: true, invitationSupported: true, reactionSupported: true, muteSupported: true,
      openUrlSupported: true, githubRepo: 'acme/arlo-app', zoomDocsEnabled: true, indicatorSupported: true, collaborateSupported: true,
      endCollaborateSupported: true, stopShareSupported: true,
    };
    expect(handsFor({ ...all, zoomRole: 'host' })).toEqual([
      'post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'send_reaction', 'mute_participant', 'open_issue', 'open_doc',
      'set_timer', 'stop_timer', 'open_notes_for_everyone', 'close_notes_for_everyone', 'stop_screen_share', 'unmute_participant',
    ]);
    // The meeting controls and the most a panel announces: lib/meetingControls.test.js
    // Without Zoom Docs on the deployment: eleven
    expect(handsFor({ ...all, zoomDocsEnabled: false, zoomRole: 'host' })).toEqual([
      'post_to_chat', 'admit_from_waiting_room', 'invite_everyone', 'send_reaction', 'mute_participant', 'open_issue', 'set_timer', 'stop_timer',
      'open_notes_for_everyone', 'close_notes_for_everyone', 'stop_screen_share', 'unmute_participant',
    ]);
  });
});

describe('post_to_chat', () => {
  test('sends the message to the meeting chat, once', async () => {
    const sdk = sdkWith();
    expect(await runArloAction(sdk, { tool: 'post_to_chat', args: { message: 'The beta moves to March 3.' } })).toEqual({ ok: true });
    expect(sdk.sendMessageToChat).toHaveBeenCalledTimes(1);
    expect(sdk.sendMessageToChat).toHaveBeenCalledWith({ message: 'The beta moves to March 3.' });
  });

  test('an SDK that rejects, or throws at once, is sdk_error', async () => {
    const rejects = sdkWith();
    rejects.sendMessageToChat = vi.fn(async () => { throw new Error('chat is off'); });
    expect(await runArloAction(rejects, { tool: 'post_to_chat', args: { message: 'hi' } })).toEqual({ ok: false, code: 'sdk_error' });
    const throws = sdkWith();
    throws.sendMessageToChat = vi.fn(() => { throw new Error('no'); });
    expect(await runArloAction(throws, { tool: 'post_to_chat', args: { message: 'hi' } })).toEqual({ ok: false, code: 'sdk_error' });
  });

  test.each([
    ['no message', {}],
    ['an empty message', { message: '   ' }],
    ['a message that is not text', { message: 7 }],
    ['a message over 510 characters', { message: 'x'.repeat(511) }],
    ['no arguments', undefined],
  ])('%s is not sent', async (_name, args) => {
    const sdk = sdkWith();
    expect(await runArloAction(sdk, { tool: 'post_to_chat', args })).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.sendMessageToChat).not.toHaveBeenCalled();
  });

  test('"Arlo: " and an answer of 500 characters, 510 in all, is sent whole', async () => {
    const sdk = sdkWith();
    const message = `Arlo: ${'x'.repeat(504)}`;
    expect(message).toHaveLength(510);
    expect(await runArloAction(sdk, { tool: 'post_to_chat', args: { message } })).toEqual({ ok: true });
    expect(sdk.sendMessageToChat).toHaveBeenCalledWith({ message });
  });

  test('a client without the chat API: unsupported', async () => {
    expect(await runArloAction({}, { tool: 'post_to_chat', args: { message: 'hi' } })).toEqual({ ok: false, code: 'unsupported' });
    expect(await runArloAction(undefined, { tool: 'post_to_chat', args: { message: 'hi' } })).toEqual({ ok: false, code: 'unsupported' });
  });
});

describe('admit_from_waiting_room', () => {
  test('the full name, whatever the case: that person is admitted', async () => {
    const sdk = sdkWith([waiting('James Smith', 'u-1'), waiting('James Jones', 'u-2')]);
    expect(await admit(sdk, '  james   SMITH ')).toEqual({ ok: true });
    expect(sdk.admitParticipantFromWaitingRoom).toHaveBeenCalledTimes(1);
    expect(sdk.admitParticipantFromWaitingRoom).toHaveBeenCalledWith({ participantUUID: 'u-1' });
  });

  test('the same name written another way (composed or not, other spacing): still that person', async () => {
    const sdk = sdkWith([waiting('Jose\u0301  Nu\u0301n\u0303ez', 'u-1'), waiting('Bo Lee', 'u-2')]);
    expect(await admit(sdk, 'jos\u00e9 n\u00fa\u00f1ez', 'coHost')).toEqual({ ok: true });
    expect(sdk.admitParticipantFromWaitingRoom).toHaveBeenCalledWith({ participantUUID: 'u-1' });
  });

  test('a first name alone admits nobody, even when only one person has it: several_match', async () => {
    const sdk = sdkWith([waiting('Sam Stranger', 'u-1'), waiting('Bo Lee', 'u-2')]);
    expect(await admit(sdk, 'Sam')).toEqual({ ok: false, code: 'several_match' });
    expect(await admit(sdk, 'Sam', 'coHost')).toEqual({ ok: false, code: 'several_match' });
    expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
  });

  test('part of a name that is not its first word is nobody: not_found', async () => {
    const sdk = sdkWith([waiting('Sam Stranger', 'u-1')]);
    expect(await admit(sdk, 'Stranger')).toEqual({ ok: false, code: 'not_found' });
    expect(await admit(sdk, 'Sa')).toEqual({ ok: false, code: 'not_found' });
    expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
  });

  test('someone whose whole name it is, beside someone whose name starts with it: several_match, nobody admitted', async () => {
    const sdk = sdkWith([waiting('James', 'u-1'), waiting('James Jones', 'u-2')]);
    expect(await admit(sdk, 'James')).toEqual({ ok: false, code: 'several_match' });
    const twoWords = sdkWith([waiting('James Lee Jones', 'u-2'), waiting('James Lee', 'u-1')]);
    expect(await admit(twoWords, 'James Lee')).toEqual({ ok: false, code: 'several_match' });
    expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
    expect(twoWords.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
    // a name that only begins with the same letters is another name
    const other = sdkWith([waiting('James', 'u-1'), waiting('Jameson Jones', 'u-2')]);
    expect(await admit(other, 'James')).toEqual({ ok: true });
    expect(other.admitParticipantFromWaitingRoom).toHaveBeenCalledWith({ participantUUID: 'u-1' });
  });

  test('a name that differs only by characters nobody sees is the same name: several_match', async () => {
    for (const hidden of ['\u200B', '\u200C', '\u200D', '\u00AD', '\u200E', '\u202E', '\u2060', '\uFEFF']) {
      const sdk = sdkWith([waiting('James Smith', 'u-1'), waiting(`James Smith${hidden}`, 'u-2')]);
      expect(await admit(sdk, 'James Smith')).toEqual({ ok: false, code: 'several_match' });
      const inside = sdkWith([waiting('James Smith', 'u-1'), waiting(`Ja${hidden}mes Smith`, 'u-2')]);
      expect(await admit(inside, 'James Smith')).toEqual({ ok: false, code: 'several_match' });
      expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
      expect(inside.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
    }
    // written in compatibility forms (full width, a ligature, a no-break space): the same name too
    const wide = sdkWith([waiting('James Smith', 'u-1'), waiting('\uFF2A\uFF41\uFF4D\uFF45\uFF53\u00A0Smith', 'u-2')]);
    expect(await admit(wide, 'James Smith')).toEqual({ ok: false, code: 'several_match' });
    // and alone, such a name is that person's
    const alone = sdkWith([waiting('James\u200B Smith', 'u-1')]);
    expect(await admit(alone, 'James Smith')).toEqual({ ok: true });
  });

  test('a name that mixes Latin letters with Cyrillic or Greek ones in a word is nobody\'s: several_match', async () => {
    // "Jаmes" with a Cyrillic а, "Jοhn" with a Greek omicron
    const cyrillic = 'J\u0430mes Smith';
    const sdk = sdkWith([waiting('James Smith', 'u-1'), waiting(cyrillic, 'u-2'), waiting('J\u03BFhn', 'u-3')]);
    expect(await admit(sdk, cyrillic)).toEqual({ ok: false, code: 'several_match' });
    expect(await admit(sdk, 'J\u03BFhn')).toEqual({ ok: false, code: 'several_match' });
    expect(await admit(sdkWith([]), cyrillic)).toEqual({ ok: false, code: 'several_match' });
    expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
    // the real one is still found
    expect(await admit(sdk, 'James Smith')).toEqual({ ok: true });
    expect(sdk.admitParticipantFromWaitingRoom).toHaveBeenCalledWith({ participantUUID: 'u-1' });
    // names wholly in one script, and one script per word, work as before
    const names = ['\u0418\u0432\u0430\u043D \u041F\u0435\u0442\u0440\u043E\u0432', '\u039D\u03AF\u03BA\u03BF\u03C2', 'Anna \u0418\u0432\u0430\u043D\u043E\u0432\u0430', '\u7530\u4E2D Ken'];
    for (const name of names) {
      const one = sdkWith([waiting(name, 'u-9'), waiting('Bo Lee', 'u-2')]);
      expect(await admit(one, name)).toEqual({ ok: true });
    }
  });

  test('more people waiting than are looked through: sdk_error, nobody admitted', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => waiting(`Guest ${i}`, `g-${i}`));
    const sdk = sdkWith([waiting('James Smith', 'u-1'), ...many]);
    expect(await admit(sdk, 'James Smith')).toEqual({ ok: false, code: 'sdk_error' });
    expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
  });

  test('the panel may no longer act once the list is back: not_allowed, nobody admitted', async () => {
    const sdk = sdkWith([waiting('James', 'u-1')]);
    let allowed = true;
    sdk.getWaitingRoomParticipants = vi.fn(async () => { allowed = false; return { participants: [waiting('James', 'u-1')] }; });
    expect(await admit(sdk, 'James', 'host', () => allowed)).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
    // Nothing to ask whether it still may: nobody is admitted
    const unasked = sdkWith([waiting('James', 'u-1')]);
    expect(await runArloAction(unasked, { tool: 'admit_from_waiting_room', args: { name: 'James' } }, { zoomRole: 'host' }))
      .toEqual({ ok: false, code: 'not_allowed' });
    expect(await admit(unasked, 'James', 'host', () => 'yes')).toEqual({ ok: false, code: 'not_allowed' });
    expect(unasked.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
  });

  test('nobody by that name: not_found, nobody admitted', async () => {
    const sdk = sdkWith([waiting('Bo Lee', 'u-2')]);
    expect(await admit(sdk, 'James')).toEqual({ ok: false, code: 'not_found' });
    expect(await admit(sdkWith([]), 'James')).toEqual({ ok: false, code: 'not_found' });
    expect(sdk.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
  });

  test('several people by that name: several_match, nobody admitted', async () => {
    const first = sdkWith([waiting('James Smith', 'u-1'), waiting('James Jones', 'u-2')]);
    expect(await admit(first, 'James')).toEqual({ ok: false, code: 'several_match' });
    expect(first.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
    const full = sdkWith([waiting('James Smith', 'u-1'), waiting('james smith', 'u-2')]);
    expect(await admit(full, 'James Smith')).toEqual({ ok: false, code: 'several_match' });
    expect(full.admitParticipantFromWaitingRoom).not.toHaveBeenCalled();
  });

  test('someone who is not the host or a co-host: not_allowed, the waiting room is not read', async () => {
    const sdk = sdkWith([waiting('James', 'u-1')]);
    expect(await admit(sdk, 'James', 'attendee')).toEqual({ ok: false, code: 'not_allowed' });
    expect(await runArloAction(sdk, { tool: 'admit_from_waiting_room', args: { name: 'James' } })).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.getWaitingRoomParticipants).not.toHaveBeenCalled();
  });

  test('a client without the waiting-room APIs: unsupported', async () => {
    expect(await admit({ sendMessageToChat: vi.fn() }, 'James')).toEqual({ ok: false, code: 'unsupported' });
  });

  test('no usable name: unsupported', async () => {
    const sdk = sdkWith([waiting('James', 'u-1')]);
    expect(await admit(sdk, '  ')).toEqual({ ok: false, code: 'unsupported' });
    expect(await admit(sdk, 'x'.repeat(101))).toEqual({ ok: false, code: 'unsupported' });
    expect(await admit(sdk, 5)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.getWaitingRoomParticipants).not.toHaveBeenCalled();
  });

  test('listing or admitting fails, or Zoom answers with no list: sdk_error', async () => {
    const noList = sdkWith();
    noList.getWaitingRoomParticipants = vi.fn(async () => { throw new Error('10240'); });
    expect(await admit(noList, 'James')).toEqual({ ok: false, code: 'sdk_error' });
    const odd = sdkWith();
    odd.getWaitingRoomParticipants = vi.fn(async () => ({}));
    expect(await admit(odd, 'James')).toEqual({ ok: false, code: 'sdk_error' });
    const noAdmit = sdkWith([waiting('James', 'u-1')]);
    noAdmit.admitParticipantFromWaitingRoom = vi.fn(async () => { throw new Error('10238'); });
    expect(await admit(noAdmit, 'James')).toEqual({ ok: false, code: 'sdk_error' });
    const noId = sdkWith([waiting('James', undefined)]);
    expect(await admit(noId, 'James')).toEqual({ ok: false, code: 'sdk_error' });
  });
});

describe('open_notes_for_everyone', () => {
  const collaborateSdk = () => ({
    startCollaborate: vi.fn(async () => ({ message: 'Success' })),
    sendAppInvitationToAllParticipants: vi.fn(async () => ({ invitationUUID: 'i-1' })),
  });
  const open = (sdk, stillAllowed = yes, args = {}) => runArloAction(sdk, { tool: 'open_notes_for_everyone', args }, { zoomRole: 'attendee', stillAllowed });
  const refuses = () => vi.fn(async () => { throw Object.assign(new Error('This app cannot support collaborate mode.'), { code: 10089 }); });

  test('starts Collaborate once, with the screen share, and sends no invitation', async () => {
    const sdk = collaborateSdk();
    expect(await open(sdk)).toEqual({ ok: true });
    expect(sdk.startCollaborate).toHaveBeenCalledTimes(1);
    expect(sdk.startCollaborate).toHaveBeenCalledWith({ shareScreen: true });
    expect(sdk.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
    // without arguments at all is the same request
    expect(await runArloAction(collaborateSdk(), { tool: 'open_notes_for_everyone' }, { stillAllowed: yes })).toEqual({ ok: true });
  });

  test('Collaborate does not start: sdk_error, and nobody is invited in its place', async () => {
    const sdk = collaborateSdk();
    sdk.startCollaborate = refuses();
    expect(await open(sdk)).toEqual({ ok: false, code: 'sdk_error' });
    expect(sdk.startCollaborate).toHaveBeenCalledTimes(1);
    expect(sdk.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
    const throws = collaborateSdk();
    throws.startCollaborate = vi.fn(() => { throw new Error('at once'); });
    expect(await open(throws)).toEqual({ ok: false, code: 'sdk_error' });
    expect(throws.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
    expect(await open({ startCollaborate: refuses() })).toEqual({ ok: false, code: 'sdk_error' });
  });

  test('no outcome is ever "the invitation went out instead"', async () => {
    const outcomes = [];
    for (const start of [refuses(), vi.fn(async () => ({})), vi.fn(() => { throw new Error('x'); })]) {
      const sdk = collaborateSdk();
      sdk.startCollaborate = start;
      outcomes.push(await open(sdk));
    }
    expect(outcomes.some((outcome) => outcome.code === 'fell_back_invite')).toBe(false);
  });

  test('Zoom says the app is in Collaborate already: done, and nobody is invited', async () => {
    const sdk = collaborateSdk();
    sdk.startCollaborate = vi.fn(async () => { throw Object.assign(new Error('The app is in collaborate mode.'), { code: 10084 }); });
    expect(await open(sdk)).toEqual({ ok: true });
    expect(sdk.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
  });

  test('a panel that may no longer act for Arlo opens nothing and invites nobody', async () => {
    for (const stillAllowed of [() => false, () => 'yes', null, undefined]) {
      const sdk = collaborateSdk();
      expect(await runArloAction(sdk, { tool: 'open_notes_for_everyone', args: {} }, { stillAllowed })).toEqual({ ok: false, code: 'not_allowed' });
      expect(sdk.startCollaborate).not.toHaveBeenCalled();
      expect(sdk.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
    }
    // it stopped being allowed while Zoom was refusing: no invitation is sent in its place
    const sdk = collaborateSdk();
    let allowed = true;
    sdk.startCollaborate = vi.fn(async () => { allowed = false; throw new Error('no'); });
    expect(await open(sdk, () => allowed)).toEqual({ ok: false, code: 'sdk_error' });
    expect(sdk.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
  });

  test('a client without startCollaborate: unsupported, and no invitation in its place', async () => {
    const sdk = { sendAppInvitationToAllParticipants: vi.fn(async () => ({})) };
    expect(await open(sdk)).toEqual({ ok: false, code: 'unsupported' });
    expect(await open(undefined)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
  });

  test.each([
    ['an option of Zoom\'s', { shareScreen: false }],
    ['an argument', { name: 'James' }],
    ['arguments that are a list', []],
    ['arguments that are text', 'everyone'],
  ])('%s is not what was approved: unsupported, nothing opened', async (_name, args) => {
    const sdk = collaborateSdk();
    expect(await open(sdk, yes, args)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.startCollaborate).not.toHaveBeenCalled();
    expect(sdk.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
  });
});

describe('invite_everyone', () => {
  test('sends the app invitation to everyone, once, with no arguments', async () => {
    const sdk = meetingSdk();
    expect(await runArloAction(sdk, { tool: 'invite_everyone', args: {} })).toEqual({ ok: true });
    expect(sdk.sendAppInvitationToAllParticipants).toHaveBeenCalledTimes(1);
    expect(sdk.sendAppInvitationToAllParticipants).toHaveBeenCalledWith();
  });

  test('any Zoom role may: an attendee too', async () => {
    const sdk = meetingSdk();
    expect(await runArloAction(sdk, { tool: 'invite_everyone', args: {} }, { zoomRole: 'attendee' })).toEqual({ ok: true });
    expect(await runArloAction(sdk, { tool: 'invite_everyone' })).toEqual({ ok: true });
  });

  test('a client without the API: unsupported', async () => {
    expect(await runArloAction({}, { tool: 'invite_everyone', args: {} })).toEqual({ ok: false, code: 'unsupported' });
    expect(await runArloAction(undefined, { tool: 'invite_everyone', args: {} })).toEqual({ ok: false, code: 'unsupported' });
  });

  test.each([
    ['an argument', { name: 'James' }],
    ['arguments that are a list', []],
    ['arguments that are text', 'everyone'],
  ])('%s is not what was approved: unsupported, nobody invited', async (_name, args) => {
    const sdk = meetingSdk();
    expect(await runArloAction(sdk, { tool: 'invite_everyone', args })).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.sendAppInvitationToAllParticipants).not.toHaveBeenCalled();
  });

  test('an SDK that rejects, or throws at once, is sdk_error', async () => {
    const rejects = meetingSdk();
    rejects.sendAppInvitationToAllParticipants = vi.fn(async () => { throw new Error('chat is off'); });
    expect(await runArloAction(rejects, { tool: 'invite_everyone', args: {} })).toEqual({ ok: false, code: 'sdk_error' });
    const throws = meetingSdk();
    throws.sendAppInvitationToAllParticipants = vi.fn(() => { throw new Error('no'); });
    expect(await runArloAction(throws, { tool: 'invite_everyone', args: {} })).toEqual({ ok: false, code: 'sdk_error' });
  });
});

describe('send_reaction', () => {
  // The same table is on the server (backend/src/services/agent/texts.js,
  // REACTIONS), which shows the emoji on the sheet; this one is what Zoom is
  // sent. backend/test/agent-steps.test.js holds the server's to the same
  // literal: change one and a test fails until both are changed.
  test('the table is fixed: six reactions, these emoji, and it cannot be changed', () => {
    expect(Object.entries(REACTIONS)).toEqual([
      ['thumbs_up', '\u{1F44D}'],
      ['clap', '\u{1F44F}'],
      // the heart with its variation selector: U+2764 U+FE0F
      ['heart', '\u2764\uFE0F'],
      ['joy', '\u{1F602}'],
      ['tada', '\u{1F389}'],
      ['open_mouth', '\u{1F62E}'],
    ]);
    expect(Object.isFrozen(REACTIONS)).toBe(true);
  });

  test.each([
    ['thumbs_up', '\u{1F44D}'],
    ['clap', '\u{1F44F}'],
    ['heart', '\u2764\uFE0F'],
    ['joy', '\u{1F602}'],
    ['tada', '\u{1F389}'],
    ['open_mouth', '\u{1F62E}'],
  ])('%s sends its emoji, once, and nothing else', async (reaction, emoji) => {
    const sdk = meetingSdk();
    expect(await react(sdk, reaction)).toEqual({ ok: true });
    expect(sdk.setEmojiReaction).toHaveBeenCalledTimes(1);
    expect(sdk.setEmojiReaction).toHaveBeenCalledWith({ emoji });
  });

  test.each([
    ['a reaction that is not in the table', 'fire'],
    ['an emoji instead of its name', '\u{1F44D}'],
    ['another case', 'Thumbs_Up'],
    ['a name every object has', 'constructor'],
    ['another', '__proto__'],
    ['a number', 1],
    ['a list', ['clap']],
    ['nothing', undefined],
    ['an empty text', ''],
  ])('%s: unsupported, no reaction sent', async (_name, reaction) => {
    const sdk = meetingSdk();
    expect(await react(sdk, reaction)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.setEmojiReaction).not.toHaveBeenCalled();
  });

  test('no arguments: unsupported', async () => {
    const sdk = meetingSdk();
    expect(await runArloAction(sdk, { tool: 'send_reaction' })).toEqual({ ok: false, code: 'unsupported' });
    expect(await runArloAction(sdk, { tool: 'send_reaction', args: null })).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.setEmojiReaction).not.toHaveBeenCalled();
  });

  test('a client without the API: unsupported', async () => {
    expect(await react({}, 'clap')).toEqual({ ok: false, code: 'unsupported' });
  });

  test('Zoom refuses (reactions are off in this meeting), or throws at once: sdk_error', async () => {
    const rejects = meetingSdk();
    rejects.setEmojiReaction = vi.fn(async () => { throw new Error('10153'); });
    expect(await react(rejects, 'clap')).toEqual({ ok: false, code: 'sdk_error' });
    const throws = meetingSdk();
    throws.setEmojiReaction = vi.fn(() => { throw new Error('no'); });
    expect(await react(throws, 'clap')).toEqual({ ok: false, code: 'sdk_error' });
  });
});

describe('a name with an apostrophe', () => {
  test('every apostrophe is the plain one, the set the server folds too', () => {
    for (const mark of ['‘', '’', 'ʼ', '′', '`', '\'']) expect(comparable(`Dana O${mark}Brien`)).toBe('dana o\'brien');
    // another mark is another name
    expect(comparable('Dana O"Brien')).not.toBe('dana o\'brien');
    expect(comparable(5)).toBe('');
  });

  test('"O\'Brien" typed is the person Zoom lists as "O’Brien", to mute and to admit', async () => {
    const sdk = meetingSdk([person('Dana O’Brien', 'u-1'), person('Bo Lee', 'u-2')]);
    expect(await mute(sdk, 'Dana O\'Brien')).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio).toHaveBeenCalledWith({ participantUUIDs: ['u-1'], audio: false });
    const room = sdkWith([waiting('Dana Oʼbrien', 'w-1')]);
    expect(await runArloAction(room, { tool: 'admit_from_waiting_room', args: { name: 'dana o`brien' } }, { zoomRole: 'host', stillAllowed: yes }))
      .toEqual({ ok: true });
    expect(room.admitParticipantFromWaitingRoom).toHaveBeenCalledWith({ participantUUID: 'w-1' });
    // two people whose names differ only in the mark are the same name: nobody is picked
    const two = meetingSdk([person('Dana O’Brien', 'u-1'), person('Dana O\'Brien', 'u-2')]);
    expect(await mute(two, 'Dana O\'Brien')).toEqual({ ok: false, code: 'several_match' });
  });
});

describe('mute_participant', () => {
  test('the full name, whatever the case: that one person is muted', async () => {
    const sdk = meetingSdk([person('Danny Lee', 'u-1'), person('Danny Park', 'u-2'), person('Ana', 'u-me', 'host')]);
    expect(await mute(sdk, '  danny   LEE ')).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio).toHaveBeenCalledTimes(1);
    expect(sdk.toggleParticipantMediaAudio).toHaveBeenCalledWith({ participantUUIDs: ['u-1'], audio: false });
  });

  test('a co-host may too; the same name written another way is still that person', async () => {
    const sdk = meetingSdk([person('Jose\u0301  Nu\u0301n\u0303ez', 'u-1'), person('Bo Lee', 'u-2')]);
    expect(await mute(sdk, 'jos\u00e9 n\u00fa\u00f1ez', 'coHost')).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio).toHaveBeenCalledWith({ participantUUIDs: ['u-1'], audio: false });
  });

  test('whatever is asked, the call is only ever "mute" for exactly one person', async () => {
    const people = [person('Danny Lee', 'u-1'), person('Danny Park', 'u-2'), person('Bo', 'u-3'), person('Bo', 'u-4'), person('Cy', '')];
    const sdk = meetingSdk(people);
    const asks = [
      { name: 'Danny Lee' }, { name: 'Danny' }, { name: 'Bo' }, { name: 'Cy' }, { name: 'Nobody' }, { name: '' },
      { name: 'Danny Lee', audio: true }, { name: 'Danny Park', unmute: true, participantUUIDs: [] },
      { name: 'Danny Lee', participantUUIDs: ['u-2', 'u-3'] }, {}, null,
    ];
    for (const args of asks) {
      await runArloAction(sdk, { tool: 'mute_participant', args }, { zoomRole: 'host', stillAllowed: yes });
    }
    expect(sdk.toggleParticipantMediaAudio.mock.calls.length).toBeGreaterThan(0);
    sdk.toggleParticipantMediaAudio.mock.calls.forEach((call) => {
      expect(call).toHaveLength(1);
      expect(Object.keys(call[0]).sort()).toEqual(['audio', 'participantUUIDs']);
      expect(call[0].audio).toBe(false);
      expect(call[0].participantUUIDs).toHaveLength(1);
      expect(['u-1', 'u-2']).toContain(call[0].participantUUIDs[0]);
    });
  });

  test('arguments besides the name are not what was approved: unsupported, the list is not read', async () => {
    const sdk = meetingSdk([person('Danny Lee', 'u-1')]);
    expect(await runArloAction(sdk, { tool: 'mute_participant', args: { name: 'Danny Lee', audio: true } }, { zoomRole: 'host', stillAllowed: yes }))
      .toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.getMeetingParticipants).not.toHaveBeenCalled();
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('someone who is not the host or a co-host: not_allowed, the participants are not read', async () => {
    const sdk = meetingSdk([person('Danny Lee', 'u-1')]);
    expect(await mute(sdk, 'Danny Lee', 'attendee')).toEqual({ ok: false, code: 'not_allowed' });
    expect(await runArloAction(sdk, { tool: 'mute_participant', args: { name: 'Danny Lee' } })).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.getMeetingParticipants).not.toHaveBeenCalled();
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('nobody by that name: not_found, nobody muted', async () => {
    const sdk = meetingSdk([person('Bo Lee', 'u-2')]);
    expect(await mute(sdk, 'Danny Lee')).toEqual({ ok: false, code: 'not_found' });
    expect(await mute(sdk, 'Lee')).toEqual({ ok: false, code: 'not_found' });
    expect(await mute(meetingSdk([]), 'Danny Lee')).toEqual({ ok: false, code: 'not_found' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('two people with the name: several_match, nobody muted', async () => {
    const sdk = meetingSdk([person('Danny Lee', 'u-1'), person('danny  lee', 'u-2')]);
    expect(await mute(sdk, 'Danny Lee')).toEqual({ ok: false, code: 'several_match' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('a first name alone mutes nobody, even when only one person has it: several_match', async () => {
    const sdk = meetingSdk([person('Danny Lee', 'u-1'), person('Bo Lee', 'u-2')]);
    expect(await mute(sdk, 'Danny')).toEqual({ ok: false, code: 'several_match' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('someone whose whole name it is, beside someone whose name only starts with the same letters: the one whose name it is', async () => {
    const sdk = meetingSdk([person('Danny', 'u-1'), person('Dannyboy Lee', 'u-2'), person('Lee Danny', 'u-3')]);
    expect(await mute(sdk, 'Danny')).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio).toHaveBeenCalledWith({ participantUUIDs: ['u-1'], audio: false });
  });

  test('the panel may no longer act once the list is back: not_allowed, nobody muted', async () => {
    const sdk = meetingSdk();
    let allowed = true;
    sdk.getMeetingParticipants = vi.fn(async () => { allowed = false; return { participants: [person('Danny Lee', 'u-1')] }; });
    expect(await mute(sdk, 'Danny Lee', 'host', () => allowed)).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
    // Nothing to ask whether it still may: nobody is muted
    const unasked = meetingSdk([person('Danny Lee', 'u-1')]);
    expect(await runArloAction(unasked, { tool: 'mute_participant', args: { name: 'Danny Lee' } }, { zoomRole: 'host' }))
      .toEqual({ ok: false, code: 'not_allowed' });
    expect(await mute(unasked, 'Danny Lee', 'host', () => 'yes')).toEqual({ ok: false, code: 'not_allowed' });
    expect(unasked.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('a participant without a UUID: sdk_error, and never a call without one (an empty list would mute everyone)', async () => {
    for (const uuid of [undefined, '', null, 7]) {
      const sdk = meetingSdk([person('Danny Lee', uuid)]);
      expect(await mute(sdk, 'Danny Lee')).toEqual({ ok: false, code: 'sdk_error' });
      expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
    }
  });

  test('listing or muting fails, or Zoom answers with no list: sdk_error', async () => {
    const noList = meetingSdk();
    noList.getMeetingParticipants = vi.fn(async () => { throw new Error('not the host'); });
    expect(await mute(noList, 'Danny Lee')).toEqual({ ok: false, code: 'sdk_error' });
    const odd = meetingSdk();
    odd.getMeetingParticipants = vi.fn(async () => ({}));
    expect(await mute(odd, 'Danny Lee')).toEqual({ ok: false, code: 'sdk_error' });
    const noMute = meetingSdk([person('Danny Lee', 'u-1')]);
    noMute.toggleParticipantMediaAudio = vi.fn(async () => { throw new Error('10109'); });
    expect(await mute(noMute, 'Danny Lee')).toEqual({ ok: false, code: 'sdk_error' });
    const throws = meetingSdk([person('Danny Lee', 'u-1')]);
    throws.toggleParticipantMediaAudio = vi.fn(() => { throw new Error('no'); });
    expect(await mute(throws, 'Danny Lee')).toEqual({ ok: false, code: 'sdk_error' });
  });

  test('a client without either API: unsupported', async () => {
    const noToggle = meetingSdk([person('Danny Lee', 'u-1')]);
    delete noToggle.toggleParticipantMediaAudio;
    expect(await mute(noToggle, 'Danny Lee')).toEqual({ ok: false, code: 'unsupported' });
    expect(noToggle.getMeetingParticipants).not.toHaveBeenCalled();
    const noList = meetingSdk();
    delete noList.getMeetingParticipants;
    expect(await mute(noList, 'Danny Lee')).toEqual({ ok: false, code: 'unsupported' });
    expect(noList.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('no usable name: unsupported', async () => {
    const sdk = meetingSdk([person('Danny Lee', 'u-1')]);
    expect(await mute(sdk, '  ')).toEqual({ ok: false, code: 'unsupported' });
    expect(await mute(sdk, 'x'.repeat(101))).toEqual({ ok: false, code: 'unsupported' });
    expect(await mute(sdk, 5)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.getMeetingParticipants).not.toHaveBeenCalled();
  });

  test('a name of 100 characters is looked for', async () => {
    const name = 'x'.repeat(100);
    const sdk = meetingSdk([person(name, 'u-1')]);
    expect(await mute(sdk, name)).toEqual({ ok: true });
  });

  test('a meeting of more than 1000 people is not looked through at all: sdk_error, whoever is asked for', async () => {
    const many = Array.from({ length: 1000 }, (_, i) => person(`Guest ${i}`, `g-${i}`));
    for (const list of [[...many, person('Danny Lee', 'u-1')], [person('Danny Lee', 'u-1'), ...many]]) {
      const sdk = meetingSdk(list);
      expect(await mute(sdk, 'Danny Lee')).toEqual({ ok: false, code: 'sdk_error' });
      expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
    }
    // exactly 1000 are looked through
    const full = meetingSdk([...many.slice(1), person('Danny Lee', 'u-1')]);
    expect(await mute(full, 'Danny Lee')).toEqual({ ok: true });
  });

  test('"Danny" beside "Danny Lee", or beside a "Danny" nobody can tell apart: several_match, nobody muted', async () => {
    const lists = [
      [person('Danny', 'u-1'), person('Danny Lee', 'u-2')],
      [person('Danny', 'u-1'), person('Danny\u200B', 'u-2')],
      [person('Danny', 'u-1'), person('D\u0430nny', 'u-2'), person('danny  park', 'u-3')],
    ];
    for (const list of lists) {
      const sdk = meetingSdk(list);
      expect(await mute(sdk, 'Danny')).toEqual({ ok: false, code: 'several_match' });
      expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
    }
    const lookalike = meetingSdk([person('Danny', 'u-1'), person('D\u0430nny', 'u-2')]);
    expect(await mute(lookalike, 'D\u0430nny')).toEqual({ ok: false, code: 'several_match' });
    expect(lookalike.toggleParticipantMediaAudio).not.toHaveBeenCalled();
  });

  test('the person asking is the one named: Zoom does not mute the caller this way, so unsupported and no call', async () => {
    const sdk = meetingSdk([person('Ana', 'u-me', 'host'), person('Danny Lee', 'u-1')]);
    expect(await mute(sdk, 'Ana', 'host', yes, { selfParticipantUUID: 'u-me' })).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.toggleParticipantMediaAudio).not.toHaveBeenCalled();
    // Someone else is muted as usual, and without knowing who the caller is Zoom decides
    expect(await mute(sdk, 'Danny Lee', 'host', yes, { selfParticipantUUID: 'u-me' })).toEqual({ ok: true });
    expect(await mute(sdk, 'Ana')).toEqual({ ok: true });
    expect(sdk.toggleParticipantMediaAudio).toHaveBeenLastCalledWith({ participantUUIDs: ['u-me'], audio: false });
  });
});

describe('open_issue', () => {
  const REPO = 'acme/arlo-app';
  const URL_123 = `https://github.com/${REPO}/issues/123`;
  // What Zoom is given: the same issue at the allowlisted host
  const OPENED_123 = `https://www.github.com/${REPO}/issues/123`;
  const browserSdk = () => ({
    openUrl: vi.fn(async () => ({ message: 'Success' })),
    promptShareScreen: vi.fn(async () => ({ message: 'Success' })),
  });
  const openIssue = (sdk, args, extra = {}) => (
    runArloAction(sdk, { tool: 'open_issue', args }, { stillAllowed: yes, githubRepo: REPO, ...extra })
  );
  const issue = (extra = {}) => ({ url: URL_123, number: 123, share: false, ...extra });

  test('opens the issue in the browser, and nothing else when no share was asked for', async () => {
    const sdk = browserSdk();
    expect(await openIssue(sdk, issue())).toEqual({ ok: true });
    expect(sdk.openUrl).toHaveBeenCalledTimes(1);
    expect(sdk.openUrl).toHaveBeenCalledWith({ url: OPENED_123 });
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('with share: the issue first, then Zoom\'s share dialog, with no options', async () => {
    const sdk = browserSdk();
    const order = [];
    sdk.openUrl.mockImplementation(async () => { order.push('open'); });
    sdk.promptShareScreen.mockImplementation(async (...given) => { order.push(['share', given]); });
    expect(await openIssue(sdk, issue({ share: true }))).toEqual({ ok: true });
    expect(order).toEqual(['open', ['share', []]]);
    expect(sdk.openUrl).toHaveBeenCalledWith({ url: OPENED_123 });
  });

  test('the URL is github.com, the settings\' repository, "/issues/", the number', async () => {
    const sdk = browserSdk();
    const repo = 'A-b9/My_repo.js';
    expect(await openIssue(sdk, { url: `https://github.com/${repo}/issues/1`, number: 1, share: false }, { githubRepo: repo })).toEqual({ ok: true });
    expect(sdk.openUrl).toHaveBeenCalledWith({ url: `https://www.github.com/${repo}/issues/1` });
    expect(await openIssue(sdk, { url: `https://github.com/${repo}/issues/9999999`, number: 9999999, share: false }, { githubRepo: repo }))
      .toEqual({ ok: true });
    // and not the same issue number in another repository
    expect(await openIssue(sdk, { url: `https://github.com/${REPO}/issues/1`, number: 1, share: false }, { githubRepo: repo }))
      .toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.openUrl).toHaveBeenCalledTimes(2);
  });

  test.each([
    ['another host', 'https://evil.example/acme/arlo-app/issues/123'],
    ['a host that only starts like it', 'https://github.com.evil.com/acme/arlo-app/issues/123'],
    ['a subdomain', 'https://gist.github.com/acme/arlo-app/issues/123'],
    ['the host Zoom is given, from the server', 'https://www.github.com/acme/arlo-app/issues/123'],
    ['http', 'http://github.com/acme/arlo-app/issues/123'],
    ['another scheme', 'javascript:alert(1)//github.com/acme/arlo-app/issues/123'],
    ['an extra path', 'https://github.com/acme/arlo-app/issues/123/../../settings'],
    ['a path before it', 'https://github.com/x/acme/arlo-app/issues/123'],
    ['another path', 'https://github.com/acme/arlo-app/pull/123'],
    ['a trailing slash', 'https://github.com/acme/arlo-app/issues/123/'],
    ['a query', 'https://github.com/acme/arlo-app/issues/123?next=https://evil.example'],
    ['a fragment', 'https://github.com/acme/arlo-app/issues/123#x'],
    ['another number than the one named', 'https://github.com/acme/arlo-app/issues/124'],
    ['the number with a leading zero', 'https://github.com/acme/arlo-app/issues/0123'],
    ['another repository', 'https://github.com/acme/other/issues/123'],
    ['another owner', 'https://github.com/evil/arlo-app/issues/123'],
    ['the repository in another case', 'https://github.com/Acme/arlo-app/issues/123'],
    ['credentials', 'https://user:secret@github.com/acme/arlo-app/issues/123'],
    ['a user name', 'https://github.com@evil.example/acme/arlo-app/issues/123'],
    ['a port', 'https://github.com:8443/acme/arlo-app/issues/123'],
    ['the host in upper case', 'https://GITHUB.com/acme/arlo-app/issues/123'],
    ['a dot after the host', 'https://github.com./acme/arlo-app/issues/123'],
    ['a space around it', ' https://github.com/acme/arlo-app/issues/123'],
    ['a line break in it', 'https://github.com/acme/arlo-app/issues/123\n'],
    ['backslashes', 'https:\\\\github.com\\acme\\arlo-app\\issues\\123'],
    ['nothing', ''],
    ['more than 300 characters', `https://github.com/acme/arlo-app/issues/123${'/'.repeat(300)}`],
    ['something that is not text', { href: 'https://github.com/acme/arlo-app/issues/123' }],
  ])('a URL with %s is not opened: unsupported', async (_name, url) => {
    const sdk = browserSdk();
    expect(await openIssue(sdk, issue({ url, share: true }))).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.openUrl).not.toHaveBeenCalled();
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('arguments that are not exactly { url, number, share }: unsupported, nothing opened', async () => {
    const sdk = browserSdk();
    const at = (n) => `https://github.com/${REPO}/issues/${n}`;
    const bad = [
      null, undefined, '123', 123, [], {},
      { url: URL_123, number: 123 },
      { url: URL_123, share: false },
      { number: 123, share: false },
      { url: URL_123, number: 123, share: 'true' },
      { url: URL_123, number: 123, share: 1 },
      { url: URL_123, number: 123, share: null },
      { url: URL_123, number: 123, share: false, target: '_self' },
      { url: URL_123, number: 123, share: false, shareSound: true },
      { url: URL_123, number: 123, share: false, key: 'PROJ-123' },
      { url: URL_123, key: 'PROJ-123', share: false },
      // the number: a JS integer from 1 to 9999999, never text
      { url: URL_123, number: '123', share: false },
      { url: URL_123, number: [123], share: false },
      { url: URL_123, number: { valueOf: () => 123 }, share: false },
      { url: URL_123, number: null, share: false },
      { url: URL_123, number: true, share: false },
      { url: URL_123, number: 123n, share: false },
      { url: at(0), number: 0, share: false },
      { url: at(-1), number: -1, share: false },
      { url: at(1.5), number: 1.5, share: false },
      { url: at(10000000), number: 10000000, share: false },
      { url: at(1e21), number: 1e21, share: false },
      { url: at(NaN), number: NaN, share: false },
      { url: at(Infinity), number: Infinity, share: false },
      { url: at('123/../x'), number: '123/../x', share: false },
      { url: at('123\n'), number: '123\n', share: false },
    ];
    for (const args of bad) {
      expect(await openIssue(sdk, args)).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(sdk.openUrl).not.toHaveBeenCalled();
  });

  test('without the settings\' repository, or with one that is not "owner/name", nothing is opened', async () => {
    const sdk = browserSdk();
    const repos = [
      undefined, null, '', 5, {}, ['acme/arlo-app'],
      'acme', 'acme/', '/arlo-app', 'acme/arlo-app/', 'acme/arlo-app/issues', 'acme//arlo-app',
      'acme/.', 'acme/..', '../arlo-app', './arlo-app', '-acme/arlo-app', 'acme-/arlo-app', 'ac.me/arlo-app', 'ac_me/arlo-app',
      `${'a'.repeat(40)}/arlo-app`, `acme/${'a'.repeat(101)}`,
      ' acme/arlo-app', 'acme/arlo-app ', 'acme/arlo-app\n', 'acme/arlo app', 'acme/arlo-app?x=1', 'acme/arlo-app#x', 'acme/arlo%2Fapp',
      'acme\\arlo-app', 'user:secret@acme/arlo-app', 'acme/arlo-app@evil.example', 'https://github.com/acme/arlo-app',
      'github.com/acme/arlo-app', 'acme/\u0430rlo-app',
    ];
    for (const githubRepo of repos) {
      expect(githubRepoOf(githubRepo)).toBeNull();
      const repo = typeof githubRepo === 'string' ? githubRepo : REPO;
      expect(await openIssue(sdk, issue({ url: `https://github.com/${repo}/issues/123` }), { githubRepo })).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(await runArloAction(sdk, { tool: 'open_issue', args: issue() }, { stillAllowed: yes })).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.openUrl).not.toHaveBeenCalled();
    for (const good of ['acme/arlo-app', 'a/b', 'A-b9/My_repo.js', 'acme/...', 'acme/.github', `${'a'.repeat(39)}/${'b'.repeat(100)}`]) {
      expect(githubRepoOf(good)).toBe(good);
    }
  });

  test('the panel may no longer act: not_allowed, nothing opened and nothing shared', async () => {
    for (const stillAllowed of [() => false, () => 'yes', null, undefined]) {
      const sdk = browserSdk();
      expect(await openIssue(sdk, issue({ share: true }), { stillAllowed })).toEqual({ ok: false, code: 'not_allowed' });
      expect(sdk.openUrl).not.toHaveBeenCalled();
      expect(sdk.promptShareScreen).not.toHaveBeenCalled();
    }
  });

  test('the panel stops being allowed while the browser opens: the issue is open, the share dialog is not asked for', async () => {
    const sdk = browserSdk();
    let allowed = true;
    sdk.openUrl.mockImplementation(async () => { allowed = false; });
    expect(await openIssue(sdk, issue({ share: true }), { stillAllowed: () => allowed })).toEqual({ ok: false, code: 'share_failed' });
    expect(sdk.openUrl).toHaveBeenCalledTimes(1);
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('stillAllowed is asked before the browser opens and again before the share dialog', async () => {
    const sdk = browserSdk();
    const order = [];
    sdk.openUrl.mockImplementation(async () => { order.push('open'); });
    sdk.promptShareScreen.mockImplementation(async () => { order.push('share'); });
    const stillAllowed = () => { order.push('allowed?'); return true; };
    expect(await openIssue(sdk, issue({ share: true }), { stillAllowed })).toEqual({ ok: true });
    expect(order).toEqual(['allowed?', 'open', 'allowed?', 'share']);
  });

  test('share asked for and this client has no share dialog: the issue is opened, and share_failed says the rest was not', async () => {
    const sdk = browserSdk();
    delete sdk.promptShareScreen;
    expect(await openIssue(sdk, issue({ share: true }))).toEqual({ ok: false, code: 'share_failed' });
    expect(sdk.openUrl).toHaveBeenCalledWith({ url: OPENED_123 });
    // without share it is simply done
    expect(await openIssue(sdk, issue())).toEqual({ ok: true });
  });

  test('the share dialog rejects, or throws at once: share_failed, and the issue was opened once', async () => {
    const sdk = browserSdk();
    sdk.promptShareScreen.mockRejectedValueOnce(Object.assign(new Error('Failed to prompt share screen'), { code: '10143' }));
    expect(await openIssue(sdk, issue({ share: true }))).toEqual({ ok: false, code: 'share_failed' });
    sdk.promptShareScreen.mockImplementationOnce(() => { throw new Error('not in a meeting'); });
    expect(await openIssue(sdk, issue({ share: true }))).toEqual({ ok: false, code: 'share_failed' });
    expect(sdk.openUrl).toHaveBeenCalledTimes(2);
  });

  test('the browser cannot be opened (the domain is not on the app\'s allowlist), or throws: sdk_error, and nothing is shared', async () => {
    const sdk = browserSdk();
    sdk.openUrl.mockRejectedValueOnce(Object.assign(new Error('Request to open URL failed'), { code: '10015' }));
    expect(await openIssue(sdk, issue({ share: true }))).toEqual({ ok: false, code: 'sdk_error' });
    sdk.openUrl.mockImplementationOnce(() => { throw new Error('boom'); });
    expect(await openIssue(sdk, issue({ share: true }))).toEqual({ ok: false, code: 'sdk_error' });
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('a client without openUrl: unsupported', async () => {
    const sdk = browserSdk();
    delete sdk.openUrl;
    expect(await openIssue(sdk, issue({ share: true }))).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('announced when the client opens URLs and the settings name a repository; the share dialog is not needed for it', () => {
    expect(handsFor({ openUrlSupported: true, githubRepo: REPO, zoomRole: 'attendee' })).toEqual(['open_issue']);
    expect(handsFor({ openUrlSupported: true, githubRepo: 'A-b9/My_repo.js', zoomRole: null })).toEqual(['open_issue']);
    expect(handsFor({ chatSupported: true, openUrlSupported: true, githubRepo: REPO, zoomRole: 'host' })).toEqual(['post_to_chat', 'open_issue']);
    expect(handsFor({ openUrlSupported: false, githubRepo: REPO, zoomRole: 'host' })).toEqual([]);
    expect(handsFor({ openUrlSupported: 'yes', githubRepo: REPO, zoomRole: 'host' })).toEqual([]);
    for (const githubRepo of [undefined, null, '', 'acme', 'acme/..', 'acme/.', `${REPO}/`, `https://github.com/${REPO}`, 'nonsense', 5, {}]) {
      expect(handsFor({ openUrlSupported: true, githubRepo, zoomRole: 'host' })).toEqual([]);
    }
    const all = {
      chatSupported: true, waitingRoomSupported: true, invitationSupported: true, reactionSupported: true, muteSupported: true,
      openUrlSupported: true, githubRepo: REPO,
    };
    expect(handsFor({ ...all, zoomRole: 'host' })).toHaveLength(7);
  });
});

describe('open_doc', () => {
  const DOC = 'https://us01docs.zoom.us/doc/AbC-123_xyz';
  const browserSdk = () => ({
    openUrl: vi.fn(async () => ({ message: 'Success' })),
    promptShareScreen: vi.fn(async () => ({ message: 'Success' })),
  });
  const openDoc = (sdk, args, extra = {}) => (
    runArloAction(sdk, { tool: 'open_doc', args }, { stillAllowed: yes, zoomDocsEnabled: true, ...extra })
  );
  const doc = (extra = {}) => ({ url: DOC, share: true, ...extra });

  test('opens the document in the browser, then Zoom\'s share dialog, with no options', async () => {
    const sdk = browserSdk();
    const order = [];
    sdk.openUrl.mockImplementation(async (...given) => { order.push(['open', given]); });
    sdk.promptShareScreen.mockImplementation(async (...given) => { order.push(['share', given]); });
    expect(await openDoc(sdk, doc())).toEqual({ ok: true });
    expect(order).toEqual([['open', [{ url: DOC }]], ['share', []]]);
  });

  test.each([
    ['zoom.us itself', 'https://zoom.us/docs/abc'],
    ['a host under zoom.us', 'https://docs.zoom.us/doc/abc'],
    ['a host two levels under zoom.us', 'https://a.b.zoom.us/doc/abc?x=1#top'],
    ['300 characters', `https://us01docs.zoom.us/${'a'.repeat(300 - 'https://us01docs.zoom.us/'.length)}`],
  ])('%s is opened as it came', async (_name, url) => {
    const sdk = browserSdk();
    expect(zoomDocUrl(url)).toBe(url);
    expect(await openDoc(sdk, doc({ url }))).toEqual({ ok: true });
    expect(sdk.openUrl).toHaveBeenCalledWith({ url });
  });

  test.each([
    ['another site', 'https://evil.example/doc/abc'],
    ['a host that only ends like it', 'https://evilzoom.us/doc/abc'],
    ['a host that only starts like it', 'https://zoom.us.evil.example/doc/abc'],
    ['zoom.us as a path', 'https://evil.example/zoom.us/doc'],
    ['zoom.us after a fragment', 'https://evil.example/#@docs.zoom.us/'],
    ['a user name', 'https://ana@docs.zoom.us/doc/abc'],
    ['a user name and a password', 'https://ana:secret@docs.zoom.us/doc/abc'],
    ['zoom.us as the user name', 'https://docs.zoom.us@evil.example/doc'],
    ['plain http', 'http://docs.zoom.us/doc/abc'],
    ['another scheme', 'javascript:alert(1)//docs.zoom.us'],
    ['zoommtg:', 'zoommtg://docs.zoom.us/join'],
    ['no scheme', 'docs.zoom.us/doc/abc'],
    ['a relative URL', '/doc/abc'],
    ['a port', 'https://docs.zoom.us:8443/doc/abc'],
    ['a dot after the host', 'https://docs.zoom.us./doc/abc'],
    ['a comma in the host', 'https://evil.example,.zoom.us/doc/1'],
    ['a semicolon in the host', 'https://evil.example;.zoom.us/doc/1'],
    ['a bracket in the host', 'https://evil.example(.zoom.us/doc/1'],
    ['an apostrophe in the host', "https://evil.example'.zoom.us/doc/1"],
    ['an underscore in the host', 'https://a_b.zoom.us/doc/1'],
    ['an empty first label', 'https://.zoom.us/doc/1'],
    ['an empty label', 'https://a..zoom.us/doc/1'],
    ['a label that is a dash', 'https://-.zoom.us/doc/1'],
    ['an empty user name', 'https://@docs.zoom.us/x'],
    ['no slashes after the scheme', 'https:docs.zoom.us/x'],
    ['one slash after the scheme', 'https:/docs.zoom.us/x'],
    ['three slashes after the scheme', 'https:///docs.zoom.us/x'],
    ["https's own port", 'https://docs.zoom.us:443/x'],
    ['a backslash', 'https://docs.zoom.us\\@evil.example/doc'],
    ['a space', 'https://docs.zoom.us/doc/a bc'],
    ['a space before it', ' https://docs.zoom.us/doc/abc'],
    ['a line break', 'https://docs.zoom.us/doc/abc\n'],
    ['a tab inside', 'https://docs.zo\tom.us/doc/abc'],
    ['a control character', 'https://docs.zoom.us/doc/abc\u0000'],
    ['an invisible character', 'https://docs.zoom.us/doc/\u200Babc'],
    ['look-alike letters in the host', 'https://docs.zo\u043Em.us/doc/abc'],
    ['full-width letters in the host', 'https://docs.\uFF5Aoom.us/doc/abc'],
    ['301 characters', `https://us01docs.zoom.us/${'a'.repeat(301 - 'https://us01docs.zoom.us/'.length)}`],
    ['nothing', ''],
    ['a number', 5],
    ['a URL object', new URL(DOC)],
    ['an object that reads like one', { toString: () => DOC }],
    ['a list', [DOC]],
    ['null', null],
  ])('%s is not opened: not_allowed, and nothing is shared', async (_name, url) => {
    const sdk = browserSdk();
    expect(zoomDocUrl(url)).toBeNull();
    expect(await openDoc(sdk, doc({ url }))).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.openUrl).not.toHaveBeenCalled();
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test.each([
    ['no arguments', undefined],
    ['null', null],
    ['a list', [DOC, true]],
    ['the URL as text', DOC],
    ['no share', { url: DOC }],
    ['no URL', { share: true }],
    ['share: false', { url: DOC, share: false }],
    ['share as text', { url: DOC, share: 'true' }],
    ['share as a number', { url: DOC, share: 1 }],
    ['one field more', { url: DOC, share: true, title: 'Meeting notes' }],
    ['an option of Zoom\'s', { url: DOC, share: true, shareSound: true }],
  ])('%s: exactly { url, share: true } or nothing', async (_name, args) => {
    const sdk = browserSdk();
    expect(await openDoc(sdk, args)).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.openUrl).not.toHaveBeenCalled();
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('a deployment without Zoom Docs opens nothing, whatever the server sends', async () => {
    const sdk = browserSdk();
    for (const zoomDocsEnabled of [false, undefined, null, 'true', 1]) {
      expect(await openDoc(sdk, doc(), { zoomDocsEnabled })).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(await runArloAction(sdk, { tool: 'open_doc', args: doc() }, { stillAllowed: yes })).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.openUrl).not.toHaveBeenCalled();
  });

  test('the panel may no longer act: not_allowed, nothing opened and nothing shared', async () => {
    for (const stillAllowed of [() => false, () => 'yes', null, undefined]) {
      const sdk = browserSdk();
      expect(await openDoc(sdk, doc(), { stillAllowed })).toEqual({ ok: false, code: 'not_allowed' });
      expect(sdk.openUrl).not.toHaveBeenCalled();
      expect(sdk.promptShareScreen).not.toHaveBeenCalled();
    }
  });

  test('stillAllowed is asked before the browser opens and again before the share dialog', async () => {
    const sdk = browserSdk();
    const order = [];
    sdk.openUrl.mockImplementation(async () => { order.push('open'); });
    sdk.promptShareScreen.mockImplementation(async () => { order.push('share'); });
    const stillAllowed = () => { order.push('allowed?'); return true; };
    expect(await openDoc(sdk, doc(), { stillAllowed })).toEqual({ ok: true });
    expect(order).toEqual(['allowed?', 'open', 'allowed?', 'share']);
  });

  test('the panel stops being allowed while the browser opens: the document is open, the share dialog is not asked for', async () => {
    const sdk = browserSdk();
    let allowed = true;
    sdk.openUrl.mockImplementation(async () => { allowed = false; });
    expect(await openDoc(sdk, doc(), { stillAllowed: () => allowed })).toEqual({ ok: false, code: 'share_failed' });
    expect(sdk.openUrl).toHaveBeenCalledTimes(1);
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('this client has no share dialog, or it rejects, or throws at once: share_failed, and the document was opened once each time', async () => {
    const without = browserSdk();
    delete without.promptShareScreen;
    expect(await openDoc(without, doc())).toEqual({ ok: false, code: 'share_failed' });
    expect(without.openUrl).toHaveBeenCalledWith({ url: DOC });

    const sdk = browserSdk();
    sdk.promptShareScreen.mockRejectedValueOnce(Object.assign(new Error('Failed to prompt share screen'), { code: '10143' }));
    expect(await openDoc(sdk, doc())).toEqual({ ok: false, code: 'share_failed' });
    sdk.promptShareScreen.mockImplementationOnce(() => { throw new Error('not in a meeting'); });
    expect(await openDoc(sdk, doc())).toEqual({ ok: false, code: 'share_failed' });
    expect(sdk.openUrl).toHaveBeenCalledTimes(2);
  });

  test('Zoom refuses to open the browser (the host is not on the app\'s allowlist), or throws: sdk_error, and nothing is shared', async () => {
    const sdk = browserSdk();
    sdk.openUrl.mockRejectedValueOnce(Object.assign(new Error('Request to open URL failed'), { code: '10015' }));
    expect(await openDoc(sdk, doc())).toEqual({ ok: false, code: 'sdk_error' });
    sdk.openUrl.mockImplementationOnce(() => { throw new Error('boom'); });
    expect(await openDoc(sdk, doc())).toEqual({ ok: false, code: 'sdk_error' });
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('a client without openUrl: unsupported', async () => {
    const sdk = browserSdk();
    delete sdk.openUrl;
    expect(await openDoc(sdk, doc())).toEqual({ ok: false, code: 'unsupported' });
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
  });

  test('announced when the client opens URLs and the deployment has Zoom Docs on, whatever the Zoom role', () => {
    expect(handsFor({ openUrlSupported: true, zoomDocsEnabled: true, zoomRole: 'attendee' })).toEqual(['open_doc']);
    expect(handsFor({ openUrlSupported: true, zoomDocsEnabled: true, zoomRole: null })).toEqual(['open_doc']);
    expect(handsFor({ chatSupported: true, openUrlSupported: true, zoomDocsEnabled: true, zoomRole: 'host' })).toEqual(['post_to_chat', 'open_doc']);
    expect(handsFor({ openUrlSupported: false, zoomDocsEnabled: true, zoomRole: 'host' })).toEqual([]);
    for (const zoomDocsEnabled of [false, undefined, null, 'true', 1, {}]) {
      expect(handsFor({ openUrlSupported: true, zoomDocsEnabled, zoomRole: 'host' })).toEqual([]);
    }
    // Neither needs the other: an issue without Zoom Docs, a document without a repository
    expect(handsFor({ openUrlSupported: true, githubRepo: 'acme/arlo-app', zoomDocsEnabled: true, zoomRole: 'host' })).toEqual(['open_issue', 'open_doc']);
    expect(handsFor({ openUrlSupported: true, githubRepo: 'acme/arlo-app', zoomRole: 'host' })).toEqual(['open_issue']);
  });
});

test('a tool the panel does not have: unsupported, and nothing is called', async () => {
  const sdk = sdkWith();
  expect(await runArloAction(sdk, { tool: 'open_breakout_rooms', args: {} })).toEqual({ ok: false, code: 'unsupported' });
  expect(await runArloAction(sdk, { tool: 'constructor', args: {} })).toEqual({ ok: false, code: 'unsupported' });
  expect(await runArloAction(sdk, null)).toEqual({ ok: false, code: 'unsupported' });
  expect(sdk.sendMessageToChat).not.toHaveBeenCalled();
});

describe('set_timer and stop_timer', () => {
  const indicatorSdk = () => ({
    setDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
    removeDynamicIndicator: vi.fn(async () => ({ message: 'Success' })),
  });
  const setTimer = (sdk, args, options = {}) => runArloAction(sdk, { tool: 'set_timer', args }, { stillAllowed: yes, indicatorTimer: createIndicatorTimer(), ...options });
  const stopTimer = (sdk, args, options = {}) => runArloAction(sdk, { tool: 'stop_timer', args }, { stillAllowed: yes, indicatorTimer: createIndicatorTimer(), ...options });

  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  test('starts a countdown on Zoom\'s indicator: down, from the minutes as seconds, with a notification and no sound', async () => {
    const sdk = indicatorSdk();
    const indicatorTimer = createIndicatorTimer();
    expect(await setTimer(sdk, { minutes: 5 }, { indicatorTimer })).toEqual({ ok: true });
    expect(sdk.setDynamicIndicator.mock.calls).toEqual([[{
      text: 'Timer',
      timer: {
        action: 'start', direction: 'down', start: 300, showNotification: true, withSound: false,
      },
    }]]);
    expect(INDICATOR_STRINGS.has(sdk.setDynamicIndicator.mock.calls[0][0].text)).toBe(true);
    // the panel knows a timer of its own runs, until its time is up
    expect(indicatorTimer.running()).toBe(true);
    vi.advanceTimersByTime(5 * 60 * 1000 + 10 * 1000);
    expect(indicatorTimer.running()).toBe(false);

    await setTimer(sdk, { minutes: 1 });
    await setTimer(sdk, { minutes: 120 });
    expect(sdk.setDynamicIndicator.mock.calls.slice(1).map((call) => call[0].timer.start)).toEqual([60, 7200]);
  });

  test('the panel\'s timer is marked as running before Zoom is asked, so no status is sent over it meanwhile', async () => {
    const indicatorTimer = createIndicatorTimer();
    const sdk = indicatorSdk();
    sdk.setDynamicIndicator.mockImplementation(async () => {
      expect(indicatorTimer.running()).toBe(true);
      return {};
    });
    expect(await setTimer(sdk, { minutes: 5 }, { indicatorTimer })).toEqual({ ok: true });
    expect(sdk.setDynamicIndicator).toHaveBeenCalledTimes(1);
  });

  test('the arguments are exactly { minutes }, a whole number from 1 to 120', async () => {
    const sdk = indicatorSdk();
    const indicatorTimer = createIndicatorTimer();
    const refused = [
      {}, null, undefined, [], [5], 'minutes', 5,
      { minutes: 0 }, { minutes: -5 }, { minutes: 121 }, { minutes: 5.5 }, { minutes: '5' }, { minutes: 'five' }, { minutes: NaN },
      { minutes: Infinity }, { minutes: null }, { minutes: true }, { minutes: [5] },
      { minutes: 5, text: 'Buy now' }, { minutes: 5, withSound: true }, { minutes: 5, timer: { start: 9 } }, { seconds: 300 },
    ];
    for (const args of refused) {
      expect(await setTimer(sdk, args, { indicatorTimer }), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(sdk.setDynamicIndicator).not.toHaveBeenCalled();
    expect(indicatorTimer.running()).toBe(false);
  });

  test('not without the API, the panel\'s timer, or while this panel may no longer act for Arlo', async () => {
    const sdk = indicatorSdk();
    expect(await setTimer({}, { minutes: 5 })).toEqual({ ok: false, code: 'unsupported' });
    expect(await setTimer(sdk, { minutes: 5 }, { indicatorTimer: null })).toEqual({ ok: false, code: 'unsupported' });
    expect(await setTimer(sdk, { minutes: 5 }, { stillAllowed: () => false })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await setTimer(sdk, { minutes: 5 }, { stillAllowed: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await stopTimer({}, {})).toEqual({ ok: false, code: 'unsupported' });
    expect(await stopTimer(sdk, {}, { indicatorTimer: null })).toEqual({ ok: false, code: 'unsupported' });
    expect(await stopTimer(sdk, {}, { stillAllowed: () => false })).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.setDynamicIndicator).not.toHaveBeenCalled();
    expect(sdk.removeDynamicIndicator).not.toHaveBeenCalled();
  });

  test('Zoom refuses the timer: sdk_error, and the panel\'s timer is over, told as failed', async () => {
    const sdk = indicatorSdk();
    sdk.setDynamicIndicator.mockRejectedValue(Object.assign(new Error('no'), { code: '10001' }));
    const indicatorTimer = createIndicatorTimer();
    const ended = vi.fn();
    indicatorTimer.onEnd(ended);
    expect(await setTimer(sdk, { minutes: 5 }, { indicatorTimer })).toEqual({ ok: false, code: 'sdk_error' });
    expect(indicatorTimer.running()).toBe(false);
    expect(ended.mock.calls).toEqual([['failed']]);
  });

  test('stopping takes the indicator down and ends the panel\'s timer, told as stopped', async () => {
    const sdk = indicatorSdk();
    const indicatorTimer = createIndicatorTimer();
    const ended = vi.fn();
    indicatorTimer.onEnd(ended);
    await setTimer(sdk, { minutes: 5 }, { indicatorTimer });
    expect(await stopTimer(sdk, {}, { indicatorTimer })).toEqual({ ok: true });
    expect(sdk.removeDynamicIndicator).toHaveBeenCalledTimes(1);
    expect(sdk.setDynamicIndicator).toHaveBeenCalledTimes(1);
    expect(indicatorTimer.running()).toBe(false);
    expect(ended.mock.calls).toEqual([['stopped']]);
    // also when this panel knows of no timer (another owner's, or from before a reload)
    expect(await stopTimer(sdk, undefined, { indicatorTimer })).toEqual({ ok: true });
    expect(ended).toHaveBeenCalledTimes(2);
  });

  test('stopping takes no arguments; Zoom refusing it is sdk_error and the timer is left as it is', async () => {
    const sdk = indicatorSdk();
    const indicatorTimer = createIndicatorTimer();
    for (const args of [{ minutes: 5 }, { all: true }, [], 'now', 5]) {
      expect(await stopTimer(sdk, args, { indicatorTimer }), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(sdk.removeDynamicIndicator).not.toHaveBeenCalled();
    await setTimer(sdk, { minutes: 5 }, { indicatorTimer });
    sdk.removeDynamicIndicator.mockRejectedValue(new Error('no'));
    expect(await stopTimer(sdk, {}, { indicatorTimer })).toEqual({ ok: false, code: 'sdk_error' });
    expect(indicatorTimer.running()).toBe(true);
    indicatorTimer.end('closed');
  });
});

describe('close_notes_for_everyone', () => {
  const collaborateSdk = () => ({
    startCollaborate: vi.fn(async () => ({ message: 'Success' })),
    endCollaborate: vi.fn(async () => ({ message: 'Success' })),
  });
  const close = (sdk, stillAllowed = yes, args = {}) => runArloAction(sdk, { tool: 'close_notes_for_everyone', args }, { zoomRole: 'attendee', stillAllowed });

  test('ends Collaborate once, without arguments, and starts nothing', async () => {
    const sdk = collaborateSdk();
    expect(await close(sdk)).toEqual({ ok: true });
    expect(sdk.endCollaborate.mock.calls).toEqual([[]]);
    expect(sdk.startCollaborate).not.toHaveBeenCalled();
    // without arguments at all is the same request
    expect(await runArloAction(collaborateSdk(), { tool: 'close_notes_for_everyone' }, { stillAllowed: yes })).toEqual({ ok: true });
  });

  test.each([
    ['the app is not in Collaborate', 10085], ['this person is not in Collaborate', 10087], ['another refusal', 10088], ['no code', undefined],
  ])('Zoom refuses (%s): sdk_error', async (_name, code) => {
    const sdk = collaborateSdk();
    sdk.endCollaborate = vi.fn(async () => { throw Object.assign(new Error('Zoom says no'), { code }); });
    expect(await close(sdk)).toEqual({ ok: false, code: 'sdk_error' });
    expect(sdk.endCollaborate).toHaveBeenCalledTimes(1);
  });

  test('takes no arguments: anything with it is something nobody approved', async () => {
    const sdk = collaborateSdk();
    for (const args of [{ all: true }, { shareScreen: false }, [], 'now', 5, true]) {
      expect(await close(sdk, yes, args), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(sdk.endCollaborate).not.toHaveBeenCalled();
  });

  test('not without the API, and not while this panel may no longer act for Arlo: asked before Zoom is', async () => {
    expect(await close({})).toEqual({ ok: false, code: 'unsupported' });
    const sdk = collaborateSdk();
    expect(await close(sdk, () => false)).toEqual({ ok: false, code: 'not_allowed' });
    expect(await close(sdk, null)).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.endCollaborate).not.toHaveBeenCalled();
    const order = [];
    sdk.endCollaborate.mockImplementation(async () => { order.push('zoom'); return {}; });
    expect(await close(sdk, () => { order.push('allowed?'); return true; })).toEqual({ ok: true });
    expect(order).toEqual(['allowed?', 'zoom']);
  });
});

describe('stop_screen_share', () => {
  const shareSdk = () => ({
    stopShareScreen: vi.fn(async () => ({ message: 'Success' })),
    shareApp: vi.fn(async () => ({ message: 'Success' })),
    promptShareScreen: vi.fn(async () => ({ message: 'Success' })),
  });
  const view = (sharing, stop = vi.fn(async () => {})) => ({ sharing: () => sharing, stop });
  const stop = (sdk, { stillAllowed = yes, args = {}, sharedView = null } = {}) => (
    runArloAction(sdk, { tool: 'stop_screen_share', args }, { zoomRole: 'attendee', stillAllowed, sharedView })
  );

  test('ends this person\'s screen share: stopShareScreen once, without arguments, and nothing else', async () => {
    const sdk = shareSdk();
    expect(await stop(sdk)).toEqual({ ok: true });
    expect(sdk.stopShareScreen.mock.calls).toEqual([[]]);
    expect(sdk.shareApp).not.toHaveBeenCalled();
    expect(sdk.promptShareScreen).not.toHaveBeenCalled();
    // without arguments at all is the same request
    expect(await runArloAction(shareSdk(), { tool: 'stop_screen_share' }, { stillAllowed: yes })).toEqual({ ok: true });
  });

  test('while Arlo\'s own view is what is shared, that share is stopped the way the panel stops it, and stopShareScreen is not called', async () => {
    const sdk = shareSdk();
    const sharedView = view(true);
    expect(await stop(sdk, { sharedView })).toEqual({ ok: true });
    expect(sharedView.stop).toHaveBeenCalledTimes(1);
    expect(sdk.stopShareScreen).not.toHaveBeenCalled();
    // also on a client without stopShareScreen
    expect(await stop({}, { sharedView: view(true) })).toEqual({ ok: true });
  });

  test('a view that is not shared, or a record of it that is not one: stopShareScreen', async () => {
    for (const sharedView of [view(false), view('yes'), null, undefined, {}, { sharing: true, stop: () => {} }, { sharing: () => true }]) {
      const sdk = shareSdk();
      expect(await stop(sdk, { sharedView })).toEqual({ ok: true });
      expect(sdk.stopShareScreen).toHaveBeenCalledTimes(1);
    }
  });

  test.each([
    ['there is no share by this user', 10189], ['Collaborate is in progress', 10190], ['no code', undefined],
  ])('Zoom refuses (%s): sdk_error', async (_name, code) => {
    const sdk = shareSdk();
    sdk.stopShareScreen = vi.fn(async () => { throw Object.assign(new Error('Zoom says no'), { code }); });
    expect(await stop(sdk)).toEqual({ ok: false, code: 'sdk_error' });
  });

  test('stopping the shared view fails: sdk_error', async () => {
    const sharedView = view(true, vi.fn(async () => { throw new Error('no'); }));
    expect(await stop(shareSdk(), { sharedView })).toEqual({ ok: false, code: 'sdk_error' });
  });

  test('takes no arguments: anything with it is something nobody approved', async () => {
    const sdk = shareSdk();
    const sharedView = view(true);
    for (const args of [{ all: true }, { participantUUID: 'p-1' }, [], 'now', 5, true]) {
      expect(await stop(sdk, { args, sharedView }), JSON.stringify(args)).toEqual({ ok: false, code: 'unsupported' });
    }
    expect(sdk.stopShareScreen).not.toHaveBeenCalled();
    expect(sharedView.stop).not.toHaveBeenCalled();
  });

  test('not without the API, and not while this panel may no longer act for Arlo: asked before anything is stopped', async () => {
    expect(await stop({})).toEqual({ ok: false, code: 'unsupported' });
    const sdk = shareSdk();
    const sharedView = view(true);
    expect(await stop(sdk, { stillAllowed: () => false })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await stop(sdk, { stillAllowed: null })).toEqual({ ok: false, code: 'not_allowed' });
    expect(await stop(sdk, { stillAllowed: () => false, sharedView })).toEqual({ ok: false, code: 'not_allowed' });
    expect(sdk.stopShareScreen).not.toHaveBeenCalled();
    expect(sharedView.stop).not.toHaveBeenCalled();
    const order = [];
    sdk.stopShareScreen.mockImplementation(async () => { order.push('zoom'); return {}; });
    expect(await stop(sdk, { stillAllowed: () => { order.push('allowed?'); return true; } })).toEqual({ ok: true });
    expect(order).toEqual(['allowed?', 'zoom']);
  });
});
