import {
  indicatorText, indicatorState, INDICATOR_TEXT, INDICATOR_STYLES, DID_TEXT, STEP_TEXT, INDICATOR_STRINGS, INDICATOR_GUESSES, fixedStep,
} from './dynamicIndicator';

const base = { phase: 'active', startedHere: true, guest: false, voiceEnabled: false, voiceProcessing: false };
const text = (overrides) => indicatorText({ ...base, ...overrides });

describe('indicatorText', () => {
  test('confirmed transcription started here: "Arlo is transcribing"', () => {
    expect(text({})).toBe('Arlo is transcribing');
  });

  test('with voice commands on, it says Arlo is listening', () => {
    expect(text({ voiceEnabled: true })).toBe(INDICATOR_TEXT.listening);
    expect(INDICATOR_TEXT.listening).toBe('Arlo is listening');
  });

  test('while a voice command is processed: "Arlo is thinking…"', () => {
    expect(text({ voiceEnabled: true, voiceProcessing: true })).toBe('Arlo is thinking…');
    expect(text({ voiceEnabled: false, voiceProcessing: true })).toBe('Arlo is transcribing');
  });

  test('nothing unless transcription is confirmed', () => {
    for (const phase of ['idle', 'requested', 'starting', 'stalled', 'interrupted', 'stopped', 'failed', 'denied', 'expired']) {
      expect(text({ phase })).toBeNull();
      // the server's word about a pause does not bring an indicator back
      expect(text({ phase, pausedOnServer: true })).toBeNull();
    }
  });

  test('while this user\'s stream is paused: "Arlo is paused", whoever says so', () => {
    expect(INDICATOR_TEXT.paused).toBe('Arlo is paused');
    expect(text({ phase: 'paused' })).toBe('Arlo is paused');
    // paused with Zoom's own controls: this panel still thinks it runs, the server knows
    expect(text({ phase: 'active', pausedOnServer: true })).toBe('Arlo is paused');
    // voice commands do not change that
    expect(text({ phase: 'paused', voiceEnabled: true, voiceProcessing: true })).toBe('Arlo is paused');
    expect(text({ phase: 'active', pausedOnServer: true, voiceEnabled: true })).toBe('Arlo is paused');
  });

  test('resumed: the transcribing text again', () => {
    expect(text({ phase: 'active', pausedOnServer: false })).toBe('Arlo is transcribing');
  });

  test('a paused stream this panel did not start, or a guest\'s panel: nothing', () => {
    expect(text({ phase: 'paused', startedHere: false })).toBeNull();
    expect(text({ phase: 'active', pausedOnServer: true, startedHere: false })).toBeNull();
    expect(text({ phase: 'paused', guest: true })).toBeNull();
  });

  test('nothing from a panel that did not start the stream, or from a guest', () => {
    expect(text({ startedHere: false })).toBeNull();
    expect(text({ guest: true })).toBeNull();
  });

  test('while Arlo handles a request (the server says so): "Arlo is thinking…", voice commands or not', () => {
    expect(text({ thinking: true })).toBe('Arlo is thinking…');
    expect(text({ thinking: true, voiceEnabled: true })).toBe('Arlo is thinking…');
    expect(text({ thinking: false })).toBe('Arlo is transcribing');
    expect(text({ thinking: 'yes' })).toBe('Arlo is transcribing');
  });

  test('thinking changes nothing about who sets the indicator, or when; paused wins', () => {
    expect(text({ thinking: true, startedHere: false })).toBeNull();
    expect(text({ thinking: true, guest: true })).toBeNull();
    expect(text({ thinking: true, phase: 'interrupted' })).toBeNull();
    expect(text({ thinking: true, phase: 'paused' })).toBe('Arlo is paused');
    expect(text({ thinking: true, pausedOnServer: true })).toBe('Arlo is paused');
  });
});

describe('indicatorState: the state table', () => {
  const state = (overrides) => indicatorState({ ...base, ...overrides });
  const HEX = /^#[0-9A-F]{6}$/;

  test('each state has its key, its text and its style', () => {
    expect(state({})).toEqual({ key: 'transcribing', text: 'Arlo is transcribing', style: null });
    expect(state({ voiceEnabled: true })).toEqual({ key: 'transcribing', text: INDICATOR_TEXT.listening, style: null });
    expect(state({ phase: 'paused' })).toEqual({ key: 'paused', text: 'Arlo is paused', style: INDICATOR_STYLES.paused });
    expect(state({ waiting: true })).toEqual({ key: 'waiting', text: 'Arlo needs your OK', style: INDICATOR_STYLES.waiting });
    expect(state({ thinking: true })).toEqual({ key: 'thinking', text: 'Arlo is thinking…', style: INDICATOR_STYLES.thinking });
    expect(state({ voiceEnabled: true, voiceProcessing: true }).key).toBe('thinking');
    expect(state({ didTool: 'post_to_chat' })).toEqual({ key: 'did', text: 'Arlo posted to chat', style: INDICATOR_STYLES.did });
    expect(state({ unsure: true })).toEqual({ key: 'unsure', text: 'Arlo isn\'t sure', style: INDICATOR_STYLES.unsure });
    // muted like "paused", and told apart from it: not italic
    expect(INDICATOR_STYLES.unsure).toEqual({
      textColor: INDICATOR_STYLES.paused.textColor, borderColor: INDICATOR_STYLES.paused.borderColor, backgroundColor: INDICATOR_STYLES.paused.backgroundColor,
    });
    expect(INDICATOR_STYLES.paused.textStyle).toBe('italic');
    expect(INDICATOR_STYLES.waiting.textStyle).toBe('bold');
    expect('textStyle' in INDICATOR_STYLES.thinking).toBe(false);
  });

  test('what Arlo just did, by tool: a fixed sentence; none for a reaction, an answer or a summary', () => {
    expect(DID_TEXT).toEqual({
      post_to_chat: 'Arlo posted to chat',
      admit_from_waiting_room: 'Arlo let someone in',
      share_notes: 'Arlo shared notes',
      invite_everyone: 'Arlo sent an invite',
      open_notes_for_everyone: 'Arlo opened notes',
      mute_participant: 'Arlo muted someone',
      open_issue: 'Arlo opened an issue',
      stop_sharing_notes: 'Arlo unshared notes',
      close_notes_for_everyone: 'Arlo closed notes',
      stop_screen_share: 'Screen share stopped',
      unmute_participant: 'Arlo asked to unmute',
      mute_everyone: 'Arlo muted everyone',
      create_breakout_rooms: 'Arlo opened rooms',
      close_breakout_rooms: 'Arlo closed rooms',
    });
    for (const [tool, sentence] of Object.entries(DID_TEXT)) expect(state({ didTool: tool }).text).toBe(sentence);
    for (const tool of ['send_reaction', 'answer_from_meeting', 'summarize_so_far', 'made_up_tool', 'set_timer', 'stop_timer',
      'extend_timer', 'pause_arlo', 'resume_arlo', 'remove_arlo',
      'none', 'toString', '__proto__', 'constructor', '', null, undefined, 5, {}]) {
      expect(state({ didTool: tool }).key).toBe('transcribing');
    }
  });

  test('priority: paused, waiting, thinking, unsure, did, transcribing', () => {
    const all = { waiting: true, thinking: true, unsure: true, didTool: 'share_notes' };
    expect(state({ ...all, phase: 'paused' }).key).toBe('paused');
    expect(state({ ...all, pausedOnServer: true }).key).toBe('paused');
    expect(state(all).key).toBe('waiting');
    expect(state({ ...all, waiting: false }).key).toBe('thinking');
    expect(state({ ...all, waiting: false, thinking: false }).key).toBe('unsure');
    expect(state({ ...all, waiting: false, thinking: false, unsure: false }).key).toBe('did');
    expect(state({}).key).toBe('transcribing');
    // only exactly `true` counts
    expect(state({ waiting: 1 }).key).toBe('transcribing');
    for (const unsure of [1, 'true', 'Danny Reyes', {}, null]) expect(state({ unsure }).key).toBe('transcribing');
  });

  test('who sets the indicator and when stay as they were: no state changes that', () => {
    const all = { waiting: true, thinking: true, unsure: true, didTool: 'share_notes' };
    expect(state({ ...all, startedHere: false })).toBeNull();
    expect(state({ ...all, guest: true })).toBeNull();
    for (const phase of ['idle', 'requested', 'starting', 'stalled', 'interrupted', 'stopped', 'failed', 'denied', 'expired']) {
      expect(state({ ...all, phase })).toBeNull();
    }
  });

  test('every text and style there is belongs to a fixed set; nothing given to the table is ever shown', () => {
    expect([...INDICATOR_STRINGS].sort()).toEqual([
      'Arlo sent an invite', 'Arlo is paused', 'Arlo is thinking…', 'Arlo is transcribing',
      'Arlo is listening', 'Arlo needs your OK', 'Arlo let someone in', 'Arlo muted someone',
      'Arlo opened an issue', 'Arlo opened notes', 'Arlo posted to chat', 'Arlo shared notes', 'Timer',
      'Arlo asked to unmute', 'Arlo muted everyone', 'Arlo opened rooms', 'Arlo closed rooms',
      'Arlo isn\'t sure', 'Arlo unshared notes', 'Arlo closed notes', 'Screen share stopped',
      // What Arlo is doing for a request said aloud (STEP_TEXT)
      ...Object.values(STEP_TEXT),
    ].sort());
    const hostile = ['Danny Reyes', 'Muting Danny Reyes', 'Asked to admit Priya from the waiting room', 'PROJ-123', 'Buy now', { name: 'Danny' }];
    const styles = new Set([null, ...Object.values(INDICATOR_STYLES)]);
    for (const phase of ['active', 'paused', 'idle']) {
      for (const flag of [true, false]) {
        for (const value of [...hostile, ...Object.keys(DID_TEXT), 'send_reaction']) {
          const got = indicatorState({
            phase, startedHere: true, guest: false, pausedOnServer: !flag && value, voiceEnabled: flag, voiceProcessing: value,
            thinking: flag ? true : value, waiting: flag ? value : false, didTool: value, unsure: flag ? false : value,
            // things the table does not take
            thinkingStep: value, task: value,
            label: value, askedBy: value, step: value, text: value, name: value, style: { textColor: value },
          });
          if (got !== null) {
            expect(INDICATOR_STRINGS.has(got.text)).toBe(true);
            expect(styles.has(got.style)).toBe(true);
            expect(JSON.stringify(got)).not.toMatch(/Danny|Priya|PROJ|Buy/);
          }
        }
      }
    }
  });

  test('the colors are #RRGGBB, and text on background has a contrast of at least 4.5 to 1', () => {
    const luminance = (hex) => {
      const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
        .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrast = (a, b) => {
      const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    expect(contrast('#FFFFFF', '#000000')).toBeCloseTo(21, 5);
    expect(Object.keys(INDICATOR_STYLES).sort()).toEqual(['did', 'paused', 'thinking', 'unsure', 'waiting']);
    for (const [key, style] of Object.entries(INDICATOR_STYLES)) {
      expect(Object.isFrozen(style)).toBe(true);
      expect(Object.keys(style).filter((name) => !['textColor', 'borderColor', 'backgroundColor', 'textStyle'].includes(name))).toEqual([]);
      for (const name of ['textColor', 'borderColor', 'backgroundColor']) expect(style[name], `${key}.${name}`).toMatch(HEX);
      if ('textStyle' in style) expect(['bold', 'italic']).toContain(style.textStyle);
      expect(contrast(style.textColor, style.backgroundColor), key).toBeGreaterThanOrEqual(4.5);
    }
  });

  test('every sentence the indicator can show, the timer\'s too, is short enough for Zoom to take', () => {
    expect(INDICATOR_GUESSES.maxTextLength).toBe(20);
    const tooLong = [...INDICATOR_STRINGS, INDICATOR_GUESSES.timerText]
      .filter((sentence) => [...sentence].length > INDICATOR_GUESSES.maxTextLength || sentence.length > INDICATOR_GUESSES.maxTextLength);
    expect(tooLong).toEqual([]);
  });

  test('the guesses about Zoom\'s API are in one frozen block', () => {
    expect(Object.isFrozen(INDICATOR_GUESSES)).toBe(true);
    expect(INDICATOR_GUESSES.timerStartPerMinute).toBe(60);
    expect(INDICATOR_GUESSES.timerText).toBe('Timer');
  });
});

describe('what Arlo is doing right now, for a request said aloud', () => {
  const base = { phase: 'active', startedHere: true, guest: false, voiceEnabled: false, voiceProcessing: false, thinking: true };
  const text = (thinkingStep, overrides = {}) => indicatorState({ ...base, thinkingStep, ...overrides })?.text ?? null;

  test('a step the server names with a fixed sentence is shown in the table\'s own words, in the thinking look', () => {
    expect(text('Writing a summary')).toBe('Writing a summary');
    expect(text('Writing an answer')).toBe('Writing an answer');
    expect(text('Working out what was asked')).toBe('Reading the request');
    expect(text('Heard a request')).toBe('Heard a request');
    expect(indicatorState({ ...base, thinkingStep: 'Writing a summary' })).toEqual({
      key: 'thinking', text: 'Writing a summary', style: INDICATOR_STYLES.thinking,
    });
  });

  test('every step the server names has the indicator\'s own sentence for it: the step itself when it is short enough, else the same thing shorter', () => {
    // The keys are the server's STEPS sentences, which the owner's panel shows on its status line
    expect(STEP_TEXT).toEqual({
      'Heard a request': 'Heard a request',
      'Working out what was asked': 'Reading the request',
      'Writing an answer': 'Writing an answer',
      'Writing a summary': 'Writing a summary',
      'Posting to the meeting chat': 'Posting to chat',
      'Sharing the notes with everyone': 'Sharing the notes',
      'Ending note sharing': 'Ending note sharing',
      'Admitting someone from the waiting room': 'Admitting someone',
      'Inviting everyone to open Arlo': 'Inviting everyone',
      'Opening the notes for everyone': 'Opening the notes',
      'Sending a reaction': 'Sending a reaction',
      'Muting someone': 'Muting someone',
      'Opening an issue': 'Opening an issue',
      'Looking at GitHub issues': 'Checking GitHub',
      'Creating a GitHub issue': 'Creating an issue',
      'Stopping the timer': 'Stopping the timer',
      'Stopping the screen share': 'Stopping the share',
      'Closing the notes for everyone': 'Closing the notes',
      'Saving the notes to Zoom Docs': 'Saving to Zoom Docs',
      'Looking at past meetings': 'Checking meetings',
      'Starting a timer': 'Starting a timer',
      'Opening the Zoom Doc': 'Opening the Zoom Doc',
      'Posting the notes link to the chat': 'Posting a notes link',
      'Asking someone to unmute': 'Asking to unmute',
      'Muting everyone': 'Muting everyone',
      'Adding time to the timer': 'Extending the timer',
      'Pausing Arlo': 'Pausing Arlo',
      'Resuming Arlo': 'Resuming Arlo',
      'Removing Arlo': 'Removing Arlo',
      'Creating breakout rooms': 'Creating rooms',
      'Closing the breakout rooms': 'Closing rooms',
    });
    for (const [step, said] of Object.entries(STEP_TEXT)) {
      expect(text(step)).toBe(said);
      expect(INDICATOR_STRINGS.has(said)).toBe(true);
      expect(said.length).toBeLessThanOrEqual(INDICATOR_GUESSES.maxTextLength);
      // a step that is short enough is said as it is
      if (step.length <= INDICATOR_GUESSES.maxTextLength) expect(said).toBe(step);
    }
    expect(Object.keys(STEP_TEXT)).toHaveLength(31);
    // No two steps are said with the same sentence: the room can tell them apart
    expect(new Set(Object.values(STEP_TEXT)).size).toBe(31);
    // The meeting controls of 2026-12-04: exactly these eight, as the server's STEPS has them
    expect(Object.keys(STEP_TEXT).slice(23)).toEqual([
      'Asking someone to unmute', 'Muting everyone', 'Adding time to the timer', 'Pausing Arlo', 'Resuming Arlo', 'Removing Arlo',
      'Creating breakout rooms', 'Closing the breakout rooms',
    ]);
    expect(Object.isFrozen(STEP_TEXT)).toBe(true);
  });

  test('the indicator\'s sentence for a step is not a step: only the server\'s sentence is a key', () => {
    for (const said of ['Reading the request', 'Posting to chat', 'Admitting someone', 'Creating rooms']) {
      expect(text(said)).toBe('Arlo is thinking…');
      expect(fixedStep(said)).toBeNull();
    }
    for (const step of Object.keys(STEP_TEXT)) expect(fixedStep(step)).toBe(step);
    for (const step of ['Muting Ben', '', null, undefined, 7, {}, 'toString', '__proto__', 'constructor']) expect(fixedStep(step)).toBeNull();
  });

  test('a step with a name, a number or anything else in it is never shown: everyone reads the indicator', () => {
    for (const step of [
      'Muting Ben', 'Admitting Priya from the waiting room', 'Opening issue #42', 'Starting a 5 minute timer', 'Writing an answer about pricing',
      'Asking Ben to unmute', 'Adding 5 minutes to the timer', 'Creating 4 breakout rooms',
      'writing an answer', ' Writing an answer', '', null, undefined, 7, {}, ['Writing an answer'], 'toString', '__proto__', 'constructor',
    ]) {
      expect(text(step)).toBe('Arlo is thinking…');
    }
  });

  test('only while Arlo is thinking aloud, and never above paused or waiting', () => {
    expect(text('Writing an answer', { thinking: false })).toBe('Arlo is transcribing');
    expect(text('Writing an answer', { phase: 'paused' })).toBe('Arlo is paused');
    expect(text('Writing an answer', { waiting: true })).toBe('Arlo needs your OK');
    expect(text('Writing an answer', { startedHere: false })).toBeNull();
    expect(text('Writing an answer', { guest: true })).toBeNull();
  });
});

describe('a typed request that changes the meeting: its task', () => {
  const base = { phase: 'active', startedHere: true, guest: false, voiceEnabled: false, voiceProcessing: false, thinking: false };
  const state = (overrides = {}) => indicatorState({ ...base, ...overrides });

  test('a task that is one of the fixed sentences is shown in the thinking slot, in the thinking look', () => {
    expect(state({ task: 'Muting someone' })).toEqual({ key: 'thinking', text: 'Muting someone', style: INDICATOR_STYLES.thinking });
    for (const [step, said] of Object.entries(STEP_TEXT)) expect(state({ task: step })?.text).toBe(said);
  });

  test('only when thinking is not on: a spoken request\'s own step, or "Arlo is thinking…", is said first', () => {
    expect(state({ task: 'Muting someone', thinking: true, thinkingStep: 'Writing an answer' }).text).toBe('Writing an answer');
    expect(state({ task: 'Muting someone', thinking: true }).text).toBe('Arlo is thinking…');
    expect(state({ task: 'Muting someone', voiceEnabled: true, voiceProcessing: true }).text).toBe('Arlo is thinking…');
  });

  test('the order of the states is as it was: paused, waiting, the task, not sure, did, transcribing', () => {
    const task = 'Sharing the notes with everyone';
    expect(state({ task, phase: 'paused' }).key).toBe('paused');
    expect(state({ task, pausedOnServer: true }).key).toBe('paused');
    expect(state({ task, waiting: true }).key).toBe('waiting');
    expect(state({ task, unsure: true, didTool: 'share_notes' }).text).toBe('Sharing the notes');
    expect(state({ unsure: true, didTool: 'share_notes' }).key).toBe('unsure');
    expect(state({ task: null, didTool: 'share_notes' }).key).toBe('did');
    expect(state({ task: null }).key).toBe('transcribing');
    expect(state({ task, startedHere: false })).toBeNull();
    expect(state({ task, guest: true })).toBeNull();
    expect(state({ task, phase: 'stopped' })).toBeNull();
  });

  test('anything that is not one of the fixed sentences is no task: never text that was given', () => {
    for (const task of [
      'Muting Ben', 'Opening issue #42', 'Starting a 5 minute timer', 'muting someone', ' Muting someone', '', undefined, true, 7, {},
      ['Muting someone'], 'toString', '__proto__', 'constructor', 'Arlo is paused',
    ]) {
      expect(state({ task })).toEqual({ key: 'transcribing', text: 'Arlo is transcribing', style: null });
    }
  });
});
