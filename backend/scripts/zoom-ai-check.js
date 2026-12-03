#!/usr/bin/env node
/**
 * Asks Zoom AI Services two things with the deployment's key and prints how
 * each call ended: the Summarizer (a made-up six-line conversation) and the
 * Decisions API (one made-up sentence). For each it tries the two ways the
 * documentation names of sending the key.
 *
 *   docker-compose exec backend node scripts/zoom-ai-check.js
 *
 * Printed: the HTTP status, the model's id, and the form of the answer (field
 * names, types, lengths). Never the key. No meeting content is sent: the
 * input is the fixed text below.
 */
const KEY = process.env.ZOOM_AI_SERVICES_KEY;
const BASE = 'https://api.zoom.us/v2';
const TIMEOUT_MS = 30000;

const CONVERSATION = [
  'Alice: Let us decide the launch date for the pricing page.',
  'Bob: Engineering can be ready by the fourteenth.',
  'Alice: Then we launch on the fourteenth. That is decided.',
  'Bob: I will write the announcement by Friday.',
  'Carol: I will check the numbers with finance, no date yet.',
  'Alice: Good. Next topic.',
].join('\n');

/** The form of a value: key names, types and lengths, never a value. */
function shapeOf(value, depth = 0) {
  if (value === null) return 'null';
  if (typeof value === 'string') return `string(${value.length})`;
  if (typeof value !== 'object') return typeof value;
  if (depth >= 6) return Array.isArray(value) ? 'array' : 'object';
  if (Array.isArray(value)) return { array: value.length, of: value.length > 0 ? shapeOf(value[0], depth + 1) : null };
  const shape = {};
  for (const [key, inner] of Object.entries(value).slice(0, 40)) {
    if (/^[A-Za-z0-9_.-]{1,60}$/.test(key)) shape[key] = shapeOf(inner, depth + 1);
  }
  return shape;
}

const scrub = (text) => String(text).split(KEY).join('[key]').replace(/[^\x20-\x7E]/g, ' ').slice(0, 300);

async function ask(name, path, headers, body) {
  const started = Date.now();
  try {
    const response = await fetch(`${BASE}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const text = await response.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const line = { call: name, status: response.status, ms: Date.now() - started };
    if (response.ok && parsed) {
      line.model = typeof parsed.model === 'string' && /^[A-Za-z0-9_.:-]{1,60}$/.test(parsed.model) ? parsed.model : null;
      line.shape = shapeOf(parsed);
      // The input was made up here, so what was written about it holds nothing private
      if (parsed.result) line.result = parsed.result;
      if (parsed.answers) line.answers = parsed.answers;
      if (parsed.usage) line.usage = parsed.usage;
    } else {
      line.said = scrub(text);
      const retry = response.headers.get('retry-after');
      if (retry) line.retryAfter = scrub(retry);
    }
    console.log(JSON.stringify(line, null, 1));
  } catch (error) {
    console.log(JSON.stringify({ call: name, failed: error && error.name ? error.name : 'error', ms: Date.now() - started }));
  }
}

async function main() {
  if (typeof KEY !== 'string' || !/^[\x21-\x7E]{20,4000}$/.test(KEY)) {
    console.log('ZOOM_AI_SERVICES_KEY is not set, or not in a form that can be sent.');
    process.exitCode = 1;
    return;
  }
  console.log(`Key: set (${KEY.length} characters, ${KEY.split('.').length === 3 ? 'three dot-separated parts like a JWT' : 'not shaped like a JWT'}).`);
  const ways = { 'x-api-key': { 'x-api-key': KEY }, bearer: { Authorization: `Bearer ${KEY}` } };
  for (const [way, headers] of Object.entries(ways)) {
    await ask(`summarizer full_summary (${way})`, '/aiservices/summarizer/summarize', headers, {
      input: { text: CONVERSATION }, config: { task: 'full_summary', language: 'en-US' },
    });
    await ask(`decisions (${way})`, '/aiservices/decisions/decide', headers, {
      input: 'Then we launch on the fourteenth. That is decided.',
      questions: [
        { name: 'is_decision', type: 'predicate', instructions: 'The text states a decision that a group has made.' },
        { name: 'tool', type: 'choice', instructions: 'Which kind of statement is this?', choices: [{ value: 'decision' }, { value: 'question' }, { value: 'small_talk' }] },
      ],
    });
  }
}

main().catch(() => {
  console.log('The check itself failed.');
  process.exitCode = 1;
});
