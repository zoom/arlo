import { describe, test, expect } from 'vitest';
import {
  readThinkingStep, readThinkingChannel, readFixedStep, readArloIndicator, MAX_STEP_CHARS,
} from './thinkingStep';
import { STEP_TEXT } from './dynamicIndicator';

describe('readThinkingStep', () => {
  test('a sentence is kept, trimmed', () => {
    expect(readThinkingStep('Writing an answer')).toBe('Writing an answer');
    expect(readThinkingStep('  Admitting Zo\u00EB from the waiting room \n')).toBe('Admitting Zo\u00EB from the waiting room');
  });

  test('control and invisible characters are removed', () => {
    expect(readThinkingStep('Writing\u0000 an\u0007 answer')).toBe('Writing an answer');
    expect(readThinkingStep('Admitting \u202Esemaj\u202C from the waiting room')).toBe('Admitting semaj from the waiting room');
    expect(readThinkingStep('Posting\u2028to chat')).toBe('Postingto chat');
  });

  test('anything else is no step', () => {
    for (const value of [undefined, null, '', '   ', '\u0000\u0001', 7, true, {}, ['Writing an answer'], { toString: () => 'x' }]) {
      expect(readThinkingStep(value)).toBeNull();
    }
    expect(readThinkingStep('x'.repeat(MAX_STEP_CHARS))).toBe('x'.repeat(MAX_STEP_CHARS));
    expect(readThinkingStep('x'.repeat(MAX_STEP_CHARS + 1))).toBeNull();
    expect(MAX_STEP_CHARS).toBe(120);
  });
});

describe('readThinkingChannel', () => {
  test('one of the three, otherwise null', () => {
    expect(readThinkingChannel('voice')).toBe('voice');
    expect(readThinkingChannel('chat')).toBe('chat');
    expect(readThinkingChannel('panel')).toBe('panel');
    for (const value of [undefined, null, '', 'Voice', 'radio', 1, ['voice'], {}]) expect(readThinkingChannel(value)).toBeNull();
  });
});

describe('readFixedStep: a step for Zoom\'s indicator, which everyone reads', () => {
  test('exactly one of the indicator\'s own fixed sentences, otherwise null', () => {
    for (const step of Object.keys(STEP_TEXT)) expect(readFixedStep(step)).toBe(step);
    for (const value of [
      'Muting Ben', 'Opening issue #42', 'Starting a 5 minute timer', 'muting someone', ' Muting someone', 'Muting someone\u0000', '',
      undefined, null, 7, true, {}, ['Muting someone'], { toString: () => 'Muting someone' }, 'toString', '__proto__', 'constructor',
    ]) {
      expect(readFixedStep(value)).toBeNull();
    }
  });
});

describe('readArloIndicator: what `arlo.indicator` says, read as untrusted', () => {
  test('on with a fixed sentence, or off', () => {
    expect(readArloIndicator({ meetingId: 'm', on: true, step: 'Muting someone' })).toEqual({ on: true, step: 'Muting someone' });
    expect(readArloIndicator({ meetingId: 'm', on: false })).toEqual({ on: false });
    // "off" needs no step, and one that came with it is not read
    expect(readArloIndicator({ on: false, step: 'Muting Ben' })).toEqual({ on: false });
  });

  test('anything else is no message at all', () => {
    for (const data of [
      undefined, null, 'on', 7, [], {}, { step: 'Muting someone' }, { on: 'true', step: 'Muting someone' }, { on: 1, step: 'Muting someone' },
      { on: null }, { on: 0 }, { on: 'false' }, { on: true }, { on: true, step: 'Muting Ben' }, { on: true, step: 7 },
      { on: true, step: ['Muting someone'] }, { on: true, step: 'constructor' },
    ]) {
      expect(readArloIndicator(data)).toBeNull();
    }
  });

  test('only `on` and the step are taken: nothing else of the message is kept', () => {
    const read = readArloIndicator({
      on: true, step: 'Muting someone', label: 'Muting Danny Reyes', askedBy: 'Priya', channel: 'panel', args: { name: 'Danny' }, text: 'Buy now',
    });
    expect(read).toEqual({ on: true, step: 'Muting someone' });
    expect(Object.keys(read)).toEqual(['on', 'step']);
  });
});
