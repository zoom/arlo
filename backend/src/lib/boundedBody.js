/**
 * Reading an answer from another service without trusting its size: at most
 * `max` bytes are taken, and an answer that is not wanted is not read at all.
 */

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

/** Drops an answer that will not be read. Best effort: never throws. */
function discard(response) {
  try {
    if (response && response.body && typeof response.body.cancel === 'function') response.body.cancel().catch(() => {});
  } catch {
    // Not reading an answer is best effort
  }
}

module.exports = { readBounded, discard };
