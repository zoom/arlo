/**
 * How a request reached Arlo (`channel` of `arlo.thinking`, `arlo.did`, an
 * approval and a stored action), read as untrusted input:
 *
 *   'voice'   said in the meeting ("Arlo, …" in the transcript)
 *   'chat'    written in the meeting chat ("Arlo, …" as a public message)
 *   'panel'   typed in someone's own panel
 *
 * The first two are public: everyone in the meeting could hear or read the
 * request, so what Arlo does with it may be said where everyone reads it
 * (Zoom's indicator, a page on everyone's screen). A typed one is private to
 * the person who typed it. This is the one place that says which is which.
 */
const CHANNELS = new Set(['voice', 'chat', 'panel']);
const PUBLIC_CHANNELS = new Set(['voice', 'chat']);

/** The channel when it is one of the three, otherwise null. */
export function readChannel(value) {
  return typeof value === 'string' && CHANNELS.has(value) ? value : null;
}

/** Whether a request on this channel was one everyone could hear or read: said aloud, or written in the meeting chat. */
export function isPublicChannel(channel) {
  return typeof channel === 'string' && PUBLIC_CHANNELS.has(channel);
}
