/**
 * What is happening in the meeting, as the model that picks a tool is shown
 * it and as the tool table is asked about it (`appliesWhen`,
 * services/agent/tools.js): a handful of facts, each true, false or not
 * known, and for the model one fixed sentence per fact.
 *
 * WHY IT IS FIXED SENTENCES. The model that picks a tool must not be
 * steerable by the meeting: it is never given transcript text, a name, a
 * title, or anything a participant, a panel or a model wrote. So the state is
 * not text from anywhere. Each fact is a flag the server established or an
 * owner's panel claimed as a boolean (services/agent/hands.js, `state` of
 * `arlo.hands`), and a flag switches on one sentence of this file. The one
 * thing filled in is a whole number of minutes from 1 to 10. isStateLine()
 * says whether a string is one of these sentences; services/openrouter.js
 * drops every line that is not, whoever built it.
 *
 * buildState({ notesShared, panels, lastAction, now }) -> { facts, lines }
 *   notesShared  whether the notes are shared with everyone (the server's own
 *                fact). Anything but true or false: not known, and no line
 *   panels       the `state` objects of the owners' open panels, or null for
 *                a panel that announced none. A fact of a panel is true when
 *                any panel says true, false when at least one panel has a
 *                state and none says true, and null (not known) when no
 *                panel has a state. An entry that is not exactly the four
 *                booleans is skipped as if it were null
 *   lastAction   { tool, at } of the newest public action that was done, or
 *                null. Only a tool of LAST_DID gets a line (its sentence has
 *                no argument in it), and only within ten minutes before `now`
 *   now          the time, in milliseconds
 *   facts        { notesShared, collaborate, sharingScreen, sharingArlo, timerRunning }
 *   lines        the sentences, at most MAX_STATE_LINES
 *
 * A negative sentence is written only for the notes being shared, which the
 * server knows. For what a panel claims, only what runs is said: a share that
 * began before the panel loaded, or a timer of a panel that was reloaded, is
 * not seen by it, so "nothing is shared" would be a guess.
 *
 * Pure: no store, no clock of its own, nothing logged, and it never throws.
 */

// What an owner's panel may say is running on it (the same four as STATE_KEYS in services/agent/hands.js)
const PANEL_FACTS = Object.freeze(['collaborate', 'sharingScreen', 'sharingArlo', 'timerRunning']);
// The last thing Arlo did counts for this long
const LAST_ACTION_WINDOW_MS = 10 * 60 * 1000;
const MAX_LAST_MINUTES = 10;
const MAX_STATE_LINES = 10;

const LINES = Object.freeze({
  notesShared: 'The notes are shared with everyone in Arlo.',
  notesNotShared: 'The notes are not shared.',
  collaborate: 'The notes are open for everyone as a document.',
  sharingScreen: 'The person who uses Arlo is sharing their screen.',
  sharingArlo: 'Arlo\'s view is being shared on screen.',
  timerRunning: 'A timer is running.',
  // No owner's panel said what runs on it
  panelsUnknown: 'Not known: whether the notes are open as a document, a screen is shared or a timer runs.',
});

/**
 * What Arlo did, by tool, as the last-thing line says it: the record's "done"
 * sentence without any argument (no name, no number, no minutes). A tool that
 * is not here gets no line.
 */
const LAST_DID = Object.freeze({
  share_notes: 'Shared the notes with everyone',
  stop_sharing_notes: 'Stopped sharing the notes',
  invite_everyone: 'Shared the notes and invited everyone to open Arlo',
  open_notes_for_everyone: 'Opened the notes for everyone',
  close_notes_for_everyone: 'Closed the notes for everyone',
  set_timer: 'Started a timer',
  extend_timer: 'Added time to the timer',
  stop_timer: 'Stopped the timer',
  stop_screen_share: 'Stopped the screen share',
  post_to_chat: 'Posted to chat',
  send_reaction: 'Sent a reaction',
  open_issue: 'Opened an issue',
  zoom_save_notes: 'Saved the notes to Zoom Docs',
  mute_everyone: 'Muted everyone',
  // Pause is per stream: another owner's Arlo may still be transcribing
  pause_arlo: 'Paused one person\'s Arlo',
  // "Opened", not the record's "Created": what the picker needs to know is that people are in rooms
  create_breakout_rooms: 'Opened breakout rooms',
  close_breakout_rooms: 'Closed the breakout rooms',
});

const LAST_PREFIX = 'The last thing Arlo did: ';
const JUST_NOW = 'less than a minute ago';
/** "less than a minute ago", "1 minute ago", "7 minutes ago": whole minutes from 0 to 10, or null. */
function agoText(minutes) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > MAX_LAST_MINUTES) return null;
  if (minutes === 0) return JUST_NOW;
  return minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`;
}

const escaped = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// Every sentence that has nothing filled in, and the one that has a number of minutes
const FIXED_LINES = new Set(Object.values(LINES));
const LAST_LINE = new RegExp(
  `^${escaped(LAST_PREFIX)}(?:${Object.values(LAST_DID).map(escaped).join('|')}), (?:${escaped(JUST_NOW)}|1 minute ago|(?:[2-9]|10) minutes ago)\\.$`,
  'u',
);
// No sentence is longer; anything longer is not looked at
const MAX_LINE_CHARS = 200;

/** Whether this is one of this file's sentences, exactly. Never throws. */
function isStateLine(value) {
  if (typeof value !== 'string' || value.length > MAX_LINE_CHARS) return false;
  return FIXED_LINES.has(value) || LAST_LINE.test(value);
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isTime = (value) => typeof value === 'number' && Number.isFinite(value);

/** A panel's state when it is exactly the four booleans, otherwise null. */
function readPanel(value) {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  return keys.length === PANEL_FACTS.length && PANEL_FACTS.every((key) => hasOwn(value, key) && typeof value[key] === 'boolean') ? value : null;
}

/** The last-thing line, or null: an unknown tool, a time that is not one, or longer ago than ten minutes. */
function lastLine(lastAction, now) {
  if (!isPlainObject(lastAction) || typeof lastAction.tool !== 'string' || !hasOwn(LAST_DID, lastAction.tool)) return null;
  if (!isTime(lastAction.at) || !isTime(now)) return null;
  const age = now - lastAction.at;
  if (age < 0 || age > LAST_ACTION_WINDOW_MS) return null;
  const ago = agoText(Math.floor(age / 60000));
  return ago === null ? null : `${LAST_PREFIX}${LAST_DID[lastAction.tool]}, ${ago}.`;
}

function buildState(input) {
  const {
    notesShared, panels, lastAction, now,
  } = isPlainObject(input) ? input : {};
  const facts = {
    notesShared: notesShared === true || notesShared === false ? notesShared : null,
    collaborate: null,
    sharingScreen: null,
    sharingArlo: null,
    timerRunning: null,
  };
  const known = (Array.isArray(panels) ? panels : []).map(readPanel).filter((panel) => panel !== null);
  if (known.length > 0) {
    for (const key of PANEL_FACTS) facts[key] = known.some((panel) => panel[key] === true);
  }

  const lines = [];
  if (facts.notesShared !== null) lines.push(facts.notesShared ? LINES.notesShared : LINES.notesNotShared);
  for (const key of PANEL_FACTS) {
    if (facts[key] === true) lines.push(LINES[key]);
  }
  const last = lastLine(lastAction, now);
  if (last !== null) lines.push(last);
  if (known.length === 0) lines.push(LINES.panelsUnknown);
  // Held to its own rule: nothing leaves here that isStateLine would not take
  return { facts, lines: lines.filter(isStateLine).slice(0, MAX_STATE_LINES) };
}

module.exports = {
  buildState, isStateLine, LINES, LAST_DID, MAX_STATE_LINES, LAST_ACTION_WINDOW_MS,
};
