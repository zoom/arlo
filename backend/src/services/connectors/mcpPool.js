/**
 * MCP clients for a server where every call runs as one signed-in user: one
 * client per user, made with that user's own access token as the Bearer.
 *
 *   const pool = createMcpPool({ url, tokenFor });   // tokenFor(userId) → that user's access token
 *   const result = await pool.call(userId, tool, args);              // { isError, texts: string[] }
 *   await pool.call(userId, tool, args, { retry: false });           // a write: never sent twice
 *   await pool.close(userId);                                        // logout, deauthorize
 *   await pool.closeAll();                                           // shutdown
 *
 * What a caller can rely on:
 * - A call of one user runs on a client that was made with that user's token
 *   and on no other. Clients are kept by user id and never handed across.
 * - The token is asked for (`tokenFor`) before every call. When it is not the
 *   one the user's client was made with (it was refreshed), the call runs on
 *   a new client with the new token; the old one is closed once the calls
 *   under way on it have ended.
 * - Without a usable user id or token nothing is sent: the call fails as
 *   McpPoolError `not_signed_in`.
 * - HTTP 401 (`unauthorized` from the client): that user's client is closed
 *   and forgotten. A read (`retry` on, the default) is then sent exactly once
 *   more, with the token asked for again, on a new client. A write
 *   (`retry: false`) is never sent again. HTTP 403 (`forbidden`) is the
 *   answer and the client is kept. Every other failure is the client's
 *   McpClientError, passed on as it is.
 * - At most `max` clients are held. One more closes the client used longest
 *   ago that has no call under way; when all have one, the call fails as
 *   McpPoolError `busy`.
 * - A client that was not used for `idleMs` is closed and forgotten; one with
 *   a call under way is not. The timer never keeps the process alive.
 * - `close` and `closeAll` never throw.
 * - Nothing is logged here, and no error made here carries a token, the URL
 *   or anything a server answered.
 */

const { createMcpClient } = require('./mcpClient');

const POOL_CODES = Object.freeze(['not_signed_in', 'busy']);

const SENTENCES = Object.freeze({
  not_signed_in: 'There is no usable sign-in for this call.',
  busy: 'Too many calls are under way.',
});

const DEFAULT_MAX = 50;
const DEFAULT_IDLE_MS = 5 * 60 * 1000;
const MAX_USER_ID_LENGTH = 200;
// What may stand after "Bearer " (RFC 6750's token68 characters), bounded
const ACCESS_TOKEN = /^[A-Za-z0-9._~+/=-]{20,4000}$/;

/** A call the pool did not send: `code` is one of POOL_CODES. */
class McpPoolError extends Error {
  constructor(code) {
    const known = POOL_CODES.includes(code) ? code : 'not_signed_in';
    super(SENTENCES[known]);
    this.name = 'McpPoolError';
    this.code = known;
  }
}

const isUserId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_USER_ID_LENGTH;

function createMcpPool({
  url, tokenFor, max = DEFAULT_MAX, idleMs = DEFAULT_IDLE_MS, timeoutMs, maxResponseBytes,
  createClient = createMcpClient, now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout,
} = {}) {
  if (typeof tokenFor !== 'function') throw new TypeError('MCP pool: tokenFor must be a function');
  if (!Number.isInteger(max) || max < 1) throw new TypeError('MCP pool: max must be a positive whole number');
  if (!Number.isInteger(idleMs) || idleMs < 1) throw new TypeError('MCP pool: idleMs must be a positive whole number');
  for (const [name, fn] of Object.entries({
    createClient, now, setTimer, clearTimer,
  })) {
    if (typeof fn !== 'function') throw new TypeError(`MCP pool: ${name} must be a function`);
  }

  // user id → { userId, client, token, busy, lastUsed, timer, retired, closed }
  const clients = new Map();

  /** Closes an entry's client, once; whatever its close() does, nothing comes out of here. */
  async function shut(entry) {
    if (entry.closed) return;
    entry.closed = true;
    try {
      await entry.client.close();
    } catch {
      // a client that cannot be closed is let go of all the same
    }
  }

  function stopTimer(entry) {
    if (entry.timer === null) return;
    clearTimer(entry.timer);
    entry.timer = null;
  }

  /** Takes an entry out of the pool. Closing its client is the caller's. */
  function forget(entry) {
    stopTimer(entry);
    entry.retired = true;
    if (clients.get(entry.userId) === entry) clients.delete(entry.userId);
  }

  /** Out of the pool at once; closed now, or when the calls under way on it have ended. */
  function retire(entry) {
    if (entry.retired) return;
    forget(entry);
    if (entry.busy === 0) shut(entry);
  }

  function startIdleTimer(entry) {
    stopTimer(entry);
    const timer = setTimer(() => {
      if (entry.timer !== timer) return;
      entry.timer = null;
      if (entry.busy === 0) retire(entry);
    }, idleMs);
    entry.timer = timer;
    if (timer && typeof timer.unref === 'function') timer.unref();
  }

  /** Room for one more client, or McpPoolError `busy`. */
  function makeRoom() {
    while (clients.size >= max) {
      let oldest = null;
      for (const entry of clients.values()) {
        if (entry.busy === 0 && (oldest === null || entry.lastUsed < oldest.lastUsed)) oldest = entry;
      }
      if (oldest === null) throw new McpPoolError('busy');
      retire(oldest);
    }
  }

  /** The user's current access token, or McpPoolError `not_signed_in`. */
  async function readToken(userId) {
    let token;
    try {
      token = await tokenFor(userId);
    } catch {
      throw new McpPoolError('not_signed_in');
    }
    if (typeof token !== 'string' || !ACCESS_TOKEN.test(token)) throw new McpPoolError('not_signed_in');
    return token;
  }

  /**
   * The user's client for one call, counted as in use. Everything after the
   * token was read happens in one go, so two calls of one user that arrive
   * together find or make the same client.
   */
  async function acquire(userId) {
    const token = await readToken(userId);
    let entry = clients.get(userId);
    if (entry && entry.token !== token) {
      retire(entry);
      entry = undefined;
    }
    if (!entry) {
      makeRoom();
      const options = { url, headers: { Authorization: `Bearer ${token}` } };
      if (timeoutMs !== undefined) options.timeoutMs = timeoutMs;
      if (maxResponseBytes !== undefined) options.maxResponseBytes = maxResponseBytes;
      entry = {
        userId, client: createClient(options), token, busy: 0, lastUsed: now(), timer: null, retired: false, closed: false,
      };
      clients.set(userId, entry);
    }
    stopTimer(entry);
    entry.busy += 1;
    entry.lastUsed = now();
    return entry;
  }

  function release(entry) {
    entry.busy -= 1;
    entry.lastUsed = now();
    if (entry.busy > 0) return;
    if (entry.retired) shut(entry);
    else startIdleTimer(entry);
  }

  /** Calls one tool as one user: what the client's callTool answers, { isError, texts }. */
  async function call(userId, tool, args, { retry = true } = {}) {
    if (!isUserId(userId)) throw new McpPoolError('not_signed_in');
    for (let attempt = 1; ; attempt += 1) {
      const entry = await acquire(userId);
      try {
        return await entry.client.callTool(tool, args, { retry });
      } catch (error) {
        const refused = error !== null && typeof error === 'object' && error.code === 'unauthorized';
        if (refused) retire(entry);
        if (!refused || retry !== true || attempt > 1) throw error;
      } finally {
        release(entry);
      }
    }
  }

  /** Closes and forgets one user's client (logout, deauthorize). Never throws. */
  async function close(userId) {
    const entry = isUserId(userId) ? clients.get(userId) : undefined;
    if (!entry) return;
    forget(entry);
    await shut(entry);
  }

  /** Closes and forgets every client (shutdown). Never throws. */
  async function closeAll() {
    const entries = [...clients.values()];
    for (const entry of entries) forget(entry);
    await Promise.all(entries.map((entry) => shut(entry)));
  }

  return {
    call, close, closeAll, size: () => clients.size,
  };
}

module.exports = {
  createMcpPool, McpPoolError, POOL_CODES, DEFAULT_MAX, DEFAULT_IDLE_MS,
};
