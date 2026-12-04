/**
 * The only tools Arlo has: what a model may pick from when someone asks Arlo
 * for something, and the check every pick goes through.
 *
 * A model never decides what is allowed. It names one tool from this table and
 * gives arguments; validateToolCall() accepts the call only when the tool is
 * in the table and the arguments are exactly the ones listed, inside their
 * limits. A call that fails is refused, not repaired. Who may ask for a tool,
 * and whether an owner must approve it, is decided elsewhere from `runs` and
 * `changesMeeting`, never from anything the model says.
 *
 * `runs`: 'server' (the server does it from what it stored) or 'panel' (it
 * needs the Zoom Apps SDK, so an owner's open panel does it).
 * `changesMeeting`: whether people in the meeting see an effect.
 * `needsHost`: the panel that runs it must be a host's or co-host's.
 * `connector`: it acts outside the meeting through a connector
 * (services/connectors/), as one person who connected their own account:
 * the owner who typed the request, or the owner who pressed the approval.
 * `changesOutside`: it writes something there (a new GitHub issue). Such a
 * tool always needs the approval sheet.
 *
 * An argument is text within a length, or (`enum`) one of a fixed list of
 * names, which is how a reaction is given: a model never writes the emoji.
 *
 * An issue's number (`number` of open_issue) is rebuilt by lib/github.js: a
 * whole number from 1 to 9999999, or the same as plain digits, or the call is
 * refused. `share` is a boolean and nothing else. No tool takes a URL or a
 * repository: the one URL there is, is built by the server from the
 * deployment's GitHub repository and that number. Without a repository
 * (GITHUB_DEFAULT_REPO) the tool is not in the table.
 *
 * A timer's length (`minutes` of set_timer) is a whole number from 1 to 120:
 * a JSON integer, or the same written as plain digits ("5"), rebuilt as the
 * number. "5.5", "five" and anything else is refused. The minutes added to a
 * timer that runs (`minutes` of extend_timer, 1 to 60) and the number of
 * breakout rooms (`count` of create_breakout_rooms, 1 to 50, Zoom's own
 * limits) are read the same way.
 *
 * The three GitHub tools (github_list_issues, github_get_issue,
 * github_create_issue) are in the table only when "Connect GitHub" is
 * available on the deployment (the GitHub App's settings and the repository);
 * the table is the meeting's, not one person's, so whether someone is
 * connected is asked when a tool runs. Their arguments are checked by the
 * connector's own reader (readArgs, services/connectors/github.js): optional
 * ones may be left out, text is cleaned to plain text and refused when too
 * long, and a new issue's title and description must fit the approval sheet
 * together, which shows all of what is sent.
 *
 * zoom_save_notes ("open the notes as a doc") is in the table only with
 * ZOOM_MCP_ENABLED=true. A model gives it a title (optional) and what happens
 * with the document (`then`: 'show' or 'chat'), and nothing else: never the
 * notes' text, a URL, a folder or a file id. Its arguments are checked by
 * the connector's own reader (readArgs, services/connectors/zoom.js). It
 * always needs the approval sheet.
 *
 * zoom_find_meetings and zoom_meeting_summary (the asker's past Zoom
 * meetings) are in the table with the same switch. A model gives words to
 * search by and one of three time windows, and nothing else: never a meeting
 * id, a date or a URL (readMeetingArgs, services/connectors/zoomMeetings.js).
 *
 * `spoken: true` marks the tools that run without the approval sheet when a
 * speaker the server knows to be an owner asks aloud (services/agent/
 * speakerMatch.js; owner's grading of 2026-12-02): answers and lookups that
 * only that owner then sees, and fixed actions with an undo (sharing the
 * notes, opening them for everyone and closing them again, a timer and more
 * time on it, stopping their own screen share, pausing Arlo, opening an issue
 * in their own browser), and their own reaction (owner's decision of
 * 2026-12-02: it is sent from that owner's panel, as them). Everything
 * else keeps the sheet whoever spoke. For a tool that changes the meeting
 * that still needs the words to say it (typedRequestCovers,
 * services/agent/policy.js): what the model worked out from the meeting's
 * state gets the sheet.
 *
 * `appliesWhen(facts)` is on a tool whose use depends on what is running in
 * the meeting (stopping, closing): given the facts the server holds about the
 * meeting (services/agent/meetingState.js buildState: `notesShared`,
 * `collaborate`, `sharingScreen`, `sharingArlo`, `timerRunning`, each true,
 * false or null for not known) it answers 'yes' (its thing is known to run),
 * 'no' (known not to) or 'maybe' (not known). applies(tool, facts) asks it,
 * and answers 'open' for a tool without one: there is nothing in the
 * meeting's state such a tool has to fit. The agent drops a pick that
 * answers 'no' before any sheet, and prefers a 'yes' to a 'maybe'. The
 * descriptions of those tools say what the tool does and when it applies,
 * not which words ask for it: the model that picks is shown the meeting's
 * state as fixed sentences and works out what a loose "stop that" means.
 *
 * This file has no code that runs a tool.
 */
const { showableName } = require('../../lib/displayName');
const { readGithubRepo, normalizeIssueNumber, MAX_ISSUE_NUMBER } = require('../../lib/github');
const { readArgs: readGithubArgs } = require('../connectors/github');
const { readArgs: readZoomArgs, THEN: ZOOM_THEN, MAX_TITLE_CHARS: MAX_DOC_TITLE_CHARS } = require('../connectors/zoom');
const { readMeetingArgs, WHEN: ZOOM_WHEN, MAX_QUERY_CHARS: MAX_MEETING_QUERY_CHARS } = require('../connectors/zoomMeetings');
const {
  NOT_IN_TEXT, chatText, MAX_CHAT_MESSAGE_CHARS, MAX_CHAT_ANSWER_CHARS, REACTION_NAMES, TIMER_MIN_MINUTES, TIMER_MAX_MINUTES, issueSheetBody,
  EXTEND_MIN_MINUTES, EXTEND_MAX_MINUTES, ROOMS_MIN_COUNT, ROOMS_MAX_COUNT,
} = require('./texts');

const text = (description, maxLength) => ({ type: 'string', description, maxLength });
// One of a fixed list of names: the model is told the list, and the server checks it again
const oneOf = (description, names) => ({ type: 'string', description, enum: [...names] });
// Yes or no: true or false and nothing else, never a word for one
const yesNo = (description) => ({ type: 'boolean', description });
// A whole number within limits, and nothing else
const whole = (description, minimum, maximum) => ({
  type: 'integer', description, minimum, maximum,
});
// `optional`: the names of the properties that may be left out
const parameters = (properties = {}, optional = []) => ({
  type: 'object', properties, required: Object.keys(properties).filter((key) => !optional.includes(key)), additionalProperties: false,
});

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

// Whether what Arlo writes (an answer, a summary) is to go to the meeting chat.
// Then an owner is shown the text and posts it with one press; it is never
// posted unseen. Left out: the text is the asker's own
const POST_IT = yesNo('true only when the asker wants it put in the meeting chat for everyone, like "in the chat", "to the chat" or "post it". Otherwise leave it out.');

/** One fact about the meeting as it is asked about here: true, false, or null for anything else (not known). */
const fact = (facts, key) => {
  const value = facts !== null && typeof facts === 'object' ? facts[key] : null;
  return value === true || value === false ? value : null;
};

const TABLE = deepFreeze([
  {
    name: 'answer_from_meeting',
    spoken: true,
    description: 'Answer a question about what was said or decided in this meeting, from its transcript. Use for a specific question about the meeting, its people or what was said, also when the asker wants the answer put in the meeting chat (then post is true), and for a question that could be about the meeting or about the world. Not for a general question that nothing said in this meeting could answer (that is answering a general question), and not for a statement that asks nothing.',
    parameters: parameters({ question: text('The question, in the asker\'s own words.', 500), post: POST_IT }, ['post']),
    runs: 'server',
    changesMeeting: false,
  },
  {
    name: 'answer_general',
    spoken: true,
    // One model call that is given the question, today's date and the asker's
    // time zone, and nothing of the meeting (services/openrouter.js
    // answerGeneral). The answer goes where an answer from the meeting goes,
    // and says that it is not from the meeting. Where the deployment has web
    // search on, that one call may search once; the model that picks is not
    // told whether it can, so there is one boundary to draw: meeting or world
    description: 'Answer a general question about the world that nothing said in this meeting could answer: a fact, a date or a holiday, a definition, a conversion, a calculation, a short explanation. Also something current (the weather, news, a price), whether or not this deployment can look it up. Also when the asker wants the answer put in the meeting chat (then post is true). Not for anything about this meeting, its people or what was said in it (that is answering from the meeting), and not for a remark that asks nothing.',
    parameters: parameters({ question: text('The question, in the asker\'s own words.', 500), post: POST_IT }, ['post']),
    runs: 'server',
    changesMeeting: false,
  },
  {
    name: 'summarize_so_far',
    spoken: true,
    description: 'Summarize the meeting so far. Use when asked for a summary, a recap, or what someone missed, also when asked to put, post or write a summary or a recap in the meeting chat (then post is true). A summary in the chat is this, not sharing the notes and not posting a message.',
    parameters: parameters({ post: POST_IT }, ['post']),
    runs: 'server',
    changesMeeting: false,
  },
  {
    name: 'post_to_chat',
    description: 'Post a short message, given by the asker, to the meeting chat. Use only when asked to post, write, send or tell something in the chat. Not for the notes, also when the chat is named: putting the notes in the chat is sharing the notes.',
    // 300: the approval sheet shows the whole message as its body, so what an
    // owner approves is what is posted
    parameters: parameters({ message: text('The message to post, as the asker gave it. At most 300 characters.', MAX_CHAT_MESSAGE_CHARS) }),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'admit_from_waiting_room',
    description: 'Let one named person in from the waiting room. Use only when the asker names the person.',
    parameters: parameters({ name: text('The name of the person to admit, exactly as the asker said it.', 100) }),
    runs: 'panel',
    changesMeeting: true,
    needsHost: true,
  },
  {
    name: 'share_notes',
    spoken: true,
    // Turns "notes shared with everyone" on (the same switch as the owner's
    // setting): the server does it, no panel is needed
    description: 'Share Arlo\'s notes of this meeting with everyone in the meeting: they become visible in Arlo for people who have it open. Use when asked to share, send or show the notes, also when asked to post, put or drop the notes in the chat or to give everyone a copy. Not for opening the notes on everyone\'s screen.',
    parameters: parameters(),
    runs: 'server',
    changesMeeting: true,
  },
  {
    name: 'stop_sharing_notes',
    spoken: true,
    // Turns "notes shared with everyone" off: the server does it. The owners'
    // panels then end Zoom's Collaborate mode when the notes were open in it
    description: 'Make Arlo\'s notes private again: stop sharing them with everyone in the meeting. Notes that are open for everyone as a document close too. Applies while the notes are shared. Not for pausing or removing Arlo, and not for stopping the transcription.',
    parameters: parameters(),
    runs: 'server',
    changesMeeting: true,
    // The server knows whether the notes are shared: never 'maybe' for a meeting it holds
    appliesWhen: (facts) => {
      const shared = fact(facts, 'notesShared');
      if (shared === null) return 'maybe';
      return shared ? 'yes' : 'no';
    },
  },
  {
    name: 'close_notes_for_everyone',
    spoken: true,
    // The panel of the owner who typed or approved it ends Zoom's Collaborate
    // mode. The notes stay shared in Arlo: that is the other tool's to end
    description: 'Close the notes document that is open for everyone (Zoom\'s Collaborate mode). The notes stay shared in Arlo. Applies while the notes are open for everyone.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
    // An owner's panel says whether it runs in Collaborate. That is the
    // panel's word (how Zoom reports Collaborate was never seen in a client),
    // and the panel that says no may be another owner's: false is never "no"
    appliesWhen: (facts) => (fact(facts, 'collaborate') === true ? 'yes' : 'maybe'),
  },
  {
    name: 'invite_everyone',
    // Two things in this order: the server shares the notes (as share_notes
    // does), then an owner's panel sends Zoom's invitation to open the app
    description: 'Share Arlo\'s notes with everyone and send everyone in the meeting an invitation to open Arlo. Use only when asked to invite people to Arlo or to the notes. Not for only sharing the notes, not for opening the notes for everyone, not for inviting someone to the meeting, and not for inviting one person.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'open_notes_for_everyone',
    spoken: true,
    // Two things in this order, like invite_everyone: the server shares the
    // notes, then the panel of the owner who agreed starts Zoom's Collaborate
    // mode, which opens Arlo for everyone in the meeting (and shows that
    // owner's Arlo view as a screen share to people without the app)
    description: 'Open Arlo\'s notes for everyone in the meeting as a shared document that everyone looks at together. Use when asked to open, put up, bring up or show the notes for everyone, for the whole meeting, or to look at the notes together. Not for only making the notes visible in Arlo (that is sharing the notes), and not for sending an invitation to open Arlo.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'send_reaction',
    // An owner the server knows to be speaking has their own reaction sent
    // from their own panel without the sheet, when the whole sentence asks
    // for it (spokenSendsReaction, services/agent/policy.js)
    spoken: true,
    description: 'Send one emoji reaction in the meeting. Use only when asked to react, or for a thumbs up, applause, a heart, a laugh, a celebration or a wow. Not for posting text in the chat, not for raising a hand, and not when someone only says they like something or gives their own thumbs up or opinion, like thumbs up from me on that.',
    parameters: parameters({ reaction: oneOf('Which reaction: thumbs_up, clap (applause), heart (love), joy (laughing), tada (celebration), open_mouth (wow, surprise).', REACTION_NAMES) }),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'mute_participant',
    description: 'Mute one named person in the meeting. Use only when asked to mute and the asker names the person. It mutes only: not when asked to unmute someone (that is asking a person to unmute), and not for muting everyone at once (that is muting everyone).',
    parameters: parameters({ name: text('The name of the person to mute, exactly as the asker said it.', 100) }),
    runs: 'panel',
    changesMeeting: true,
    needsHost: true,
  },
  {
    name: 'unmute_participant',
    // Zoom asks that person, who can decline: done means asked
    description: 'Ask one named person in the meeting to unmute. Use only when asked to unmute someone or to let someone speak again, and the asker names the person. One person at a time. Not for muting anyone, and not for unmuting everyone.',
    parameters: parameters({ name: text('The name of the person to unmute, exactly as the asker said it.', 100) }),
    runs: 'panel',
    changesMeeting: true,
    needsHost: true,
  },
  {
    name: 'mute_everyone',
    description: 'Mute everyone in the meeting at once. Use only when asked to mute everyone, everybody, all or the whole room. Not for muting one named person (that is muting one person), not for muting everyone except someone, and it can never unmute anyone.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
    needsHost: true,
  },
  {
    name: 'set_timer',
    spoken: true,
    // The panel of the owner who typed or approved it starts a countdown in
    // Zoom's Dynamic Indicator, which everyone in the meeting sees
    description: 'Start a countdown timer that everyone in the meeting sees. Use only when asked to set or start a timer, or to put an amount of time on the clock, and the asker says how long. Not for adding time to a timer that runs, like add two minutes to the timer (that is adding time to the timer). Not when time is only talked about, like we have five minutes left, and not for a reminder or an alarm at a time of day.',
    parameters: parameters({ minutes: whole('How long, in whole minutes, from 1 to 120, as the asker said it.', TIMER_MIN_MINUTES, TIMER_MAX_MINUTES) }),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'extend_timer',
    spoken: true,
    // The panel that started the countdown adds to it, and moves the end time it keeps
    description: 'Add time to the countdown timer that runs, like add two minutes to the timer, or give us five more minutes on the clock. Use only when the asker says how much. Applies while a timer runs. Not for starting a new timer (that is starting a timer), and not for ending it.',
    parameters: parameters({ minutes: whole('How much to add, in whole minutes, from 1 to 60, as the asker said it.', EXTEND_MIN_MINUTES, EXTEND_MAX_MINUTES) }),
    runs: 'panel',
    changesMeeting: true,
    // As stopping it: a panel that was reloaded no longer knows of its timer, so false is never "no"
    appliesWhen: (facts) => (fact(facts, 'timerRunning') === true ? 'yes' : 'maybe'),
  },
  {
    name: 'stop_timer',
    spoken: true,
    description: 'End the countdown timer. Applies while a timer runs.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
    // A panel that was reloaded no longer knows of the timer it started: false is never "no"
    appliesWhen: (facts) => (fact(facts, 'timerRunning') === true ? 'yes' : 'maybe'),
  },
  {
    name: 'stop_screen_share',
    spoken: true,
    // The panel of the owner who typed or approved it ends its own share:
    // Arlo's view when that is what it shares, otherwise that person's screen
    description: 'Stop the screen share of the person who uses Arlo. Applies while they share their screen or Arlo\'s view.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
    // A share that began before the panel loaded is not seen by it: false is never "no"
    appliesWhen: (facts) => (fact(facts, 'sharingScreen') === true || fact(facts, 'sharingArlo') === true ? 'yes' : 'maybe'),
  },
  {
    name: 'pause_arlo',
    spoken: true,
    // The status line's Pause, on the panel of the owner whose stream it is.
    // A paused Arlo hears nothing: it is resumed from the panel
    description: 'Pause Arlo: it stops listening and the transcript and the notes stop growing until Arlo is resumed. Use when asked to pause Arlo, the transcript, the transcription or the note-taking. Not for stopping the timer, not for stopping sharing the notes or a screen, and not for removing Arlo from the meeting (that is removing Arlo).',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'resume_arlo',
    description: 'Resume Arlo after it was paused: it listens again. Use when asked to resume or unpause Arlo, the transcript or the transcription. Not for a timer, and not for sharing the notes again.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'remove_arlo',
    // The status line's Remove Arlo: that owner's stream ends
    description: 'Remove Arlo from this meeting: the transcript stops for good. Use when asked to remove Arlo, to stop transcribing or to stop the transcript. Not for pausing for a while (that is pausing Arlo), not for stopping the timer, and not for stopping sharing the notes or a screen.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'create_breakout_rooms',
    // Always after the approval sheet, whoever typed what: Zoom replaces the
    // rooms that exist, and the sheet says so and "People are assigned
    // automatically." Whether opening the rooms moves them is not known
    // (MEETING_CONTROL_GUESSES.openMovesPeople, frontend/src/lib/meetingControls.js)
    description: 'Create breakout rooms and open them: people are assigned automatically and moved into the rooms. Use only when asked to create, make or open breakout rooms, or to split people into rooms or groups, and the asker says how many rooms. Not for closing the rooms or bringing people back (that is closing the breakout rooms).',
    parameters: parameters({ count: whole('How many rooms, a whole number from 1 to 50, as the asker said it. A number that was spoken as a word ("four") is given as digits (4).', ROOMS_MIN_COUNT, ROOMS_MAX_COUNT) }),
    runs: 'panel',
    changesMeeting: true,
    needsHost: true,
  },
  {
    name: 'close_breakout_rooms',
    description: 'Close the breakout rooms and bring everyone back to the main meeting. Use when asked to close or end the breakout rooms, or to bring everyone back. Not for closing the notes, and not for creating rooms.',
    parameters: parameters(),
    runs: 'panel',
    changesMeeting: true,
    needsHost: true,
  },
  {
    name: 'open_issue',
    spoken: true,
    // The panel of the owner who typed or approved it opens the issue in the
    // system browser and, when asked, Zoom's share dialog, where that owner
    // picks the window. Only with GITHUB_DEFAULT_REPO (listTools below)
    description: 'Open one issue that exists in the team\'s GitHub repository in the asker\'s web browser, by its number, and bring up screen sharing when that is asked too. Use only when asked to open or pull up an issue and the asker gives its number, like open issue 42, or pull up issue 42 and share it. Not when asked to show an issue to everyone or put it on screen (that is looking the issue up). Not when no number is given (to open an issue about something is creating a new issue), not for what an issue says, not for a link, a web page or another repository, and not when an issue is only talked about.',
    parameters: parameters({
      number: whole('The issue number as digits, from 1 to 9999999. A number that was spoken as words ("forty two") is given as digits (42). Never a link.', 1, MAX_ISSUE_NUMBER),
      share: yesNo('true only when the asker also asked to share it or to share the screen. Otherwise false.'),
    }),
    runs: 'panel',
    changesMeeting: true,
  },
  {
    name: 'github_list_issues',
    spoken: true,
    // The server asks GitHub, as the owner who typed it or agreed to it. What
    // comes back goes to that owner's panel and nowhere else
    description: 'List the open issues of the team\'s GitHub repository. Use when asked to show, list or look up the open issues, the bugs, or the issues about something or with a label. Not for opening one issue in the browser, not for what one numbered issue says, not for creating an issue, and not when issues are only talked about, like the open issues are piling up.',
    parameters: parameters({
      query: text('Words to look for in the issue titles, only when the asker gave some. Otherwise leave it out.', 100),
      label: text('One label name, only when the asker named a label. Otherwise leave it out.', 50),
    }, ['query', 'label']),
    runs: 'server',
    changesMeeting: false,
    connector: 'github',
  },
  {
    name: 'github_get_issue',
    spoken: true,
    description: 'Look up what one issue of the team\'s GitHub repository says, by its number, and show it in Arlo, from where it can be shown to the whole meeting. Use when asked what an issue is about, what it says, or for its status, like what is issue 42 about, and when asked to show an issue to everyone or put it on screen, like show issue 42 to everyone. Not for opening the issue in the web browser (that is opening an issue).',
    parameters: parameters({
      number: whole('The issue number as digits, from 1 to 9999999. A number that was spoken as words ("forty two") is given as digits (42). Never a link.', 1, MAX_ISSUE_NUMBER),
    }),
    runs: 'server',
    changesMeeting: false,
    connector: 'github',
  },
  {
    name: 'github_create_issue',
    // Always after the approval sheet, which shows the title and the
    // description in full; created as the owner who agrees
    description: 'Create a new issue in the team\'s GitHub repository. Use when asked to create, file, log or open a new issue or a bug and the asker says what it is about, like open an issue: checkout fails on Safari, or file a bug for the login timeout. Not when the asker gives the number of an issue that exists (that is opening or looking up an issue), and not when a problem is only talked about.',
    parameters: parameters({
      title: text('A short title for the new issue, in the asker\'s own words. 3 to 200 characters.', 200),
      body: text('A description, only when the asker gave more than fits a title. At most 300 characters. Otherwise leave it out.', 300),
    }, ['body']),
    runs: 'server',
    changesMeeting: false,
    changesOutside: true,
    connector: 'github',
  },
  {
    name: 'zoom_find_meetings',
    spoken: true,
    // The server asks Zoom's MCP server, as the owner who asked or agreed,
    // with that owner's own Zoom sign-in. What comes back goes to the model
    // that answers, and its answer to that owner's panel and nowhere else
    description: 'List the past Zoom meetings of the person who uses Arlo. Use when asked which meetings there were, or when an earlier meeting about something took place, like when did we last meet about pricing, or what meetings did I have last week. Not for anything said in this meeting (that is answering from the meeting), not for what an earlier meeting decided (that is the summary of a past meeting), and not when an earlier meeting is only mentioned, like we met about pricing last week.',
    parameters: parameters({
      query: text('Words to look for in the meetings, only when the asker gave some, like pricing. Otherwise leave it out. Never a date.', MAX_MEETING_QUERY_CHARS),
      when: oneOf('How far back to look, only when the asker said: last_7_days for this or last week, last_30_days for this or last month, last_90_days for longer ago. Otherwise leave it out.', ZOOM_WHEN),
    }, ['query', 'when']),
    runs: 'server',
    changesMeeting: false,
    connector: 'zoom_meetings',
  },
  {
    name: 'zoom_meeting_summary',
    spoken: true,
    description: 'Show the summary Zoom wrote of one earlier meeting. Use when asked what came out of, what was decided in, or for the summary or recap of an earlier meeting, like what came out of last week\'s pricing sync, or what did we decide in the last roadmap meeting. Not for a summary of this meeting (that is summarizing so far), and not for a question about what was said in this meeting.',
    parameters: parameters({
      query: text('The words the asker used for which meeting it is, like pricing sync. 2 to 100 characters. Never a date.', MAX_MEETING_QUERY_CHARS),
      when: oneOf('How far back to look, only when the asker said: last_7_days for this or last week, last_30_days for this or last month, last_90_days for longer ago. Otherwise leave it out.', ZOOM_WHEN),
    }, ['when']),
    runs: 'server',
    changesMeeting: false,
    connector: 'zoom_meetings',
  },
  {
    name: 'zoom_save_notes',
    // Always after the approval sheet. The server writes the notes into a new
    // Zoom Doc of the owner who agreed, with that owner's own Zoom sign-in;
    // then that owner's panel opens it with the share dialog, or posts its
    // link in the chat. Only with ZOOM_MCP_ENABLED (listTools below)
    description: 'Save Arlo\'s notes of this meeting as a Zoom Doc, a document in Zoom Docs. Use only when a doc, a document or a Zoom Doc of the notes is asked for, like open the notes for this meeting as a doc, or share these notes as a doc. Not for sharing the notes without a document (that is sharing the notes, visible in Arlo), not for opening the notes for everyone to look at together in Arlo, and not for posting a message in the chat.',
    parameters: parameters({
      title: text('A title for the document, only when the asker gave one. 3 to 120 characters. Otherwise leave it out.', MAX_DOC_TITLE_CHARS),
      then: oneOf('What happens with the document: show when asked to open, show or put up the notes as a doc; chat when asked to share, send or post the notes as a doc, or to put a doc of the notes in the chat.', ZOOM_THEN),
    }, ['title']),
    runs: 'server',
    changesMeeting: true,
    connector: 'zoom',
  },
]);

/** Every tool name there is, also the ones a deployment has turned off. */
const ALL_TOOL_NAMES = Object.freeze(TABLE.map((tool) => tool.name));
/** What a request is recorded under when no tool was found for it. Never a tool. */
const NO_TOOL_NAME = 'none';
/** The tools an owner's open panel does with the Zoom Apps SDK. */
const PANEL_TOOL_NAMES = Object.freeze(TABLE.filter((tool) => tool.runs === 'panel').map((tool) => tool.name));

/** The panel tools only a host's or co-host's panel may run. */
const HOST_TOOL_NAMES = Object.freeze(TABLE.filter((tool) => tool.runs === 'panel' && tool.needsHost === true).map((tool) => tool.name));

/**
 * The deployment's GitHub repository (GITHUB_DEFAULT_REPO as config accepted
 * it, "owner/name"), or null. Read when asked: config needs the environment.
 * `{ githubRepo }` overrides the setting (tests, the evaluation script): a
 * repository as config accepts one, anything else is none.
 */
function githubRepo(options) {
  if (options && Object.prototype.hasOwnProperty.call(options, 'githubRepo')) {
    const given = options.githubRepo;
    return typeof given === 'string' && readGithubRepo(given).repo === given ? given : null;
  }
  // eslint-disable-next-line global-require
  const configured = require('../../config').githubRepo;
  return typeof configured === 'string' && readGithubRepo(configured).repo === configured ? configured : null;
}

/**
 * Whether people can connect their own GitHub account on this deployment (the
 * GitHub App's settings and a repository, config.githubConnectAvailable). Read
 * when asked. `{ githubConnect }` overrides the setting (tests, the
 * evaluation script); without a repository there is none whatever it says.
 */
function githubConnectOn(options) {
  if (githubRepo(options) === null) return false;
  if (options && typeof options.githubConnect === 'boolean') return options.githubConnect;
  // An override of the repository alone (tests) says nothing about the app
  if (options && Object.prototype.hasOwnProperty.call(options, 'githubRepo')) return false;
  // eslint-disable-next-line global-require
  return require('../../config').githubConnectAvailable === true;
}

/**
 * Whether this deployment saves notes to Zoom Docs (ZOOM_MCP_ENABLED=true).
 * Read when asked. `{ zoomDocs }` overrides the setting (tests, the
 * evaluation script).
 */
function zoomDocsOn(options) {
  if (options && typeof options.zoomDocs === 'boolean') return options.zoomDocs;
  // eslint-disable-next-line global-require
  return require('../../config').zoomMcpEnabled === true;
}

/**
 * The tools of this deployment, in the table's order. Frozen.
 * `{ githubRepo, githubConnect, zoomDocs }` override the settings (tests).
 */
function listTools(options) {
  const issues = githubRepo(options) !== null;
  const connect = githubConnectOn(options);
  const docs = zoomDocsOn(options);
  return TABLE.filter((tool) => (tool.name !== 'open_issue' || issues)
    && (tool.connector !== 'github' || connect) && (tool.connector !== 'zoom' || docs)
    // The reads of past meetings come with the same switch: Zoom's MCP server
    && (tool.connector !== 'zoom_meetings' || docs));
}

const toolNames = (options) => listTools(options).map((tool) => tool.name);

const APPLIES = new Set(['yes', 'no', 'maybe']);

/**
 * Whether a tool fits what is running in the meeting: 'yes', 'no' or 'maybe'
 * from the tool's own `appliesWhen`, or 'open' for a tool that has none.
 * `tool`: an entry of the table. `facts`: as buildState gives them
 * (services/agent/meetingState.js); anything that is not true or false is not
 * known. Never throws; an answer that is not one of the three is 'maybe'.
 */
function applies(tool, facts) {
  if (tool === null || typeof tool !== 'object' || typeof tool.appliesWhen !== 'function') return 'open';
  try {
    const answer = tool.appliesWhen(facts);
    return APPLIES.has(answer) ? answer : 'maybe';
  } catch {
    return 'maybe';
  }
}

/** One tool by name, or null: also for a name that is not a string or is turned off. */
function getTool(name, options) {
  if (typeof name !== 'string') return null;
  return listTools(options).find((tool) => tool.name === name) || null;
}

// Never part of an argument: NOT_IN_TEXT (services/agent/texts.js). A chat
// message may be given with line breaks; they become spaces (chatText).
const NOT_IN_A_MESSAGE = new RegExp(NOT_IN_TEXT.source.replace('\\u200D', '\\u200D\\n\\r\\t'), 'u');

// No name of a list is longer; anything longer is not looked at
const MAX_ENUM_VALUE_CHARS = 40;

/** One argument, trimmed, or null when it is not allowed. `property`: its entry in the tool's parameters. */
function readArgument(key, value, property) {
  // true or false as such: "true", 1 or "yes" is refused, never read as one
  if (property.type === 'boolean') return typeof value === 'boolean' ? value : null;
  // An issue number is rebuilt, or it is not one (lib/github.js)
  if (key === 'number') return normalizeIssueNumber(value);
  if (property.type === 'integer') {
    // A whole number, or the same as plain digits; never rounded or read out of a word
    const number = typeof value === 'string' && /^[1-9][0-9]{0,2}$/.test(value) ? Number(value) : value;
    return Number.isInteger(number) && number >= property.minimum && number <= property.maximum ? number : null;
  }
  if (typeof value !== 'string') return null;
  if (Array.isArray(property.enum)) {
    // One of the listed names, as listed: anything else is refused, never mapped to one
    if (value.length > MAX_ENUM_VALUE_CHARS) return null;
    const name = value.trim();
    return property.enum.includes(name) ? name : null;
  }
  const { maxLength } = property;
  // A name is held to the rule for names shown to a meeting: a letter or digit in it
  const cleaned = key === 'name' ? showableName(value) : value.normalize('NFC').trim();
  if (cleaned.length === 0 || cleaned.length > maxLength) return null;
  if ((key === 'message' ? NOT_IN_A_MESSAGE : NOT_IN_TEXT).test(cleaned)) return null;
  // A chat message is what will be posted: one line, without an "Arlo:" of
  // its own, and refused when nothing is left of it
  return key === 'message' ? chatText(cleaned, maxLength) : cleaned;
}

/**
 * Check a tool call a model (or anything else untrusted) made.
 * -> { ok: true, args } with the arguments rebuilt from the table, or { ok: false }.
 */
function validateToolCall(name, args, options) {
  const tool = getTool(name, options);
  if (!tool || args === null || typeof args !== 'object' || Array.isArray(args)) return { ok: false };
  if (tool.connector === 'github') {
    // The connector's own reader: the same check its call() makes again
    const read = readGithubArgs(tool.name, args);
    if (read === null) return { ok: false };
    // A new issue: the sheet shows the title and the description in full, or there is no call
    if (tool.name === 'github_create_issue' && issueSheetBody(read).length > MAX_CHAT_ANSWER_CHARS) return { ok: false };
    return { ok: true, args: read };
  }
  if (tool.connector === 'zoom') {
    // The connector's own reader: a title or none, and what happens next. Nothing else is a call
    const read = readZoomArgs(args);
    return read === null ? { ok: false } : { ok: true, args: read };
  }
  if (tool.connector === 'zoom_meetings') {
    // The connector's own reader: words and a time window, and nothing else
    const read = readMeetingArgs(tool.name, args);
    return read === null ? { ok: false } : { ok: true, args: read };
  }
  const known = Object.keys(tool.parameters.properties);
  const given = Object.keys(args);
  // Exactly the tool's arguments; one the table marks optional may be left out, and is then not there
  if (!given.every((key) => known.includes(key)) || !tool.parameters.required.every((key) => given.includes(key))) return { ok: false };
  const clean = {};
  for (const key of known.filter((one) => given.includes(one))) {
    const value = readArgument(key, args[key], tool.parameters.properties[key]);
    if (value === null) return { ok: false };
    clean[key] = value;
  }
  return { ok: true, args: clean };
}

module.exports = {
  listTools, toolNames, getTool, validateToolCall, applies, githubRepo, zoomDocsOn, ALL_TOOL_NAMES, NO_TOOL_NAME, PANEL_TOOL_NAMES, HOST_TOOL_NAMES,
};
