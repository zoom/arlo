// The script that measures which model fills each mode's notes, with a fake
// model: nothing leaves the machine.
const test = require('node:test');
const assert = require('node:assert/strict');
const { main, readFlags, TRANSCRIPTS } = require('../scripts/modes-eval');
const { MODES } = require('../src/services/modes');
const { validNotes } = require('../src/services/notesEngine');

const SECRET = 'what a model wrote';
/** An answer with every section of the profile filled, except those named. */
const answerFor = (profile, { without = [] } = {}) => Object.fromEntries(profile.sections
  .filter((one) => !without.includes(one.key))
  .map((one) => [one.key, one.kind === 'text' ? SECRET : [SECRET]]));

function run({ argv = [], generate, config = { aiEnabled: true, allowedOpenRouterModels: ['a/one:free', 'b/two:free'] } }) {
  const lines = [];
  const calls = [];
  return main({
    argv,
    config,
    profiles: MODES,
    generate: async (input) => { calls.push(input); return generate(input, calls.length); },
    validNotes,
    log: (line) => lines.push(line),
    wait: async () => {},
    now: () => 0,
  }).then((code) => ({ code, text: lines.join('\n'), calls }));
}

test('every vertical mode has a made-up meeting, and general has none', () => {
  assert.deepEqual(Object.keys(TRANSCRIPTS).sort(), MODES.map((one) => one.id).filter((id) => id !== 'general').sort());
  for (const lines of Object.values(TRANSCRIPTS)) assert.ok(lines.length >= 15 && lines.every((line) => /^[^:]+: \S/.test(line)));
});

test('a model that fills every section passes; each is asked alone, twice per mode, the second time with the notes so far', async () => {
  const { code, text, calls } = await run({ argv: ['--models', 'a/one:free', '--modes', 'sales,legal'], generate: (input) => answerFor(input.profile) });
  assert.equal(code, 0);
  assert.equal(calls.length, 4);
  assert.ok(calls.every((call) => call.fallback === false && call.model === 'a/one:free'));
  assert.equal(calls[0].previous, null);
  assert.deepEqual(Object.keys(calls[1].previous), MODES.find((one) => one.id === 'sales').sections.map((one) => one.key));
  assert.equal(calls[0].lines.length + calls[1].lines.length, TRANSCRIPTS.sales.length);
  assert.match(text, /a\/one:free: 2 of 2 modes ok/);
  assert.equal(text.includes(SECRET), false, 'nothing a model wrote is printed');
});

test('a thin answer, a lost section and a failure are each said, and the exit code is 1', async () => {
  const thin = await run({ argv: ['--models', 'a/one:free', '--modes', 'sales'], generate: (input) => answerFor(input.profile, { without: ['needs', 'buying'] }) });
  assert.equal(thin.code, 1);
  assert.match(thin.text, /sales\s+a\/one:free\s+4\/6\s+4\/6\s+0\s+0\.0\s+thin/);

  const lost = await run({ argv: ['--models', 'a/one:free', '--modes', 'sales'], generate: (input, n) => answerFor(input.profile, { without: n === 2 ? ['needs'] : [] }) });
  assert.equal(lost.code, 1);
  assert.match(lost.text, /6\/6\s+5\/6\s+1 /);

  const failed = await run({
    argv: ['--models', 'a/one:free', '--modes', 'sales'],
    generate: () => { throw Object.assign(new Error(`quoted: ${SECRET}`), { code: 'rate_limited' }); },
  });
  assert.equal(failed.code, 1);
  assert.match(failed.text, /failed \(rate_limited\)/);
  assert.equal(failed.text.includes(SECRET), false);

  const notJson = await run({ argv: ['--models', 'a/one:free', '--modes', 'sales'], generate: () => 'text' });
  assert.match(notJson.text, /failed \(bad_answer\)/);
});

test('nothing is asked without AI, without an allowed model, without a mode or with arguments it does not know', async () => {
  const generate = () => ({});
  for (const options of [
    { config: { aiEnabled: false, allowedOpenRouterModels: ['a/one:free'] } },
    { argv: ['--models', 'c/other'] },
    { argv: ['--modes', 'general'] },
    { argv: ['--verbose'] },
    { argv: ['--delay-ms', '-1'] },
  ]) {
    const { code, calls } = await run({ generate, ...options });
    assert.equal(code, 1);
    assert.equal(calls.length, 0);
  }
  assert.deepEqual(readFlags(['--delay-ms', '0']), { models: null, modes: null, delayMs: 0 });
});
