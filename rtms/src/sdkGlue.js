/**
 * What sits between this service and the @zoom/rtms SDK besides the session
 * rules (./sessions.js). Like that module it never imports the SDK: the client
 * is injected, so this can be tested without the native module.
 */

// How often the idle client is polled. The SDK's own default while joined.
const SDK_IDLE_POLL_MS = 10;

const defaultEvery = (fn, ms) => {
  const timer = setInterval(fn, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearInterval(timer);
};

/**
 * Keep the SDK polled while no stream is joined.
 *
 * @zoom/rtms 1.2 stops polling when a session ends (1.1 never stopped). The
 * native SDK counts its 5 second connect timeout on a clock that only moves
 * while it is polled, so a join made more than 5 seconds after the last poll
 * fails at once with join confirm 16, before the connection is made, and so
 * does every join after it until the process restarts (seen 2026-12-04: a
 * stream could be started once per process). A client that never joins a
 * stream is polled all the time instead; that keeps the clock moving.
 *
 * `isReady` says whether the SDK is initialized (rtms.isInitialized()). The
 * first join of the process initializes it, and polling a client before that
 * crashes the process, so until then no client is made and nothing is polled.
 * Nothing is lost by waiting: the first join needs no keeping alive.
 *
 * Returns { stop }.
 */
function keepSdkPolled({ createClient, isReady, every = defaultEvery, log = console }) {
  let client = null;
  let warned = false;
  // Polled 100 times a second: a failure is said once, not on every tick
  const warnOnce = (what, error) => {
    if (warned) return;
    warned = true;
    log.warn(`${what}:`, error && error.message);
  };
  const letGo = () => {
    const idle = client;
    client = null;
    if (!idle) return;
    try {
      idle.leave();
    } catch (error) {
      warnOnce('Error releasing the idle RTMS client', error);
    }
  };

  const ready = () => {
    try {
      return isReady() === true;
    } catch (error) {
      return false;
    }
  };

  const cancel = every(() => {
    if (!client) {
      if (!ready()) return;
      try {
        client = createClient();
      } catch (error) {
        warnOnce('Could not create the idle RTMS client that keeps the SDK polled', error);
        return;
      }
    }
    try {
      client.poll();
    } catch (error) {
      warnOnce('Polling the idle RTMS client failed', error);
      letGo();
    }
  }, SDK_IDLE_POLL_MS);

  return {
    stop() {
      cancel();
      letGo();
    },
  };
}

/**
 * One line for a record of the SDK's logger (rtms.configureLogger({ sink })).
 * The SDK's own output puts the stream id in front of every record of its
 * native core, and `details` can hold the stream id and the server URLs. This
 * line has the component, time, level and message and nothing else.
 */
function sdkLogLine(record) {
  if (!record || typeof record !== 'object' || typeof record.message !== 'string') {
    return 'sdk | unreadable log record';
  }
  const text = (value, fallback) => (typeof value === 'string' && value.length > 0 ? value : fallback);
  const message = record.message.replace(/[\r\n]+/g, ' ');
  return `sdk ${text(record.component, 'unknown')} | ${text(record.timestamp, '-')} | ${text(record.levelName, 'info').toUpperCase()} | ${message}`;
}

// What CHAT_REQUESTS_ENABLED may say to turn meeting chat off
const CHAT_OFF_WORDS = new Set(['false', '0', 'off', 'no']);

/**
 * Whether CHAT_REQUESTS_ENABLED leaves meeting chat on: off for `false`, `0`,
 * `off` and `no`, in any case and with spaces around; on for anything else,
 * and when it is not set. Someone who turns chat off because a stream would
 * not start must not be left with it on over a capital letter.
 */
function chatRequestsEnabled(value) {
  return typeof value !== 'string' || !CHAT_OFF_WORDS.has(value.trim().toLowerCase());
}

module.exports = {
  keepSdkPolled, sdkLogLine, chatRequestsEnabled, SDK_IDLE_POLL_MS,
};
