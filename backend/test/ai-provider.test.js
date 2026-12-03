// Which provider does which job, decided in one place, and never OpenRouter
// in place of Zoom. Both providers are fakes: nothing here leaves the machine.
const { watchConsole } = require('./helpers');

const printed = watchConsole();

const test = require('node:test');
const assert = require('node:assert/strict');
const { createAiProvider, providerFor } = require('../src/services/aiProvider');

const WORDS = ['walrus', 'pomegranate'];
const LINES = ['Ana: The walrus launch is on the fourteenth.', 'Ben: I will order the pomegranate banners.'];
const NOTES = { summary: 'S.', decisions: [], actionItems: [] };

/** An OpenRouter that fails the test when anything of it is used. */
const forbiddenOpenRouter = () => {
  const used = [];
  return {
    used,
    module: new Proxy({}, {
      get: (target, name) => (...args) => {
        used.push(String(name));
        assert.fail(`OpenRouter was called (${String(name)}) with ${args.length} argument(s)`);
      },
    }),
  };
};
const codeOf = async (promise) => {
  try {
    await promise;
    return 'resolved';
  } catch (error) {
    return error.code;
  }
};

test('the table: notes and summaries are Zoom\'s in Zoom mode; answers and the tool choice are OpenRouter\'s in both', () => {
  assert.equal(providerFor('notes', 'zoom'), 'zoom');
  assert.equal(providerFor('summary', 'zoom'), 'zoom');
  assert.equal(providerFor('answer', 'zoom'), 'openrouter');
  assert.equal(providerFor('toolChoice', 'zoom'), 'openrouter');
  for (const job of ['notes', 'summary', 'answer', 'toolChoice']) assert.equal(providerFor(job, 'openrouter'), 'openrouter');
  for (const odd of ['Zoom', 'ZOOM', '', undefined, null, true]) assert.equal(providerFor('notes', odd), 'openrouter');
  assert.equal(providerFor('anything else', 'zoom'), 'openrouter');
});

test('OpenRouter mode: the notes are the model\'s, from the notes so far and the new lines, as before', async () => {
  const calls = [];
  const openrouter = { generateLiveNotes: async (input) => { calls.push(input); return NOTES; } };
  const provider = createAiProvider({ mode: 'openrouter', openrouter, notesModel: 'a/one:free' });
  assert.equal(provider.mode, 'openrouter');
  assert.equal(provider.notes.provider, 'openrouter');
  assert.equal(provider.notes.fullTranscript, false);
  assert.equal(provider.notes.maxInputChars, undefined);
  assert.equal(provider.notes.label, null);
  assert.equal(await provider.notes.generate({ previous: null, lines: LINES }, { meetingId: 'M==' }), NOTES);
  assert.deepEqual(calls, [{ previous: null, lines: LINES, model: 'a/one:free' }]);
  // The summary is one more question to the model that answers
  assert.deepEqual(provider.summary, { provider: 'openrouter', summarize: null });
  assert.equal(provider.describe(), null);
  provider.forget('M==');
});

test('OpenRouter mode: a replaced model call is the one that is used', async () => {
  const openrouter = { generateLiveNotes: async () => ({ summary: 'first' }) };
  const provider = createAiProvider({ mode: 'openrouter', openrouter });
  openrouter.generateLiveNotes = async () => ({ summary: 'second' });
  assert.deepEqual(await provider.notes.generate({ previous: null, lines: LINES }), { summary: 'second' });
});

test('Zoom mode: the notes and the recap are Zoom\'s, and OpenRouter is not touched', async () => {
  const openrouter = forbiddenOpenRouter();
  const asked = [];
  const zoomNotes = {
    write: async (input) => { asked.push(['write', input]); return NOTES; },
    recap: async (input) => { asked.push(['recap', input]); return 'A recap.'; },
    forget: (meetingId) => asked.push(['forget', meetingId]),
  };
  const provider = createAiProvider({ mode: 'zoom', zoomNotes, openrouter: openrouter.module, notesModel: 'a/one:free' });
  assert.equal(provider.mode, 'zoom');
  assert.equal(provider.notes.provider, 'zoom');
  assert.equal(provider.notes.label, 'Zoom AI Services');
  assert.equal(provider.notes.fullTranscript, true);
  assert.equal(provider.notes.maxInputChars, 90000);
  assert.equal(provider.summary.provider, 'zoom');
  assert.equal(provider.summary.maxInputChars, 90000);
  assert.equal(provider.providerFor('answer'), 'openrouter');

  assert.equal(await provider.notes.generate({ previous: { summary: 'old walrus' }, lines: LINES }, { meetingId: 'M==' }), NOTES);
  const signal = new AbortController().signal;
  assert.equal(await provider.summary.summarize({ lines: LINES, signal }), 'A recap.');
  provider.forget('M==');
  // The notes so far are not sent: the summarizer reads the transcript
  assert.deepEqual(asked, [['write', { meetingId: 'M==', lines: LINES }], ['recap', { lines: LINES, signal }], ['forget', 'M==']]);
  assert.deepEqual(openrouter.used, []);
  assert.equal(provider.describe(), 'AI provider: Zoom AI Services (notes, summaries); OpenRouter (answers, tool choice)');
});

test('Zoom mode: when Zoom fails the job fails, and OpenRouter is never asked in its place', async () => {
  const openrouter = forbiddenOpenRouter();
  for (const code of ['unauthorized', 'forbidden', 'rate_limited', 'bad_request', 'unreachable', 'timeout', 'bad_response', 'no_transcript', 'error']) {
    const failing = async () => { throw Object.assign(new Error(code), { code }); };
    const provider = createAiProvider({
      mode: 'zoom', zoomNotes: { write: failing, recap: failing, forget() {} }, openrouter: openrouter.module, notesModel: 'a/one:free',
    });
    assert.equal(await codeOf(provider.notes.generate({ previous: null, lines: LINES }, { meetingId: 'M==' })), code);
    assert.equal(await codeOf(provider.summary.summarize({ lines: LINES })), code);
  }
  assert.deepEqual(openrouter.used, []);
});

test('Zoom mode with nothing to call Zoom with is refused, not quietly given to OpenRouter', () => {
  assert.throws(() => createAiProvider({ mode: 'zoom', zoomNotes: null, openrouter: {} }), /Zoom mode needs the Zoom writer/);
  assert.throws(() => createAiProvider({ mode: 'zoom', openrouter: {} }));
});

test('nothing printed a word of the transcript', () => {
  printed.restore();
  for (const word of WORDS) assert.equal(printed.text().includes(word), false);
});
