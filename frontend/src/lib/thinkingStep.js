/**
 * What the server says Arlo is doing right now (`step` and `channel` of
 * `arlo.thinking`), read as untrusted input. The step is a sentence the
 * server wrote; one part of it (the name of someone to admit) came from a
 * request, so it is cleaned here again and only ever rendered as text.
 */
import { fixedStep } from './dynamicIndicator';
import { readChannel } from './channel';

export const MAX_STEP_CHARS = 120;

// Never shown: control characters, invisible format characters (a direction
// override turns the text around it), private-use and unassigned characters,
// lone surrogates, line and paragraph separators. The two joiners that names
// and emoji sequences need stay.
const NOT_SHOWN = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}\p{Zl}\p{Zp}]/gu;

/** The step as it can be shown, or null: a string of 1 to 120 characters once cleaned and trimmed. */
export function readThinkingStep(value) {
  if (typeof value !== 'string' || value.length > MAX_STEP_CHARS * 4) return null;
  const step = value.replace(NOT_SHOWN, '').trim();
  return step.length > 0 && step.length <= MAX_STEP_CHARS ? step : null;
}

/** 'voice' (said in the meeting), 'chat' (written in the meeting chat) or 'panel' (typed), or null. */
export function readThinkingChannel(value) {
  return readChannel(value);
}

/**
 * A step for Zoom's indicator, which everyone in the meeting reads
 * (`publicStep` of `arlo.thinking`, `step` of `arlo.indicator`): exactly one
 * of the keys of the indicator's own table (lib/dynamicIndicator.js
 * STEP_TEXT: the server's fixed sentences), or null. Nothing is cleaned or
 * trimmed into one: it is one, or it is not. It is the key that is handed on;
 * the indicator's shorter words for it are the table's.
 */
export function readFixedStep(value) {
  return fixedStep(value);
}

/**
 * What `arlo.indicator` says, read as untrusted input: { on: true, step }
 * with one of the fixed sentences, { on: false }, or null for anything else
 * (the message is ignored then). Nothing else of the message is read.
 */
export function readArloIndicator(data) {
  if (data === null || typeof data !== 'object') return null;
  if (data.on === false) return { on: false };
  if (data.on !== true) return null;
  const step = readFixedStep(data.step);
  return step === null ? null : { on: true, step };
}
