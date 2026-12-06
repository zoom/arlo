/**
 * The line that says which Zoom scopes a sign-in came with: scope names only,
 * and nothing that is not one.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { scopeNames, scopeLine } = require('../src/lib/scopeLog');

test('scope names are taken from a list or from Zoom\'s space-separated string, sorted, each once', () => {
  assert.deepEqual(scopeNames('zoomapp:inmeeting meeting:read:meeting_transcript  zoomapp:inmeeting'), ['meeting:read:meeting_transcript', 'zoomapp:inmeeting']);
  assert.deepEqual(scopeNames(['user:read:user', 'meeting:read:meeting_chat']), ['meeting:read:meeting_chat', 'user:read:user']);
});

test('anything that is not a scope name is left out: a token, text with spaces or line breaks, another type', () => {
  const token = `eyJ${'a'.repeat(120)}.b.c`;
  assert.deepEqual(scopeNames([token, 'user:read:user', 'forged\nINFO line', 'With Spaces', 7, null, {}, 'UPPER:case', '']), ['user:read:user']);
  for (const bad of [undefined, null, 7, {}, true]) assert.deepEqual(scopeNames(bad), []);
  // a long list is not printed to its end
  assert.equal(scopeNames(Array.from({ length: 500 }, (_, i) => `a:b:c${i}`)).length, 100);
});

test('the line names where the sign-in came from and the scopes that decide what Zoom streams; the others are counted, not named', () => {
  assert.equal(
    scopeLine('authorized', 'zoomapp:inmeeting meeting:read:meeting_transcript docs:write:import meeting:read:meeting_chat user:read:user rtms:read:rtms_started'),
    'Zoom scopes (authorized): 3 for a meeting\'s media: meeting:read:meeting_chat meeting:read:meeting_transcript rtms:read:rtms_started; 3 others',
  );
  assert.equal(scopeLine('refreshed', ['docs:write:import']), 'Zoom scopes (refreshed): 0 for a meeting\'s media; 1 other');
  assert.equal(scopeLine('restored', []), 'Zoom scopes (restored): none');
  // where it came from is one of the server's own words, never text
  assert.equal(scopeLine('some\nthing else', ['meeting:read:x']), 'Zoom scopes (sign-in): 1 for a meeting\'s media: meeting:read:x; 0 others');
});
