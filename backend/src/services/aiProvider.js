/**
 * Which AI provider does which job. This is the one place that decides it:
 * every job asks here, and nothing else looks at the key.
 *
 *   job          OpenRouter mode    Zoom mode (ZOOM_AI_SERVICES_KEY is set)
 *   notes        OpenRouter         Zoom AI Services (summarizer; decisions graded by the Decisions API)
 *   summary      OpenRouter         Zoom AI Services (summarizer, task recap)
 *   answer       OpenRouter         OpenRouter
 *   general      OpenRouter         OpenRouter
 *   toolChoice   OpenRouter         OpenRouter
 *
 * `notes` is the live notes (services/notesEngine.js), `summary` is
 * "Arlo, summarize so far" when it is written from the transcript
 * (services/agent/agent.js), `answer` is a question answered from the
 * transcript, `general` is a question about the world answered by a model
 * from what it knows (the question, the date and the asker's time zone are
 * sent, nothing of the meeting; services/openrouter.js answerGeneral), and
 * with WEB_SEARCH_ENABLED after at most one web search that OpenRouter runs
 * in the same call (the search engine behind it is then sent what the model
 * searches for),
 * `toolChoice` is the model that picks a tool.
 *
 * In Zoom mode an owner may choose OpenRouter for the notes and summaries of
 * their meeting, and Zoom again (`notesBy` in the meeting's meta, flushed
 * with the meeting): `notesFor(meetingId)` and `summaryFor(meetingId)` are
 * asked before every run. Without the key there is nothing to choose.
 *
 * No silent fallback: a job that is Zoom's is never given to OpenRouter when
 * Zoom fails, and the other way round. Who writes is decided before the call,
 * from the deployment and the owner's choice; each writer calls its own
 * provider and nothing else. A failed call rejects with a code and the caller
 * treats it as a failed run (the notes there were are kept and the run is
 * tried again later; a summary request fails with the usual sentence).
 *
 * What each job is handed:
 *   notes    { provider, label, fullTranscript, maxInputChars?, generate(input, { meetingId }) }
 *   summary  { provider, maxInputChars?, summarize: null | ({ lines, signal }) => Promise<string> }
 *            (null: the summary is one more question to the model that answers)
 */
const ZOOM_JOBS = new Set(['notes', 'summary']);
const ZOOM_LABEL = 'Zoom AI Services';
const OPENROUTER_LABEL = 'OpenRouter';
// The transcript lines a Zoom job is given, in characters; the bytes that are
// sent are bounded again where they are sent (services/zoomNotes.js)
const ZOOM_INPUT_CHARS = 90000;

/** 'zoom' or 'openrouter' for one job in one mode. Anything unknown is OpenRouter's. */
function providerFor(job, mode) {
  return mode === 'zoom' && ZOOM_JOBS.has(job) ? 'zoom' : 'openrouter';
}

function createAiProvider({
  mode, zoomNotes = null, openrouter = null, notesModel,
  // (meetingId) => what an owner chose for that meeting: 'zoom', 'openrouter',
  // or anything else for "nothing chosen" (the meeting store's `notesBy`)
  choiceOf = () => null,
} = {}) {
  // Zoom mode with nothing to call Zoom with is a mistake in the wiring, and
  // is not answered by quietly using the other provider
  if (mode === 'zoom' && zoomNotes === null) throw new Error('Zoom mode needs the Zoom writer');
  const zoomMode = mode === 'zoom';
  const which = (job) => providerFor(job, zoomMode ? 'zoom' : 'openrouter');

  // Each writer calls its own provider and nothing else: who writes is decided
  // before the call (writerOf below), never after one failed
  const zoomWriter = zoomMode ? {
    provider: 'zoom',
    label: ZOOM_LABEL,
    // The summarizer keeps no notes so far: it reads the transcript each time
    fullTranscript: true,
    maxInputChars: ZOOM_INPUT_CHARS,
    generate: (input, context = {}) => zoomNotes.write({ meetingId: context.meetingId, lines: input.lines }),
  } : null;
  const modelWriter = {
    provider: 'openrouter',
    // Named in the log of a failed run only where there are two writers
    label: zoomMode ? OPENROUTER_LABEL : null,
    fullTranscript: false,
    // Through the module object, so tests can replace the model call
    // The profile is the meeting's mode (services/modes), given by the notes engine
    generate: (input, context = {}) => openrouter.generateLiveNotes({
      previous: input.previous, lines: input.lines, model: notesModel, ...(context?.profile && { profile: context.profile }),
    }),
  };
  const zoomSummary = zoomMode ? {
    provider: 'zoom',
    maxInputChars: ZOOM_INPUT_CHARS,
    summarize: ({ lines, signal }) => zoomNotes.recap({ lines, signal }),
  } : null;
  const modelSummary = { provider: 'openrouter', summarize: null };

  /**
   * Whether this meeting's notes and summaries are OpenRouter's: always
   * without the key; with it, only when an owner chose so for the meeting. A
   * choice that cannot be read is no choice.
   */
  function modelWrites(meetingId) {
    if (!zoomMode) return true;
    try {
      return choiceOf(meetingId) === 'openrouter';
    } catch {
      return false;
    }
  }

  const notes = zoomMode ? zoomWriter : modelWriter;
  const summary = zoomMode ? zoomSummary : modelSummary;

  return {
    mode: zoomMode ? 'zoom' : 'openrouter',
    providerFor: which,
    // What the deployment does when a meeting's owner chose nothing
    notes,
    summary,
    /** Whether a meeting's owner has two writers to choose from. */
    canChoose: zoomMode,
    /** Who writes this meeting's notes now. Asked before every run. */
    notesFor: (meetingId) => (modelWrites(meetingId) ? modelWriter : zoomWriter),
    /** Who writes a summary of this meeting from its transcript now. */
    summaryFor: (meetingId) => (modelWrites(meetingId) ? modelSummary : zoomSummary),
    /** The meeting's data is gone: what a provider remembers of it goes too. Never throws. */
    forget(meetingId) {
      try {
        if (zoomMode) zoomNotes.forget(meetingId);
      } catch {
        // Nothing to forget
      }
    },
    /** How many meetings a provider remembers something of (a count, for tests). */
    remembered: () => (zoomMode && typeof zoomNotes.size === 'function' ? zoomNotes.size() : 0),
    /** One line for the startup log, or null when there is nothing to say beyond what is printed anyway. */
    describe: () => (zoomMode ? 'AI provider: Zoom AI Services (notes, summaries); OpenRouter (answers, tool choice)' : null),
  };
}

let instance = null;

/** The provider switch the running server uses. */
function getAiProvider() {
  if (!instance) {
    // Required here, not at the top: tests build switches without config
    /* eslint-disable global-require */
    const config = require('../config');
    const openrouter = require('./openrouter');
    /* eslint-enable global-require */
    let zoomNotes = null;
    if (config.aiProvider === 'zoom') {
      /* eslint-disable global-require */
      const { createZoomAi } = require('./zoomAi');
      const { createZoomNotes } = require('./zoomNotes');
      /* eslint-enable global-require */
      // The key goes from the configuration to the one client and nowhere else
      zoomNotes = createZoomNotes({ zoomAi: createZoomAi({ key: config.zoomAiServicesKey }) });
    }
    instance = createAiProvider({
      mode: config.aiProvider,
      zoomNotes,
      openrouter,
      notesModel: config.notesModel,
      // What an owner chose for the meeting, kept with the meeting's data
      // eslint-disable-next-line global-require
      choiceOf: (meetingId) => require('../storage').getMeetingStore().getMeta(meetingId).notesBy,
    });
  }
  return instance;
}

module.exports = {
  createAiProvider, getAiProvider, providerFor, ZOOM_LABEL,
};
