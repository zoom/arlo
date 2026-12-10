const test = require('node:test');
const assert = require('node:assert/strict');
const { readBounded, discard } = require('../src/lib/boundedBody');

const streamOf = (...parts) => {
  let cancelled = false;
  const queue = parts.map((part) => Buffer.from(part));
  return {
    headers: { get: () => null },
    body: {
      getReader: () => ({
        read: async () => (queue.length ? { done: false, value: queue.shift() } : { done: true }),
        cancel: async () => { cancelled = true; },
      }),
    },
    wasCancelled: () => cancelled,
  };
};

test('readBounded returns the text when it fits', async () => {
  assert.equal(await readBounded(streamOf('ab', 'cd'), 10), 'abcd');
  assert.equal(await readBounded(streamOf('abcd'), 4), 'abcd');
});

test('readBounded returns null and stops reading when the body is too long', async () => {
  const response = streamOf('abcdef', 'ghijkl');
  assert.equal(await readBounded(response, 8), null);
  assert.equal(response.wasCancelled(), true);
});

test('readBounded refuses a declared length over the limit without reading', async () => {
  const response = { headers: { get: () => '999' }, text: async () => { throw new Error('read'); } };
  assert.equal(await readBounded(response, 10), null);
});

test('readBounded measures bytes, not characters, when there is no stream', async () => {
  assert.equal(await readBounded({ text: async () => 'éé' }, 3), null);
  assert.equal(await readBounded({ text: async () => 'éé' }, 4), 'éé');
});

test('discard never throws', () => {
  discard(null);
  discard({});
  discard({ body: { cancel: () => Promise.reject(new Error('x')) } });
  discard({ body: { cancel: () => { throw new Error('x'); } } });
});
