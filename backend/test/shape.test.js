const test = require('node:test');
const assert = require('node:assert/strict');
const { isPlainObject } = require('../src/lib/shape');

test('isPlainObject: an object that is not null and not an array', () => {
  assert.equal(isPlainObject({}), true);
  assert.equal(isPlainObject({ a: 1 }), true);
  assert.equal(isPlainObject(Object.create(null)), true);
  for (const value of [null, undefined, [], [1], 'a', 1, true, () => {}]) {
    assert.equal(isPlainObject(value), false);
  }
});
