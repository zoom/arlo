/**
 * The hands: what Arlo can only do through the Zoom Apps SDK (post to the
 * meeting chat, admit someone from the waiting room, invite everyone to open
 * the app, send a reaction, mute someone or everyone, ask someone to unmute,
 * a timer, breakout rooms, pausing, resuming or removing Arlo, open an issue
 * in the browser and bring up the share dialog) is sent to an owner's open panel as an action;
 * the panel runs it and reports the result.
 *
 * WHOSE PANEL. An action runs only on a panel of the owner who typed the
 * request or who pressed the approval: run() is given that user, and no other
 * owner's panel is ever used, host or not. An owner must not find that their
 * client posted or admitted something they never saw.
 *
 * A panel says what it can do after it subscribes, over its socket:
 *   { type: 'arlo.hands', payload: { zoomRole, can: [tool names], state?, timeZone? } }
 * (readHandsAnnouncement below; services/websocket.js keeps it on the socket).
 * An announcement is a claim, so it only counts for a socket whose user is an
 * owner of the meeting at the moment an action is sent, not when it was made.
 *
 * `state` is what that panel says is running on it right now: exactly the
 * four keys of STATE_KEYS (`collaborate`: the app runs in Zoom's Collaborate
 * mode; `sharingScreen`: this person shares their screen; `sharingArlo`: this
 * panel shares Arlo's own view; `timerRunning`: this panel started a countdown
 * that has not ended), each true or false. The panel announces again when one
 * changes. It is a claim as well, and it is never text: the agent turns the
 * owners' panels' claims into fixed sentences for the model that picks a tool
 * (services/agent/meetingState.js) and uses them to drop a pick that fits
 * nothing that runs. A panel without it (an older one) is taken, and what
 * runs on it is not known. Nothing here acts on it.
 *
 * `timeZone` is the zone that panel's browser reports ("America/Denver"),
 * for a general question that depends on the day (services/agent/agent.js
 * zoneFor). A zone name the runtime knows (lib/timeZone.js) or it is dropped
 * (lib/timeZone.js): the rest of the announcement stands, since a client
 * whose zone this server does not know can still post to the chat. Nothing
 * here acts on it, and it is never logged or sent to a panel.
 *
 * run(meetingId, { tool, args, userId }) picks one panel:
 *   - its user is `userId`, who is an owner of the meeting now, and it listed
 *     the tool;
 *   - for a tool that needs a host (`needsHost` in the tool table: admitting,
 *     muting one or everyone, asking to unmute, creating and closing breakout
 *     rooms) its Zoom role is host or co-host;
 *   - of several, the one connected longest.
 * Pausing, resuming and removing Arlo are per stream: a panel lists
 * `pause_arlo`, `resume_arlo` or `remove_arlo` only while its own stream can
 * be paused, resumed or removed, and announces again when that changes. So
 * "it listed the tool" is all that is asked here for them too.
 * It sends { type: 'arlo.action', data: { meetingId, actionId, tool, args } }
 * and waits for result(), which the route POST …/arlo/actions/:actionId/result
 * calls for the signed-in user who reports. Resolves to
 *   { ok: true }
 *   { ok: false, code }  a code the panel reported (RESULT_CODES), or
 *                        'no_hands' (that owner has no suitable panel, or no
 *                        owner was given), 'timeout' (no result in
 *                        `timeoutMs`), 'busy' (too many wait already),
 *                        'unsupported' (not a panel's tool), 'gone' (the
 *                        meeting's data was flushed meanwhile).
 * It always settles, and never rejects.
 *
 * whoCan(meetingId, tool) is the owners who have such a panel open now: the
 * agent asks before it puts a sheet on anyone's panel for a tool that needs a
 * host.
 *
 * A result counts once, and only from the user the action was sent to, for
 * the meeting it was sent in, while that user is still an owner. The same
 * user may send the same result again for `resultRepeatMs` (two minutes): a
 * panel whose first POST got no response retries, and is answered as the
 * first time. Another user, or another verdict, is refused as before.
 *
 * `args` were checked against the tool table by the caller. Nothing here is
 * logged: an action's arguments are what someone asked for.
 *
 * One thing a panel does is not a tool of the table: `open_doc` (HAND_ONLY).
 * The server created a Zoom Doc as the owner who agreed (zoom_save_notes,
 * services/connectors/zoom.js) and that owner's panel opens its link and
 * brings up the share dialog. Its `args` are { url, share: true }, built by
 * the agent from what the connector checked. No host needed. A panel may
 * announce it, and be sent it, only on a deployment that saves notes to Zoom
 * Docs (ZOOM_MCP_ENABLED).
 *
 * Kept per meeting: the actions waiting for a result (at most
 * `maxPendingPerMeeting`), and for two minutes who reported what (at most
 * `maxReported` in all, the oldest dropped first). Gone with the meeting
 * (forget()).
 */
const crypto = require('node:crypto');
const { PANEL_TOOL_NAMES, HOST_TOOL_NAMES, zoomDocsOn } = require('./tools');
const { isTimeZone } = require('../../lib/timeZone');

const MAX_ID_CHARS = 256;
const MAX_ROLE_CHARS = 32;
// Nineteen panel tools and `open_doc` today
const MAX_ANNOUNCED_TOOLS = 24;
// What a panel may say is running on it: these four, each true or false, and nothing else
const STATE_KEYS = Object.freeze(['collaborate', 'sharingScreen', 'sharingArlo', 'timerRunning']);
// Zoom roles an announcement may carry; any other is an attendee's
const ZOOM_ROLES = new Set(['host', 'coHost', 'attendee', 'panelist']);
// Who may let people in from the waiting room, and mute someone
const MAY_ADMIT = new Set(['host', 'coHost']);
// What a panel may report when it did not do it
// 'share_failed': an issue was opened and the share dialog was not (open_issue)
// 'not_running': the panel found nothing to do it to (no timer of its own to
// add time to, extend_timer; Zoom says the breakout rooms are not open,
// close_breakout_rooms)
// 'not_opened': the breakout rooms were created and not opened (create_breakout_rooms)
const RESULT_CODES = Object.freeze([
  'not_found', 'several_match', 'no_notes', 'sdk_error', 'unsupported', 'not_allowed', 'share_failed', 'not_running', 'not_opened',
]);
// What a panel does that no tool of the table is: the second half of a server's tool
const OPEN_DOC = 'open_doc';
const HAND_ONLY = Object.freeze([OPEN_DOC]);

/**
 * Every name a panel may announce and be sent on this deployment: the
 * table's panel tools, and `open_doc` when notes are saved to Zoom Docs.
 * `{ zoomDocs }` overrides the setting (tests).
 */
function handNames(options) {
  return zoomDocsOn(options) ? [...PANEL_TOOL_NAMES, OPEN_DOC] : [...PANEL_TOOL_NAMES];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (code) => ({ ok: false, code });

const defaultSchedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearTimeout(timer);
};

/**
 * What a panel says is running on it, rebuilt from the four keys, or null
 * when it is not that: not an object, a key that is not one of the four, one
 * of them missing, or a value that is not true or false ("true", 1 and null
 * are not). Only own keys count.
 */
function readPanelState(value) {
  if (!isPlainObject(value)) return null;
  const keys = Object.keys(value);
  if (keys.length !== STATE_KEYS.length || !STATE_KEYS.every((key) => keys.includes(key) && typeof value[key] === 'boolean')) return null;
  const state = {};
  for (const key of STATE_KEYS) state[key] = value[key];
  return state;
}

/**
 * What a panel announced, rebuilt: { zoomRole, can, state, timeZone }, or
 * null when it is not an announcement: fields other than `zoomRole`, `can`
 * and (optional) `state` and `timeZone`, a role that is not a short string, a
 * list with more than 24 entries or with anything that is not a panel
 * tool's name (or `open_doc` where the deployment has it), or a `state` that
 * is not exactly four booleans (readPanelState). Refused as a whole, never
 * cleaned up. `state` is null when the panel sent none. `timeZone` is the
 * one field that is dropped alone: null when the panel sent none or sent
 * anything that is not a zone name. `options`: as for handNames (tests).
 */
function readHandsAnnouncement(payload, options) {
  if (!isPlainObject(payload)) return null;
  const keys = Object.keys(payload);
  const withState = keys.includes('state');
  const withZone = keys.includes('timeZone');
  if (keys.length !== 2 + (withState ? 1 : 0) + (withZone ? 1 : 0) || !keys.includes('zoomRole') || !keys.includes('can')) return null;
  const { zoomRole, can } = payload;
  if (typeof zoomRole !== 'string' || zoomRole.length > MAX_ROLE_CHARS) return null;
  if (!Array.isArray(can) || can.length > MAX_ANNOUNCED_TOOLS) return null;
  const allowed = handNames(options);
  if (!can.every((name) => typeof name === 'string' && allowed.includes(name))) return null;
  const state = withState ? readPanelState(payload.state) : null;
  if (withState && state === null) return null;
  return {
    zoomRole: ZOOM_ROLES.has(zoomRole) ? zoomRole : 'attendee',
    can: [...new Set(can)],
    state,
    timeZone: withZone && isTimeZone(payload.timeZone) ? payload.timeZone : null,
  };
}

function createHands({
  // (meetingId) -> the open sockets verified for that meeting that announced
  // hands: [{ userId, zoomRole, can, state, timeZone, since, send(message) -> boolean }]
  // (`state` and `timeZone` are not read here)
  panels,
  // (meetingId, userId) -> whether this Arlo user is an owner of the meeting now
  isOwner,
  now = Date.now,
  schedule = defaultSchedule,
  timeoutMs = 15000,
  maxPendingPerMeeting = 10,
  resultRepeatMs = 2 * 60 * 1000,
  maxReported = 500,
  // Passed to handNames: { zoomDocs } (tests)
  toolOptions,
} = {}) {
  // actionId -> { meetingId, userId, settle(result) }
  const pending = new Map();
  // actionId -> { meetingId, userId, verdict, at }: results taken, oldest first, for a retry
  const reported = new Map();

  const owns = (meetingId, userId) => {
    try {
      return isId(userId) && isOwner(meetingId, userId) === true;
    } catch {
      return false;
    }
  };

  /** This owner's panels that may run this tool now, the one connected longest first. */
  function candidates(meetingId, tool, userId) {
    let list = [];
    try {
      list = panels(meetingId);
    } catch {
      return [];
    }
    return (Array.isArray(list) ? list : [])
      .filter((panel) => isPlainObject(panel) && typeof panel.send === 'function'
        && (userId === undefined || panel.userId === userId)
        && Array.isArray(panel.can) && panel.can.includes(tool)
        && (!HOST_TOOL_NAMES.includes(tool) || MAY_ADMIT.has(panel.zoomRole))
        && owns(meetingId, panel.userId))
      .sort((a, b) => a.since - b.since);
  }

  /** The owners who have a panel open now that may run this tool. No one for anything that is not a panel's tool. */
  function whoCan(meetingId, tool) {
    if (!isId(meetingId) || typeof tool !== 'string' || !handNames(toolOptions).includes(tool)) return [];
    return [...new Set(candidates(meetingId, tool).map((panel) => panel.userId))];
  }

  const waitingIn = (meetingId) => [...pending.values()].filter((one) => one.meetingId === meetingId).length;

  function run(meetingId, call) {
    if (!isPlainObject(call) || typeof call.tool !== 'string' || !handNames(toolOptions).includes(call.tool) || !isPlainObject(call.args)) {
      return Promise.resolve(fail('unsupported'));
    }
    // Without the owner who typed or approved it there is nobody's panel to use
    if (!isId(meetingId) || !isId(call.userId)) return Promise.resolve(fail('no_hands'));
    const { tool, args, userId } = call;
    const able = candidates(meetingId, tool, userId);
    if (able.length === 0) return Promise.resolve(fail('no_hands'));
    if (waitingIn(meetingId) >= maxPendingPerMeeting) return Promise.resolve(fail('busy'));

    return new Promise((resolve) => {
      const actionId = crypto.randomUUID();
      const entry = { meetingId, userId, settle: null };
      const cancel = schedule(() => entry.settle(fail('timeout')), timeoutMs);
      entry.settle = (result) => {
        if (pending.get(actionId) !== entry) return;
        pending.delete(actionId);
        cancel();
        resolve(result);
      };
      pending.set(actionId, entry);

      const message = {
        type: 'arlo.action',
        data: {
          meetingId, actionId, tool, args,
        },
      };
      for (const panel of able) {
        let sent = false;
        try {
          sent = panel.send(message) === true;
        } catch {
          sent = false;
        }
        if (sent) return;
      }
      entry.settle(fail('no_hands'));
    });
  }

  /** Keep who reported what for a while, so the same report sent again is answered the same. */
  function remember(actionId, meetingId, userId, verdict) {
    const at = now();
    for (const [id, one] of reported) {
      if (at - one.at < resultRepeatMs && reported.size < maxReported) break;
      reported.delete(id);
    }
    reported.set(actionId, {
      meetingId, userId, verdict, at,
    });
  }

  /**
   * A panel's report: { ok: true } or { ok: false, code? }. Returns whether it
   * was taken: false for an action that is unknown or finished, was sent in
   * another meeting or to someone else, for someone who is no longer an owner,
   * and for anything that is not a report. The same report again from the
   * same user, within `resultRepeatMs` of the first, is taken again (and
   * changes nothing): the panel retried a POST whose response it never got.
   */
  function result(meetingId, actionId, userId, report) {
    if (!isId(meetingId) || typeof actionId !== 'string' || !UUID.test(actionId) || !isId(userId)) return false;
    if (!isPlainObject(report) || typeof report.ok !== 'boolean') return false;
    if (!owns(meetingId, userId)) return false;
    const verdict = report.ok
      ? 'ok'
      : (typeof report.code === 'string' && RESULT_CODES.includes(report.code) ? report.code : 'sdk_error');
    const entry = pending.get(actionId);
    if (!entry) {
      const before = reported.get(actionId);
      return before !== undefined && before.meetingId === meetingId && before.userId === userId
        && before.verdict === verdict && now() - before.at < resultRepeatMs;
    }
    if (entry.meetingId !== meetingId || entry.userId !== userId) return false;
    remember(actionId, meetingId, userId, verdict);
    entry.settle(report.ok ? { ok: true } : fail(verdict));
    return true;
  }

  /** The meeting's data is gone: what waited for a panel ends, and a late or repeated result is refused. */
  function forget(meetingId) {
    for (const entry of [...pending.values()]) {
      if (entry.meetingId === meetingId) entry.settle(fail('gone'));
    }
    for (const [actionId, one] of reported) {
      if (one.meetingId === meetingId) reported.delete(actionId);
    }
  }

  return {
    run, result, whoCan, forget, pending: () => pending.size, remembered: () => reported.size,
  };
}

let instance = null;

/** The hands the running server uses: the panels are the sockets, the owners the presence service's. */
function getHands() {
  if (!instance) {
    // Required here, not at the top: websocket.js and the lifecycle require each other's neighbours
    /* eslint-disable global-require */
    const { handsPanels } = require('../websocket');
    const { getArloPresence } = require('../arloPresence');
    /* eslint-enable global-require */
    instance = createHands({
      panels: handsPanels,
      isOwner: (meetingId, userId) => getArloPresence().isOwner(meetingId, userId),
    });
  }
  return instance;
}

module.exports = {
  createHands, getHands, readHandsAnnouncement, handNames, RESULT_CODES, HAND_ONLY, STATE_KEYS,
};
