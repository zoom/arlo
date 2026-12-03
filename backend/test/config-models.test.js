// OPENROUTER_MODELS: a deployment brings its own models. Free ones (":free")
// work without a key; any other model is a paid one and is taken only with
// OPENROUTER_API_KEY. The key is never printed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const KEY = 'sk-or-v1-made-up-key-0123456789';
function configFor(extra) {
  const script = `
    require(${JSON.stringify(path.join(__dirname, 'helpers.js'))}).setTestEnv(${JSON.stringify(extra)});
    const warnings = [];
    console.warn = (line) => warnings.push(String(line));
    const config = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'config.js'))});
    process.stdout.write(JSON.stringify({
      allowed: config.allowedOpenRouterModels, def: config.defaultModel, notes: config.notesModel, agent: config.agentModel, warnings,
    }));
  `;
  const env = { ...process.env };
  for (const name of ['OPENROUTER_MODELS', 'OPENROUTER_API_KEY', 'DEFAULT_MODEL', 'FALLBACK_MODEL', 'NOTES_MODEL', 'AGENT_MODEL']) delete env[name];
  const run = spawnSync(process.execPath, ['-e', script], { env, encoding: 'utf8' });
  return { status: run.status, out: run.status === 0 ? JSON.parse(run.stdout) : null, text: `${run.stdout}\n${run.stderr}` };
}

test('nothing set: the four free models, as before', () => {
  const { out } = configFor({});
  assert.equal(out.allowed.length, 4);
  assert.ok(out.allowed.every((model) => model.endsWith(':free')));
  assert.deepEqual(out.warnings, []);
});

test('with a key, a paid model is taken like any other, in the order given, and can be the default, the notes model and the agent model', () => {
  const { out, text } = configFor({
    OPENROUTER_API_KEY: KEY,
    OPENROUTER_MODELS: 'google/gemini-2.5-flash-lite, a/one:free ,openai/gpt-x.1-mini,google/gemini-2.5-flash-lite',
    DEFAULT_MODEL: 'google/gemini-2.5-flash-lite',
    NOTES_MODEL: 'openai/gpt-x.1-mini',
    AGENT_MODEL: 'a/one:free',
  });
  assert.deepEqual(out.allowed, ['google/gemini-2.5-flash-lite', 'a/one:free', 'openai/gpt-x.1-mini']);
  assert.deepEqual([out.def, out.notes, out.agent], ['google/gemini-2.5-flash-lite', 'openai/gpt-x.1-mini', 'a/one:free']);
  assert.deepEqual(out.warnings, []);
  assert.equal(text.includes(KEY), false);
});

test('without a key a paid model is left out with one warning that says what it needs; the free ones stay', () => {
  const { out } = configFor({ OPENROUTER_MODELS: 'google/gemini-2.5-flash-lite,a/one:free,openai/gpt-x.1-mini', DEFAULT_MODEL: 'google/gemini-2.5-flash-lite' });
  assert.deepEqual(out.allowed, ['a/one:free']);
  assert.equal(out.def, 'a/one:free');
  const about = out.warnings.filter((line) => line.includes('model(s) in OPENROUTER_MODELS'));
  assert.equal(about.length, 1);
  assert.match(about[0], /2 model\(s\) in OPENROUTER_MODELS are not free and need OPENROUTER_API_KEY/);
});

test('only paid models and no key: the server does not start, and says why', () => {
  const run = configFor({ OPENROUTER_MODELS: 'google/gemini-2.5-flash-lite' });
  assert.notEqual(run.status, 0);
  assert.match(run.text, /OPENROUTER_MODELS/);
  assert.match(run.text, /OPENROUTER_API_KEY/);
});

test('something that is not a model id is left out, with or without a key, and is not printed', () => {
  const odd = ['no-slash', '../etc/passwd', 'a b/c', 'a/b c', '<script>/x', 'a//b', '/a', 'a/', `a/${'x'.repeat(120)}`, 'a/b:free:free', 'a/b?x=1', 'https://evil.example/x'];
  const { out } = configFor({ OPENROUTER_API_KEY: KEY, OPENROUTER_MODELS: [...odd, 'a/one:free', 'meta-llama/llama-4.1_x:extended'].join(',') });
  assert.deepEqual(out.allowed, ['a/one:free', 'meta-llama/llama-4.1_x:extended']);
  const about = out.warnings.filter((line) => line.includes('not a model id'));
  assert.equal(about.length, 1);
  assert.match(about[0], /12 entr/);
  assert.equal(out.warnings.join('\n').includes('script'), false);
  assert.equal(out.warnings.join('\n').includes('evil'), false);
});

test('a model that is not in the list is not used, as before', () => {
  const { out } = configFor({ OPENROUTER_API_KEY: KEY, OPENROUTER_MODELS: 'a/one:free,b/two', AGENT_MODEL: 'c/three' });
  assert.equal(out.agent, 'a/one:free');
  // The warning says which setting it was and what to do about it
  assert.deepEqual(out.warnings, ['Ignoring unsupported OpenRouter model "c/three" in AGENT_MODEL: add it to OPENROUTER_MODELS to use it.']);
  const noKey = configFor({ OPENROUTER_MODELS: 'a/one:free', NOTES_MODEL: 'c/three', DEFAULT_MODEL: '<script>' });
  assert.deepEqual(noKey.out.warnings, [
    'Ignoring unsupported OpenRouter model in DEFAULT_MODEL: add it to OPENROUTER_MODELS to use it.',
    'Ignoring unsupported OpenRouter model "c/three" in NOTES_MODEL: add it to OPENROUTER_MODELS and set OPENROUTER_API_KEY to use it.',
  ]);
});
