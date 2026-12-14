/**
 * Writes a meeting's live notes from its stored transcript, on a timer, for
 * the people who may see them: those who brought Arlo in (the meeting's owners,
 * services/arloPresence.js) and, while an owner shares the notes, everyone in
 * the meeting who has Arlo open.
 *
 * The notes are one document per meeting, kept in the meeting store with the
 * transcript and deleted with it. Each run gives the model the notes so far
 * and the lines stored since, and replaces the notes with its answer:
 *   - nothing runs for a meeting without an owner, or while no panel that may
 *     see the notes is open in it (an owner's, or anyone's while the notes are
 *     shared): nobody would see them. The lines wait, and a run follows when
 *     such a panel connects or the notes become shared;
 *   - the first run happens when `firstRunSegments` lines are stored, or one
 *     interval after the first line, whichever is first;
 *   - after that at most one run per interval, and only when there are new lines;
 *   - one run at a time per meeting; lines stored during a run wait for the next;
 *   - a failed run keeps the old notes and is tried again after the interval
 *     (after two minutes when the models are rate limited, or after the wait
 *     the provider named when that is longer: `retryAfterSeconds` on the
 *     error, at most an hour). After five failed runs in a row nothing more
 *     is tried until a new line is stored; the count then starts over. A
 *     failed run marks the notes as behind (`stalled`) and tells their
 *     readers so (sendStatus), a boolean only; the next good run takes it back.
 *
 * Who writes the notes is not known here: the writer is given by
 * services/aiProvider.js, per meeting and asked before every run (an owner
 * may choose between two, see there); the stored notes say who wrote them (`by`). A writer that keeps no "notes so far" (Zoom's
 * summarizer) is given the whole stored transcript on every run
 * (`fullTranscript`), the newest lines within `maxInputChars`; a run still
 * happens only when lines were stored since the last one. A run that fails
 * is a failed run whoever the writer is: nobody else is asked in its place.
 *
 * The model's answer is untrusted input. It is rebuilt here from the known
 * fields (validNotes) and bounded again by the store before anything is kept
 * or sent.
 *
 * Modes (services/modes, demo mode only): before every run the engine asks
 * for the meeting's mode and has the writer fill that profile's sections;
 * only the profile's keys are read from the answer, and headings and the
 * notice are the profile's own words. General notes are what they always
 * were. Zoom's summarizer has its own shape, so notes it writes are general
 * whatever the mode. When an owner changes the mode (modeChanged) the notes
 * are written again from the first line, not sooner than ten seconds after
 * the last run started; the notes there are stay until then.
 *
 * Per meeting this module holds counters and a timer, no content. That state
 * goes when the meeting's data goes: forget() is called by the meeting
 * lifecycle at a flush, and every timer tick checks that the store still holds
 * the meeting. Never log transcript text, notes or names from here: log lines
 * carry an error code at most.
 */
const { notesLines } = require('../lib/transcriptLines');
const { isPlainObject } = require('../lib/shape');
const { GENERAL, profileOf } = require('./modes');

const MAX_ID_CHARS = 256;
const RATE_LIMIT_WAIT_MS = 2 * 60 * 1000;
const MAX_RETRY_AFTER_SECONDS = 60 * 60;
// More than the store keeps (20 decisions, 30 action items); the store cuts the rest
const MAX_LIST_ENTRIES = 100;
const DEFAULT_INTERVAL_MS = 45000;
const MAX_FAILED_RUNS = 5;
// After a change of mode: the earliest a rewrite starts, counted from the start of the last run
const MIN_REWRITE_GAP_MS = 10000;
// What models write in an owner field when nobody was named
const NOBODY = new Set(['null', 'none', 'n/a', 'unknown']);

const isMeetingId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
/** An own property that is a string with something in it, trimmed; otherwise null. */
const textOf = (object, key) => {
  if (!hasOwn(object, key) || typeof object[key] !== 'string') return null;
  const trimmed = object[key].trim();
  return trimmed.length > 0 ? trimmed : null;
};
/** An action item's owner: a name, or null also when the model wrote a word for "nobody". */
const ownerOf = (item) => {
  const owner = textOf(item, 'owner');
  return owner === null || NOBODY.has(owner.toLowerCase()) ? null : owner;
};
/** How long a rate-limited run waits: two minutes, or what the provider asked for when that is longer. */
const rateLimitWaitMs = (error) => {
  const seconds = error.retryAfterSeconds;
  if (!Number.isSafeInteger(seconds) || seconds <= 0) return RATE_LIMIT_WAIT_MS;
  return Math.max(RATE_LIMIT_WAIT_MS, Math.min(seconds, MAX_RETRY_AFTER_SECONDS) * 1000);
};
const defaultSchedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearTimeout(timer);
};

/**
 * The model's answer as notes, or null when it is not usable. Only the known
 * fields are read, and only entries of the right shape are kept. An answer
 * that says nothing (no summary, no decisions, no action items) is not notes.
 */
function validGeneralNotes(answer) {
  if (!isPlainObject(answer) || !hasOwn(answer, 'summary') || typeof answer.summary !== 'string') return null;
  const list = (key) => (hasOwn(answer, key) && Array.isArray(answer[key]) ? answer[key].slice(0, MAX_LIST_ENTRIES) : []);
  const decisions = list('decisions')
    .filter((line) => typeof line === 'string')
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const actionItems = list('actionItems')
    .filter((item) => isPlainObject(item) && textOf(item, 'text') !== null)
    .map((item) => ({ text: textOf(item, 'text'), owner: ownerOf(item) }));
  const summary = answer.summary.trim();
  if (summary.length === 0 && decisions.length === 0 && actionItems.length === 0) return null;
  return { summary, decisions, actionItems };
}

/** A model's answer as notes in a mode's sections, or null. Only the profile's keys are read. */
function validModeNotes(answer, profile) {
  if (!isPlainObject(answer)) return null;
  const sections = [];
  for (const { key, heading, kind } of profile.sections) {
    if (kind === 'text') {
      const text = textOf(answer, key);
      if (text !== null) sections.push({ key, heading, kind, text });
    } else {
      const lines = (hasOwn(answer, key) && Array.isArray(answer[key]) ? answer[key].slice(0, MAX_LIST_ENTRIES) : [])
        .filter((line) => typeof line === 'string')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      if (lines.length > 0) sections.push({ key, heading, kind, lines });
    }
  }
  if (sections.length === 0) return null;
  const summary = sections.find((one) => one.key === 'summary' && one.kind === 'text');
  return {
    // What reads only the summary ("summarize so far") still has one
    summary: summary ? summary.text : '',
    decisions: [],
    actionItems: [],
    mode: profile.id,
    sections,
    ...(profile.notice !== null && { notice: profile.notice }),
  };
}

/** The model's answer as notes for this profile (general when none is given), or null when it is not usable. */
function validNotes(answer, profile = GENERAL) {
  return profile.id === GENERAL.id ? validGeneralNotes(answer) : validModeNotes(answer, profile);
}

function createNotesEngine({
  store,
  generate,
  presence,
  send = () => {},
  // (meetingId, ownerUserIds, stalled) => tell the same readers that the last
  // run failed. A boolean only: never why, never a provider's words.
  sendStatus = () => {},
  // (meetingId, ownerUserIds) => whether a panel that may see the notes is
  // open in that meeting: one of theirs, or anyone's while the notes are
  // shared. Injected: this module knows nothing about sockets or sharing.
  hasOwnerPanel = () => true,
  schedule = defaultSchedule,
  now = () => Date.now(),
  intervalMs = DEFAULT_INTERVAL_MS,
  firstRunSegments = 5,
  maxInputChars = 12000,
  // true: every run is given the stored transcript as a whole (the newest
  // lines within maxInputChars), not only the lines since the last run
  fullTranscript = false,
  // Who writes the notes, for the log line of a failed run (a fixed name, or null)
  provider = null,
  // (meetingId) => { generate, fullTranscript?, maxInputChars?, label?, provider? }:
  // the writer of that meeting's notes right now, asked before every run
  // (services/aiProvider.js notesFor). Without it the writer is the one
  // described by the four options above, for every meeting. A lookup that
  // fails is a failed run: nobody else writes in its place.
  writerFor = null,
  maxMeetings = 5000,
  enabled = true,
  log = console,
}) {
  const interval = Number.isFinite(intervalMs) && intervalMs > 0 ? intervalMs : DEFAULT_INTERVAL_MS;
  // meetingId -> {
  //   waiting: lines stored since the last run started (a count, not the lines),
  //   dueAt: the earliest time of the next run,
  //   attempted: a run was tried, so the "five lines" start no longer applies,
  //   running: a run is in progress,
  //   failures: failed runs in a row,
  //   startedAt: when the last run started (0: none yet),
  //   rewrite: the mode changed during a run, so another follows it,
  //   stalled: the last run failed, so the notes on screen are behind,
  //   cancel: cancels the timer, or null }
  const meetings = new Map();

  function forget(meetingId) {
    const state = meetings.get(meetingId);
    if (!state) return;
    if (state.cancel) state.cancel();
    state.cancel = null;
    meetings.delete(meetingId);
  }

  function stateFor(meetingId) {
    let state = meetings.get(meetingId);
    if (!state) {
      // A backstop only: a meeting normally leaves through forget()
      if (meetings.size >= maxMeetings) forget(meetings.keys().next().value);
      state = {
        waiting: 0, dueAt: now() + interval, attempted: false, running: false, failures: 0, cancel: null, startedAt: 0, rewrite: false, stalled: false,
      };
      meetings.set(meetingId, state);
    }
    return state;
  }

  /** Arlo user ids of the meeting's owners. A lookup that fails finds nobody. */
  function ownersOf(meetingId) {
    try {
      const ids = presence.ownerUserIds(meetingId);
      return Array.isArray(ids) ? ids : [];
    } catch {
      return [];
    }
  }

  /** Whether a panel that may see the notes is open in the meeting. A lookup that fails finds none. */
  function panelOpen(meetingId, ownerUserIds) {
    try {
      return hasOwnerPanel(meetingId, ownerUserIds) === true;
    } catch {
      return false;
    }
  }

  /** Whether notes written now would have a reader: a panel open that may see them. */
  function hasReader(meetingId) {
    const owners = ownersOf(meetingId);
    return owners.length > 0 && panelOpen(meetingId, owners);
  }

  /**
   * The lines after `throughSeqNo` as "<speaker>: <text>", newest kept within
   * the size limit. With `fullTranscript`: all stored lines, when there are
   * any after `throughSeqNo`.
   * Sentences said to Arlo are left out (notesLines): a request is not
   * something the meeting decided or has to do. When nothing else was said
   * since `throughSeqNo` there are no lines, also with `fullTranscript`.
   * `through` is the last stored line all the same: when a run stores notes,
   * a request that was left out counts as written up. With no lines there is
   * no run, and `throughSeqNo` stays where it was until a later run stores.
   */
  function inputFor(meetingId, throughSeqNo, writer) {
    const all = store.listSegments(meetingId);
    const segments = all.filter((segment) => segment.seqNo > throughSeqNo);
    const fresh = notesLines(segments, writer.maxInputChars);
    const { lines } = writer.fullTranscript && fresh.lines.length > 0 ? notesLines(all, writer.maxInputChars) : fresh;
    return { lines, through: segments.length > 0 ? segments[segments.length - 1].seqNo : throughSeqNo };
  }

  const fixedWriter = {
    generate, fullTranscript: fullTranscript === true, maxInputChars, label: provider, provider: null,
  };

  /** The writer of this meeting's notes now, with the engine's limits where it names none. null: not found. */
  function writerOf(meetingId) {
    if (typeof writerFor !== 'function') return fixedWriter;
    try {
      const writer = writerFor(meetingId);
      if (!isPlainObject(writer) || typeof writer.generate !== 'function') return null;
      return {
        generate: writer.generate,
        fullTranscript: writer.fullTranscript === true,
        maxInputChars: Number.isSafeInteger(writer.maxInputChars) && writer.maxInputChars > 0 ? writer.maxInputChars : maxInputChars,
        label: typeof writer.label === 'string' ? writer.label : null,
        provider: typeof writer.provider === 'string' ? writer.provider : null,
      };
    } catch {
      return null;
    }
  }

  /** The profile this run writes in. Zoom's summarizer has its own shape, so its notes are general. */
  function profileFor(meetingId, writer) {
    if (writer.provider === 'zoom' || typeof presence.modeOf !== 'function') return GENERAL;
    try {
      return profileOf(presence.modeOf(meetingId));
    } catch {
      return GENERAL;
    }
  }

  /** The notes so far as the writer is given them, or null when they are in another shape than this run's. */
  function previousFor(previous, profile) {
    if (!previous || (previous.mode ?? GENERAL.id) !== profile.id) return null;
    if (profile.id === GENERAL.id) {
      return { summary: previous.summary, decisions: previous.decisions, actionItems: previous.actionItems };
    }
    return Object.fromEntries(previous.sections.map((one) => [one.key, one.kind === 'text' ? one.text : one.lines]));
  }

  function arm(meetingId, state, delayMs) {
    if (state.cancel) return;
    state.cancel = schedule(() => {
      state.cancel = null;
      // eslint-disable-next-line no-use-before-define
      if (meetings.get(meetingId) === state) consider(meetingId);
    }, Math.max(delayMs, 1));
  }

  /** Tell the people who read the notes that they are behind. Never throws. */
  function sayStalled(meetingId) {
    try {
      sendStatus(meetingId, ownersOf(meetingId), true);
    } catch {
      // A panel that missed it reads it with the notes (GET …/arlo/notes)
    }
  }

  /** The last run failed: say so to the people who read the notes. Never throws. */
  function markStalled(meetingId, state) {
    state.stalled = true;
    sayStalled(meetingId);
  }

  /**
   * Write the notes again now, whatever the timer says. Resolves true when new
   * notes were stored. Used by the timer and by tests.
   */
  async function runNow(meetingId) {
    if (!enabled || !isMeetingId(meetingId)) return false;
    if (!store.has(meetingId)) {
      forget(meetingId);
      return false;
    }
    const state = stateFor(meetingId);
    if (state.running || !hasReader(meetingId)) return false;

    const previous = store.getNotes(meetingId);
    const writer = writerOf(meetingId);
    if (!writer) {
      state.attempted = true;
      state.failures += 1;
      state.dueAt = now() + interval;
      log.warn('Live notes were not updated (no_writer); the notes so far are kept');
      markStalled(meetingId, state);
      // eslint-disable-next-line no-use-before-define
      consider(meetingId);
      return false;
    }
    const profile = profileFor(meetingId, writer);
    const soFar = previousFor(previous, profile);
    // Notes in another shape (the mode changed): this run starts from the first line
    const { lines, through } = inputFor(meetingId, soFar ? previous.throughSeqNo : 0, writer);
    if (lines.length === 0) {
      state.waiting = 0;
      return false;
    }

    const taken = state.waiting;
    state.waiting = 0;
    state.running = true;
    state.startedAt = now();
    state.rewrite = false;
    state.attempted = true;
    if (state.cancel) {
      state.cancel();
      state.cancel = null;
    }
    let wait = interval;
    let stored = null;
    try {
      const answer = await writer.generate({ previous: soFar, lines }, { meetingId, profile });
      const notes = validNotes(answer, profile);
      if (!notes) throw Object.assign(new Error('not notes'), { code: 'bad_answer' });
      // Flushed while the model worked (and perhaps running again under the
      // same id): this answer is about a meeting whose data is gone
      if (meetings.get(meetingId) !== state) return false;
      stored = store.setNotes(meetingId, { ...notes, throughSeqNo: through, by: writer.provider });
      if (!stored) {
        forget(meetingId);
        return false;
      }
      state.failures = 0;
      state.stalled = false;
    } catch (error) {
      // The lines of this run are still to be written up
      state.waiting += taken;
      state.failures += 1;
      if (error && error.code === 'rate_limited') wait = rateLimitWaitMs(error);
      // The code only: an error message can quote what the model wrote
      const code = error && typeof error.code === 'string' ? error.code : 'error';
      log.warn(`Live notes were not updated (${writer.label !== null ? `${writer.label}: ` : ''}${code}); the notes so far are kept`);
      if (meetings.get(meetingId) === state) markStalled(meetingId, state);
    } finally {
      state.running = false;
      state.dueAt = now() + wait;
    }
    // The mode changed while this run worked: what it wrote is in the old
    // shape, so another run follows (after a failed run, when its wait is over)
    if (state.rewrite && meetings.get(meetingId) === state) {
      state.rewrite = false;
      state.waiting = Math.max(state.waiting, 1);
      if (stored) state.dueAt = Math.max(now(), state.startedAt + MIN_REWRITE_GAP_MS);
    }

    if (stored) {
      try {
        send(meetingId, ownersOf(meetingId), stored);
      } catch {
        // The notes are stored: a panel that may see them reads them when it next asks
      }
    }
    if (meetings.get(meetingId) === state) consider(meetingId);
    return stored !== null;
  }

  /** Run if a run is due, otherwise make sure a timer will look again. */
  function consider(meetingId) {
    const state = meetings.get(meetingId);
    if (!state || state.running) return;
    if (!store.has(meetingId)) {
      forget(meetingId);
      return;
    }
    if (state.waiting === 0) return; // nothing new: the next line starts things again
    // Given up for now: the next line starts things again (see segmentStored)
    if (state.failures >= MAX_FAILED_RUNS) return;
    const due = now() >= state.dueAt || (!state.attempted && state.waiting >= firstRunSegments);
    if (due && hasReader(meetingId)) {
      runNow(meetingId).catch(() => {
        // runNow handles its own failures; this is only so nothing is ever unhandled
      });
      return;
    }
    // Not due yet, or due with nobody to write for: look again later
    arm(meetingId, state, due ? interval : state.dueAt - now());
  }

  /** A transcript line was stored for this meeting. Never throws. */
  function segmentStored(meetingId) {
    if (!enabled || !isMeetingId(meetingId)) return;
    try {
      if (!store.has(meetingId)) {
        forget(meetingId);
        return;
      }
      const state = stateFor(meetingId);
      state.waiting += 1;
      // Something new to write up: the runs that failed before count no more
      if (state.failures >= MAX_FAILED_RUNS) state.failures = 0;
      consider(meetingId);
    } catch {
      // Writing notes must never get in the way of keeping the transcript
    }
  }

  /**
   * A panel connected or subscribed to this meeting, or the notes became
   * shared: there may be a reader now. If lines are waiting for one, a run
   * follows as soon as one is due.
   * While the notes are behind (the last run failed), the readers are told so
   * again: a panel that connects now missed the one message, and one that was
   * just sent the stored notes because they became shared (notesSharing.js
   * sends them before it calls this) would take them as current.
   * Starts nothing for a meeting without stored lines. Never throws.
   */
  function ownerPanelConnected(meetingId) {
    if (!enabled || !isMeetingId(meetingId) || !meetings.has(meetingId)) return;
    if (meetings.get(meetingId).stalled) sayStalled(meetingId);
    try {
      consider(meetingId);
    } catch {
      // A panel connecting must never fail because of the notes
    }
  }

  /**
   * An owner changed the meeting's mode: the notes are written again from the
   * first line as soon as a run may start (not sooner than ten seconds after
   * the last one started). The notes there are stay until then. With no notes
   * yet there is nothing to write again: the first run comes by itself.
   * Never throws.
   */
  function modeChanged(meetingId) {
    if (!enabled || !isMeetingId(meetingId)) return;
    try {
      const state = meetings.get(meetingId);
      if (!state || !store.has(meetingId)) return;
      if (state.running) {
        state.rewrite = true;
        return;
      }
      if (store.getNotes(meetingId) === null) return;
      state.waiting = Math.max(state.waiting, 1);
      state.failures = 0;
      state.dueAt = Math.max(now(), state.startedAt + MIN_REWRITE_GAP_MS);
      if (state.cancel) {
        state.cancel();
        state.cancel = null;
      }
      consider(meetingId);
    } catch {
      // A setting must never fail because of the notes
    }
  }

  return {
    segmentStored, ownerPanelConnected, modeChanged, runNow, forget, size: () => meetings.size,
    stalled: (meetingId) => meetings.get(meetingId)?.stalled === true,
  };
}

let instance = null;

/** The engine the running server uses. */
function getNotesEngine() {
  if (!instance) {
    // Required here, not at the top: the lifecycle and the WebSocket server
    // require each other's neighbours, and tests build engines without config
    /* eslint-disable global-require */
    const config = require('../config');
    const { getMeetingStore } = require('../storage');
    const { getArloPresence } = require('./arloPresence');
    const { sendNotesUpdated, sendNotesStatus, hasNotesReaderPanel } = require('./websocket');
    const { getAiProvider } = require('./aiProvider');
    /* eslint-enable global-require */
    // Who writes a meeting's notes, and from what, is decided in one place,
    // and asked before every run: an owner may have chosen for their meeting
    const aiProvider = getAiProvider();
    instance = createNotesEngine({
      store: getMeetingStore(),
      presence: getArloPresence(),
      writerFor: (meetingId) => aiProvider.notesFor(meetingId),
      send: sendNotesUpdated,
      sendStatus: sendNotesStatus,
      hasOwnerPanel: hasNotesReaderPanel,
      intervalMs: config.notesIntervalMs,
      enabled: config.aiEnabled,
    });
  }
  return instance;
}

module.exports = { createNotesEngine, getNotesEngine, validNotes };
