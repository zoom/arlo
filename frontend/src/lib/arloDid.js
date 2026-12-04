import { usableName } from './ownerName';
import { isPublicChannel, readChannel } from './channel';

/**
 * What Arlo was asked and did in a meeting, as the server tells it
 * (GET …/arlo/actions, `arlo.did`): { id, at, tool, label, askedBy, channel,
 * status, public, heard? }. The label is the server's own sentence; it and the name
 * of who asked are shown as text only. `heard` is what Arlo heard of a spoken
 * request it could do nothing with, or what was written of one in the meeting
 * chat (`channel` 'chat'): words someone said or wrote, sent to owners only
 * and never with a public action; text only, like the rest.
 */
const STATUSES = new Set(['pending', 'waiting_approval', 'done', 'declined', 'failed', 'expired']);
/** How an action can end. One that ended does not change again. */
export const ENDED = new Set(['done', 'declined', 'failed', 'expired']);
const MAX_ID_CHARS = 64;
const MAX_TOOL_CHARS = 64;
const MAX_LABEL_CHARS = 300;
export const MAX_HEARD_CHARS = 200;
// Never shown: control and invisible format characters, private-use and
// unassigned ones, lone surrogates, line and paragraph separators (as lib/thinkingStep.js)
const NOT_SHOWN = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** What Arlo heard (or what was written in the chat) as it can be shown, or null: a string of 1 to 200 characters once cleaned and trimmed. */
function readHeard(value) {
  if (typeof value !== 'string' || value.length > MAX_HEARD_CHARS * 4) return null;
  const heard = value.replace(NOT_SHOWN, '').trim();
  return heard.length > 0 && heard.length <= MAX_HEARD_CHARS ? heard : null;
}
/** How many actions a panel holds for a meeting; the oldest go first. */
export const MAX_ACTIONS = 500;

/** How an action that was not done ended, in words. */
const ENDED_WORDS = Object.freeze({
  declined: 'declined',
  expired: 'no answer',
  failed: 'couldn\'t do it',
});

/** An action rebuilt from known fields; null when it is not one. */
export function parseAction(data) {
  if (data === null || typeof data !== 'object') return null;
  const { id, at, tool, status } = data;
  if (typeof id !== 'string' || id.length === 0 || id.length > MAX_ID_CHARS) return null;
  if (typeof at !== 'number' || !Number.isFinite(at)) return null;
  if (typeof tool !== 'string' || tool.length === 0 || tool.length > MAX_TOOL_CHARS) return null;
  if (!STATUSES.has(status)) return null;
  const label = typeof data.label === 'string' ? data.label.trim().slice(0, MAX_LABEL_CHARS) : '';
  if (label === '') return null;
  return {
    id,
    at,
    tool,
    label,
    askedBy: usableName(data.askedBy),
    channel: readChannel(data.channel),
    status,
    public: data.public === true,
    // Never with an action everyone reads
    heard: data.public === true ? null : readHeard(data.heard),
  };
}

/**
 * `held` with `incoming` put in: one entry per id, the newest word winning,
 * except that an action that ended is not taken back by an earlier word that
 * arrives late. Oldest first by `at`; at most MAX_ACTIONS, the oldest dropped.
 * Returns `held` itself when nothing changed.
 */
export function mergeActions(held, incoming) {
  let next = held;
  incoming.forEach((action) => {
    const at = next.findIndex((one) => one.id === action.id);
    if (at === -1) {
      next = [...next, action];
      return;
    }
    const before = next[at];
    if (ENDED.has(before.status) && !ENDED.has(action.status)) return;
    if (before.status === action.status && before.label === action.label && before.askedBy === action.askedBy
        && before.at === action.at && before.public === action.public && before.heard === action.heard) return;
    next = [...next];
    next[at] = action;
  });
  if (next === held) return held;
  const sorted = next.map((action, index) => ({ action, index }))
    .sort((a, b) => (a.action.at - b.action.at) || (a.index - b.index))
    .map((entry) => entry.action);
  return sorted.length > MAX_ACTIONS ? sorted.slice(sorted.length - MAX_ACTIONS) : sorted;
}

/** "<label> · <askedBy> asked", or the label alone when nobody is named. */
export const actionLine = (action) => (action.askedBy ? `${action.label} · ${action.askedBy} asked` : action.label);

/**
 * The line for the meeting record: how it ended is said when it was not done.
 * A failed action of the owners' own that says what Arlo heard has it after
 * the label: "<label> · heard “<heard>” · <askedBy> asked · couldn't do it";
 * for a request written in the meeting chat it reads "written in the chat
 * “<text>”" in that place.
 */
export function recordLine(action) {
  const words = ENDED_WORDS[action.status];
  const heard = action.status === 'failed' && action.public !== true && typeof action.heard === 'string' && action.heard.length > 0;
  const how = action.channel === 'chat' ? 'written in the chat' : 'heard';
  const line = heard ? actionLine({ ...action, label: `${action.label} · ${how} “${action.heard}”` }) : actionLine(action);
  return words ? `${line} · ${words}` : line;
}

/**
 * What the owner's notes screen says for a moment about an action that just
 * ended: { id, label, heard, channel } for a request that was said aloud or
 * written in the meeting chat and failed, otherwise null (declined or run out
 * is the owner's own doing; done is listed in the notes; a typed request has
 * its answer where it was typed). `channel` says which of the two it was, for
 * the words in front of `heard`.
 */
export function spokenFailureOf(action) {
  if (action === null || typeof action !== 'object' || !isPublicChannel(action.channel) || action.status !== 'failed') return null;
  return { id: action.id, label: action.label, heard: action.heard ?? null, channel: action.channel };
}

/**
 * A request that was said aloud, or written in the meeting chat, and that
 * Arlo could do nothing with, as the server tells owners only: { id } when the action is a private one of the
 * tool 'none' that failed, otherwise null. For the short notice on the
 * owner's panel and for Zoom's indicator ("Arlo isn't sure what to do"),
 * which get the id and nothing else: never the label or what was heard.
 */
export function notUnderstoodOf(action) {
  if (action === null || typeof action !== 'object') return null;
  if (!isPublicChannel(action.channel) || action.status !== 'failed' || action.tool !== 'none' || action.public !== false) return null;
  return typeof action.id === 'string' && action.id.length > 0 ? { id: action.id } : null;
}

/** What the notes list: the actions that were done, oldest first. */
export const doneActions = (actions) => (Array.isArray(actions) ? actions : []).filter((action) => action?.status === 'done');

/** What the meeting record lists: the actions that ended, however they did. */
export const endedActions = (actions) => (Array.isArray(actions) ? actions : []).filter((action) => ENDED.has(action?.status));
