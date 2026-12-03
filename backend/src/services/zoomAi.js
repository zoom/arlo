/**
 * Zoom AI Services as Arlo calls them, with the deployment's one key
 * (ZOOM_AI_SERVICES_KEY):
 *
 *   summarize(text, { task, language, signal })
 *     -> { ok: true, task, text } | { ok: false, code, retryAfterSeconds? }
 *   decide(input, questions, { model, signal })
 *     -> { ok: true, answers } | { ok: false, code, retryAfterSeconds? }
 *
 * Neither ever throws. The codes: `unauthorized` (401, or no key), `forbidden`
 * (403), `rate_limited` (429; `retryAfterSeconds` is Retry-After as whole
 * seconds from 1 to 3600, or null when it was not sent that way),
 * `bad_request` (what was to be sent is not something Zoom takes, or any
 * other 4xx), `unreachable` (no answer, or a 5xx), `timeout` (20 seconds),
 * `aborted` (the caller's signal), `bad_response` (an answer that is too
 * long, not JSON, or not of the form below).
 *
 * The key is a secret. It is sent in `x-api-key` to https://api.zoom.us and
 * nowhere else, no redirect is followed, and it is in no log line, error or
 * result. What is sent (a meeting's transcript) and what Zoom answers are
 * customer content: nothing of either is logged here, at any level, and an
 * error's own message is never passed on. What Zoom says with an error is
 * not read.
 *
 * What Zoom answers is untrusted. Only known fields are read, with their
 * types and sizes checked:
 *   - a summary: `result[task]`, a string of 1 to 100000 characters. It is
 *     Markdown that a model wrote from what people said; whoever shows it
 *     rebuilds it as plain text (lib/zoomSummary.js);
 *   - decisions: `answers`, at most one per question asked, each rebuilt as
 *     { type: 'predicate', name, probability } (a number from 0 to 1),
 *     { type: 'choice', name, choice, probabilities: [{ value, probability }] }
 *     (values that were offered only), or { type: 'refusal', name }. An answer
 *     that is none of these, or to a question that was not asked, is dropped.
 *
 * This file reads no configuration: the key is given to createZoomAi
 * (services/aiProvider.js does that for the running server), and `fetch` and
 * the limits are passed in so tests run without a network and without waiting.
 */
const API_ORIGIN = 'https://api.zoom.us';
const SUMMARIZE_URL = `${API_ORIGIN}/v2/aiservices/summarizer/summarize`;
const DECIDE_URL = `${API_ORIGIN}/v2/aiservices/decisions/decide`;

const CALL_TIMEOUT_MS = 20000;
const MAX_ANSWER_BYTES = 512 * 1024;
// Zoom's documented input limit for the summarizer (read 2026-11-25)
const MAX_SUMMARY_INPUT_BYTES = 96 * 1024;
const MAX_SUMMARY_CHARS = 100000;
const MAX_DECIDE_INPUT_CHARS = 20000;
const MAX_QUESTIONS = 10;
const MAX_INSTRUCTIONS_CHARS = 2000;
const MAX_CHOICES = 60;
const MAX_VALUE_CHARS = 100;
const MAX_DESCRIPTION_CHARS = 1000;
const MAX_ANSWERS_READ = 100;
const MAX_RETRY_AFTER_SECONDS = 3600;

const KEY = /^[\x21-\x7E]{20,4000}$/;
const TASKS = new Set(['full_summary', 'recap', 'action_items', 'summary']);
const MODELS = new Set(['zoom-decisions', 'zoom-decisions-pro']);
const LANGUAGE = /^[a-z]{2,3}(?:-[A-Z]{2})?$/;
const QUESTION_NAME = /^[A-Za-z0-9_]{1,60}$/;

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const isProbability = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
const failed = (code, more) => ({ ok: false, code, ...more });

/**
 * ZOOM_AI_SERVICES_KEY as it is used, or null: { key, known }. 20 to 4000
 * visible ASCII characters (nothing that could end a header line). Never
 * trimmed or repaired: a value that is set and not accepted is ignored by the
 * caller with one warning that does not print it.
 */
function readZoomAiKey(raw) {
  if (raw === undefined || raw === null || raw === '') return { key: null, known: true };
  if (typeof raw !== 'string' || !KEY.test(raw)) return { key: null, known: false };
  return { key: raw, known: true };
}

/** The body as text, or null when it is longer than `max` bytes. */
async function readBounded(response, max) {
  const declared = Number(response.headers && typeof response.headers.get === 'function' ? response.headers.get('content-length') : NaN);
  if (Number.isFinite(declared) && declared > max) return null;
  const reader = response.body && typeof response.body.getReader === 'function' ? response.body.getReader() : null;
  if (!reader) {
    const text = await response.text();
    return Buffer.byteLength(text, 'utf8') > max ? null : text;
  }
  const chunks = [];
  let size = 0;
  for (;;) {
    // eslint-disable-next-line no-await-in-loop
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      // Not read to its end: whatever is still on its way is dropped
      reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

function discard(response) {
  try {
    if (response && response.body && typeof response.body.cancel === 'function') response.body.cancel().catch(() => {});
  } catch {
    // Not reading an answer is best effort
  }
}

/** Retry-After as whole seconds (1 to an hour), or null when it is not written as a plain number. */
function retryAfterOf(response) {
  let raw = null;
  try {
    raw = response.headers && typeof response.headers.get === 'function' ? response.headers.get('retry-after') : null;
  } catch {
    raw = null;
  }
  if (typeof raw !== 'string' || !/^[1-9][0-9]{0,8}$/.test(raw)) return null;
  return Math.min(Number(raw), MAX_RETRY_AFTER_SECONDS);
}

/** One question rebuilt from its known fields, or null when it is not one Zoom takes. */
function readQuestion(raw) {
  if (!isPlainObject(raw) || typeof raw.name !== 'string' || !QUESTION_NAME.test(raw.name)) return null;
  if (typeof raw.instructions !== 'string' || raw.instructions.trim().length === 0 || raw.instructions.length > MAX_INSTRUCTIONS_CHARS) return null;
  if (raw.type === 'predicate') return { name: raw.name, type: 'predicate', instructions: raw.instructions };
  if (raw.type !== 'choice' || !Array.isArray(raw.choices) || raw.choices.length < 2 || raw.choices.length > MAX_CHOICES) return null;
  const choices = [];
  const values = new Set();
  for (const one of raw.choices) {
    if (!isPlainObject(one) || typeof one.value !== 'string' || one.value.length === 0 || one.value.length > MAX_VALUE_CHARS || values.has(one.value)) return null;
    values.add(one.value);
    if (one.description === undefined) choices.push({ value: one.value });
    else if (typeof one.description === 'string' && one.description.length > 0 && one.description.length <= MAX_DESCRIPTION_CHARS) {
      choices.push({ value: one.value, description: one.description });
    } else return null;
  }
  return {
    name: raw.name, type: 'choice', instructions: raw.instructions, choices,
  };
}

/** The questions rebuilt, or null: 1 to 10, each with a name of its own. */
function readQuestions(raw) {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_QUESTIONS) return null;
  const questions = raw.map(readQuestion);
  if (questions.includes(null)) return null;
  return new Set(questions.map((question) => question.name)).size === questions.length ? questions : null;
}

/** Zoom's answers rebuilt: at most one per question asked, known fields only. */
function readAnswers(raw, questions) {
  const asked = new Map(questions.map((question) => [question.name, question]));
  const answers = [];
  const seen = new Set();
  for (const one of raw.slice(0, MAX_ANSWERS_READ)) {
    if (!isPlainObject(one) || !hasOwn(one, 'name') || typeof one.name !== 'string' || !asked.has(one.name) || seen.has(one.name)) continue;
    const question = asked.get(one.name);
    const type = hasOwn(one, 'type') ? one.type : null;
    if (type === 'refusal') {
      answers.push({ type: 'refusal', name: one.name });
    } else if (type === 'predicate' && question.type === 'predicate' && hasOwn(one, 'probability') && isProbability(one.probability)) {
      answers.push({ type: 'predicate', name: one.name, probability: one.probability });
    } else if (type === 'choice' && question.type === 'choice' && hasOwn(one, 'choice') && typeof one.choice === 'string') {
      const offered = new Set(question.choices.map((choice) => choice.value));
      if (!offered.has(one.choice)) continue;
      const listed = new Set();
      const probabilities = [];
      for (const entry of (hasOwn(one, 'probabilities') && Array.isArray(one.probabilities) ? one.probabilities.slice(0, MAX_CHOICES) : [])) {
        if (!isPlainObject(entry) || typeof entry.value !== 'string' || !offered.has(entry.value) || listed.has(entry.value) || !isProbability(entry.probability)) continue;
        listed.add(entry.value);
        probabilities.push({ value: entry.value, probability: entry.probability });
      }
      answers.push({
        type: 'choice', name: one.name, choice: one.choice, probabilities,
      });
    } else continue;
    seen.add(one.name);
  }
  return answers;
}

function createZoomAi({
  key,
  fetch: fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = CALL_TIMEOUT_MS,
  maxBytes = MAX_ANSWER_BYTES,
} = {}) {
  const apiKey = readZoomAiKey(key).key;

  /**
   * One POST of JSON to one of the two addresses: { ok: true, data } (the
   * parsed body of a 200) or { ok: false, code, retryAfterSeconds? }.
   */
  async function post(url, body, signal) {
    if (apiKey === null) return failed('unauthorized');
    const stopped = () => signal !== undefined && signal !== null && signal.aborted === true;
    if (stopped()) return failed('aborted');
    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, timeoutMs);
    const stop = () => controller.abort();
    if (signal && typeof signal.addEventListener === 'function') signal.addEventListener('abort', stop, { once: true });
    let response = null;
    try {
      response = await fetchImpl(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify(body),
        redirect: 'error',
        signal: controller.signal,
      });
      const { status } = response;
      if (status !== 200) {
        // What Zoom says with an error is not read
        discard(response);
        if (status === 401) return failed('unauthorized');
        if (status === 403) return failed('forbidden');
        if (status === 429) return failed('rate_limited', { retryAfterSeconds: retryAfterOf(response) });
        if (status >= 400 && status <= 499) return failed('bad_request');
        if (status >= 500 && status <= 599) return failed('unreachable');
        return failed('bad_response');
      }
      const text = await readBounded(response, maxBytes);
      if (text === null) return failed('bad_response');
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        // The parser's own message quotes the answer: it is not kept
        return failed('bad_response');
      }
      return isPlainObject(data) ? { ok: true, data } : failed('bad_response');
    } catch {
      // The error itself is not looked at or passed on: it can quote the request
      discard(response);
      if (timedOut) return failed('timeout');
      if (stopped()) return failed('aborted');
      return failed('unreachable');
    } finally {
      clearTimeout(timer);
      if (signal && typeof signal.removeEventListener === 'function') signal.removeEventListener('abort', stop);
    }
  }

  /** A summary of `text` (a transcript as "Name: text" lines). */
  async function summarize(text, { task = 'full_summary', language = 'en-US', signal } = {}) {
    if (apiKey === null) return failed('unauthorized');
    if (typeof text !== 'string' || text.trim().length === 0 || Buffer.byteLength(text, 'utf8') > MAX_SUMMARY_INPUT_BYTES) return failed('bad_request');
    if (typeof task !== 'string' || !TASKS.has(task) || typeof language !== 'string' || !LANGUAGE.test(language)) return failed('bad_request');
    const answer = await post(SUMMARIZE_URL, { input: { text }, config: { task, language } }, signal);
    if (!answer.ok) return answer;
    const { data } = answer;
    // An answer that says it did another task is not the one that was asked for
    if (hasOwn(data, 'task') && data.task !== task) return failed('bad_response');
    if (!hasOwn(data, 'result') || !isPlainObject(data.result) || !hasOwn(data.result, task)) return failed('bad_response');
    const written = data.result[task];
    if (typeof written !== 'string' || written.trim().length === 0 || written.length > MAX_SUMMARY_CHARS) return failed('bad_response');
    return { ok: true, task, text: written };
  }

  /** Zoom's answers to 1 to 10 questions about `input` (a string). */
  async function decide(input, questions, { model, signal } = {}) {
    if (apiKey === null) return failed('unauthorized');
    if (typeof input !== 'string' || input.trim().length === 0 || input.length > MAX_DECIDE_INPUT_CHARS) return failed('bad_request');
    const asked = readQuestions(questions);
    if (asked === null) return failed('bad_request');
    if (model !== undefined && (typeof model !== 'string' || !MODELS.has(model))) return failed('bad_request');
    const body = { input, questions: asked };
    if (model !== undefined) body.model = model;
    const answer = await post(DECIDE_URL, body, signal);
    if (!answer.ok) return answer;
    if (!hasOwn(answer.data, 'answers') || !Array.isArray(answer.data.answers)) return failed('bad_response');
    return { ok: true, answers: readAnswers(answer.data.answers, asked) };
  }

  return { summarize, decide, available: apiKey !== null };
}

module.exports = {
  createZoomAi, readZoomAiKey, API_ORIGIN, SUMMARIZE_URL, DECIDE_URL, CALL_TIMEOUT_MS, MAX_SUMMARY_INPUT_BYTES,
};
