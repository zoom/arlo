/**
 * A meeting's notes and a recap as Zoom AI Services write them (the
 * deployment runs in Zoom mode, services/aiProvider.js):
 *
 *   write({ meetingId, lines })  -> Promise<{ summary, decisions, actionItems }>
 *   recap({ lines, signal })     -> Promise<string>
 *   forget(meetingId)            the meeting's data is gone
 *
 * Both reject with an error whose message is its code and nothing else
 * (`rate_limited` also carries `retryAfterSeconds`): the summarizer's code
 * (services/zoomAi.js), `no_transcript` when there is nothing to send,
 * `bad_response` when the answer holds nothing that can be taken. Nothing
 * here falls back to another provider: a run that fails has failed, and the
 * caller treats it as it treats any failed run.
 *
 * The notes. Zoom's summarizer has no "notes so far", so every run sends the
 * meeting's transcript as it is: "Name: text" lines, the newest 90 KB, cut at
 * a line. The task is `full_summary`, and the notes document is rebuilt from
 * its Markdown (lib/zoomSummary.js) in the shape the notes always had:
 *   summary      the "# Recap" paragraph (at most 1500 characters); when there
 *                is none, the text of the "# Summary" paragraphs;
 *   actionItems  each list line under "# Action Items" (at most 30, 300
 *                characters each), `owner` the person in bold above it or null;
 *   decisions    the summarizer writes none. The candidates are the sentences
 *                of the "# Summary" paragraphs, the first 10, each at most 300
 *                characters. Each is put to the Decisions API on its own with
 *                one predicate, at most 3 calls at a time, 20 seconds for all
 *                of them together. A sentence is a decision at a probability
 *                of 0.8 or more. A call that fails, is refused or is not
 *                answered in time is "not a decision": the notes are written
 *                without it. When Zoom limits the rate or refuses the key,
 *                the sentences not asked yet are not asked in this run.
 * Everything else in the answer is dropped.
 *
 * A sentence that was graded in an earlier run of the same meeting is not
 * graded again: per meeting, a memory of sha256(sentence) -> decision or not
 * (at most 2000, never the sentence itself). It goes with the meeting's data
 * (forget(), called by the meeting lifecycle). A grading that failed is not
 * remembered, so it is asked again when the sentence comes back.
 *
 * The transcript and what Zoom answers are customer content: nothing is
 * logged here.
 */
const crypto = require('node:crypto');
const { readFullSummary, plainFromMarkdown, sentencesOf } = require('../lib/zoomSummary');
const { cutText } = require('../lib/notesText');

// Under Zoom's limit of 96 KB for the summarizer's input
const MAX_TRANSCRIPT_BYTES = 90000;
const MAX_ID_CHARS = 256;
const MAX_SUMMARY_CHARS = 1500;
const MAX_RECAP_CHARS = 4000;
const MAX_CANDIDATES = 10;
const MAX_CANDIDATE_CHARS = 300;
const MAX_GRADED_PER_MEETING = 2000;
const DECISION_AT = 0.8;
const GRADE_LIMIT_MS = 20000;
const CODE = /^[a-z_]{1,40}$/;
// After these nothing more is asked in the same run: the next call would end the same way
const STOPS_GRADING = new Set(['rate_limited', 'unauthorized', 'forbidden']);

const DECISION_QUESTION = Object.freeze({
  name: 'is_decision',
  type: 'predicate',
  instructions: 'The text states a decision that the people in the meeting made.',
});

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isMeetingId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
/** An error that says its code and nothing else: a message could quote a meeting. */
const fail = (code, more) => Object.assign(new Error(code), { code }, more);
const hashOf = (sentence) => crypto.createHash('sha256').update(sentence, 'utf8').digest('hex');

/**
 * Transcript lines as the text that is sent: one line each (a line break
 * inside one is a space), the newest kept whole within `maxBytes` of UTF-8.
 * '' when there is nothing, or the newest line alone is longer than that.
 */
function transcriptText(lines, maxBytes = MAX_TRANSCRIPT_BYTES) {
  if (!Array.isArray(lines)) return '';
  const kept = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (typeof lines[i] !== 'string') continue;
    const line = lines[i].replace(/\s+/g, ' ').trim();
    if (line.length === 0) continue;
    const size = Buffer.byteLength(line, 'utf8') + (kept.length > 0 ? 1 : 0); // 1 = the line break
    if (used + size > maxBytes) break;
    used += size;
    kept.unshift(line);
  }
  return kept.join('\n');
}

function createZoomNotes({
  zoomAi,
  maxMeetings = 5000,
  concurrency = 3,
  gradeLimitMs = GRADE_LIMIT_MS,
} = {}) {
  // meetingId -> Map(sha256 of a sentence -> whether it is a decision)
  const graded = new Map();

  const forget = (meetingId) => { graded.delete(meetingId); };

  function memoryOf(meetingId) {
    let memory = graded.get(meetingId);
    if (!memory) {
      // A backstop only: a meeting normally leaves through forget()
      if (graded.size >= maxMeetings) graded.delete(graded.keys().next().value);
      memory = new Map();
      graded.set(meetingId, memory);
    }
    return memory;
  }

  /** One summarizer call: the text Zoom wrote, or a rejection with a code. */
  async function summarized(text, options) {
    let result;
    try {
      result = await zoomAi.summarize(text, options);
    } catch {
      throw fail('error');
    }
    if (!isPlainObject(result)) throw fail('error');
    if (result.ok === true) {
      if (typeof result.text !== 'string') throw fail('bad_response');
      return result.text;
    }
    const code = typeof result.code === 'string' && CODE.test(result.code) ? result.code : 'error';
    throw code === 'rate_limited'
      ? fail(code, { retryAfterSeconds: Number.isSafeInteger(result.retryAfterSeconds) ? result.retryAfterSeconds : null })
      : fail(code);
  }

  /**
   * One sentence put to the Decisions API: true or false when Zoom answered
   * (a refusal is false), or a code when it did not.
   */
  async function gradeOne(sentence, signal) {
    let result;
    try {
      result = await zoomAi.decide(sentence, [DECISION_QUESTION], { signal });
    } catch {
      return 'error';
    }
    if (!isPlainObject(result) || result.ok !== true || !Array.isArray(result.answers)) {
      return isPlainObject(result) && typeof result.code === 'string' && CODE.test(result.code) ? result.code : 'error';
    }
    const answer = result.answers.find((one) => isPlainObject(one) && one.name === DECISION_QUESTION.name);
    if (!isPlainObject(answer)) return 'error';
    if (answer.type === 'refusal') return false;
    if (answer.type !== 'predicate' || typeof answer.probability !== 'number' || !Number.isFinite(answer.probability)) return 'error';
    return answer.probability >= DECISION_AT;
  }

  /** Which of the candidates are decisions, in their order. Never rejects. */
  async function decisionsAmong(memory, candidates) {
    const verdicts = new Map();
    const toAsk = [];
    for (const sentence of candidates) {
      const hash = hashOf(sentence);
      if (memory.has(hash)) verdicts.set(sentence, memory.get(hash));
      else toAsk.push({ sentence, hash });
    }
    if (toAsk.length > 0) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), gradeLimitMs);
      let stopped = false;
      let next = 0;
      const worker = async () => {
        while (next < toAsk.length && !stopped && !controller.signal.aborted) {
          const { sentence, hash } = toAsk[next];
          next += 1;
          // eslint-disable-next-line no-await-in-loop
          const verdict = await gradeOne(sentence, controller.signal);
          if (typeof verdict === 'boolean') {
            verdicts.set(sentence, verdict);
            // Into the memory this run began with: when the meeting was
            // flushed meanwhile, that memory is nobody's any more
            if (memory.size >= MAX_GRADED_PER_MEETING) memory.delete(memory.keys().next().value);
            memory.set(hash, verdict);
          } else if (STOPS_GRADING.has(verdict)) {
            stopped = true;
          }
        }
      };
      try {
        await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, toAsk.length)) }, worker));
      } finally {
        clearTimeout(timer);
      }
    }
    return candidates.filter((sentence) => verdicts.get(sentence) === true);
  }

  /** The notes document from the meeting's transcript lines. */
  async function write({ meetingId, lines } = {}) {
    const text = isMeetingId(meetingId) ? transcriptText(lines) : '';
    if (text.length === 0) throw fail('no_transcript');
    // The memory is taken before Zoom is asked: a meeting flushed while Zoom
    // worked is told by its memory no longer being this one, and then nothing
    // more of it is sent anywhere and no memory is made for it again
    const memory = memoryOf(meetingId);
    const read = readFullSummary(await summarized(text, { task: 'full_summary' }));
    if (graded.get(meetingId) !== memory) throw fail('forgotten');
    if (read === null) throw fail('bad_response');

    const candidates = [];
    for (const topic of read.topics) {
      for (const sentence of sentencesOf(topic.text)) {
        const candidate = cutText(sentence, MAX_CANDIDATE_CHARS);
        if (candidates.length < MAX_CANDIDATES && !candidates.includes(candidate)) candidates.push(candidate);
      }
    }
    const decisions = candidates.length > 0 ? await decisionsAmong(memory, candidates) : [];
    const summary = read.recap.length > 0
      ? read.recap
      : cutText(read.topics.map((topic) => topic.text).join(' '), MAX_SUMMARY_CHARS);
    return { summary, decisions, actionItems: read.actionItems.map((item) => ({ text: item.text, owner: item.owner })) };
  }

  /** A recap of the transcript as one plain paragraph. */
  async function recap({ lines, signal } = {}) {
    const text = transcriptText(lines);
    if (text.length === 0) throw fail('no_transcript');
    const plain = plainFromMarkdown(await summarized(text, { task: 'recap', signal }), MAX_RECAP_CHARS);
    if (plain.length === 0) throw fail('bad_response');
    return plain;
  }

  return {
    write,
    recap,
    forget,
    size: () => graded.size,
    /** The hashes remembered for a meeting, or null (tests). */
    peek: (meetingId) => (graded.has(meetingId) ? [...graded.get(meetingId).keys()] : null),
  };
}

module.exports = {
  createZoomNotes, transcriptText, DECISION_QUESTION, MAX_TRANSCRIPT_BYTES,
};
