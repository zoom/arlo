const test = require('node:test');
const assert = require('node:assert/strict');
const { MODES, MODE_LIST, profileOf, isModeId, checkProfile, GENERAL } = require('../src/services/modes');

test('there are six modes, general first, each with an id and a label', () => {
  assert.deepEqual(MODE_LIST.map((mode) => mode.id), ['general', 'sales', 'healthcare', 'interviewing', 'support', 'legal']);
  for (const mode of MODE_LIST) assert.deepEqual(Object.keys(mode), ['id', 'label']);
});

test('every profile is well formed and frozen', () => {
  for (const profile of MODES) {
    assert.equal(checkProfile(profile), null, profile.id);
    assert.ok(Object.isFrozen(profile) && Object.isFrozen(profile.sections), profile.id);
    assert.ok(profile.sections.every(Object.isFrozen), profile.id);
  }
});

test('every vertical profile starts with a summary paragraph', () => {
  for (const profile of MODES.filter((one) => one.id !== 'general')) {
    assert.deepEqual({ key: profile.sections[0].key, kind: profile.sections[0].kind }, { key: 'summary', kind: 'text' }, profile.id);
  }
});

test('healthcare and legal carry a fixed notice; the others none', () => {
  assert.match(profileOf('healthcare').notice, /Not a clinical record/);
  assert.match(profileOf('legal').notice, /Not a legal record/);
  for (const id of ['general', 'sales', 'interviewing', 'support']) assert.equal(profileOf(id).notice, null);
});

test('an id that is not a mode is general, and is not a mode id', () => {
  for (const bad of ['Sales', 'toString', '__proto__', '', null, undefined, 7, {}]) {
    assert.equal(isModeId(bad), false);
    assert.equal(profileOf(bad), GENERAL);
  }
  assert.equal(isModeId('sales'), true);
});

test('checkProfile names what is wrong', () => {
  const good = profileOf('sales');
  const withSections = (sections) => ({ ...good, sections });
  assert.equal(checkProfile({ ...good, id: 'Sales' }), 'id');
  assert.equal(checkProfile(withSections([])), 'sections');
  assert.equal(checkProfile(withSections([...good.sections, good.sections[1]])), 'duplicate key');
  assert.equal(checkProfile(withSections([{ ...good.sections[0], kind: 'table' }])), 'kind');
  assert.equal(checkProfile(withSections([{ ...good.sections[0], ask: 'x'.repeat(301) }])), 'ask');
  assert.equal(checkProfile(withSections([{ ...good.sections[0], key: 'summary"' }])), 'key');
});
