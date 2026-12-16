/**
 * Which Zoom scopes a sign-in came with, as one log line.
 *
 * Whether Zoom sends an app something (the transcript, the meeting chat)
 * depends on the scopes the person agreed to, and a scope added in the
 * Marketplace counts only after they authorize again. This line is how that
 * is checked. Only the scopes that decide what Zoom streams to the app are
 * named (those of a meeting's media: "meeting:…", and any with "rtms" or
 * "chat" in it); the others are counted, not named, as the logs have never
 * said what else a person's sign-in may do (their documents, their account).
 *
 * Scope names are the app's own configuration, not a secret and not about a
 * person. What Zoom sent is still not trusted to be only that: a value is
 * printed only when it has the form of a scope name (lower-case words joined
 * by ":", "_" or "-"), so no token and no text can reach the log through it.
 * Never the user, and never a token.
 */
const SCOPE_NAME = /^[a-z0-9]+(?:[:_-][a-z0-9]+)*$/;
const MAX_SCOPE_CHARS = 80;
// More than an app has; a longer list is not printed to its end
const MAX_SCOPES_LOGGED = 100;
// Where the sign-in came from: the server's own words
const SOURCES = new Set(['authorized', 'refreshed', 'restored']);

/** The scope names in a list, or in Zoom's space-separated string: sorted, each once. Anything else gives none. */
function scopeNames(value) {
  let list = [];
  if (typeof value === 'string') list = value.split(' ');
  else if (Array.isArray(value)) list = value;
  const names = list.filter((one) => typeof one === 'string' && one.length <= MAX_SCOPE_CHARS && SCOPE_NAME.test(one));
  return [...new Set(names)].sort().slice(0, MAX_SCOPES_LOGGED);
}

// The scopes that are named: what Zoom streams from a meeting
const STREAMED = /^meeting:|rtms|chat/;

/** The line: "Zoom scopes (authorized): 2 for a meeting's media: a b; 5 others". */
function scopeLine(source, value) {
  const names = scopeNames(value);
  const from = SOURCES.has(source) ? source : 'sign-in';
  if (names.length === 0) return `Zoom scopes (${from}): none`;
  const media = names.filter((name) => STREAMED.test(name));
  const others = names.length - media.length;
  return `Zoom scopes (${from}): ${media.length} for a meeting's media${media.length > 0 ? `: ${media.join(' ')}` : ''}; ${others} other${others === 1 ? '' : 's'}`;
}

/** Write the line. Never throws. */
function logScopes(source, value, log = console) {
  try {
    log.log(scopeLine(source, value));
  } catch {
    // A log line is never why a sign-in fails
  }
}

module.exports = { scopeNames, scopeLine, logScopes };
