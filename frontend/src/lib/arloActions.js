/**
 * The panel as Arlo's hands: what Arlo can only do through the Zoom Apps SDK.
 * The server decides what is done and sends it to one owner's panel as an
 * action ({ tool, args }); the panel runs it here and reports
 * { ok: true } or { ok: false, code }.
 *
 *   post_to_chat             { message }   into the meeting chat, for everyone
 *   admit_from_waiting_room  { name }      host or co-host only
 *   invite_everyone          {}            the app invitation, to everyone in the meeting
 *   send_reaction            { reaction }  one of REACTIONS, as this person's own reaction
 *   mute_participant         { name }      host or co-host only; mutes, never unmutes
 *   open_issue               { url, number, share }  the GitHub issue in the system browser,
 *                                          then Zoom's share dialog when `share` is true
 *   open_doc                 { url, share: true }  the Zoom Doc Arlo saved the notes to, in the
 *                                          system browser, then Zoom's share dialog
 *   set_timer                { minutes }   a countdown on Zoom's Dynamic Indicator, for everyone
 *   stop_timer               {}            takes it down again
 *   open_notes_for_everyone  {}            Zoom's Collaborate mode: Arlo opens for everyone in
 *                                          the meeting, with this person's Arlo view as a screen
 *                                          share for people without the app
 *   close_notes_for_everyone {}            ends Collaborate again; the notes stay shared in Arlo
 *   stop_screen_share        {}            ends this person's own screen share, or the share of
 *                                          Arlo's view when that is what this panel shares
 *   unmute_participant       { name }      host or co-host only; asks that one person to unmute
 *   mute_everyone            {}            host or co-host only; mutes, never unmutes
 *   extend_timer             { minutes }   adds time to the countdown this panel started
 *   pause_arlo               {}            pauses this person's own stream
 *   resume_arlo              {}            resumes it
 *   remove_arlo              {}            stops it
 *   create_breakout_rooms    { count }     host or co-host only; creates the rooms (any that
 *                                          exist are replaced), people assigned automatically,
 *                                          and opens them
 *   close_breakout_rooms     {}            host or co-host only; everyone comes back
 *
 * Codes: 'unsupported' (not a tool of this panel, arguments it cannot use, a
 * Zoom client without the API, or muting the person whose panel this is:
 * Zoom's call does not act on its caller), 'not_allowed' (this person's Zoom
 * role may not, or this panel may no longer act for Arlo), 'not_found' (nobody
 * there by that name), 'several_match' (more than one person has that name,
 * the name is how someone else's begins, or it mixes look-alike scripts: Arlo
 * then asks for the full name), 'sdk_error' (Zoom refused or failed, or the
 * list of people is longer than is looked through), 'share_failed' (the
 * issue or the document was opened in the browser and the share dialog was
 * not), 'not_running' (time for a timer when no timer of this panel runs, or
 * closing breakout rooms that are not open), 'not_opened' (the breakout rooms
 * were created and Zoom did not open them).
 *
 * The meeting controls of 2026-12-04 (the eight tools listed last): the calls
 * to Zoom, the reference they were written from, and everything that is
 * guessed about them are in lib/meetingControls.js (MEETING_CONTROL_GUESSES).
 * Unmuting is muting's other half and is held to the same rules: the one
 * person by their whole name, never the person whose panel this is (that
 * fails as 'not_found': nobody Arlo can ask is called that), and Zoom asks
 * that person before anything is heard, so done means asked. Muting everyone
 * takes no argument at all. Time is added to a timer only when this panel's
 * own record says one runs ('not_running' otherwise, and Zoom is not asked):
 * the record is moved first and moved back when Zoom refuses, so the
 * countdown the panel sends with a status is never shorter than Zoom's.
 * Pausing, resuming and removing Arlo are the status line's own Pause,
 * Resume and Remove Arlo (given as `arloStream`), for this person's own
 * stream and only in the state the status line offers each in. Breakout
 * rooms are created and then opened; from the moment they exist, whatever
 * keeps them closed is 'not_opened', never a plain failure.
 *
 * Opening the notes for everyone: the server has shared the notes before it
 * asks. Collaborate is started with the screen share (lib/collaborate.js,
 * where what is guessed about that API is kept). When Zoom refuses (the
 * feature is off for the app, a webinar or a breakout room, an older client)
 * that is 'sdk_error' and nothing is done in its place: the owner agreed to
 * "open the notes for everyone", and the sheet said nothing of an invitation.
 *
 * An issue's URL is never taken as it comes: this panel builds it again from
 * "https://github.com/", the deployment's repository (the server's settings,
 * given as `githubRepo`), "/issues/" and the number, and opens it only when
 * the two are the same text. Zoom's SDK cannot pick the window that is
 * shared: the share dialog opens and this person picks the browser.
 *
 * A document's URL is the one thing here that cannot be built again: Zoom
 * made it when the document was created. It is opened only when it is a
 * plain https link to zoom.us or a host under it (zoomDocUrl below);
 * anything else is 'not_allowed' and nothing opens. And only on a deployment
 * whose settings say Zoom Docs is on (`zoomDocsEnabled`).
 *
 * A timer is Zoom's own countdown on the Dynamic Indicator. What is sent for
 * it (the unit of `timer.start`, the text beside it) is a guess, kept with
 * the other guesses about that API in lib/dynamicIndicator.js
 * (INDICATOR_GUESSES). The text is fixed: nothing of the request is shown.
 * The panel's own record of the timer (lib/indicatorTimer.js, given as
 * `indicatorTimer`) is started before Zoom is asked: from then on the hook
 * that keeps Arlo's status on the indicator sends nothing that might end the
 * countdown, and it puts the status back when the timer is over. Stopping
 * removes the indicator (the one call that surely ends a countdown) and
 * tells that record, so the panel that owns the status sets it again.
 *
 * Closing the notes for everyone is Zoom's endCollaborate and nothing else
 * (lib/collaborate.js): sharing the notes in Arlo is not touched. A refusal,
 * also when nothing was open, is 'sdk_error'.
 *
 * Stopping a screen share: while this panel shares Arlo's own view (an issue
 * shown to the meeting, contexts/SharedIssueContext.jsx, given as
 * `sharedView`), that share is stopped the way the panel's own "Stop
 * showing" does it, so the page goes with the share; a stop Zoom did not
 * take is not told apart there (lib/shareIssue.js). Otherwise Zoom's
 * stopShareScreen (lib/screenShare.js, with what is guessed about the share
 * event): it ends this person's own share only, and Zoom's refusal (10189
 * no share by this user, 10190 Collaborate in progress) is 'sdk_error'.
 * Nobody else's share can be stopped from here.
 *
 * Only the person the owner approved is admitted or muted: the sheet named
 * them, so the name must be someone's whole name, and exactly one person's
 * (theOneNamed below says what "the same name" is, and when it is not sure).
 *
 * The arguments are checked again here although the server checked them: this
 * is the last step before Zoom acts. Nothing is logged: a message, a name and
 * Zoom's error text are meeting content.
 */
import { INDICATOR_GUESSES, countdownFrom } from './dynamicIndicator';
import { isTimerMinutes, isTimerExtensionMinutes } from './indicatorTimer';
import {
  askToUnmute, muteEveryone, extendCountdown, isRoomCount, createRooms, openRooms, closeRooms,
} from './meetingControls';
import { startCollaborateForEveryone, endCollaborateForEveryone } from './collaborate';
import { stopOwnScreenShare } from './screenShare';

export const HAND_TOOLS = Object.freeze({
  chat: 'post_to_chat',
  admit: 'admit_from_waiting_room',
  invite: 'invite_everyone',
  reaction: 'send_reaction',
  mute: 'mute_participant',
  issue: 'open_issue',
  doc: 'open_doc',
  setTimer: 'set_timer',
  stopTimer: 'stop_timer',
  openNotes: 'open_notes_for_everyone',
  closeNotes: 'close_notes_for_everyone',
  stopShare: 'stop_screen_share',
  unmute: 'unmute_participant',
  muteEveryone: 'mute_everyone',
  extendTimer: 'extend_timer',
  pauseArlo: 'pause_arlo',
  resumeArlo: 'resume_arlo',
  removeArlo: 'remove_arlo',
  createRooms: 'create_breakout_rooms',
  closeRooms: 'close_breakout_rooms',
});

/**
 * The reactions Arlo can send, by the server's name for each. The emoji is
 * this table's, never the server's: nothing else reaches Zoom.
 * SetEmojiReactionOptions takes one of `emoji`, `name` or `unicode` (error
 * 10156 when several are given and disagree), so only `emoji` is passed. The
 * docs do not list the emoji a meeting accepts or say whether the heart is
 * written with its variation selector (U+FE0F); it is here, as Zoom's own
 * example writes emoji in full. One Zoom does not take is refused by Zoom
 * (10155) and reported as 'sdk_error'.
 *
 * The server has the same table (backend/src/services/agent/texts.js,
 * REACTIONS) for the sheet's words; a test on each side holds its table to
 * the same literal.
 */
export const REACTIONS = Object.freeze({
  thumbs_up: '\u{1F44D}',
  clap: '\u{1F44F}',
  heart: '\u2764\uFE0F',
  joy: '\u{1F602}',
  tada: '\u{1F389}',
  open_mouth: '\u{1F62E}',
});

// Who may let people in from the waiting room (Zoom's rule for both APIs)
const MAY_ADMIT = new Set(['host', 'coHost']);
// Who may mute or unmute someone else (Zoom's rule for getMeetingParticipants
// and toggleParticipantMediaAudio)
const MAY_MUTE = MAY_ADMIT;
// Who may create, open and close breakout rooms (Zoom's rule for all three)
const MAY_RUN_ROOMS = MAY_ADMIT;
/**
 * ToggleParticipantMediaAudioOptions.audio: "true = unmute, false = mute".
 * The only value this file passes itself: an unmute is asked for in one
 * place only (lib/meetingControls.js askToUnmute).
 */
const MUTE = false;
// This person's own stream, as the status line reads it (lib/arloStatus.js):
// what can be done with it in each state
const STREAM_LIVE = 'live';
const STREAM_PAUSED = 'paused';
const STREAM_STATES = new Set([STREAM_LIVE, STREAM_PAUSED, 'reconnecting']);
// "Arlo: " and an answer of up to 500 characters
const MAX_MESSAGE_CHARS = 510;
const MAX_NAME_CHARS = 100;
// A waiting room, or a meeting, of more people than this is not looked through
// at all: a match in a part of the list says nothing about the rest
const MAX_WAITING = 1000;
const MAX_PARTICIPANTS = 1000;

// The one site an issue is opened at, and a repository there as "owner/name":
// an owner of 1 to 39 letters, digits and inner hyphens, a name of 1 to 100
// letters, digits, "_", "." and "-" (never "." or "..", which are path steps)
const GITHUB_HOST = 'github.com';
// The host an issue is handed to zoomSdk.openUrl at. Zoom's Marketplace review
// takes "github.com" on the domain allowlist as too broad and asks for a
// subdomain; "www.github.com" answers 301 to the same path on github.com
// (checked 2026-12-16; seen in a meeting the same day: allowlisted, it opens
// the issue with no page of Zoom's in between)
const GITHUB_OPEN_HOST = 'www.github.com';
const GITHUB_REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?\/[A-Za-z0-9_.-]{1,100}$/;
const MAX_ISSUE_NUMBER = 9999999;
const MAX_ISSUE_URL_CHARS = 300;

// Where a Zoom Doc lives: zoom.us itself or a host under it ("us01docs.zoom.us")
const ZOOM_HOST = 'zoom.us';
const MAX_DOC_URL_CHARS = 300;
// Visible ASCII and nothing else: no space, line break, control or invisible
// character, and no letter of another script that only looks like one of these
const URL_CHARS = /^[\x21-\x7E]+$/;

const ok = Object.freeze({ ok: true });
const fail = (code) => ({ ok: false, code });
const has = (zoomSdk, method) => typeof zoomSdk?.[method] === 'function';

/** An https URL without user name or password, or null: parsed, never matched by eye. */
function httpsUrl(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  return parsed.protocol === 'https:' && parsed.username === '' && parsed.password === '' && parsed.hostname !== '' ? parsed : null;
}

/**
 * The deployment's GitHub repository as the server's settings give it
 * (`features.github.repo`), or null when it is not "owner/name" in exactly
 * that form. Untrusted like everything from the server: it becomes part of a
 * URL this panel opens.
 */
export function githubRepoOf(value) {
  if (typeof value !== 'string' || !GITHUB_REPO.test(value)) return null;
  const name = value.slice(value.indexOf('/') + 1);
  return name === '.' || name === '..' ? null : value;
}

/**
 * The one URL an issue is opened at, or null: "https://github.com/", the
 * repository ("owner/name" in exactly that form), "/issues/", the number (a
 * whole number as such, 1 to 9999999). It must also parse as plain https at
 * exactly that host, and read the same parsed. Used for an issue Arlo opens
 * (`open_issue`, where the server's URL must be this text) and for one the
 * owner opens from a result (components/arlo/GithubResult.jsx).
 */
export function githubIssueUrl(githubRepo, number) {
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > MAX_ISSUE_NUMBER) return null;
  const repo = githubRepoOf(githubRepo);
  if (repo === null) return null;
  const url = `https://${GITHUB_HOST}/${repo}/issues/${number}`;
  if (url.length > MAX_ISSUE_URL_CHARS) return null;
  const parsed = httpsUrl(url);
  return parsed !== null && parsed.hostname === GITHUB_HOST && parsed.port === '' && parsed.href === url ? url : null;
}

/**
 * The same issue as zoomSdk.openUrl is given it, or null: the URL above at
 * "www.github.com", the host on the app's domain allowlist. For openUrl only:
 * what is compared with the server's URL, shown, posted to the chat or opened
 * outside Zoom stays the github.com one.
 */
export function githubIssueOpenUrl(githubRepo, number) {
  const canonical = githubIssueUrl(githubRepo, number);
  if (canonical === null) return null;
  const prefix = `https://${GITHUB_HOST}/`;
  const url = `https://${GITHUB_OPEN_HOST}/${canonical.slice(prefix.length)}`;
  const parsed = httpsUrl(url);
  return parsed !== null && parsed.hostname === GITHUB_OPEN_HOST && parsed.port === '' && parsed.href === url ? url : null;
}

const ZOOM_DOC_URL_AS_WRITTEN = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)*zoom\.us(?:[/?#]|$)/i;

/**
 * A link to a Zoom Doc as this panel may open it, or null. Untrusted: the
 * server passes on what Zoom's MCP server answered. A string of at most 300
 * visible ASCII characters without a backslash (a URL parser reads one as
 * "/"), that parses as https without user name, password or port, at exactly
 * zoom.us or a host that ends in ".zoom.us". Returned as it came: what was
 * checked is what is opened, shown and posted. Used for the document Arlo
 * opens (`open_doc`) and for the owner's own card (lib/zoomResult.js).
 */
export function zoomDocUrl(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_DOC_URL_CHARS) return null;
  if (!URL_CHARS.test(value) || value.includes('\\')) return null;
  // As written, before any parser is lenient about it: "https://", then DNS
  // labels only up to zoom.us, then the path or the end. No user name, no
  // port, no other punctuation in the host (a chat's link reader may end a
  // host at "," or ";" and make "evil.com,.zoom.us" a link to evil.com)
  if (!ZOOM_DOC_URL_AS_WRITTEN.test(value)) return null;
  const parsed = httpsUrl(value);
  if (parsed === null || parsed.port !== '') return null;
  const host = parsed.hostname;
  return host === ZOOM_HOST || host.endsWith(`.${ZOOM_HOST}`) ? value : null;
}

/**
 * What this panel tells the server it can do (`arlo.hands`): the chat, the
 * invitation and a reaction when the client accepted each; the waiting room
 * and muting when the client accepted their APIs and Zoom says this person is
 * the host or a co-host; an issue when the client opens URLs and the
 * settings name a GitHub repository (the share dialog is not needed to
 * announce it: an issue can be opened without it); a Zoom Doc when the
 * client opens URLs and the settings say Zoom Docs is on
 * (`features.zoomDocs.enabled`); a timer, to start and to stop, when the
 * client accepted the Dynamic Indicator APIs; opening the notes for everyone
 * when the client accepted startCollaborate (whether Zoom then starts it is
 * only known when it is tried); closing them again when it accepted
 * endCollaborate; stopping a screen share when it accepted stopShareScreen.
 *
 * The meeting controls after those: asking someone to unmute like muting
 * (the same two APIs, host or co-host); muting everyone when the client
 * accepted toggleParticipantMediaAudio and this person is the host or a
 * co-host (no list of people is needed for it); adding time to a timer like
 * stopping one, when the client also accepted extendDynamicIndicator;
 * creating breakout rooms when it accepted createBreakoutRooms and
 * openBreakoutRooms, closing them when it accepted closeBreakoutRooms, both
 * for the host or a co-host only. Last, what can be done right now with this
 * person's own stream (`ownStream`: 'live', 'paused', 'reconnecting', or
 * anything else for none; pause is per stream): pausing Arlo while it is
 * live and not paused, resuming while it is paused, removing while there is
 * one. Whoever calls this announces again when any of it changes.
 *
 * At most twenty names (pausing and resuming never go together: nineteen at
 * once); the server takes twenty-four.
 */
export function handsFor({
  chatSupported, waitingRoomSupported, invitationSupported, reactionSupported, muteSupported, openUrlSupported, githubRepo,
  zoomDocsEnabled, indicatorSupported, collaborateSupported, endCollaborateSupported, stopShareSupported, zoomRole,
  muteEveryoneSupported, extendTimerSupported, createRoomsSupported, closeRoomsSupported, ownStream,
}) {
  const can = [];
  if (chatSupported === true) can.push(HAND_TOOLS.chat);
  if (waitingRoomSupported === true && MAY_ADMIT.has(zoomRole)) can.push(HAND_TOOLS.admit);
  if (invitationSupported === true) can.push(HAND_TOOLS.invite);
  if (reactionSupported === true) can.push(HAND_TOOLS.reaction);
  if (muteSupported === true && MAY_MUTE.has(zoomRole)) can.push(HAND_TOOLS.mute);
  if (openUrlSupported === true && githubRepoOf(githubRepo) !== null) can.push(HAND_TOOLS.issue);
  if (openUrlSupported === true && zoomDocsEnabled === true) can.push(HAND_TOOLS.doc);
  if (indicatorSupported === true) can.push(HAND_TOOLS.setTimer, HAND_TOOLS.stopTimer);
  if (collaborateSupported === true) can.push(HAND_TOOLS.openNotes);
  if (endCollaborateSupported === true) can.push(HAND_TOOLS.closeNotes);
  if (stopShareSupported === true) can.push(HAND_TOOLS.stopShare);
  if (muteSupported === true && MAY_MUTE.has(zoomRole)) can.push(HAND_TOOLS.unmute);
  if (muteEveryoneSupported === true && MAY_MUTE.has(zoomRole)) can.push(HAND_TOOLS.muteEveryone);
  if (indicatorSupported === true && extendTimerSupported === true) can.push(HAND_TOOLS.extendTimer);
  if (createRoomsSupported === true && MAY_RUN_ROOMS.has(zoomRole)) can.push(HAND_TOOLS.createRooms);
  if (closeRoomsSupported === true && MAY_RUN_ROOMS.has(zoomRole)) can.push(HAND_TOOLS.closeRooms);
  if (ownStream === STREAM_LIVE) can.push(HAND_TOOLS.pauseArlo);
  if (ownStream === STREAM_PAUSED) can.push(HAND_TOOLS.resumeArlo);
  if (STREAM_STATES.has(ownStream)) can.push(HAND_TOOLS.removeArlo);
  return can;
}

/**
 * A name for comparing: NFKC (a full-width letter or a ligature is the letter
 * it stands for), without format characters (zero-width space and joiners,
 * soft hyphen, direction marks: nobody sees them, so they make no other
 * name), no case, single spaces. Two names that are equal after this are one
 * name to the person who reads them. Every apostrophe is the plain one
 * ("O’Brien" is "O'Brien"), the same set the server folds when it reads a
 * typed request (backend services/agent/policy.js `plain`).
 */
export const comparable = (value) => (
  typeof value === 'string'
    ? value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[‘’ʼ′`]/g, '\'').toLowerCase().replace(/\s+/gu, ' ')
      .trim()
    : ''
);

const LATIN = /\p{Script=Latin}/u;
const LOOKS_LATIN = /[\p{Script=Cyrillic}\p{Script=Greek}]/u;
/**
 * Whether a word of the name has Latin letters next to Cyrillic or Greek
 * ones ("Dаnny" with a Cyrillic а): it reads as another name than it is, and
 * no normalization tells them apart. A name wholly in one script, or with one
 * script per word, is not that. (A name written wholly in look-alike letters
 * of another script is not caught here.)
 */
const mixesScripts = (name) => name.split(/[^\p{L}\p{M}]+/u).some((word) => LATIN.test(word) && LOOKS_LATIN.test(word));

const isEmptyObject = (value) => (
  typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0
);

/**
 * The one person in Zoom's list ({ participants: [{ screenName,
 * participantUUID }] }) whose whole name is `asked` (already comparable):
 * { participantUUID }, or { code } when it is not sure who is meant:
 *   'sdk_error'      the list is not one, has more than `max` people (it is
 *                    not looked through in part), or Zoom gave that person no UUID
 *   'several_match'  more than one person has that name; or someone else's
 *                    name begins with it as whole words ("Danny" while "Danny"
 *                    and "Danny Lee" are both there, or only "Danny Lee" is);
 *                    or the name mixes look-alike scripts in a word
 *   'not_found'      nobody has it
 */
function theOneNamed(answer, asked, max) {
  if (!Array.isArray(answer?.participants) || answer.participants.length > max) return { code: 'sdk_error' };
  // A name that reads as another one than it is: nobody is picked by it
  if (mixesScripts(asked)) return { code: 'several_match' };
  const people = answer.participants
    .map((person) => ({ name: comparable(person?.screenName), participantUUID: person?.participantUUID }))
    .filter((person) => person.name !== '');

  // The whole name, and exactly one person by it. A first name alone is
  // nobody: the owner approved "Sam", not whoever's name starts with it, and
  // not "Sam" when a "Sam Stranger" is there too.
  const matches = people.filter((person) => person.name === asked);
  if (matches.length > 1 || people.some((person) => person.name.startsWith(`${asked} `))) return { code: 'several_match' };
  if (matches.length === 0) return { code: 'not_found' };
  const { participantUUID } = matches[0];
  if (typeof participantUUID !== 'string' || participantUUID.length === 0) return { code: 'sdk_error' };
  return { participantUUID };
}

async function postToChat(zoomSdk, args) {
  const message = typeof args?.message === 'string' ? args.message : '';
  if (message.trim().length === 0 || message.length > MAX_MESSAGE_CHARS) return fail('unsupported');
  if (!has(zoomSdk, 'sendMessageToChat')) return fail('unsupported');
  // Same call as lib/postNotes.js
  await zoomSdk.sendMessageToChat({ message });
  return ok;
}

async function admitFromWaitingRoom(zoomSdk, args, zoomRole, stillAllowed) {
  const asked = typeof args?.name === 'string' && args.name.length <= MAX_NAME_CHARS ? comparable(args.name) : '';
  if (asked === '') return fail('unsupported');
  if (!has(zoomSdk, 'getWaitingRoomParticipants') || !has(zoomSdk, 'admitParticipantFromWaitingRoom')) return fail('unsupported');
  if (!MAY_ADMIT.has(zoomRole)) return fail('not_allowed');

  const answer = await zoomSdk.getWaitingRoomParticipants();
  // The list took a while: this panel may have stopped being an owner's, the
  // person may have signed out, the meeting may be another one or over
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');
  const found = theOneNamed(answer, asked, MAX_WAITING);
  if (found.code) return fail(found.code);
  await zoomSdk.admitParticipantFromWaitingRoom({ participantUUID: found.participantUUID });
  return ok;
}

async function inviteEveryone(zoomSdk, args) {
  // Nothing is asked with it: arguments would be something nobody approved
  if (args !== undefined && args !== null && !isEmptyObject(args)) return fail('unsupported');
  if (!has(zoomSdk, 'sendAppInvitationToAllParticipants')) return fail('unsupported');
  await zoomSdk.sendAppInvitationToAllParticipants();
  return ok;
}

async function sendReaction(zoomSdk, args) {
  const reaction = args?.reaction;
  if (typeof reaction !== 'string' || !Object.prototype.hasOwnProperty.call(REACTIONS, reaction)) return fail('unsupported');
  if (!has(zoomSdk, 'setEmojiReaction')) return fail('unsupported');
  await zoomSdk.setEmojiReaction({ emoji: REACTIONS[reaction] });
  return ok;
}

async function muteParticipant(zoomSdk, args, zoomRole, stillAllowed, selfParticipantUUID) {
  // The name and nothing else: this call has an "unmute" and an "everyone",
  // and neither can be asked for here
  if (args === null || typeof args !== 'object' || Object.keys(args).some((key) => key !== 'name')) return fail('unsupported');
  const asked = typeof args.name === 'string' && args.name.length <= MAX_NAME_CHARS ? comparable(args.name) : '';
  if (asked === '') return fail('unsupported');
  if (!has(zoomSdk, 'getMeetingParticipants') || !has(zoomSdk, 'toggleParticipantMediaAudio')) return fail('unsupported');
  if (!MAY_MUTE.has(zoomRole)) return fail('not_allowed');

  const answer = await zoomSdk.getMeetingParticipants();
  // As for the waiting room: the list took a while
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');
  const found = theOneNamed(answer, asked, MAX_PARTICIPANTS);
  if (found.code) return fail(found.code);
  // Zoom's docs: the call "doesn't affect the person initiating the request",
  // and their own UUID in the list is error 10108. Not tried.
  if (typeof selfParticipantUUID === 'string' && found.participantUUID === selfParticipantUUID) return fail('unsupported');
  // Always exactly one UUID: with an empty list Zoom mutes everyone
  await zoomSdk.toggleParticipantMediaAudio({ participantUUIDs: [found.participantUUID], audio: MUTE });
  return ok;
}

async function unmuteParticipant(zoomSdk, args, zoomRole, stillAllowed, selfParticipantUUID) {
  // The name and nothing else, as for muting: no list, no "everyone", no value for `audio`
  if (args === null || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some((key) => key !== 'name')) return fail('unsupported');
  const asked = typeof args.name === 'string' && args.name.length <= MAX_NAME_CHARS ? comparable(args.name) : '';
  if (asked === '') return fail('unsupported');
  if (!has(zoomSdk, 'getMeetingParticipants') || !has(zoomSdk, 'toggleParticipantMediaAudio')) return fail('unsupported');
  if (!MAY_MUTE.has(zoomRole)) return fail('not_allowed');

  const answer = await zoomSdk.getMeetingParticipants();
  // As for muting: the list took a while
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');
  const found = theOneNamed(answer, asked, MAX_PARTICIPANTS);
  if (found.code) return fail(found.code);
  // Zoom's call does not act on its caller, and their own UUID in the list
  // is error 10108: nobody Arlo can ask to unmute has that name. Not tried.
  if (typeof selfParticipantUUID === 'string' && found.participantUUID === selfParticipantUUID) return fail('not_found');
  // Exactly one UUID. Zoom asks that person whether they allow it: done is "asked"
  await askToUnmute(zoomSdk, found.participantUUID);
  return ok;
}

async function muteAll(zoomSdk, args, zoomRole, stillAllowed) {
  // Nothing is asked with it: not who, and never an unmute
  if (args !== undefined && args !== null && !isEmptyObject(args)) return fail('unsupported');
  if (!has(zoomSdk, 'toggleParticipantMediaAudio')) return fail('unsupported');
  if (!MAY_MUTE.has(zoomRole)) return fail('not_allowed');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');
  await muteEveryone(zoomSdk);
  return ok;
}

async function openIssue(zoomSdk, args, stillAllowed, githubRepo) {
  // Exactly these three: anything else is something nobody approved
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return fail('unsupported');
  const keys = Object.keys(args);
  if (keys.length !== 3 || !['url', 'number', 'share'].every((name) => keys.includes(name))) return fail('unsupported');
  const { url, number, share } = args;
  if (typeof share !== 'boolean') return fail('unsupported');
  // A number as such, never text that reads like one: it becomes part of the URL
  if (typeof number !== 'number' || !Number.isInteger(number) || number < 1 || number > MAX_ISSUE_NUMBER) return fail('unsupported');
  if (typeof url !== 'string' || url.length > MAX_ISSUE_URL_CHARS) return fail('unsupported');
  // The one URL this panel opens: github.com, the deployment's repository,
  // "/issues/", the number. Built here again and compared as text; it must
  // also parse as plain https at exactly that host, and read the same parsed
  const built = githubIssueUrl(githubRepo, number);
  if (built === null || url !== built) return fail('unsupported');
  // What Zoom is given is that issue at www.github.com, the allowlisted host
  const opened = githubIssueOpenUrl(githubRepo, number);
  if (opened === null) return fail('unsupported');
  if (!has(zoomSdk, 'openUrl')) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');

  // OpenUrlOptions is { url } and nothing else. Zoom opens it in the system
  // browser. For a domain that is not on the app's Marketplace allowlist
  // Zoom's reference names error 10015 ('sdk_error' here); seen 2026-12-16
  // instead: the call answers { message: 'success' } and nothing opens
  await zoomSdk.openUrl({ url: opened });
  if (!share) return ok;

  // From here the issue is open: whatever keeps the share dialog from
  // coming up is 'share_failed', never a plain failure
  if (!has(zoomSdk, 'promptShareScreen') || stillAllowed() !== true) return fail('share_failed');
  try {
    // No options: PromptShareScreenOptions has only shareToBreakoutRooms,
    // shareSound and optimizeForVideoClip, all false by default. The person
    // picks what is shared in Zoom's dialog; the SDK cannot pick a window
    await zoomSdk.promptShareScreen();
  } catch {
    return fail('share_failed');
  }
  return ok;
}

async function openDoc(zoomSdk, args, stillAllowed, zoomDocsEnabled) {
  // Not a tool of a deployment without Zoom Docs, whatever is sent
  if (zoomDocsEnabled !== true) return fail('unsupported');
  // Exactly these two, and always with the share: that is what the sheet said
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return fail('unsupported');
  const keys = Object.keys(args);
  if (keys.length !== 2 || !['url', 'share'].every((name) => keys.includes(name)) || args.share !== true) return fail('unsupported');
  // The one link this panel opens for it: plain https at zoom.us or under it
  const url = zoomDocUrl(args.url);
  if (url === null) return fail('not_allowed');
  if (!has(zoomSdk, 'openUrl')) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');

  // As for an issue: Zoom opens the system browser, and refuses a host that
  // is not on the app's Marketplace allowlist ('sdk_error')
  await zoomSdk.openUrl({ url });

  // From here the document is open: whatever keeps the share dialog from
  // coming up is 'share_failed', never a plain failure
  if (!has(zoomSdk, 'promptShareScreen') || stillAllowed() !== true) return fail('share_failed');
  try {
    // No options; this person picks the window in Zoom's dialog
    await zoomSdk.promptShareScreen();
  } catch {
    return fail('share_failed');
  }
  return ok;
}

const isTimer = (value) => value !== null && typeof value === 'object'
  && typeof value.start === 'function' && typeof value.end === 'function';

async function setTimer(zoomSdk, args, stillAllowed, indicatorTimer) {
  // The minutes and nothing else: no text, no sound, no option of Zoom's comes with the request
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return fail('unsupported');
  const keys = Object.keys(args);
  if (keys.length !== 1 || keys[0] !== 'minutes' || !isTimerMinutes(args.minutes)) return fail('unsupported');
  if (!has(zoomSdk, 'setDynamicIndicator') || !isTimer(indicatorTimer)) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');

  // From here on the status hook sends the countdown with every status: a status text alone might end it
  if (indicatorTimer.start(args.minutes) !== true) return fail('unsupported');
  try {
    await zoomSdk.setDynamicIndicator({
      text: INDICATOR_GUESSES.timerText,
      // A guess: `timer.start` in seconds (INDICATOR_GUESSES in lib/dynamicIndicator.js)
      timer: countdownFrom(args.minutes * INDICATOR_GUESSES.timerStartPerMinute),
    });
  } catch {
    // No countdown: the status goes back on the indicator
    indicatorTimer.end('failed');
    return fail('sdk_error');
  }
  return ok;
}

async function stopTimer(zoomSdk, args, stillAllowed, indicatorTimer) {
  if (args !== undefined && args !== null && !isEmptyObject(args)) return fail('unsupported');
  if (!has(zoomSdk, 'removeDynamicIndicator') || !isTimer(indicatorTimer)) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');
  // Removing the indicator ends whatever countdown is on it. `timer: { action:
  // 'end' }` might do it and keep the text, but whether it needs a text, and
  // what it leaves, is not documented. When Zoom refuses, the timer is left
  // as it is ('sdk_error', below)
  await zoomSdk.removeDynamicIndicator();
  // Told also when this panel knows of no timer: the indicator is gone, and
  // the panel that owns Arlo's status sets it again
  indicatorTimer.end('stopped');
  return ok;
}

const canBeExtended = (value) => isTimer(value) && typeof value.running === 'function'
  && typeof value.extend === 'function' && typeof value.takeBack === 'function';

async function extendTimer(zoomSdk, args, stillAllowed, indicatorTimer) {
  // The minutes and nothing else, as for starting one
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return fail('unsupported');
  const keys = Object.keys(args);
  if (keys.length !== 1 || keys[0] !== 'minutes' || !isTimerExtensionMinutes(args.minutes)) return fail('unsupported');
  if (!has(zoomSdk, 'extendDynamicIndicator') || !canBeExtended(indicatorTimer)) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');
  // Only a countdown this panel started and still knows of: Zoom is not asked about any other
  if (indicatorTimer.running() !== true) return fail('not_running');

  // The record first: a status sent while Zoom answers carries the longer countdown, never one cut short
  const extension = indicatorTimer.extend(args.minutes);
  if (extension === false || extension === null || typeof extension !== 'object') return fail('not_running');
  try {
    // A guess: `extendDuration` in the unit of `timer.start` (MEETING_CONTROL_GUESSES in lib/meetingControls.js)
    await extendCountdown(zoomSdk, args.minutes);
  } catch {
    // Zoom's countdown is as it was: so is the record. Only this extension
    // is taken back: a timer started while Zoom answered is left as it is
    indicatorTimer.takeBack(extension);
    return fail('sdk_error');
  }
  return ok;
}

const isArloStream = (value) => value !== null && typeof value === 'object' && typeof value.status === 'function'
  && typeof value.pause === 'function' && typeof value.resume === 'function' && typeof value.remove === 'function';

/**
 * Pause, resume or remove this person's own stream: `method` of `arloStream`
 * while its status is one of `states`. The same code paths as the status
 * line's buttons, which answer true once Zoom took the request.
 */
async function controlOwnStream(args, stillAllowed, arloStream, states, method) {
  // Nothing is asked with it: whose stream it is, is never the request's to say
  if (args !== undefined && args !== null && !isEmptyObject(args)) return fail('unsupported');
  // Not a tool of this panel right now: no stream of its own in that state
  if (!isArloStream(arloStream) || !states.has(arloStream.status())) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');
  return (await arloStream[method]()) === true ? ok : fail('sdk_error');
}
const WHILE_LIVE = new Set([STREAM_LIVE]);
const WHILE_PAUSED = new Set([STREAM_PAUSED]);

async function createBreakoutRooms(zoomSdk, args, zoomRole, stillAllowed) {
  // The number and nothing else: no names, no way of assigning comes with the request
  if (args === null || typeof args !== 'object' || Array.isArray(args)) return fail('unsupported');
  const keys = Object.keys(args);
  if (keys.length !== 1 || keys[0] !== 'count' || !isRoomCount(args.count)) return fail('unsupported');
  // Both or nothing: rooms that this client cannot open are not created
  if (!has(zoomSdk, 'createBreakoutRooms') || !has(zoomSdk, 'openBreakoutRooms')) return fail('unsupported');
  if (!MAY_RUN_ROOMS.has(zoomRole)) return fail('not_allowed');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');

  // Zoom's refusal (too many, or it failed) is 'sdk_error', below
  await createRooms(zoomSdk, args.count);
  // From here the rooms exist, and any that were there are gone: whatever
  // keeps them closed is 'not_opened', never a plain failure
  if (stillAllowed() !== true) return fail('not_opened');
  return (await openRooms(zoomSdk)) ? ok : fail('not_opened');
}

async function closeBreakoutRooms(zoomSdk, args, zoomRole, stillAllowed) {
  // Nothing is asked with it
  if (args !== undefined && args !== null && !isEmptyObject(args)) return fail('unsupported');
  if (!has(zoomSdk, 'closeBreakoutRooms')) return fail('unsupported');
  if (!MAY_RUN_ROOMS.has(zoomRole)) return fail('not_allowed');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');
  // None are open (Zoom's 10092): 'not_running'. Any other refusal is 'sdk_error', below
  return (await closeRooms(zoomSdk)) ? ok : fail('not_running');
}

async function openNotesForEveryone(zoomSdk, args, stillAllowed) {
  // Nothing is asked with it: an option of Zoom's would be something nobody approved
  if (args !== undefined && args !== null && !isEmptyObject(args)) return fail('unsupported');
  if (!has(zoomSdk, 'startCollaborate')) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');

  // Zoom did not start Collaborate: nothing is done in its place. The owner
  // agreed to opening the notes, not to an invitation
  return (await startCollaborateForEveryone(zoomSdk)) ? ok : fail('sdk_error');
}

async function closeNotesForEveryone(zoomSdk, args, stillAllowed) {
  // Nothing is asked with it
  if (args !== undefined && args !== null && !isEmptyObject(args)) return fail('unsupported');
  if (!has(zoomSdk, 'endCollaborate')) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');

  // Zoom did not end it (nothing was open, or it refused): nothing is done in its place
  return (await endCollaborateForEveryone(zoomSdk)) ? ok : fail('sdk_error');
}

const isSharedView = (value) => value !== null && typeof value === 'object'
  && typeof value.sharing === 'function' && typeof value.stop === 'function';

async function stopScreenShare(zoomSdk, args, stillAllowed, sharedView) {
  // Nothing is asked with it: whose share ends is never the request's to say
  if (args !== undefined && args !== null && !isEmptyObject(args)) return fail('unsupported');
  // Arlo's own view is what this panel shares: that share is the one to stop
  const viewShared = isSharedView(sharedView) && sharedView.sharing() === true;
  if (!viewShared && !has(zoomSdk, 'stopShareScreen')) return fail('unsupported');
  if (typeof stillAllowed !== 'function' || stillAllowed() !== true) return fail('not_allowed');

  if (viewShared) {
    await sharedView.stop();
    return ok;
  }
  // Zoom's refusal (no share by this user, Collaborate in progress) is 'sdk_error', below
  await stopOwnScreenShare(zoomSdk);
  return ok;
}

/**
 * Run one action with the Zoom Apps SDK. `zoomRole`: this person's role in
 * the Zoom meeting, as Zoom reports it. `stillAllowed()`: true while this
 * panel may still act for Arlo (an owner's, signed in, in the same meeting,
 * which is not over); asked again after anything that takes time and before
 * Zoom acts. Without it nobody is admitted or muted and nothing is opened. `selfParticipantUUID`:
 * this person's participant UUID in the meeting, when Zoom gave one.
 * `githubRepo`: the deployment's GitHub repository ("owner/name") from the
 * server's settings; without it no issue is opened. `zoomDocsEnabled`: the
 * settings say Zoom Docs is on for the deployment; without it no document is
 * opened. `indicatorTimer`: this panel's record of a
 * countdown it started (lib/indicatorTimer.js); without it no timer is
 * started, extended or stopped. `sharedView`: { sharing(), stop() } of Arlo's own view
 * shared as a screen by this panel (contexts/ArloContext.jsx); without it a
 * screen share is stopped with Zoom's stopShareScreen. `arloStream`:
 * { status(), pause(), resume(), remove() } of this person's own stream
 * (contexts/ArloContext.jsx): its status as the status line reads it, and the
 * status line's own Pause, Resume and Remove Arlo, each answering true once
 * Zoom took the request; without it Arlo is not paused, resumed or removed.
 * Never rejects.
 */
export async function runArloAction(zoomSdk, action, {
  zoomRole = null, stillAllowed = null, selfParticipantUUID = null, githubRepo = null, zoomDocsEnabled = false,
  indicatorTimer = null, sharedView = null, arloStream = null,
} = {}) {
  try {
    switch (action?.tool) {
      case HAND_TOOLS.chat:
        return await postToChat(zoomSdk, action.args);
      case HAND_TOOLS.admit:
        return await admitFromWaitingRoom(zoomSdk, action.args, zoomRole, stillAllowed);
      case HAND_TOOLS.invite:
        return await inviteEveryone(zoomSdk, action.args);
      case HAND_TOOLS.reaction:
        return await sendReaction(zoomSdk, action.args);
      case HAND_TOOLS.mute:
        return await muteParticipant(zoomSdk, action.args, zoomRole, stillAllowed, selfParticipantUUID);
      case HAND_TOOLS.issue:
        return await openIssue(zoomSdk, action.args, stillAllowed, githubRepo);
      case HAND_TOOLS.doc:
        return await openDoc(zoomSdk, action.args, stillAllowed, zoomDocsEnabled);
      case HAND_TOOLS.setTimer:
        return await setTimer(zoomSdk, action.args, stillAllowed, indicatorTimer);
      case HAND_TOOLS.stopTimer:
        return await stopTimer(zoomSdk, action.args, stillAllowed, indicatorTimer);
      case HAND_TOOLS.openNotes:
        return await openNotesForEveryone(zoomSdk, action.args, stillAllowed);
      case HAND_TOOLS.closeNotes:
        return await closeNotesForEveryone(zoomSdk, action.args, stillAllowed);
      case HAND_TOOLS.stopShare:
        return await stopScreenShare(zoomSdk, action.args, stillAllowed, sharedView);
      case HAND_TOOLS.unmute:
        return await unmuteParticipant(zoomSdk, action.args, zoomRole, stillAllowed, selfParticipantUUID);
      case HAND_TOOLS.muteEveryone:
        return await muteAll(zoomSdk, action.args, zoomRole, stillAllowed);
      case HAND_TOOLS.extendTimer:
        return await extendTimer(zoomSdk, action.args, stillAllowed, indicatorTimer);
      case HAND_TOOLS.pauseArlo:
        return await controlOwnStream(action.args, stillAllowed, arloStream, WHILE_LIVE, 'pause');
      case HAND_TOOLS.resumeArlo:
        return await controlOwnStream(action.args, stillAllowed, arloStream, WHILE_PAUSED, 'resume');
      case HAND_TOOLS.removeArlo:
        return await controlOwnStream(action.args, stillAllowed, arloStream, STREAM_STATES, 'remove');
      case HAND_TOOLS.createRooms:
        return await createBreakoutRooms(zoomSdk, action.args, zoomRole, stillAllowed);
      case HAND_TOOLS.closeRooms:
        return await closeBreakoutRooms(zoomSdk, action.args, zoomRole, stillAllowed);
      default:
        return fail('unsupported');
    }
  } catch {
    return fail('sdk_error');
  }
}
