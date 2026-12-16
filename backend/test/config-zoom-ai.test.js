// ZOOM_AI_SERVICES_KEY: with an accepted key the deployment is in Zoom mode;
// without one, or with one that is not accepted, nothing changes. The key
// here is made up, and is never printed.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');

const KEY = 'zk_made-up_Qv7xW3pL9sT2hY6nB4cD8fG1jK5mR0aZ'; // not a real key

function configFor(extra, shell = {}) {
  const script = `
    require(${JSON.stringify(path.join(__dirname, 'helpers.js'))}).setTestEnv(${JSON.stringify(extra)});
    const printed = [];
    for (const name of ['log', 'info', 'debug', 'warn', 'error']) console[name] = (...args) => printed.push([name, args.map(String).join(' ')]);
    const config = require(${JSON.stringify(path.join(__dirname, '..', 'src', 'config.js'))});
    process.stdout.write(JSON.stringify({ provider: config.aiProvider, hasKey: config.zoomAiServicesKey !== null, keyIsGiven: config.zoomAiServicesKey === ${JSON.stringify(KEY)}, printed }));
  `;
  const env = { ...process.env, ...shell };
  if (!Object.prototype.hasOwnProperty.call(shell, 'ZOOM_AI_SERVICES_KEY')) delete env.ZOOM_AI_SERVICES_KEY;
  const out = execFileSync(process.execPath, ['-e', script], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return { ...JSON.parse(out), raw: out };
}

test('without the key the provider is OpenRouter, and nothing is warned', () => {
  for (const extra of [{}, { ZOOM_AI_SERVICES_KEY: '' }]) {
    const { provider, hasKey, printed } = configFor(extra);
    assert.equal(provider, 'openrouter');
    assert.equal(hasKey, false);
    assert.deepEqual(printed.filter(([, line]) => line.includes('ZOOM_AI')), []);
  }
});

test('with a key the provider is Zoom, and the key is kept as it was given', () => {
  const { provider, keyIsGiven, printed } = configFor({ ZOOM_AI_SERVICES_KEY: KEY });
  assert.equal(provider, 'zoom');
  assert.equal(keyIsGiven, true);
  assert.deepEqual(printed, []);
});

test('a key that is not accepted is ignored with one warning that does not print it', () => {
  for (const bad of ['too-short', `${KEY} with spaces`, ` ${KEY}`, `${KEY}é`, 'x'.repeat(4001)]) {
    const { provider, hasKey, printed, raw } = configFor({ ZOOM_AI_SERVICES_KEY: bad });
    assert.equal(provider, 'openrouter');
    assert.equal(hasKey, false);
    const warnings = printed.filter(([, line]) => line.includes('ZOOM_AI_SERVICES_KEY'));
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0][0], 'warn');
    assert.equal(raw.includes(bad), false);
    assert.equal(raw.includes(KEY), false);
  }
});

test('a key in the shell that runs the tests is not read: only a test that sets one is in Zoom mode', () => {
  const { provider, hasKey } = configFor({}, { ZOOM_AI_SERVICES_KEY: KEY });
  assert.equal(provider, 'openrouter');
  assert.equal(hasKey, false);
});
