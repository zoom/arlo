/**
 * What Zoom's Dynamic Indicator says for Arlo: a short status in Zoom's own
 * meeting window, visible to everyone in the meeting, also when the panel is closed.
 *
 * It only reflects confirmed state: transcription that the server confirmed
 * (phase 'active') or a confirmed pause of it, never a request. One client
 * sets it, the one that started the stream, so open panels do not fight over it.
 *
 * indicatorState() is the whole rule: one state at a time, the first that
 * holds, each with a fixed text and a fixed style.
 *
 *   paused        this user's own stream is paused: this panel's phase is
 *                 'paused', or the server says so while this panel still
 *                 thinks it runs (`pausedOnServer`: paused with Zoom's own
 *                 controls, or another stream keeps the meeting running)
 *   waiting       this owner has a sheet of Arlo's open (`waiting`): something
 *                 Arlo was asked waits for their OK, or Arlo asks which of
 *                 two or three things was meant. One sentence for both: the
 *                 room does not need to tell them apart
 *   thinking      the server says Arlo is handling a request (`arlo.thinking`,
 *                 to owners), or a voice command of the classic dashboard runs.
 *                 In the same place and look, when neither is on: the task
 *                 of a typed request that changes the meeting (`task`, from
 *                 `arlo.indicator`), a key of STEP_TEXT, said in that table's words
 *   unsure        for a few seconds after a request that was said aloud
 *                 and that Arlo could do nothing with (`unsure`): the person
 *                 who spoke may have no panel, and is told they were heard
 *                 and not understood. Never what was heard
 *   did           for a few seconds after Arlo did something (`didTool`: the
 *                 tool of an action that ended as done), a sentence by tool
 *   transcribing  otherwise, in Zoom's own look
 *
 * Everyone in the meeting reads this, so no state carries anything of the
 * meeting: not who asked, not what was asked, not a name, and of the step
 * Arlo is at only which of the fixed sentences it is. The table takes flags,
 * a tool name and keys of STEP_TEXT and gives one of the sentences below
 * (INDICATOR_STRINGS), each short enough for Zoom to take
 * (INDICATOR_GUESSES.maxTextLength); nothing else can be shown.
 *
 * Who sets the indicator and when it is removed do not depend on the state.
 */

/**
 * EVERYTHING HERE IS A GUESS about Zoom's API, which says only that the
 * colors are strings and `timer.start` is a number
 * (https://appssdk.zoom.us/types/ZoomSdkTypes.DynamicIndicatorOptions.html).
 * None of it was tried in a meeting, but for `maxTextLength`. Correct it
 * here and nowhere else.
 *
 *   colors               written as '#RRGGBB'. The indicator is drawn by Zoom,
 *                        not in this app's DOM, so the CSS variables of
 *                        index.css cannot be used: these are the same values,
 *                        copied (the token each one is, is named beside it).
 *                        Zoom's rule for the indicator: status cues and
 *                        timers, nothing bright or distracting, so the
 *                        backgrounds are the dark, quiet end of each color.
 *                        When Zoom refuses a call that has a style and then
 *                        accepts the same text without one, the panel sends
 *                        text only from then on (hooks/useDynamicIndicator.js)
 *   timerStartPerMinute  `timer.start` is taken to be in seconds, so a minute
 *                        is 60 of them. If it is milliseconds: 60000; minutes: 1
 *   timerText            what the indicator says beside the countdown. Whether
 *                        a timer needs a text at all is not known
 *   timerEndGraceMs      how long after the countdown's end the panel waits
 *                        before it puts Arlo's status back, so the last second
 *                        and Zoom's notification are seen
 *   A text update is taken to cancel a running timer, so the panel that
 *   started one sends each status together with the countdown, started
 *   again at the time that is left (lib/indicatorTimer.js). If Zoom keeps a
 *   countdown through a text update that costs nothing; whether a countdown
 *   started again shows Zoom's notification again is not known.
 *   timerResendMinSeconds  with less than this left of a countdown no status
 *                        is sent over it: its end is seconds away
 *   maxTextLength        the one guess here that comes from a meeting. Zoom
 *                        refuses a text that is too long with SDK error code
 *                        10149, and documents neither the limit nor the code.
 *                        Seen on 2026-12-06: every sentence of 20 characters
 *                        or fewer was accepted ("Timer", "Starting a timer",
 *                        "Stopping the timer", "Arlo is transcribing"), every
 *                        one of 26 or more was refused. Where between 21 and
 *                        25 the limit sits is not known, so 20 is a guess on
 *                        the safe side. Every sentence here is held to it by
 *                        a test
 */
export const INDICATOR_GUESSES = Object.freeze({
  colors: Object.freeze({
    mutedText: '#A1A1AA', // --muted-foreground (dark)
    mutedBackground: '#27272A', // --muted (dark)
    mutedBorder: '#71717A', // --color-text-disabled (dark)
    accentText: '#FFFFFF', // --accent-foreground
    accentBackground: '#1E3A8A', // --color-accent-disabled (dark)
    accentBorder: '#60A5FA', // --accent (dark)
    successText: '#FFFFFF',
    successBackground: '#166534', // --color-success-dark
    successBorder: '#4ADE80', // --color-success (dark)
  }),
  timerStartPerMinute: 60,
  timerText: 'Timer',
  timerEndGraceMs: 1500,
  timerResendMinSeconds: 3,
  maxTextLength: 20,
});

/** Zoom's countdown from this many seconds: what `timer` of setDynamicIndicator is given, to start one and to keep one through a status. */
export const countdownFrom = (seconds) => ({
  action: 'start', direction: 'down', start: seconds, showNotification: true, withSound: false,
});

const COLORS = INDICATOR_GUESSES.colors;

export const INDICATOR_TEXT = Object.freeze({
  transcribing: 'Arlo is transcribing',
  listening: 'Arlo is listening',
  thinking: 'Arlo is thinking…',
  waiting: 'Arlo needs your OK',
  unsure: 'Arlo isn\'t sure',
  paused: 'Arlo is paused',
});

/**
 * What Arlo just did, by the tool of the action. Never who or what: "someone",
 * "a participant", "an issue". A tool that is not here has no such state (a
 * reaction is seen as it is; an answer or a summary is the asker's own; a
 * timer is on the indicator itself, also when time is added to it; Arlo
 * paused is the indicator's own "Arlo is paused", and resumed or removed is
 * seen there too). Unmuting is "asked": Zoom asks that person first.
 */
export const DID_TEXT = Object.freeze({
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

/**
 * What Arlo is doing right now for a request that was said aloud: the step
 * the server names (`step` of `arlo.thinking`, a sentence of the server's
 * STEPS table). The key is the server's sentence, which is also what the
 * owner's panel shows on its status line; the value is what the indicator
 * says for it: the same thing in at most INDICATOR_GUESSES.maxTextLength
 * characters, because Zoom refuses a longer text. A sentence that is short
 * enough is said as it is. Only the steps that are one fixed sentence are
 * here, and what is shown is this table's own text, never the server's. A
 * step that carries a name, a number or a length ("Muting Ben", "Opening
 * issue #42", "Starting a 5 minute timer") is not here, and neither is
 * anything else the server might send. For such a step the server also names
 * the one without its variable part (`publicStep`: "Muting someone",
 * "Opening an issue", "Starting a timer", "Asking someone to unmute",
 * "Adding time to the timer", "Creating breakout rooms"), which is a key
 * here; with neither, the indicator says "Arlo is thinking…".
 * Everyone reads the indicator, so nothing of a request ever reaches it;
 * what was said aloud everyone heard, and these sentences say no more than
 * which kind of thing it was.
 *
 * The same keys are the task of a typed request that changes the meeting
 * (`step` of `arlo.indicator`).
 */
export const STEP_TEXT = Object.freeze({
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

const isStep = (step) => typeof step === 'string' && Object.prototype.hasOwnProperty.call(STEP_TEXT, step);
/** What the indicator says for a step when the step is exactly one of the table's keys, or null: the only way a step becomes text for the indicator. */
const stepText = (step) => (isStep(step) ? STEP_TEXT[step] : null);
/** The step itself (the server's sentence, a key of the table) when it is exactly one of them, or null. Never the indicator's shorter text: the table is asked with this. */
export const fixedStep = (step) => (isStep(step) ? step : null);

const muted = { textColor: COLORS.mutedText, borderColor: COLORS.mutedBorder, backgroundColor: COLORS.mutedBackground };
const accent = { textColor: COLORS.accentText, borderColor: COLORS.accentBorder, backgroundColor: COLORS.accentBackground };
const success = { textColor: COLORS.successText, borderColor: COLORS.successBorder, backgroundColor: COLORS.successBackground };

/** The style of each state that has one: SetDynamicIndicatorStyleInput's four fields. Transcribing has none: Zoom's own look. */
export const INDICATOR_STYLES = Object.freeze({
  paused: Object.freeze({ ...muted, textStyle: 'italic' }),
  waiting: Object.freeze({ ...accent, textStyle: 'bold' }),
  thinking: Object.freeze({ ...accent }),
  // Muted like "paused", and not italic: told apart from it, and nothing to act on
  unsure: Object.freeze({ ...muted }),
  did: Object.freeze({ ...success }),
});

/** Every text the indicator can show, the timer's included. */
export const INDICATOR_STRINGS = Object.freeze(new Set([
  ...Object.values(INDICATOR_TEXT), ...Object.values(DID_TEXT), ...Object.values(STEP_TEXT), INDICATOR_GUESSES.timerText,
]));

const didText = (tool) => (typeof tool === 'string' && Object.prototype.hasOwnProperty.call(DID_TEXT, tool) ? DID_TEXT[tool] : null);
/** Whether an action of this tool that was done is said on the indicator. */
export const hasDidText = (tool) => didText(tool) !== null;

/** The state to show: { key, text, style } (style null: Zoom's own look), or null for no indicator. */
export function indicatorState({
  phase, pausedOnServer = false, startedHere, guest, voiceEnabled, voiceProcessing, thinking = false, thinkingStep = null, waiting = false, didTool = null,
  unsure = false, task = null,
} = {}) {
  if (startedHere !== true || guest === true) return null;
  if (phase === 'paused' || (phase === 'active' && pausedOnServer === true)) {
    return { key: 'paused', text: INDICATOR_TEXT.paused, style: INDICATOR_STYLES.paused };
  }
  if (phase !== 'active') return null;
  if (waiting === true) return { key: 'waiting', text: INDICATOR_TEXT.waiting, style: INDICATOR_STYLES.waiting };
  if (thinking === true || (voiceEnabled && voiceProcessing)) {
    // What it is doing, when the server named a step that is one fixed sentence
    const doing = thinking === true ? stepText(thinkingStep) : null;
    return { key: 'thinking', text: doing ?? INDICATOR_TEXT.thinking, style: INDICATOR_STYLES.thinking };
  }
  // The task of a typed request that changes the meeting: the same place and look
  const taskText = stepText(task);
  if (taskText !== null) return { key: 'thinking', text: taskText, style: INDICATOR_STYLES.thinking };
  if (unsure === true) return { key: 'unsure', text: INDICATOR_TEXT.unsure, style: INDICATOR_STYLES.unsure };
  const did = didText(didTool);
  if (did !== null) return { key: 'did', text: did, style: INDICATOR_STYLES.did };
  return { key: 'transcribing', text: voiceEnabled ? INDICATOR_TEXT.listening : INDICATOR_TEXT.transcribing, style: null };
}

/** The text to show, or null for no indicator. */
export const indicatorText = (inputs) => indicatorState(inputs)?.text ?? null;
