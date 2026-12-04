/**
 * Approvals: a question put to the people who brought Arlo into a meeting,
 * which one of them answers in their panel, or which runs out.
 *
 * Three kinds:
 *   'share_notes'   a participant asks for the notes and an owner agrees to
 *                   share them with everyone in the meeting. One per person
 *                   every ASK_AGAIN_MS.
 *   'agent_action'  someone asked Arlo for something that an owner has to
 *                   agree to first (services/agent/agent.js decides when). It
 *                   carries the sheet's texts: `question` and `primaryLabel`,
 *                   sentences the server wrote; `body`, the exact text that
 *                   will be posted to the meeting chat when an owner agrees
 *                   (kept as given, never trimmed or cut here), absent when
 *                   nothing is posted; `request`, what was asked, as context;
 *                   `channel`, 'voice', 'panel' or 'chat' (written in
 *                   the meeting chat: public like voice); and `askerVerified`: true
 *                   only when the server knows who asked (a signed-in person
 *                   who typed it, or a speaker verified to be an owner). A
 *                   name on a spoken request is a Zoom display name, which
 *                   anyone can set. The asker may have no user id (a request
 *                   spoken in the meeting); how often someone may ask is the
 *                   agent's limit, not this module's. `forUserIds`, when
 *                   given, is the owners who can do it (a tool that needs a
 *                   host's panel; a GitHub tool, which runs with the GitHub
 *                   account of whoever agrees, so only the owners who are
 *                   connected): only they are shown it and may answer it.
 *   'agent_choice'  two or three things fit what someone asked Arlo and none
 *                   wins, so an owner picks one (services/agent/agent.js
 *                   askChoice). It carries `question`, a sentence the server
 *                   wrote, and `options`: two or three of { id, label }, the
 *                   ids '0', '1', '2' in that order and each label a
 *                   sentence of the server of at most 60 characters (a
 *                   tool's fixed button text, never a model's words). No
 *                   `primaryLabel` and no `body`: an action that would post
 *                   text is never offered in a choice. `request`, `channel`,
 *                   `askerVerified` and `forUserIds` as for 'agent_action'.
 *                   Approving it names the option (`option`, one of the ids):
 *                   that is the approval of exactly that action. Declining
 *                   is "None of these".
 *
 * What an answer means: whoever calls answer() does the work first (for
 * 'share_notes' the route turns sharing on, routes/arlo.js), then reports.
 * `approve: false` is 'declined'; `approve: true, done: true` is 'approved';
 * `approve: true` without `done: true` is 'failed' (the owner agreed, the
 * work did not happen). The first valid answer closes the
 * approval; an unanswered one closes as 'expired' after `expiryMs`.
 * An 'agent_choice' is approved only with `option`, one of its options' ids;
 * without one, or with one it does not have, it is not an answer and nothing
 * closes. No other kind takes an `option`, and neither does declining.
 *
 * Whoever opens an approval can pass `onOutcome(outcome, { byUserId, option })`: it is
 * called once when the approval ends, with 'approved' | 'declined' | 'failed'
 * | 'expired', or 'forgotten' when the meeting's data went first. That is how
 * the agent waits for the owners' answer. `option` is there for an
 * 'agent_choice' only: the id the owner picked when they approved it,
 * otherwise null.
 *
 * open() answers { id, expiresAt } or null. tryOpen() is the same and says why
 * not: 'too_soon' (this person asked a moment ago or has one open),
 * 'too_many_open' (the meeting, or the service, holds as many as it takes) or
 * 'invalid' (not a request).
 *
 * Kept in memory per meeting and gone with the meeting (`forget`, called from
 * the meeting lifecycle). Bounded per kind, so one kind cannot crowd out the
 * other: at most `maxPerMeeting` (20) 'share_notes' open at once and at most
 * `maxAgentActionsPerMeeting` (5) of Arlo's sheets, 'agent_action' and
 * 'agent_choice' counted together (people talking to Arlo must
 * not be able to keep participants from asking for the notes); one
 * 'share_notes' per person every ASK_AGAIN_MS, and a bounded memory of who asked.
 * The asker's name is held only while the approval is open. Nothing is logged
 * here: not a name, not a user id.
 */
const crypto = require('node:crypto');

const APPROVAL_KINDS = new Set(['share_notes', 'agent_action', 'agent_choice']);
// Kinds a person asks for themselves: one each per ASK_AGAIN_MS, and they must be signed in
const ONE_PER_ASKER = new Set(['share_notes']);
// Kinds whose sheet texts come with the approval: Arlo's sheets, which share one cap per meeting
const WITH_TEXTS = new Set(['agent_action', 'agent_choice']);
// The kind whose sheet is a list of buttons, one per thing Arlo could do
const CHOICE = 'agent_choice';
const CHOICE_OPTION_IDS = Object.freeze(['0', '1', '2']);
const MIN_CHOICE_OPTIONS = 2;
const MAX_OPTION_LABEL_CHARS = 60;
const MAX_QUESTION_CHARS = 500;
const MAX_PRIMARY_LABEL_CHARS = 120;
const MAX_BODY_CHARS = 500;
const MAX_REQUEST_CHARS = 200;
const CHANNELS = new Set(['voice', 'panel', 'chat']);
// One request per person, per kind, per meeting in this long
const ASK_AGAIN_MS = 2 * 60 * 1000;
const MAX_ID_CHARS = 256;
const MAX_NAME_CHARS = 200;
const MAX_MEETINGS = 5000;
const MAX_FOR_USERS = 50;

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
const isKind = (value) => typeof value === 'string' && APPROVAL_KINDS.has(value);
/** A sentence for the sheet: a string with something in it, at most `max` characters. */
const isSheetText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const isAbsent = (value) => value === undefined || value === null;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * The options of a choice, rebuilt as [{ id, label }], or null when they are
 * not that: not a list of two or three, an entry that is not exactly an id
 * and a label, ids that are not '0', '1', '2' in that order (so none is there
 * twice), or a label that is not a sentence of at most 60 characters.
 */
function readOptions(options) {
  if (!Array.isArray(options) || options.length < MIN_CHOICE_OPTIONS || options.length > CHOICE_OPTION_IDS.length) return null;
  const read = [];
  for (const [index, option] of options.entries()) {
    if (!isPlainObject(option) || Object.keys(option).length !== 2 || option.id !== CHOICE_OPTION_IDS[index]) return null;
    if (!isSheetText(option.label, MAX_OPTION_LABEL_CHARS)) return null;
    read.push({ id: option.id, label: option.label.trim() });
  }
  return read;
}

/** The fields of the sheet, for a kind that has them. Absent `body` and `request` are left out. */
const sheetTexts = (from) => ({
  question: from.question,
  // A choice has a button per option and no text to post
  ...(from.kind === CHOICE
    ? { options: from.options.map((option) => ({ ...option })) }
    : { primaryLabel: from.primaryLabel }),
  channel: from.channel,
  askerVerified: from.askerVerified,
  ...(from.kind !== CHOICE && from.body !== null && { body: from.body }),
  ...(from.request !== null && { request: from.request }),
});

const defaultSchedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearTimeout(timer);
};

function createApprovals({
  now = Date.now,
  schedule = defaultSchedule,
  expiryMs = 60000,
  maxPerMeeting = 20,
  maxAgentActionsPerMeeting = 5,
  maxAskersPerMeeting = 500,
  // Called with (meetingId, approval, outcome) when an approval is answered or
  // runs out. Not when its meeting is forgotten: there is nobody left to tell.
  onClosed = () => {},
} = {}) {
  // meetingId -> { open: Map(id -> entry, oldest first), askedAt: Map(kind:userId -> ms) }
  const meetings = new Map();

  const view = (entry) => ({
    id: entry.id,
    kind: entry.kind,
    askedByUserId: entry.askedByUserId,
    askedByName: entry.askedByName,
    expiresAt: entry.expiresAt,
    ...(WITH_TEXTS.has(entry.kind) && sheetTexts(entry)),
    ...(WITH_TEXTS.has(entry.kind) && { forUserIds: entry.forUserIds === null ? null : [...entry.forUserIds] }),
  });

  /**
   * How many of this kind a meeting may have open, and has. Arlo's sheets,
   * with one button or several, count together against one cap.
   */
  const capFor = (kind) => (WITH_TEXTS.has(kind) ? maxAgentActionsPerMeeting : maxPerMeeting);
  const openOfKind = (meeting, kind) => [...meeting.open.values()]
    .filter((entry) => (WITH_TEXTS.has(kind) ? WITH_TEXTS.has(entry.kind) : entry.kind === kind)).length;

  /** Whether the meeting can take one more open approval of this kind. Asked before work is done for one. */
  function hasRoom(meetingId, kind) {
    if (!isId(meetingId) || !isKind(kind)) return false;
    const meeting = meetings.get(meetingId);
    if (!meeting) return meetings.size < MAX_MEETINGS;
    return openOfKind(meeting, kind) < capFor(kind);
  }

  const askerKey = (kind, userId) => `${kind}:${userId}`;

  /** Whether this person may open an approval of this kind in this meeting now. */
  function mayOpen(meetingId, kind, userId) {
    if (!isId(meetingId) || !isKind(kind)) return false;
    // The agent's limits are its own; a request spoken in the meeting has no user
    if (!ONE_PER_ASKER.has(kind)) return userId === null || userId === undefined || isId(userId);
    if (!isId(userId)) return false;
    const meeting = meetings.get(meetingId);
    if (!meeting) return true;
    for (const entry of meeting.open.values()) {
      if (entry.kind === kind && entry.askedByUserId === userId) return false;
    }
    const at = meeting.askedAt.get(askerKey(kind, userId));
    return at === undefined || now() - at >= ASK_AGAIN_MS;
  }

  /** Make room in a meeting's memory of who asked. False when it stays full. */
  function roomForAsker(meeting, key) {
    if (meeting.askedAt.has(key) || meeting.askedAt.size < maxAskersPerMeeting) return true;
    for (const [one, at] of meeting.askedAt) {
      if (now() - at >= ASK_AGAIN_MS) meeting.askedAt.delete(one);
    }
    return meeting.askedAt.size < maxAskersPerMeeting;
  }

  /** Tell whoever opened it how it ended. Once: the entry is closed or forgotten by then. */
  function tellOpener(entry, outcome, byUserId, option = null) {
    const { onOutcome } = entry;
    entry.onOutcome = null;
    if (typeof onOutcome !== 'function') return;
    try {
      // Only a choice has an option to name; the other kinds are told as they always were
      onOutcome(outcome, entry.kind === CHOICE ? { byUserId, option } : { byUserId });
    } catch {
      // The opener's failure is its own
    }
  }

  function close(meetingId, meeting, entry, outcome, byUserId = null, option = null) {
    meeting.open.delete(entry.id);
    if (entry.cancel) entry.cancel();
    entry.cancel = null;
    try {
      onClosed(meetingId, view(entry), outcome);
    } catch {
      // Telling the panels must never undo a close or crash a timer
    }
    tellOpener(entry, outcome, byUserId, option);
  }

  const refuse = (reason) => ({ ok: false, reason });

  /**
   * Open an approval: { ok: true, id, expiresAt }, or { ok: false, reason }:
   *   'invalid'        an unknown kind, no asker where one is needed, or (for
   *                    'agent_action') sheet texts that are missing or too
   *                    long, a `body` or `request` that is not text within
   *                    its limit, or a `channel` that is not one; for
   *                    'agent_choice' a missing question, options that are
   *                    not two or three of { id, label } (readOptions), or a
   *                    `primaryLabel` or `body`, which a choice never has
   *   'too_soon'       this person asked a moment ago or has one open
   *   'too_many_open'  the meeting has as many open as it takes, remembers as
   *                    many askers as it takes, or the service holds as many
   *                    meetings as it takes
   * Someone who asked a moment ago hears 'too_soon' also while the meeting is full.
   */
  function tryOpen(meetingId, {
    kind, askedByUserId, askedByName, question, primaryLabel, body, request, channel, askerVerified, forUserIds, options, onOutcome,
  } = {}) {
    if (!isId(meetingId) || !isKind(kind)) return refuse('invalid');
    const perAsker = ONE_PER_ASKER.has(kind);
    const noAsker = askedByUserId === null || askedByUserId === undefined;
    if (!isId(askedByUserId) && (perAsker || !noAsker)) return refuse('invalid');
    if (onOutcome !== undefined && typeof onOutcome !== 'function') return refuse('invalid');
    const withTexts = WITH_TEXTS.has(kind);
    const isChoice = kind === CHOICE;
    if (withTexts && !isSheetText(question, MAX_QUESTION_CHARS)) return refuse('invalid');
    if (withTexts && !isChoice && !isSheetText(primaryLabel, MAX_PRIMARY_LABEL_CHARS)) return refuse('invalid');
    // A choice is its buttons: no one button that agrees, and never text that would be posted
    const choices = isChoice ? readOptions(options) : null;
    if (isChoice && (choices === null || !isAbsent(primaryLabel) || !isAbsent(body))) return refuse('invalid');
    if (!isChoice && !isAbsent(options)) return refuse('invalid');
    // What will be posted is refused when it is too long, never cut: the owner must see all of it
    if (withTexts && (!CHANNELS.has(channel)
        || !(isAbsent(body) || isSheetText(body, MAX_BODY_CHARS))
        || !(isAbsent(request) || isSheetText(request, MAX_REQUEST_CHARS)))) {
      return refuse('invalid');
    }
    const forSome = withTexts && !isAbsent(forUserIds);
    if (forSome && !(Array.isArray(forUserIds) && forUserIds.length > 0 && forUserIds.length <= MAX_FOR_USERS && forUserIds.every(isId))) {
      return refuse('invalid');
    }
    if (!mayOpen(meetingId, kind, askedByUserId)) return refuse('too_soon');
    let meeting = meetings.get(meetingId);
    if (!meeting) {
      if (meetings.size >= MAX_MEETINGS) return refuse('too_many_open');
      meeting = { open: new Map(), askedAt: new Map() };
    }
    const key = askerKey(kind, askedByUserId);
    if (openOfKind(meeting, kind) >= capFor(kind) || (perAsker && !roomForAsker(meeting, key))) return refuse('too_many_open');
    meetings.set(meetingId, meeting);

    const entry = {
      id: crypto.randomUUID(),
      kind,
      askedByUserId: isId(askedByUserId) ? askedByUserId : null,
      askedByName: typeof askedByName === 'string' && askedByName.length > 0 ? askedByName.slice(0, MAX_NAME_CHARS) : null,
      expiresAt: now() + expiryMs,
      cancel: null,
      question: withTexts ? question.trim() : null,
      primaryLabel: withTexts && !isChoice ? primaryLabel.trim() : null,
      options: choices,
      // As given: what the owner is shown is what is posted, byte for byte
      body: withTexts && !isChoice && !isAbsent(body) ? body : null,
      request: withTexts && !isAbsent(request) ? request : null,
      channel: withTexts ? channel : null,
      askerVerified: withTexts ? askerVerified === true : null,
      forUserIds: forSome ? [...new Set(forUserIds)] : null,
      onOutcome: typeof onOutcome === 'function' ? onOutcome : null,
    };
    if (perAsker) meeting.askedAt.set(key, now());
    meeting.open.set(entry.id, entry);
    entry.cancel = schedule(() => {
      entry.cancel = null;
      // Only when it is still the open one: answered or forgotten meanwhile is over
      if (meetings.get(meetingId)?.open.get(entry.id) === entry) close(meetingId, meeting, entry, 'expired');
    }, expiryMs);
    return { ok: true, id: entry.id, expiresAt: entry.expiresAt };
  }

  /** As tryOpen(): { id, expiresAt }, or null when it is refused, whatever the reason. */
  function open(meetingId, request) {
    const opened = tryOpen(meetingId, request);
    return opened.ok ? { id: opened.id, expiresAt: opened.expiresAt } : null;
  }

  /** The open entry, or null: unknown, closed, or past its time. */
  function openEntry(meetingId, id) {
    if (!isId(meetingId) || !isId(id)) return null;
    const entry = meetings.get(meetingId)?.open.get(id);
    return entry && now() < entry.expiresAt ? entry : null;
  }

  const get = (meetingId, id) => {
    const entry = openEntry(meetingId, id);
    return entry ? view(entry) : null;
  };

  /** A meeting's open approvals, oldest first. */
  function listOpen(meetingId) {
    const meeting = isId(meetingId) ? meetings.get(meetingId) : undefined;
    if (!meeting) return [];
    return [...meeting.open.values()].filter((entry) => now() < entry.expiresAt).map(view);
  }

  /**
   * An owner's answer (the caller checks that they are one).
   * 'approved' | 'declined' | 'failed', or null when there is nothing open
   * under that id or this is not an answer. Agreeing to an 'agent_choice'
   * needs `option`, the id of one of its options: without it, or with an id
   * it does not have, this is not an answer and the choice stays open. An
   * `option` with anything else (another kind, or declining) is not an
   * answer either.
   */
  function answer(meetingId, id, {
    byUserId, approve, done, option,
  } = {}) {
    if (!isId(byUserId) || typeof approve !== 'boolean') return null;
    if (done !== undefined && typeof done !== 'boolean') return null;
    const entry = openEntry(meetingId, id);
    if (!entry) return null;
    const picks = entry.kind === CHOICE && approve;
    if (picks && !(typeof option === 'string' && entry.options.some((one) => one.id === option))) return null;
    if (!picks && option !== undefined) return null;
    const outcome = approve ? (done === true ? 'approved' : 'failed') : 'declined';
    close(meetingId, meetings.get(meetingId), entry, outcome, byUserId, picks && outcome === 'approved' ? option : null);
    return outcome;
  }

  /**
   * The meeting's data is gone: so is everything here about it. No panel is
   * told; whoever opened an approval and waits for it hears 'forgotten'.
   */
  function forget(meetingId) {
    const meeting = meetings.get(meetingId);
    if (!meeting) return;
    const waiting = [...meeting.open.values()];
    for (const entry of waiting) {
      if (entry.cancel) entry.cancel();
      entry.cancel = null;
    }
    meeting.open.clear();
    meeting.askedAt.clear();
    meetings.delete(meetingId);
    for (const entry of waiting) tellOpener(entry, 'forgotten', null);
  }

  /** Counts only, for tests and housekeeping. */
  function size() {
    let openCount = 0;
    let askers = 0;
    for (const meeting of meetings.values()) {
      openCount += meeting.open.size;
      askers += meeting.askedAt.size;
    }
    return { meetings: meetings.size, open: openCount, askers };
  }

  return {
    open, tryOpen, answer, get, listOpen, mayOpen, hasRoom, forget, size,
  };
}

let instance = null;

/** How long until `expiresAt`, in whole milliseconds, never below zero. */
const msLeft = (expiresAt, at = Date.now()) => {
  const left = Math.floor(expiresAt - at);
  return Number.isFinite(left) && left > 0 ? left : 0;
};

/**
 * What the panels are told about an open approval: the asker's name, never
 * their id. `expiresInMs` is the time left by this server's clock at `at`
 * (now, when the message is built): a panel counts down from it, so a device
 * whose clock is off shows the right time. For 'agent_action' also
 * `askerVerified` and the sheet's fields: `question` and `primaryLabel`, which
 * the server wrote, `channel`, and when there is one `body` (the exact text
 * that will be posted) and `request` (what was asked). For 'agent_choice':
 * `askerVerified`, `question`, `channel`, `options` (two or three of
 * { id, label }, the server's sentences) and when there is one `request`;
 * never a `primaryLabel` or a `body`. Never `forUserIds`:
 * who else is asked is not a panel's business (see isFor).
 */
const approvalMessageData = (meetingId, approval, at = Date.now()) => ({
  meetingId,
  id: approval.id,
  kind: approval.kind,
  askedBy: approval.askedByName,
  expiresAt: approval.expiresAt,
  expiresInMs: msLeft(approval.expiresAt, at),
  ...(WITH_TEXTS.has(approval.kind) && {
    askerVerified: approval.askerVerified === true,
    question: approval.question,
    // A choice: its buttons, and never a button that agrees or text to post
    ...(approval.kind === CHOICE
      ? { options: (Array.isArray(approval.options) ? approval.options : []).map((option) => ({ id: option.id, label: option.label })) }
      : { primaryLabel: approval.primaryLabel }),
    channel: approval.channel,
    ...(approval.kind !== CHOICE && typeof approval.body === 'string' && { body: approval.body }),
    ...(typeof approval.request === 'string' && { request: approval.request }),
  }),
});

/** Whether this approval is put to this owner: all of them, unless it names the ones whose panels can do it. */
const isFor = (approval, userId) => !Array.isArray(approval.forUserIds) || approval.forUserIds.includes(userId);

/** The one the running server uses: a close is told to the owners and to the person who asked. */
function getApprovals() {
  if (!instance) {
    /* eslint-disable global-require */
    const config = require('../config');
    instance = createApprovals({
      expiryMs: config.approvalExpiryMs,
      onClosed: (meetingId, approval, outcome) => {
        // Required here: websocket.js and the lifecycle require each other's neighbours
        const { sendApprovalClosed } = require('./websocket');
        const { getArloPresence } = require('./arloPresence');
        /* eslint-enable global-require */
        // The outcome only: never who asked
        console.log(`Arlo approval closed (${approval.kind}, ${outcome})`);
        sendApprovalClosed(meetingId, getArloPresence().ownerUserIds(meetingId), approval.askedByUserId, {
          meetingId, id: approval.id, outcome,
        });
      },
    });
  }
  return instance;
}

module.exports = {
  createApprovals, getApprovals, approvalMessageData, isFor, msLeft, APPROVAL_KINDS, ASK_AGAIN_MS, CHOICE_OPTION_IDS, MAX_OPTION_LABEL_CHARS,
};
