/**
 * The agent: what happens to a request to Arlo, typed in a panel or heard in
 * the meeting ("Arlo, …", services/agent/commandDetector.js).
 *
 * THE GUARANTEE. Anyone in the meeting can speak, so the transcript is text an
 * attacker controls, and what a model writes is untrusted. Nothing is posted
 * to the meeting chat, and nothing else changes the meeting, unless an owner
 * has seen exactly what will be posted or done and pressed the button on
 * their own panel, or typed the request themselves in their own panel.
 *   - Every text for the chat goes through one function (postLine): it is
 *     cleaned (chatText, services/agent/texts.js), and it is either the body
 *     of a sheet an owner approved, posted byte for byte, or a message an
 *     owner typed themselves.
 *   - The model that picks a tool gets the request, the tool list and the
 *     state of the meeting as fixed sentences of this server
 *     (services/agent/meetingState.js), never the transcript, the notes, a
 *     name or a title: what people said cannot steer which tool runs or what
 *     its arguments are.
 *   - That model is asked what is most likely wanted, and may be wrong. So
 *     what it worked out from the state never runs without the sheet: only
 *     the strict whole-sentence forms of typedRequestCovers
 *     (services/agent/policy.js) skip it. Loose understanding, strict
 *     execution.
 *   - Arlo posts no line of its own ("busy", "the host declined"): how a
 *     request ended is in the record only.
 *
 * A request comes one of three ways (`channel`): typed in someone's panel
 * ('panel'), said aloud ('voice'), or written in the meeting chat as
 * "Arlo, …" ('chat', services/agent/chatDetector.js). Voice and chat are
 * public (isPublicChannel, services/agent/policy.js): everyone could hear or
 * read the request. Everything below that says "spoken" holds for a chat
 * request too, with the sender of the message where the speaker is: the same
 * sheets, the same budget, and the same way round the sheet for an owner the
 * server knows by their participant id (the sender's id, as a speaker's).
 * Chat text is used for that one request and nothing else.
 *
 * handle(meetingId, { text, channel, askedBy }) goes through these steps:
 *   1. Refused at once: a meeting without an owner, someone who may not type
 *      requests here, too many requests in `rateWindowMs` (spoken ones have a
 *      budget per meeting, `spokenRateLimit`; typed ones a budget per person
 *      per meeting, `typedRateLimit`: what people say can never use up what
 *      someone may type; of the spoken budget, one chat sender gets
 *      `chatSenderRateLimit` and chat from everyone who is not an owner the
 *      server knows `chatOthersRateLimit` together: what anyone can write
 *      can never use up what people say and what the owners ask), or the
 *      queue is full. One request is handled at a
 *      time per meeting and
 *      `queueLimit` wait. A typed request waits ahead of the spoken ones that
 *      wait (someone sits at a panel for it), behind typed ones that came
 *      earlier, and never interrupts the request being handled.
 *      A spoken request while no owner has a panel open in the meeting
 *      (`hasOwnerPanel`) is dropped here, before any model is asked and
 *      without a record: nothing it leads to could be shown or approved.
 *   2. A model picks the tool that most likely does what is wanted
 *      (`choose`), from the request and the meeting's state: what the server
 *      knows (whether the notes are shared, the last thing Arlo did) and
 *      what the owners' panels say is running on them (`panelStates`: the
 *      notes open as a document, a screen share, a timer), each as a fixed
 *      sentence. When two or three tools fit equally it may name them all
 *      (`also`). What it answers is untrusted: every pick goes through
 *      validateToolCall() (the tool table, services/agent/tools.js), and
 *      anything that does not pass is "no tool" (a first pick that does not
 *      pass: no tool at all). Then each pick must fit what runs in the
 *      meeting (`appliesWhen` in the tool table): one whose thing is known
 *      not to run is dropped, and one whose thing is known to run goes
 *      before those that are only possible. What is left decides:
 *        - none, and something was dropped because nothing of it runs: no
 *          sheet. Arlo says what it found ("The notes are not open for
 *          everyone right now.", outcome code 'not_running'): to the panel
 *          of someone who typed, and in the record (public for a spoken
 *          request, the asker's own for a typed one).
 *        - none at all: as "no tool". For a typed request, "no
 *          tool" (the model said none, picked something invalid, or could
 *          not be asked) means a question about the meeting: it is answered
 *          from the transcript with the text as typed. A spoken request no
 *          tool fits, or the model could not be asked about, is dropped and
 *          recorded for the owners as "Could not understand a request".
 *        - one: steps 3 to 7, as for any pick.
 *        - two or three: when the request is word for word one of them
 *          (typedRequestCovers), that one. Otherwise, when each has a button
 *          text of its own (`choice` in services/agent/texts.js: tools
 *          without arguments that post nothing a model wrote), the choice
 *          sheet (step 6a). Otherwise the first one, as a single pick.
 *   3. The policy (services/agent/policy.js) says what happens: run, ask the
 *      owners, refuse, or stay silent. The model has no say in it. A tool
 *      that changes the meeting runs for an owner's typed request only when
 *      what it would do is in what the owner typed (typedRequestCovers,
 *      read from the cleaned request the model was given); otherwise the
 *      owner gets the sheet too. Creating breakout rooms always gets the
 *      sheet, whoever typed what (ALWAYS_SHEET), as a Zoom Doc does.
 *   4. A typed request that only reads (an answer, a summary) runs and its
 *      text is returned to the caller, private to the asker.
 *   5. A spoken request that only reads: the text is written first, cleaned,
 *      and becomes the body of a sheet ("Post Arlo's answer in the meeting
 *      chat?"). One sheet, whoever spoke and whatever "who can ask" says.
 *   6. Asking the owners: the action is recorded as `waiting_approval`, an
 *      approval is opened (services/approvals.js, kind 'agent_action') and
 *      the owners' panels get the sheet: the question, the body when text
 *      will be posted, what was asked, who asked and whether the server knows
 *      that. This request's turn ends there; when an owner agrees the run
 *      takes a turn of its own: the approved body is posted as it is (no
 *      model is asked again), or the tool runs. "Not now" or no answer ends
 *      it, in the record only.
 *   6a. The choice sheet (askChoice): one action is recorded as waiting
 *      ("Asked Arlo to do something", under no tool), and an approval of
 *      kind 'agent_choice' is opened with the question "What should Arlo
 *      do?" and one button per candidate, each the tool's fixed label. Never
 *      a word a model wrote. It goes to the owners for a spoken request, to
 *      the owner who typed for theirs (anyone else who typed: the owners).
 *      Pressing a button is the approval of exactly that action: the record
 *      becomes that tool's and it runs as a turn of its own, as the owner
 *      who pressed. "None of these" or no answer ends it, in the record
 *      only. A choice is asked once per request: no second sheet follows.
 *   7. Tools of the server run here (an answer or summary from the stored
 *      transcript, sharing the notes); a tool of the panel goes to the hands
 *      (services/agent/hands.js), and only to a panel of the owner who typed
 *      the request or pressed the approval, never to another owner's. When
 *      that owner has no panel that can do it, it fails as 'no_hands'. A
 *      sheet for a tool that needs a host's panel (admitting, muting) is put
 *      only to the owners who have one open; with none there is no sheet and
 *      it fails at once. Inviting everyone is both, and always after the
 *      sheet, also for an owner's typed request: when no panel of the owner
 *      who agreed announced that it can invite, it fails as 'no_hands' and
 *      nothing is shared; otherwise the server shares the notes first (the
 *      same way as for share_notes), then that owner's panel sends the
 *      invitation; when the panel does not, the notes stay shared and the
 *      action ends as failed, saying both. Opening the notes for
 *      everyone goes the same way with that owner's panel starting Zoom's
 *      Collaborate mode; a panel that could not does nothing in its
 *      place, and the action ends as failed. Opening an issue
 *      sends that owner's panel one URL, built here from the deployment's
 *      GitHub repository and the number the tool table rebuilt (lib/github.js); when
 *      the panel opened it and could not bring up the share dialog
 *      ('share_failed'), the action ends as failed, saying both. Each run has `runLimitMs`; a model call still running
 *      then, or when the meeting's data goes, is aborted (an AbortSignal).
 *   8. Recording: every request that got as far as a tool is an action in the
 *      meeting store, with a label from services/agent/texts.js. An answer to
 *      a typed request is private (`public: false`); everything spoken and
 *      everything that changes the meeting is public.
 *
 * GitHub (github_list_issues, github_get_issue, github_create_issue) is asked
 * as one person: an owner who connected their own GitHub account
 * (services/connectors/). Whose account: the owner who typed the request, when
 * it runs at once; otherwise the owner who pressed the approval. Never the
 * asker's when the asker is not that owner, never another owner's.
 *   - Only an owner's own typed read (list, look up) runs at once. A read
 *     that was spoken, or typed by someone who is not an owner, gets a sheet
 *     ("Look up GitHub issues with your GitHub account?"): nothing is asked
 *     of GitHub before an owner agrees to use their account. Creating an
 *     issue always gets the sheet, also for an owner's typed request; its body
 *     is the title and the description, all of what is sent.
 *   - Such a sheet is put only to the owners who are connected right now
 *     (like a host-only sheet). With none there is no sheet: the action fails
 *     at once.
 *   - What GitHub answered is untrusted text written by whoever can write
 *     issues in the repository. The connector rebuilds it as a result
 *     (capped plain text, no URL), and that result goes to one owner's panel
 *     and nowhere else: in handle()'s answer for the owner who typed, or as
 *     `send.result` to the owner who approved. It is never posted to the
 *     chat here, never given to a model, never in the record, a step or a
 *     log line. The record says "Listed GitHub issues" and no more.
 *
 * Past Zoom meetings (zoom_find_meetings, zoom_meeting_summary) are read as
 * one person in the same way as GitHub is, with the same rules for who runs
 * it, who gets the sheet and where the answer goes; "connected" there means
 * that the owner's Zoom sign-in has the scopes the read needs (asked of the
 * Zoom connector). What Zoom answered is customer content of other meetings.
 * It is given to the model that answers (`answerPast`), with the asker's
 * question, to write a short answer in words; that answer and the names of
 * the meetings it is from go to that one owner's panel, and nowhere else:
 * never the chat (posting it is that owner's own button), the record, a
 * step or a log line. The model that picks tools never sees it.
 * Spoken, it is one press (owner's decision 2026-12-02): Zoom is asked at
 * once as the first owner whose sign-in has the scopes, and that owner alone
 * gets the sheet with the answer as what would be posted ("Post answer").
 *
 * Zoom Docs (zoom_save_notes, "open the notes as a doc") is done as one
 * person too: the owner who pressed the approval, with their own Zoom
 * sign-in (services/connectors/zoom.js). Always after the sheet, also for an
 * owner's typed request.
 *   - The sheet is put only to the owners whose Zoom sign-in may write to
 *     Zoom Docs right now (the scope, asked of the connector). With none
 *     there is no sheet; with no notes yet there is none either. Its body is
 *     the document's title and the start of the notes as they are then.
 *   - After approval, in this order, as the owner who agreed: their scope is
 *     asked again; a panel of theirs must have announced the second half
 *     (`open_doc`, or `post_to_chat`), or nothing is created; the notes are
 *     read again, as they are now; the connector creates the document, once;
 *     the link it checked goes to that owner's panels as a result, before
 *     anything else is done with it; then their panel opens it with the share
 *     dialog, or posts the one fixed sentence and the link through postLine.
 *     When that last step fails the document exists: the action ends as
 *     failed, saying both.
 *   - The title and the link are that owner's: never in the record, a step
 *     or a log line. The notes' text goes to Zoom and to the owners' sheet,
 *     and nowhere else from here.
 *
 * A general question (answer_general, "when is the next federal holiday") is
 * about the world, not the meeting. One model call (`answerGeneral`) is given
 * the question and the asker's time zone, and nothing of the meeting: the
 * transcript is not read, so it is answered before anyone has spoken too.
 *   - The zone is the one the asker's panel sent with a typed request, else
 *     the one a panel of that person announced; for a spoken request the
 *     panel of the owner the server knows to be speaking, else the first
 *     owner's panel that announced one (`panelZones`). It goes to that one
 *     model call and nowhere else: no log line, no record, no panel.
 *   - What the model wrote is rebuilt as plain text (plainAnswer,
 *     services/agent/texts.js: no link, no markdown, no control character)
 *     and bounded, or there is no answer.
 *   - It goes where an answer from the meeting goes: to the asker alone when
 *     typed; to the speaking owner alone when their voice runs things
 *     (`send.result`, kind 'general_answer'); otherwise, and whenever it was
 *     asked for "in the chat", onto the sheet. There its body begins with
 *     Arlo's own "From general knowledge: ", inside the 500 characters, and
 *     approving posts exactly that body.
 *   - Where the deployment has web search on (`webSearch`), that one call is
 *     allowed one search, and answers { text, searched, sources }. Whether it
 *     searched is OpenRouter's count, read below this layer, and is believed
 *     only when a search was asked for. `sources` are host names, checked
 *     again here (lib/webSource.js), at most three: they go to the asker's
 *     own panel with a typed answer and to the speaking owner's with a spoken
 *     one, and nowhere else: not the chat, the sheet, the record, a label, a
 *     step or a log line. A searched answer on the sheet begins "From a web
 *     search: " instead. The record's labels are the same either way.
 *   - At most 30 answers of a meeting search; after that the call is made
 *     without it. The count is the meeting's and goes when its data does.
 *
 * The notes feed a summary only when the result goes to an owner in private,
 * or while the notes are shared with everyone; otherwise the summary is
 * written from the transcript, which everyone in the meeting can read anyway.
 * (GET …/arlo/notes refuses the same people.)
 *
 * Around steps 2 to 7 panels are told Arlo is thinking, and always told when
 * it stopped: for a spoken request the owners' panels; for a typed one only
 * the owner who typed it (another owner must not learn that someone asked
 * something in private), and nobody when the asker is not an owner.
 * With "thinking" goes what Arlo is doing right now (`step`, a sentence from
 * the table in services/agent/texts.js, picked by where the run is and never
 * written by a model) and how it was asked (`channel`); when the step
 * changes they are told again. While a sheet waits for an owner Arlo is not
 * thinking: the approved run is a turn of its own, and says what it does.
 * Beside the step goes what everyone in the meeting may read of it
 * (`publicStep`, for Zoom's Dynamic Indicator): the step without the name,
 * number or length that came with the request, always one of the table's
 * fixed sentences.
 *
 * A typed request is private, so of its steps the indicator gets nothing,
 * with one exception (owner's decision 2026-12-02): while a tool that changes
 * the meeting runs for it (run at once for an owner, or after a sheet's OK),
 * every owner's panels are told which fixed sentence to show (`indicator`:
 * on with the tool's public step, off when the run ends, however it ends, and
 * when the meeting's data goes). Every owner, since the indicator is set by
 * the panel that runs the stream, which may not be the asker's. Not while a
 * tool is picked or a sheet waits, never for a reaction or a timer, and
 * nothing of the request goes with it: no asker, channel, label or argument.
 * A spoken request sends none: every owner has its `thinking` already.
 *
 * At most 5 sheets of the agent are open per meeting, choices included (services/approvals.js);
 * a request that would need one more is dropped and recorded as failed, "Too
 * many requests are waiting".
 *
 * handle() never rejects. It resolves to one of:
 *   { status: 'refused', reason }  'invalid' | 'no_owner' | 'not_allowed' | 'busy' | 'rate_limited' | 'gone'
 *   { status: 'none' }             a spoken request no tool fits, or one nobody's panel could show
 *   { status: 'answered', tool, answer, action }  typed only: the text, for the asker
 *                                  (`tool` 'answer_general': not from the meeting; then also
 *                                  `searched`: whether a web search ran for it, and `sources`:
 *                                  the host names it cites, none unless it searched)
 *   { status: 'done', tool, reply, action, result? }  `reply`: a sentence for the asker's panel;
 *                                  `result`: what GitHub answered an owner's own typed read
 *   { status: 'waiting_approval', tool, action, askerIsAsked }  `askerIsAsked`: the sheet is on
 *                                  the panel of the owner who typed the request
 *   { status: 'failed', tool, code, action, reply? }  `reply`: a sentence for the asker's panel,
 *                                  when this failure has one of its own (services/agent/texts.js)
 * `action` is the stored action, or null when the record is full.
 *
 * Who sees an action (actionsFor, and the `did` message): a public one,
 * everyone in the meeting; a private answer, the owner who asked and nobody
 * else (not another owner; someone who is not an owner has no list); a spoken
 * request that was not understood, the owners. Only that last kind carries
 * `heard`, what Arlo heard of the request (cleaned, at most 200 characters,
 * the text a sheet would show as what was asked): owners only, never logged,
 * never in a step, never given to a model.
 *
 * Per meeting this module holds a queue, times of recent requests, whose
 * private answers are whose, and whether thinking is on. No request, answer or
 * transcript text is kept beyond the turn it is used in (an answer that waits
 * for an owner is held by the approval, and goes with it), and none is logged:
 * log lines carry a tool name and an outcome (for a choice: how many were
 * offered). All of it goes with the
 * meeting's data (forget(), called by the meeting lifecycle), and every step
 * that follows a wait checks first that the store still holds the meeting:
 * after a flush nothing is stored or sent.
 */
const { newestLines } = require('../../lib/transcriptLines');
const { cleanName } = require('../../lib/displayName');
const { isTimeZone } = require('../../lib/timeZone');
const { readSourceHosts } = require('../../lib/webSource');
const {
  getTool, validateToolCall, applies, githubRepo, NO_TOOL_NAME,
} = require('./tools');
const { buildState, LAST_DID } = require('./meetingState');
const { issueUrl } = require('../../lib/github');
const { hasNotes, notesToText, cutText } = require('../../lib/notesText');
const { isDocTitle, isZoomDocUrl, defaultTitle } = require('../connectors/zoom');
const {
  decide, isPublicChannel, panelMayAsk, voiceIsHeard, typedRequestCovers, spokenOpensNotes, spokenSendsReaction,
} = require('./policy');
const { approvalMessageData, CHOICE_OPTION_IDS } = require('../approvals');
const {
  TOOL_TEXTS, NOT_UNDERSTOOD_LABEL, CHAT_PREFIX, isTimerMinutes, isExtendMinutes, isRoomCount, ROOMS_NOT_OPENED, chatText, cleanLine, noHands, TOO_MANY_WAITING_LABEL,
  failedReply, INVITE_NOT_SENT, NOTES_NOT_OPENED, ISSUE_SHARE_FAILED_LABEL,
  issueSheetBody, createNotConfirmed, GITHUB_NOT_CONFIRMED, nobodyConnected,
  MAX_CHAT_ANSWER_CHARS, MAX_CHAT_MESSAGE_CHARS, MAX_SHEET_REQUEST_CHARS, MAX_SHEET_NAME_CHARS,
  STEPS, toolStep, isFixedStep, publicToolStep, indicatorToolStep, DOC_LINK_LINE, zoomFailure, choiceLabel, notRunning, saysNotRunning, NEEDS_OWN_STREAM, CHOICE_QUESTION, CHOICE_ASKED_LABEL,
  plainAnswer, generalChatBody, MAX_GENERAL_ANSWER_CHARS,
} = require('./texts');

const MAX_ID_CHARS = 256;
const MAX_REQUEST_CHARS = 1000;
const MAX_NAME_CHARS = 200;
const MAX_ANSWER_CHARS = 4000;
// Of the time one tool run gets, the part a call that can search the web gets; the rest is for the answer without it
const SEARCH_SHARE_OF_LIMIT = 0.6;
// An answer written from past meetings: short enough to post in the chat as it is
const MAX_PAST_ANSWER_CHARS = 1500;
const MAX_PAST_MEETINGS = 10;
const MAX_PAST_SOURCES = 3;
const MAX_TRANSCRIPT_CHARS = 12000;
const MAX_MEETINGS = 5000;
// People whose typed requests are counted per meeting, and private answers remembered
const MAX_TYPED_ASKERS = 200;
// Chat senders whose requests are counted per meeting
const MAX_CHAT_SENDERS = 200;
const MAX_PRIVATE_ANSWERS = 500;
// Notes this many lines behind the transcript are too old to be the summary
const NOTES_FRESH_WITHIN_LINES = 10;
const SUMMARY_QUESTION = 'Summarize the meeting so far in a few sentences: what was discussed, what was decided, and what is still open.';
// What the hands can report (services/agent/hands.js); anything else is 'error'
const HANDS_CODES = new Set([
  'no_hands', 'timeout', 'gone', 'busy', 'not_found', 'several_match', 'no_notes', 'sdk_error', 'unsupported', 'not_allowed', 'share_failed',
  'not_running', 'not_opened',
]);
// The name the store gives a line without a speaker name: nobody's name
const NO_SPEAKER_NAME = 'Speaker';

// A sheet names at most this many owners (services/approvals.js)
const MAX_SHEET_OWNERS = 50;
// A model's answer names one tool and at most two more that fit as well (services/openrouter.js)
const MAX_ALSO_PICKED = 2;
// The panels whose claims about what runs are looked at: more than a meeting's owners have open
const MAX_STATE_PANELS = 50;
// The panels whose time zone is looked at for a general question
const MAX_ZONE_PANELS = 50;
// The general answers of one meeting that may search the web: each search is
// billed to the deployment, and a meeting's worth is bounded
const MAX_SEARCH_ANSWERS_PER_MEETING = 30;
const CODE = /^[a-z_]{1,40}$/;
// Why a model's answer picked no tool (services/openrouter.js readToolChoice),
// and what ended the hearing of a spoken request (services/agent/commandDetector.js):
// the only things a log line says about a request nothing was done with
const NO_TOOL_WHYS = new Set(['no_call', 'unknown_tool', 'bad_args']);
const CLOSED_BY = new Set(['sentence', 'quiet', 'other_speaker', 'again', 'max_time', 'max_chars']);
const HEARD_WORD = /[\p{L}\p{N}]+/gu;

/** A tool that acts outside the meeting, as one person who connected their own account. */
const viaConnector = (tool) => tool.connector === 'github' || tool.connector === 'zoom_meetings';
/** Saving to Zoom Docs: as the one owner who agreed, with their own Zoom sign-in. */
const viaZoom = (tool) => tool.connector === 'zoom';
// Never without the approval sheet, whoever typed what, like a Zoom Doc:
// creating breakout rooms replaces the rooms that exist, and the sheet says
// so and "People are assigned automatically." (whether opening the rooms
// moves them is not known: MEETING_CONTROL_GUESSES.openMovesPeople,
// frontend/src/lib/meetingControls.js)
const ALWAYS_SHEET = new Set(['create_breakout_rooms']);
/** Whether this call asks for what Arlo writes (an answer, a summary) to be put in the meeting chat. */
const postsWhatItWrites = (tool, args) => (tool.name === 'summarize_so_far' || tool.name === 'answer_from_meeting' || tool.name === 'answer_general')
  && isPlainObject(args) && args.post === true;
/** Whether people in the meeting see an effect, or something outside it is written. */
const changes = (tool) => tool.changesMeeting === true || tool.changesOutside === true;
/** Pausing, resuming and removing Arlo: done to one person's own stream, on a panel that announced it. */
const needsOwnStream = (tool) => NEEDS_OWN_STREAM.has(tool.name);

/**
 * Whether what an owner said aloud is, in their own words, what the model
 * made of it: the typed check, but for the two tools speech has a check of
 * its own for.
 */
function spokenCovers(said, toolName, args) {
  if (toolName === 'open_notes_for_everyone') return spokenOpensNotes(said);
  if (toolName === 'send_reaction') return isPlainObject(args) && spokenSendsReaction(said, args.reaction);
  return typedRequestCovers(said, toolName, args);
}

/** An action as it may leave the owners' circle: never with what Arlo heard. */
function withoutHeard(action) {
  if (!Object.prototype.hasOwnProperty.call(action, 'heard')) return action;
  const { heard: _heard, ...rest } = action;
  return rest;
}

const GONE = Object.freeze({ status: 'refused', reason: 'gone' });
const refused = (reason) => ({ status: 'refused', reason });

const isId = (value) => typeof value === 'string' && value.length > 0 && value.length <= MAX_ID_CHARS;
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const cut = (value, max) => (value.length > max ? value.slice(0, max).replace(/[\uD800-\uDBFF]$/, '') : value);
const stringOrNull = (value) => (typeof value === 'string' && value.length > 0 ? cut(value, MAX_NAME_CHARS) : null);

const defaultSchedule = (fn, ms) => {
  const timer = setTimeout(fn, ms);
  if (typeof timer.unref === 'function') timer.unref();
  return () => clearTimeout(timer);
};

/**
 * A request rebuilt from its known fields, or null when it is not one.
 * Typed: askedBy { userId, name? }, and `timeZone`, the zone the asker's panel
 * sent with the request (lib/timeZone.js; anything that is not a zone name
 * counts as none). Spoken: askedBy { speakerId?, speakerLabel? }, and
 * `closedBy` (what ended the hearing, services/agent/commandDetector.js); a
 * spoken request has no zone of its own. Written in the chat: as spoken, with
 * the sender's participant id and name as `speakerId` and `speakerLabel`
 * (the id null when Zoom named nobody), and no `closedBy`: nothing was heard.
 */
function readRequest(raw) {
  if (!isPlainObject(raw) || typeof raw.text !== 'string' || raw.text.length > MAX_REQUEST_CHARS) return null;
  const text = raw.text.trim();
  if (text.length === 0 || !isPlainObject(raw.askedBy)) return null;
  if (raw.channel === 'panel') {
    if (!isId(raw.askedBy.userId)) return null;
    return {
      text,
      channel: 'panel',
      userId: raw.askedBy.userId,
      name: cleanName(raw.askedBy.name) || null,
      speaker: null,
      // For a general question only; never logged, recorded or sent to a panel
      timeZone: isTimeZone(raw.timeZone) ? raw.timeZone : null,
    };
  }
  if (isPublicChannel(raw.channel)) {
    const speakerLabel = stringOrNull(raw.askedBy.speakerLabel);
    return {
      text,
      channel: raw.channel,
      userId: null,
      name: speakerLabel === NO_SPEAKER_NAME ? null : cleanName(speakerLabel) || null,
      speaker: { speakerId: stringOrNull(raw.askedBy.speakerId), speakerLabel },
      timeZone: null,
      // What ended the hearing: one of six words, for the log only. Speech alone has one
      closedBy: raw.channel === 'voice' && CLOSED_BY.has(raw.closedBy) ? raw.closedBy : null,
    };
  }
  return null;
}

function createAgent({
  store,
  presence,
  approvals,
  // { run(meetingId, { tool, args, userId }) -> Promise<{ ok: true } | { ok: false, code }>: on a
  //   panel of that owner and nobody else's;
  //   whoCan(meetingId, tool) -> the owners who have a panel open that can run it }
  hands,
  // ({ request, state, signal }) -> Promise<{ tool, args, also?: [{ tool, args }] } | { tool: 'none', why? }>;
  // rejects when no model answered. Given the request and the meeting's state as fixed sentences
  // (`state`, services/agent/meetingState.js), and nothing else of the meeting. `also`: up to two
  // more tools that fit as well. `signal` aborts when the time is up or the meeting is gone
  choose,
  // (meetingId, ownerUserIds) -> what each open panel of these owners says is running on it:
  // [{ collaborate, sharingScreen, sharingArlo, timerRunning } | null] (services/agent/hands.js;
  // null for a panel that said nothing). A claim: it picks sentences and drops picks, and runs nothing
  panelStates = () => [],
  // ({ question, lines, signal }) -> Promise<string>
  answer,
  // ({ question, timeZone, signal, search, engine? }) -> Promise<{ text, searched, sources } | string>:
  // a question about the world, answered by a model from what it knows, or (`search` true, with
  // the `engine` to ask) after at most one web search. It is given the question and the asker's
  // time zone (a zone name or null) and nothing of the meeting: no transcript, notes, name or
  // title. A plain string is an answer that did not search. null: not built in
  answerGeneral = null,
  // () -> { on, engine }: whether this deployment lets a general answer search the web
  // (WEB_SEARCH_ENABLED and an OpenRouter key), and with which engine ('exa' | 'parallel')
  webSearch = () => ({ on: false, engine: 'exa' }),
  // (meetingId, userIds) -> the time zone each open panel of these people announced:
  // [{ userId, timeZone: string | null }] (`arlo.hands`, services/websocket.js handsPanels).
  // Read for a general question only; never logged, recorded or sent to a panel
  panelZones = () => [],
  // ({ question, meetings: [{ topic, startedAt, durationMinutes, summary }], signal }) -> Promise<string>:
  // a question answered from one owner's past Zoom meetings. null: not on this deployment
  answerPast = null,
  // Who writes a summary from the transcript (services/aiProvider.js decides):
  // null: the model that answers, asked one more question. Otherwise
  // ({ lines, signal }) -> Promise<string>, and `answer` is never asked for a
  // summary, also not when this one fails
  summarize = null,
  // How much of the transcript a summary is written from, in characters
  summaryMaxChars = MAX_TRANSCRIPT_CHARS,
  // (meetingId) => { summarize: null | fn, maxInputChars? }: who writes a
  // summary of that meeting right now (services/aiProvider.js summaryFor; an
  // owner may have chosen for their meeting). Asked for every summary.
  // Without it, `summarize` and `summaryMaxChars` above hold for every
  // meeting. A lookup that fails is a failed summary: nobody else is asked
  summaryWriterFor = null,
  // (meetingId, ownerUserId) -> whether the notes are shared with everyone now
  shareNotes = () => false,
  // (meetingId, ownerUserId) -> whether the notes are not shared with everyone now
  stopSharingNotes = () => false,
  // (meetingId, { speakerId, speakerLabel }) -> boolean; see services/agent/speakerMatch.js
  // (meetingId, { speakerId, speakerLabel }) -> the Arlo user id of the owner
  // who said it, or null (services/agent/speakerMatch.js: the participant id
  // their panel reported, never a name). Whether they are still an owner is
  // asked here again
  speakerOwnerId = () => null,
  // (userId) -> whether that owner lets their voice run things without the
  // approval sheet ("Act on my voice without asking first", Settings)
  actsOnVoice = () => false,
  // (meetingId, ownerUserIds) -> whether one of these owners has a panel open
  // in the meeting right now. Without it nothing spoken is heard.
  hasOwnerPanel = () => false,
  // GitHub as one person (services/connectors/):
  //   isConnected(userId) -> whether this user has connected their GitHub account right now
  //   call(tool, args, { userId }) -> Promise<{ ok: true, result } | { ok: false, code }>, with that user's own token
  github = { isConnected: () => false, call: async () => ({ ok: false, code: 'not_offered' }) },
  // Zoom Docs as one person (services/connectors/zoom.js):
  //   hasDocsAccess(userId) -> whether this user's Zoom sign-in may write to Zoom Docs right now
  //   saveNotes({ userId, title, notes }) -> Promise<{ ok: true, result: { kind: 'zoom_doc_created', title, url } }
  //     | { ok: false, code }>, sent once, with that user's own Zoom sign-in
  // and the reads of that person's past meetings (services/connectors/zoomMeetings.js):
  //   hasMeetingsAccess(userId, toolName) -> whether their Zoom sign-in has the scopes that read needs
  //   call(toolName, args, { userId }) -> Promise<{ ok: true, result } | { ok: false, code }>
  zoom = {
    hasDocsAccess: () => false,
    saveNotes: async () => ({ ok: false, code: 'not_offered' }),
    hasMeetingsAccess: () => false,
    call: async () => ({ ok: false, code: 'not_offered' }),
  },
  // What the panels are told. `thinking(meetingId, userIds, on, { step, channel })`
  // (the fourth only with `on` true; `step` is a sentence of texts.js or null),
  // `did(meetingId, action, { everyone, userIds })`, `approval(meetingId, userIds, data)`,
  // `result(meetingId, userId, { actionId, result })`: what GitHub answered, or the
  // Zoom Doc that was created, for that one owner.
  // `thinking`'s fourth also has `publicStep`: a fixed sentence of texts.js, or null.
  // `indicator(meetingId, userIds, on, step)`: `step` only with `on` true, a fixed sentence
  send = {},
  // Passed to the tool table: { githubRepo, githubConnect, zoomDocs } (tests)
  toolOptions,
  now = Date.now,
  schedule = defaultSchedule,
  log = console,
  queueLimit = 3,
  // Spoken requests per meeting, and typed requests per person per meeting, in `rateWindowMs`
  spokenRateLimit = 20,
  typedRateLimit = 30,
  // Inside the spoken budget: chat requests of one sender, and of all senders
  // together who are not an owner the server knows by their participant id
  chatSenderRateLimit = 5,
  chatOthersRateLimit = 10,
  rateWindowMs = 10 * 60 * 1000,
  chooseLimitMs = 20000,
  runLimitMs = 20000,
  // Creating a Zoom Doc: room for the MCP client to connect and then call
  // (10 seconds each, services/connectors/mcpClient.js), so an answer that
  // does come is not given up on a moment before it arrives
  zoomSaveLimitMs = 30000,
} = {}) {
  // meetingId -> {
  //   busy: a request is being handled, queue: [{ job, resolve }] waiting,
  //   spoken: times of the spoken and chat requests taken in the last window,
  //   typed: Map(user id -> times of that person's typed requests in the last window),
  //   chatSenders: Map(sender -> times of that sender's chat requests in the last window),
  //   chatOthers: times of the chat requests in the last window whose sender was not a known owner,
  //   aborts: the AbortControllers of model calls that are running,
  //   thinkingFor: the user ids told "thinking" is on, or null,
  //   thinkingStep, thinkingPublicStep, thinkingChannel: what they were told last, while it is on,
  //   indicatorFor: the owners told to show a step on the indicator, or null,
  //   indicatorStep: the fixed sentence they were told last, while it is on,
  //   privateAskers: Map(action id -> user id) for private answers,
  //   searchedAnswers: how many general answers of this meeting searched the web,
  //   idle: resolvers waiting for the queue to drain }
  const meetings = new Map();

  const tellPanels = (kind, ...args) => {
    try {
      if (typeof send[kind] === 'function') send[kind](...args);
    } catch {
      // A panel that cannot be told must not change what was decided or done
    }
  };

  function ownersOf(meetingId) {
    try {
      const ids = presence.ownerUserIds(meetingId);
      return Array.isArray(ids) ? ids.filter(isId) : [];
    } catch {
      return [];
    }
  }

  /**
   * Whether this person's own account can run this tool right now: they have
   * connected GitHub, or (past Zoom meetings) their Zoom sign-in has the
   * scopes the tool needs. A check that fails says no.
   */
  function connected(userId, tool) {
    try {
      if (!isId(userId)) return false;
      if (tool.connector === 'zoom_meetings') {
        return typeof zoom.hasMeetingsAccess === 'function' && zoom.hasMeetingsAccess(userId, tool.name) === true;
      }
      return github.isConnected(userId) === true;
    } catch {
      return false;
    }
  }

  /** The owners whose own account can run this tool right now: the only people its sheet is put to. */
  const connectedAmong = (meetingId, tool) => ownersOf(meetingId).filter((userId) => connected(userId, tool)).slice(0, MAX_SHEET_OWNERS);

  /**
   * One GitHub call as this owner, with the run limit: { ok: true, result }
   * or { ok: false, code }. Only an owner's own connection is ever used, and
   * only that of the owner named here. Never throws.
   */
  async function viaGithub(meetingId, tool, args, userId) {
    if (!isId(userId) || !ownersOf(meetingId).includes(userId)) return { ok: false, code: 'not_allowed' };
    if (!connected(userId, tool)) return { ok: false, code: 'not_connected' };
    try {
      // Past Zoom meetings: the Zoom connector, with that owner's Zoom sign-in
      const account = tool.connector === 'zoom_meetings' ? zoom : github;
      const answer = await limited(() => account.call(tool.name, args, { userId }), runLimitMs);
      if (isPlainObject(answer) && answer.ok === true && isPlainObject(answer.result)) return { ok: true, result: answer.result };
      const known = isPlainObject(answer) && answer.ok === false && typeof answer.code === 'string' && CODE.test(answer.code);
      return { ok: false, code: known ? answer.code : 'error' };
    } catch (error) {
      return { ok: false, code: error && error.code === 'timeout' ? 'timeout' : 'error' };
    }
  }

  /** Whether this person's Zoom sign-in may write to Zoom Docs right now. A check that fails says no. */
  function docsAccess(userId) {
    try {
      return isId(userId) && zoom.hasDocsAccess(userId) === true;
    } catch {
      return false;
    }
  }

  /** The owners who could save to Zoom Docs right now: the only people that sheet is put to. */
  const docsAmong = (meetingId) => ownersOf(meetingId).filter(docsAccess).slice(0, MAX_SHEET_OWNERS);

  /** The meeting's notes as they are now, or null when there are none that say something. */
  function notesNow(meetingId) {
    try {
      const notes = store.getNotes(meetingId);
      return hasNotes(notes) ? notes : null;
    } catch {
      return null;
    }
  }

  /**
   * What GitHub answered goes to the panels of one owner: the one whose
   * account was asked. Nobody else is told, and nothing of it is kept here.
   */
  function tellResult(meetingId, userId, actionId, result) {
    if (!isId(userId) || !isId(actionId) || !ownersOf(meetingId).includes(userId)) return;
    tellPanels('result', meetingId, userId, { actionId, result });
  }

  /** Whether an owner has a panel open in the meeting right now. A check that fails says no. */
  function ownerPanelOpen(meetingId) {
    try {
      return hasOwnerPanel(meetingId, ownersOf(meetingId)) === true;
    } catch {
      return false;
    }
  }

  /**
   * The newest thing Arlo did that everyone saw and that the state has a
   * sentence for (LAST_DID): { tool, at }, or null. An answer, a look-up or a
   * mute after it does not hide it: "undo that" is about what can be undone.
   * Never throws.
   */
  function lastDone(meetingId) {
    try {
      const actions = store.listActions(meetingId);
      for (let i = actions.length - 1; i >= 0; i -= 1) {
        const one = actions[i];
        if (one.public === true && one.status === 'done' && Object.prototype.hasOwnProperty.call(LAST_DID, one.tool)) return { tool: one.tool, at: one.at };
      }
    } catch {
      // Not known is an answer
    }
    return null;
  }

  /**
   * What is happening in the meeting right now: { facts, lines }
   * (services/agent/meetingState.js). From what the server holds and what the
   * owners' panels claim as booleans; never from the transcript, the notes or
   * anything written. A lookup that fails leaves its facts not known. Never throws.
   */
  function meetingStateNow(meetingId) {
    let notesShared = null;
    try {
      notesShared = store.getMeta(meetingId).notesShared === true;
    } catch {
      notesShared = null;
    }
    let panels = [];
    try {
      const said = panelStates(meetingId, ownersOf(meetingId));
      panels = Array.isArray(said) ? said.slice(0, MAX_STATE_PANELS) : [];
    } catch {
      panels = [];
    }
    return buildState({
      notesShared, panels, lastAction: lastDone(meetingId), now: now(),
    });
  }

  /**
   * Who is told Arlo is thinking about this request. Spoken or written in the
   * chat: the owners (it was said in front of everyone). Typed: the owner who typed it and nobody
   * else, since what they ask is private; nobody when they are not an owner.
   */
  function thinkingAudience(meetingId, req) {
    const owners = ownersOf(meetingId);
    if (isPublicChannel(req.channel)) return owners;
    return owners.includes(req.userId) ? [req.userId] : [];
  }

  /** What everyone may read of a step: the step itself when it is one of the fixed sentences, else nothing. */
  const fixedOrNull = (step) => (isFixedStep(step) ? step : null);

  /**
   * `step`: what Arlo does first, a sentence of services/agent/texts.js or
   * null. `publicStep`: the same without its variable part, a fixed sentence
   * or null.
   */
  function setThinking(meetingId, state, on, req, step = null, publicStep = fixedOrNull(step)) {
    if (on) {
      const told = thinkingAudience(meetingId, req);
      state.thinkingFor = told;
      state.thinkingStep = step;
      state.thinkingPublicStep = fixedOrNull(publicStep);
      state.thinkingChannel = req.channel;
      if (told.length > 0) {
        tellPanels('thinking', meetingId, told, true, { step, publicStep: state.thinkingPublicStep, channel: req.channel });
      }
    } else if (state.thinkingFor) {
      const told = state.thinkingFor;
      state.thinkingFor = null;
      state.thinkingStep = null;
      state.thinkingPublicStep = null;
      state.thinkingChannel = null;
      if (told.length > 0) tellPanels('thinking', meetingId, told, false);
    }
  }

  /**
   * The owners' panels are told to show this step on Zoom's Dynamic
   * Indicator, or (off) to stop showing one. `step`: a fixed sentence; with
   * anything else nothing is shown. "Off" goes to the people who were told
   * "on", whoever is an owner by then. Nothing else is sent with it.
   */
  function setIndicator(meetingId, state, on, step = null) {
    if (on) {
      // Never for a meeting whose data is gone: nobody would be told "off"
      if (!isFixedStep(step) || meetings.get(meetingId) !== state) return;
      // Already on: the same people are told the next sentence
      const told = state.indicatorFor || ownersOf(meetingId);
      if (told.length === 0 || (state.indicatorFor && state.indicatorStep === step)) return;
      state.indicatorFor = told;
      state.indicatorStep = step;
      tellPanels('indicator', meetingId, told, true, step);
    } else if (state.indicatorFor) {
      const told = state.indicatorFor;
      state.indicatorFor = null;
      state.indicatorStep = null;
      tellPanels('indicator', meetingId, told, false);
    }
  }

  /**
   * The step this run puts on the indicator, or null: only a typed request,
   * only a tool that changes the meeting, and not a reaction or a timer
   * (services/agent/texts.js). A spoken request's step is in its `thinking`.
   */
  function indicatorStepFor(req, tool) {
    if (req.channel !== 'panel' || tool === null || tool.changesMeeting !== true) return null;
    return indicatorToolStep(tool.name);
  }

  /**
   * Arlo does something else now: the panels that were told it is thinking
   * are told what. Nothing when thinking is off, the step is the one they
   * have, or there is none (null). The step is never logged.
   */
  function setStep(meetingId, state, step, publicStep = fixedOrNull(step)) {
    if (typeof step !== 'string' || meetings.get(meetingId) !== state) return;
    // A run that is on the indicator says there what it does next
    if (state.indicatorFor) setIndicator(meetingId, state, true, publicStep);
    if (!state.thinkingFor || state.thinkingStep === step) return;
    state.thinkingStep = step;
    state.thinkingPublicStep = fixedOrNull(publicStep);
    if (state.thinkingFor.length > 0) {
      tellPanels('thinking', meetingId, state.thinkingFor, true, { step, publicStep: state.thinkingPublicStep, channel: state.thinkingChannel });
    }
  }

  /** The meeting's data is gone: nothing of it is kept here, and nothing waiting is done. */
  function forget(meetingId) {
    const state = meetings.get(meetingId);
    if (!state) return;
    meetings.delete(meetingId);
    // The panels that were told Arlo is thinking are told it stopped
    setThinking(meetingId, state, false);
    // And the owners' panels that show a step on the indicator stop showing it
    setIndicator(meetingId, state, false);
    // A model still working on this meeting's text is stopped
    for (const controller of [...state.aborts]) controller.abort();
    state.aborts.clear();
    for (const item of state.queue.splice(0)) item.resolve(GONE);
    state.privateAskers.clear();
    state.spoken.length = 0;
    state.typed.clear();
    state.chatSenders.clear();
    state.chatOthers.length = 0;
    state.searchedAnswers = 0;
    for (const done of state.idle.splice(0)) done();
  }

  function stateFor(meetingId) {
    let state = meetings.get(meetingId);
    if (!state) {
      // A backstop only: a meeting normally leaves through forget()
      if (meetings.size >= MAX_MEETINGS) forget(meetings.keys().next().value);
      state = {
        busy: false,
        queue: [],
        spoken: [],
        typed: new Map(),
        chatSenders: new Map(),
        chatOthers: [],
        aborts: new Set(),
        thinkingFor: null,
        thinkingStep: null,
        thinkingPublicStep: null,
        thinkingChannel: null,
        indicatorFor: null,
        indicatorStep: null,
        privateAskers: new Map(),
        searchedAnswers: 0,
        idle: [],
      };
      meetings.set(meetingId, state);
    }
    return state;
  }

  /**
   * `start(signal)`'s promise, rejected with code 'timeout' when it takes
   * longer than `ms`. The signal aborts then, and when the meeting is
   * forgotten (`state` given), so a model call does not outlive its turn.
   */
  const limited = (start, ms, state = null) => new Promise((resolve, reject) => {
    const controller = new AbortController();
    if (state) state.aborts.add(controller);
    const settled = () => { if (state) state.aborts.delete(controller); };
    const cancel = schedule(() => {
      settled();
      controller.abort();
      reject(Object.assign(new Error('timeout'), { code: 'timeout' }));
    }, ms);
    Promise.resolve()
      .then(() => start(controller.signal))
      .then((value) => { cancel(); settled(); resolve(value); }, (error) => { cancel(); settled(); reject(error); });
  });

  async function pump(meetingId, state) {
    if (state.busy) return;
    state.busy = true;
    try {
      while (state.queue.length > 0) {
        const item = state.queue.shift();
        let result = GONE;
        try {
          if (meetings.get(meetingId) === state) result = await item.job();
        } catch {
          result = { status: 'failed', code: 'error', action: null };
        }
        item.resolve(result);
      }
    } finally {
      state.busy = false;
      for (const done of state.idle.splice(0)) done();
    }
  }

  /**
   * A turn in the meeting's queue. `first`: ahead of everything waiting that
   * is not `first` itself (a typed request ahead of spoken ones), in order of
   * arrival among its own. What is being handled is never interrupted.
   */
  const enqueue = (meetingId, state, job, { first = false } = {}) => new Promise((resolve) => {
    const item = { job, resolve, first: first === true };
    const behind = item.first ? state.queue.findIndex((waiting) => !waiting.first) : -1;
    if (behind === -1) state.queue.push(item);
    else state.queue.splice(behind, 0, item);
    pump(meetingId, state);
  });

  /**
   * One hands call with the run limit, as { ok: true } or { ok: false, code }.
   * `userId`: the owner who typed the request or pressed the approval; it
   * runs on a panel of theirs or not at all. Never throws.
   */
  async function viaHands(meetingId, call, userId) {
    if (!isId(userId)) return { ok: false, code: 'no_hands' };
    try {
      const result = await limited(() => hands.run(meetingId, { ...call, userId }), runLimitMs);
      if (isPlainObject(result) && result.ok === true) return { ok: true };
      const known = isPlainObject(result) && result.ok === false && typeof result.code === 'string' && HANDS_CODES.has(result.code);
      // "Nothing to do it to" is a panel's word, and is said as such only for
      // a tool that has a sentence for it (adding time, closing the rooms).
      // From any other tool it is a refusal like Zoom's
      if (known && result.code === 'not_running' && !saysNotRunning(call.tool)) return { ok: false, code: 'sdk_error' };
      return { ok: false, code: known ? result.code : 'error' };
    } catch (error) {
      return { ok: false, code: error && error.code === 'timeout' ? 'timeout' : 'error' };
    }
  }

  /**
   * The one way text reaches the meeting chat: "Arlo: " and then `text`,
   * which must already be clean (what an owner saw on the sheet, or typed).
   * Text that cleaning would still change is not posted.
   */
  function postLine(meetingId, text, max, userId) {
    if (typeof text !== 'string' || chatText(text, max) !== text) return Promise.resolve({ ok: false, code: 'empty' });
    return viaHands(meetingId, { tool: 'post_to_chat', args: { message: `${CHAT_PREFIX}${text}` } }, userId);
  }

  /** Tell the panels that may see this action that it ended. */
  function tellDid(meetingId, state, action) {
    const owners = ownersOf(meetingId);
    if (action.public === true) {
      tellPanels('did', meetingId, withoutHeard(action), { everyone: true, userIds: owners });
      return;
    }
    if (isPublicChannel(action.channel)) {
      tellPanels('did', meetingId, action, { everyone: false, userIds: owners });
      return;
    }
    const asker = state.privateAskers.get(action.id);
    if (asker !== undefined && owners.includes(asker)) {
      tellPanels('did', meetingId, action, { everyone: false, userIds: [asker] });
    }
  }

  /** The action ends: stored, and told. The stored action, or null. */
  function finish(meetingId, state, actionId, status, label) {
    const stored = store.updateAction(meetingId, actionId, label === undefined ? { status } : { status, label });
    if (stored) tellDid(meetingId, state, stored);
    return stored;
  }

  /**
   * Text written from the stored transcript by `write(lines, signal)`:
   * { ok: true, text } or { ok: false, code }.
   */
  async function writtenFrom(meetingId, maxChars, write) {
    const { lines } = newestLines(store.listSegments(meetingId), maxChars);
    if (lines.length === 0) return { ok: false, code: 'no_transcript' };
    try {
      const text = await limited((signal) => write(lines, signal), runLimitMs, meetings.get(meetingId));
      // The model's answer is untrusted: text only, and bounded
      if (typeof text !== 'string' || text.trim().length === 0) return { ok: false, code: 'model_error' };
      return { ok: true, text: cut(text.trim(), MAX_ANSWER_CHARS) };
    } catch (error) {
      if (error && error.code === 'timeout') return { ok: false, code: 'timeout' };
      return { ok: false, code: error && error.code === 'rate_limited' ? 'model_rate_limited' : 'model_error' };
    }
  }

  /** An answer from the stored transcript: { ok: true, text } or { ok: false, code }. */
  const answerWith = (meetingId, question) => writtenFrom(
    meetingId, MAX_TRANSCRIPT_CHARS, (lines, signal) => answer({ question, lines, signal }),
  );

  /**
   * A summary from the stored transcript, by whoever writes summaries on this
   * deployment. When that is not the model that answers and it fails, the
   * summary has failed: the other one is not asked in its place.
   */
  const summaryWith = (meetingId) => {
    let write = summarize;
    let maxChars = summaryMaxChars;
    if (typeof summaryWriterFor === 'function') {
      try {
        const writer = summaryWriterFor(meetingId);
        if (writer === null || typeof writer !== 'object') return Promise.resolve({ ok: false, code: 'model_error' });
        write = writer.summarize;
        maxChars = Number.isSafeInteger(writer.maxInputChars) && writer.maxInputChars > 0 ? writer.maxInputChars : MAX_TRANSCRIPT_CHARS;
      } catch {
        return Promise.resolve({ ok: false, code: 'model_error' });
      }
    }
    return typeof write === 'function'
      ? writtenFrom(meetingId, maxChars, (lines, signal) => write({ lines, signal }))
      : answerWith(meetingId, SUMMARY_QUESTION);
  };

  /** The notes as a summary, when they cover the meeting up to a few lines ago. Otherwise null. */
  function summaryFromNotes(meetingId) {
    const notes = store.getNotes(meetingId);
    if (!notes || typeof notes.summary !== 'string' || notes.summary.trim().length === 0) return null;
    const segments = store.listSegments(meetingId);
    const newest = segments.length > 0 ? segments[segments.length - 1].seqNo : 0;
    if (newest - notes.throughSeqNo > NOTES_FRESH_WITHIN_LINES) return null;
    const decisions = notes.decisions.length > 0 ? `\nDecisions: ${notes.decisions.join('; ')}` : '';
    return cut(`${notes.summary.trim()}${decisions}`, MAX_ANSWER_CHARS);
  }

  /**
   * Whether the notes may feed what this request is answered: only when the
   * answer goes to an owner in private (they typed it in their own panel), or
   * while the notes are shared with everyone, asked at this moment. A spoken
   * request is answered in the chat, so for it only sharing counts.
   */
  function notesMayFeed(meetingId, req, asker) {
    if (req.channel === 'panel' && asker === 'owner') return true;
    try {
      return store.getMeta(meetingId).notesShared === true;
    } catch {
      return false;
    }
  }

  /**
   * Save the notes as a Zoom Doc of the owner who agreed, then open it on
   * their panel or post its link: { ok: true } or { ok: false, code, created? }.
   * `created`: the document exists and the second half was not done.
   */
  async function saveToZoomDocs(ctx, actorUserId, action) {
    const { meetingId, args, alive } = ctx;
    // Only an owner's own Zoom, and only that of the owner named here
    if (!isId(actorUserId) || !ownersOf(meetingId).includes(actorUserId)) return { ok: false, code: 'not_allowed' };
    if (!isPlainObject(args) || !isDocTitle(args.title) || (args.then !== 'show' && args.then !== 'chat')) return { ok: false, code: 'unsupported' };
    // The scope once more, now: the sheet was put to them a while ago
    if (!docsAccess(actorUserId)) return { ok: false, code: 'forbidden' };
    // The second half must be possible on a panel of theirs, or nothing is created
    const hand = args.then === 'show' ? 'open_doc' : 'post_to_chat';
    if (!hostsAmong(meetingId, hand).includes(actorUserId)) return { ok: false, code: 'no_hands' };
    // The notes as they are now
    const notes = notesNow(meetingId);
    if (notes === null) return { ok: false, code: 'no_notes' };

    let saved;
    try {
      saved = await limited(() => zoom.saveNotes({ userId: actorUserId, title: args.title, notes }), zoomSaveLimitMs);
    } catch (error) {
      // No answer in time does not say that nothing was created; it is not sent again
      return { ok: false, code: error && error.code === 'timeout' ? 'timeout' : 'error' };
    }
    if (!isPlainObject(saved) || saved.ok !== true) {
      const known = isPlainObject(saved) && saved.ok === false && typeof saved.code === 'string' && CODE.test(saved.code);
      return { ok: false, code: known ? saved.code : 'error' };
    }
    // What the connector answered is checked once more: the link is opened and posted
    const { result } = saved;
    if (!isPlainObject(result) || !isZoomDocUrl(result.url) || !isDocTitle(result.title)) return { ok: false, code: 'bad_response' };
    if (!alive()) return { ok: false, code: 'gone' };
    const doc = { kind: 'zoom_doc_created', title: result.title, url: result.url };
    // The owner has the document on their panel before anything else is done with the link
    if (action) tellResult(meetingId, actorUserId, action.id, doc);
    // The second half is a step of its own: the share dialog, or the link in the chat
    setStep(meetingId, ctx.state, args.then === 'show' ? STEPS.openingZoomDoc : STEPS.postingZoomDocLink);
    const second = args.then === 'show'
      ? await viaHands(meetingId, { tool: 'open_doc', args: { url: doc.url, share: true } }, actorUserId)
      // The one fixed sentence and the link, through the way everything is
      // posted: when cleaning would change the link, nothing is posted
      : await postLine(meetingId, `${DOC_LINK_LINE}${doc.url}`, MAX_CHAT_ANSWER_CHARS, actorUserId);
    return second.ok ? { ok: true } : { ok: false, code: second.code, created: true };
  }

  /**
   * The asker's question answered in words from what Zoom returned about one
   * owner's past meetings (services/connectors/zoomMeetings.js): { ok: true,
   * result: { kind: 'zoom_meetings_answer', answer, sources } } or { ok:
   * false, code }. The model that answers is given the question and the
   * meetings (topic, time, length, Zoom's summary) and nothing of this
   * meeting. What it writes is untrusted: text only, cut. `sources`: the
   * meetings whose summaries it read (three at most), or the first one found.
   * The answer is that owner's: the caller sends it to their panel only.
   */
  async function answerFromPast(ctx, found) {
    const { meetingId, state, req } = ctx;
    if (!isPlainObject(found) || found.kind !== 'zoom_past_meetings' || !Array.isArray(found.meetings) || found.meetings.length === 0) {
      return { ok: false, code: 'error' };
    }
    if (typeof answerPast !== 'function') return { ok: false, code: 'unsupported' };
    const past = found.meetings.slice(0, MAX_PAST_MEETINGS).filter((one) => isPlainObject(one) && typeof one.topic === 'string' && typeof one.startedAt === 'string')
      .map((one) => ({
        topic: one.topic,
        startedAt: one.startedAt,
        durationMinutes: Number.isInteger(one.durationMinutes) ? one.durationMinutes : null,
        summary: typeof one.summary === 'string' && one.summary.length > 0 ? one.summary : null,
      }));
    if (past.length === 0) return { ok: false, code: 'error' };
    // Zoom took a while: a meeting whose data went meanwhile gives nothing of Zoom's answer to a model
    if (!ctx.alive()) return { ok: false, code: 'gone' };
    setStep(meetingId, state, STEPS.answering);
    try {
      const text = await limited((signal) => answerPast({ question: req.text, meetings: past, signal }), runLimitMs, state);
      if (typeof text !== 'string' || text.trim().length === 0) return { ok: false, code: 'model_error' };
      const read = past.filter((one) => one.summary !== null).slice(0, MAX_PAST_SOURCES);
      const sources = (read.length > 0 ? read : past.slice(0, 1)).map((one) => ({ topic: one.topic, startedAt: one.startedAt }));
      return { ok: true, result: { kind: 'zoom_meetings_answer', answer: cut(text.trim(), MAX_PAST_ANSWER_CHARS), sources } };
    } catch (error) {
      if (error && error.code === 'timeout') return { ok: false, code: 'timeout' };
      return { ok: false, code: error && error.code === 'rate_limited' ? 'model_rate_limited' : 'model_error' };
    }
  }

  /**
   * The time zones these people's open panels announced, in the panels'
   * order: [{ userId, timeZone }], only entries of these people with a zone
   * name. A lookup that fails gives none. Never throws.
   */
  function zonesOf(meetingId, userIds) {
    try {
      const said = panelZones(meetingId, userIds);
      return (Array.isArray(said) ? said.slice(0, MAX_ZONE_PANELS) : [])
        .filter((one) => isPlainObject(one) && userIds.includes(one.userId) && isTimeZone(one.timeZone))
        .map((one) => ({ userId: one.userId, timeZone: one.timeZone }));
    } catch {
      return [];
    }
  }

  /**
   * The time zone a general question is answered for, or null when none is
   * known. Typed: the one the asker's panel sent with the request, else the
   * one a panel of that same person announced; never anyone else's. Spoken:
   * the panel of the owner the server knows to be speaking, else the first
   * owner's panel that announced one (the people in a meeting are mostly not
   * far apart, and the answer names the place it assumed).
   */
  function zoneFor(meetingId, req) {
    if (req.channel === 'panel') {
      if (req.timeZone !== null) return req.timeZone;
      const own = zonesOf(meetingId, [req.userId]);
      return own.length > 0 ? own[0].timeZone : null;
    }
    const zones = zonesOf(meetingId, ownersOf(meetingId));
    if (zones.length === 0) return null;
    const speaker = speakingOwner(meetingId, req);
    return (zones.find((one) => one.userId === speaker) || zones[0]).timeZone;
  }

  /**
   * Whether this general answer may search the web, and with which engine:
   * the deployment has web search on and the meeting has searches left.
   * A setting that cannot be read, or is not exactly on, is off.
   */
  function searchFor(state) {
    try {
      const setting = webSearch();
      if (!isPlainObject(setting) || setting.on !== true) return { search: false };
      if (state.searchedAnswers >= MAX_SEARCH_ANSWERS_PER_MEETING) return { search: false };
      return { search: true, engine: setting.engine === 'parallel' ? 'parallel' : 'exa' };
    } catch {
      return { search: false };
    }
  }

  /**
   * A general question answered by a model from what it knows, or after one
   * web search where the deployment has it on:
   * { ok: true, text, general: true, searched, sources } or { ok: false, code }.
   * The model is given the question and the asker's time zone and nothing of
   * the meeting: the transcript is not read here, so a meeting where nobody
   * has spoken is answered like any other. What comes back is untrusted,
   * whoever is below: the text is rebuilt as plain text (no link, no
   * markdown, no control character) and bounded, or it is no answer;
   * `searched` is true only when a search was asked for and the answer says
   * one ran; `sources` are checked again as host names (lib/webSource.js),
   * and there are none unless it searched. `general` marks it for whoever
   * passes it on: it is said not to be from the meeting wherever it is shown
   * or posted.
   */
  async function generalAnswer(ctx) {
    const {
      meetingId, state, args, req,
    } = ctx;
    if (typeof answerGeneral !== 'function') return { ok: false, code: 'unsupported' };
    if (!isPlainObject(args) || typeof args.question !== 'string') return { ok: false, code: 'unsupported' };
    // One call: the text cleaned, or null when nothing is left of it
    const ask = async (timeZone, search, engine, ms) => {
      // Counted before it is made: a call that can search may be billed for
      // one whatever comes back (an error, nothing readable, too late)
      if (search) state.searchedAnswers += 1;
      const written = await limited((signal) => answerGeneral({
        question: args.question, timeZone, signal, search, ...(search && { engine }),
      }), ms, state);
      // Given back only on OpenRouter's own word that no search ran
      if (search && isPlainObject(written) && written.searched === false) state.searchedAnswers -= 1;
      // A text alone is an answer that did not search
      const text = plainAnswer(isPlainObject(written) ? written.text : written, MAX_GENERAL_ANSWER_CHARS);
      if (text === null) return null;
      const searched = search && isPlainObject(written) && written.searched === true;
      return {
        ok: true, text, general: true, searched, sources: searched ? readSourceHosts(written.sources) : [],
      };
    };
    const failed = (error) => {
      if (error && error.code === 'timeout') return { ok: false, code: 'timeout' };
      return { ok: false, code: error && error.code === 'rate_limited' ? 'model_rate_limited' : 'model_error' };
    };
    const startedAt = now();
    let timeZone = null;
    let search = false;
    try {
      timeZone = zoneFor(meetingId, req);
      const wanted = searchFor(state);
      search = wanted.search;
      // A call that can search gets part of the time, so that an answer
      // without the search still fits in what is left of the one limit
      const answered = await ask(timeZone, search, wanted.engine, search ? Math.round(runLimitMs * SEARCH_SHARE_OF_LIMIT) : runLimitMs);
      if (answered !== null) return answered;
      if (!search) return { ok: false, code: 'model_error' };
    } catch (error) {
      // Not worth a second call: the models are busy, or the meeting is gone.
      // A search that took too long is: the answer without it may still come in time
      if (!search || (error && ['rate_limited', 'aborted'].includes(error.code))) return failed(error);
    }
    // The call that could search failed (no credits, a model that does not
    // take the search tool, nothing written, too slow): asked once more
    // without the search, so the question gets the answer it had before
    // there was one. Same provider, same job; it is marked as general knowledge
    const left = runLimitMs - (now() - startedAt);
    if (!(left > 0)) return { ok: false, code: 'timeout' };
    try {
      return (await ask(timeZone, false, undefined, left)) ?? { ok: false, code: 'model_error' };
    } catch (error) {
      return failed(error);
    }
  }

  /**
   * Do what the tool does: { ok: true, text? } or { ok: false, code }. Never
   * throws. `action`: the stored action, for a tool that tells a result itself.
   */
  async function runTool(ctx, actorUserId, action = null) {
    const {
      meetingId, state, tool, args, req, asker,
    } = ctx;
    try {
      setStep(meetingId, state, toolStep(tool.name, args), publicToolStep(tool.name));
      // GitHub, as the owner who typed it or agreed to it, with their own connection
      if (viaConnector(tool)) {
        const found = await viaGithub(meetingId, tool, args, actorUserId);
        // Past Zoom meetings: what was found is not the answer. The question is answered in words from it
        return found.ok && tool.connector === 'zoom_meetings' ? await answerFromPast(ctx, found.result) : found;
      }
      // Zoom Docs, as the owner who agreed to it, with their own Zoom sign-in
      if (viaZoom(tool)) return await saveToZoomDocs(ctx, actorUserId, action);
      switch (tool.name) {
        case 'answer_from_meeting':
          // From the transcript only, which everyone in the meeting can read
          return await answerWith(meetingId, args.question);
        case 'answer_general':
          // From what a model knows: nothing of the meeting is read or sent
          return await generalAnswer(ctx);
        case 'summarize_so_far': {
          const fromNotes = notesMayFeed(meetingId, req, asker) ? summaryFromNotes(meetingId) : null;
          return fromNotes !== null ? { ok: true, text: fromNotes } : await summaryWith(meetingId);
        }
        case 'post_to_chat':
          return await postLine(meetingId, args.message, MAX_CHAT_MESSAGE_CHARS, actorUserId);
        case 'share_notes':
          // As the owner who typed or approved it, and nobody else
          return isId(actorUserId) && shareNotes(meetingId, actorUserId) === true
            ? { ok: true }
            : { ok: false, code: 'not_allowed' };
        case 'stop_sharing_notes':
          // As the owner who asked or approved it. The owners' panels end
          // Zoom's Collaborate mode when they are told sharing stopped
          return isId(actorUserId) && stopSharingNotes(meetingId, actorUserId) === true
            ? { ok: true }
            : { ok: false, code: 'not_allowed' };
        case 'invite_everyone': {
          // Two things, in this order, and only after an owner agreed on the
          // sheet. Before anything is shared: a panel of that owner must be
          // able to send the invitation, or nothing is done at all
          if (!isId(actorUserId)) return { ok: false, code: 'not_allowed' };
          if (!hostsAmong(meetingId, tool.name).includes(actorUserId)) return { ok: false, code: 'no_hands' };
          // The notes are shared first, the same way share_notes does it and
          // as the same owner ("it was so already" counts); when that cannot
          // be done nothing goes to a panel
          if (shareNotes(meetingId, actorUserId) !== true) return { ok: false, code: 'not_allowed' };
          const invited = await viaHands(meetingId, { tool: tool.name, args }, actorUserId);
          // The invitation was not sent: the notes stay shared, and the outcome says both
          return invited.ok ? invited : { ok: false, code: invited.code, sharedOnly: true };
        }
        case 'open_notes_for_everyone': {
          // The same two steps and the same order as inviting, and only after
          // an owner agreed on the sheet: a panel of that owner must have
          // announced that it can start Collaborate, or nothing is shared
          if (!isId(actorUserId)) return { ok: false, code: 'not_allowed' };
          if (!hostsAmong(meetingId, tool.name).includes(actorUserId)) return { ok: false, code: 'no_hands' };
          if (shareNotes(meetingId, actorUserId) !== true) return { ok: false, code: 'not_allowed' };
          // Nothing is asked with it: the panel gets no arguments
          const opened = await viaHands(meetingId, { tool: tool.name, args: {} }, actorUserId);
          // Not opened as a shared document: the notes stay shared, and the outcome says both
          return opened.ok ? opened : { ok: false, code: opened.code, sharedOnly: true };
        }
        case 'open_issue': {
          // The one URL there is: GitHub, the deployment's repository,
          // "/issues/", the number the tool table rebuilt. Nothing a model or
          // a speaker gave is in it but that number. No repository (the
          // setting went), no URL: nothing is sent
          const url = issueUrl(githubRepo(toolOptions), args.number);
          if (url === null || typeof args.share !== 'boolean') return { ok: false, code: 'unsupported' };
          return await viaHands(meetingId, { tool: tool.name, args: { url, number: args.number, share: args.share } }, actorUserId);
        }
        case 'set_timer':
          // The minutes once more, as the panel is sent them and nothing with them
          if (!isTimerMinutes(args.minutes)) return { ok: false, code: 'unsupported' };
          return await viaHands(meetingId, { tool: tool.name, args: { minutes: args.minutes } }, actorUserId);
        case 'extend_timer':
          // The minutes once more, as the panel is sent them and nothing with them
          if (!isExtendMinutes(args.minutes)) return { ok: false, code: 'unsupported' };
          return await viaHands(meetingId, { tool: tool.name, args: { minutes: args.minutes } }, actorUserId);
        case 'create_breakout_rooms':
          // The count once more. How people are assigned is the panel's fixed word, never an argument
          if (!isRoomCount(args.count)) return { ok: false, code: 'unsupported' };
          return await viaHands(meetingId, { tool: tool.name, args: { count: args.count } }, actorUserId);
        case 'stop_timer':
          return await viaHands(meetingId, { tool: tool.name, args: {} }, actorUserId);
        case 'stop_screen_share':
        case 'close_notes_for_everyone':
          // The panel of the owner who typed or approved it ends its own share,
          // or Zoom's Collaborate mode. Nothing is asked with it: no arguments
          return await viaHands(meetingId, { tool: tool.name, args: {} }, actorUserId);
        case 'mute_everyone':
        case 'close_breakout_rooms':
          // A host's or co-host's panel of the owner who typed or approved it. No arguments
          return await viaHands(meetingId, { tool: tool.name, args: {} }, actorUserId);
        case 'pause_arlo':
        case 'resume_arlo':
        case 'remove_arlo':
          // The status line's own Pause, Resume and Remove Arlo, on a panel of
          // that owner that announced it: one whose own stream it is. No arguments
          return await viaHands(meetingId, { tool: tool.name, args: {} }, actorUserId);
        default:
          // A tool of the panel goes to the hands; a tool of the server that
          // is not above is not built
          return tool.runs === 'panel'
            ? await viaHands(meetingId, { tool: tool.name, args }, actorUserId)
            : { ok: false, code: 'unsupported' };
      }
    } catch {
      return { ok: false, code: 'error' };
    }
  }

  /**
   * How a run ended, recorded and as handle() answers it. `text`: an answer
   * for the asker's own panel. `result`: what GitHub answered, when it is the
   * asker's own to get (an owner's typed read that ran at once).
   */
  function ended(ctx, action, outcome, text, result) {
    const {
      meetingId, state, req, tool, args,
    } = ctx;
    const texts = TOOL_TEXTS[tool.name];
    // A failure keeps the label of what was asked, but for the two the reader can do something about
    let failedLabel;
    if (!outcome.ok && outcome.code === 'no_hands') failedLabel = noHands(tool.name);
    if (!outcome.ok && outcome.code === 'busy') failedLabel = TOO_MANY_WAITING_LABEL;
    // What the asker's panel is answered, when this failure has a sentence of its own
    let reply = outcome.ok ? null : failedReply(tool.name, outcome.code, args);
    if (!outcome.ok && outcome.code === 'not_running') {
      // Nothing of it runs: no sheet was shown. Said as what Arlo found
      const found = notRunning(tool.name);
      failedLabel = found.label;
      reply = found.reply;
    }
    if (!outcome.ok && outcome.sharedOnly === true) {
      // Half of it was done: the record must not read as if nothing happened
      const half = tool.name === 'open_notes_for_everyone' ? NOTES_NOT_OPENED : INVITE_NOT_SENT;
      failedLabel = half;
      reply = half;
    }
    if (!outcome.ok && tool.name === 'create_breakout_rooms' && outcome.code === 'not_opened') {
      // The rooms exist and are not open: the record must not read as if nothing happened
      failedLabel = ROOMS_NOT_OPENED;
      reply = ROOMS_NOT_OPENED;
    }
    if (!outcome.ok && tool.name === 'open_issue' && outcome.code === 'share_failed' && reply !== null) {
      // The issue is open and the share dialog is not: the record says both,
      // without the number (everyone reads it); the asker's own answer has the number
      failedLabel = ISSUE_SHARE_FAILED_LABEL;
    }
    if (!outcome.ok && viaConnector(tool)) {
      if (outcome.code === 'nobody_connected') {
        // No owner could be asked. Connecting is an owner's to do; anyone else is told that nobody has
        const nobody = nobodyConnected(tool.name);
        failedLabel = nobody.label;
        reply = ctx.asker === 'owner' && req.channel === 'panel' ? nobody.owner : nobody.other;
      } else if (createNotConfirmed(tool.name, outcome.code)) {
        // The issue may exist all the same: the record says so, since the
        // owner who agreed learns how it ended from the record
        failedLabel = GITHUB_NOT_CONFIRMED;
      }
    }
    if (!outcome.ok && viaZoom(tool)) {
      // Never the title or the link: the record is read by everyone
      const said = zoomFailure(outcome.code, args, {
        created: outcome.created === true, ownerTyped: ctx.asker === 'owner' && req.channel === 'panel',
      });
      if (said.label !== null) failedLabel = said.label;
      if (said.reply !== null) reply = said.reply;
    }
    const stored = action
      ? finish(meetingId, state, action.id, outcome.ok ? 'done' : 'failed', outcome.ok ? texts.done(args) : failedLabel)
      : null;
    log.log(`Arlo agent: ${tool.name} ${outcome.ok ? 'done' : `failed (${outcome.code})`} (${req.channel})`);
    if (!outcome.ok) {
      return {
        status: 'failed', tool: tool.name, code: outcome.code, action: stored, ...(reply !== null && { reply }),
      };
    }
    if (typeof text === 'string') {
      return {
        status: 'answered',
        tool: tool.name,
        answer: text,
        action: stored,
        // A general answer says whether the web was searched for it, and where it read: for the asker alone
        ...(outcome.general === true && { searched: outcome.searched === true, sources: readSourceHosts(outcome.sources) }),
      };
    }
    return {
      status: 'done', tool: tool.name, reply: texts.reply(args, isPlainObject(outcome.result) ? outcome.result : null), action: stored, ...(isPlainObject(result) && { result }),
    };
  }

  /**
   * Run the tool and record how it ended. A text it wrote is returned to the
   * caller, never posted: this is the way of a typed request, and of a tool
   * an owner approved that posts nothing a model wrote.
   */
  async function runAndFinish(ctx, action, actorUserId, { approved = false } = {}) {
    const { meetingId, state } = ctx;
    // A typed request that changes the meeting: on the indicator while the
    // tool runs, and off whatever happens (runTool never throws)
    setIndicator(meetingId, state, true, indicatorStepFor(ctx.req, ctx.tool));
    let result;
    try {
      result = await runTool(ctx, actorUserId, action);
    } finally {
      // After a flush forget() switched it off already
      if (meetings.get(meetingId) === state) setIndicator(meetingId, state, false);
    }
    if (!ctx.alive()) return GONE;
    // Only someone at a panel is handed a text; nothing spoken gets here with one
    const text = result.ok && typeof result.text === 'string' && ctx.req.channel === 'panel' ? result.text : undefined;
    // What GitHub answered is for the owner whose account was asked, and
    // nobody else: the owner who approved gets it on their panel (before
    // they are told how it ended); the owner who typed and whose request ran
    // at once gets it as their answer
    let own;
    if (result.ok && isPlainObject(result.result)) {
      if (approved) {
        if (action) tellResult(ctx.meetingId, actorUserId, action.id, result.result);
      } else if (ctx.req.channel === 'panel' && ctx.req.userId === actorUserId) {
        own = result.result;
      }
    }
    return ended(ctx, action, result, text, own);
  }

  /**
   * One turn in the meeting's queue with "thinking" on, and off again whatever
   * happens. `step`: what Arlo does first in this turn; `publicStep`: what
   * everyone may read of it. The indicator of a typed request goes off with
   * it at the latest: no turn ends with one left on.
   */
  async function thinkingWhile(meetingId, state, req, step, work, publicStep = fixedOrNull(step)) {
    if (meetings.get(meetingId) !== state || !store.has(meetingId)) return GONE;
    setThinking(meetingId, state, true, req, step, publicStep);
    try {
      return await work();
    } finally {
      // After a flush forget() switched both off already
      if (meetings.get(meetingId) === state) {
        setIndicator(meetingId, state, false);
        setThinking(meetingId, state, false);
      }
    }
  }

  /**
   * The owners answered the sheet, or it ran out. `body`: the text the sheet
   * showed for an answer a model wrote; then approving posts exactly that.
   */
  function ownersAnswered(ctx, action, outcome, byUserId, body) {
    const {
      meetingId, state, req, tool, args, alive,
    } = ctx;
    if (outcome === 'forgotten' || !alive()) return;
    if (outcome === 'approved') {
      // What the approved run does: posts the text the sheet showed, or runs the tool
      const step = body === null ? toolStep(tool.name, args) : STEPS.posting;
      const publicStep = body === null ? publicToolStep(tool.name) : STEPS.posting;
      // A turn of its own: other requests were handled while the owners decided
      enqueue(meetingId, state, () => thinkingWhile(meetingId, state, req, step, async () => {
        store.updateAction(meetingId, action.id, { status: 'pending' });
        // The owner who pressed the button: it runs on their panel, as them
        const approver = isId(byUserId) ? byUserId : null;
        if (body === null) return runAndFinish(ctx, action, approver, { approved: true });
        // The answer the owner saw, as it is: no model is asked again.
        // A typed request that now posts to the chat changes the meeting:
        // every owner's indicator says so (off when this turn ends, in thinkingWhile)
        if (req.channel === 'panel') setIndicator(meetingId, state, true, STEPS.posting);
        const posted = await postLine(meetingId, body, MAX_CHAT_ANSWER_CHARS, approver);
        return alive() ? ended(ctx, action, posted) : GONE;
      }, publicStep)).catch(() => {});
      return;
    }
    // Declined or ran out: recorded, and nothing is said in the chat about it
    const status = outcome === 'declined' || outcome === 'expired' ? outcome : 'failed';
    finish(meetingId, state, action.id, status);
    log.log(`Arlo agent: ${tool.name} ${status} (${req.channel})`);
  }

  /** The owners who have a panel open that can run this tool. A check that fails says nobody. */
  function hostsAmong(meetingId, toolName) {
    try {
      const able = hands.whoCan(meetingId, toolName);
      const owners = ownersOf(meetingId);
      return Array.isArray(able) ? owners.filter((id) => able.includes(id)) : [];
    } catch {
      return [];
    }
  }

  /** Whether the owners can be asked one more thing. A check that fails says no. */
  function roomForSheet(meetingId) {
    try {
      return approvals.hasRoom(meetingId, 'agent_action') === true;
    } catch {
      return false;
    }
  }

  /**
   * Record the request as waiting and put the sheet on the owners' panels.
   * `answer`: for a spoken request that only reads, the action it was recorded
   * under and the cleaned text a model wrote, which becomes the sheet's body.
   */
  function askOwners(ctx, answer = null) {
    const {
      meetingId, state, req, tool, args,
    } = ctx;
    const texts = TOOL_TEXTS[tool.name];
    // Who is asked: the owners; for a tool that needs a host's panel, only
    // the owners who have one open. It would run on the panel of whoever agrees.
    // For pausing, resuming or removing Arlo, only the owners whose panel
    // announced it: it is done to the stream of whoever agrees
    // For GitHub, only the owners who are connected right now: it would run
    // with the account of whoever agrees
    // For Zoom Docs, only the owners whose Zoom sign-in may write there right
    // now: the document would be created in the account of whoever agrees
    const some = tool.needsHost === true || needsOwnStream(tool) || viaConnector(tool) || viaZoom(tool);
    let audience = ownersOf(meetingId);
    if (viaConnector(tool)) audience = connectedAmong(meetingId, tool);
    else if (viaZoom(tool)) audience = docsAmong(meetingId);
    else if (tool.needsHost === true || needsOwnStream(tool)) audience = hostsAmong(meetingId, tool.name);
    // An answer written from one owner's past meetings is theirs: only they are shown it and asked
    if (answer !== null && Array.isArray(answer.forUserIds)) audience = audience.filter((userId) => answer.forUserIds.includes(userId));
    let nobody = 'no_hands';
    if (viaConnector(tool)) nobody = 'nobody_connected';
    else if (viaZoom(tool)) nobody = 'no_zoom_access';
    // The notes that would be saved, as they are now: without any there is nothing to ask about
    const notesToSave = viaZoom(tool) ? notesNow(meetingId) : null;
    let why = null;
    if (audience.length === 0) why = nobody;
    else if (viaZoom(tool) && (notesToSave === null || !isDocTitle(args.title))) why = notesToSave === null ? 'no_notes' : 'unsupported';
    else if (!roomForSheet(meetingId)) why = 'busy';
    if (why !== null) {
      // No sheet: nobody could do it, or the owners have as many open as they take
      if (answer !== null) return ended(ctx, answer.action, { ok: false, code: why });
      const dropped = store.appendAction(meetingId, {
        tool: tool.name, label: texts.asked(args), askedBy: req.name, channel: req.channel, status: 'pending', public: true,
      });
      return dropped ? ended(ctx, dropped, { ok: false, code: why }) : refused('busy');
    }
    const action = answer !== null
      ? store.updateAction(meetingId, answer.action.id, { status: 'waiting_approval' })
      : store.appendAction(meetingId, {
        tool: tool.name, label: texts.asked(args), askedBy: req.name, channel: req.channel, status: 'waiting_approval', public: true,
      });
    if (!action) return refused('busy');
    // What will be posted: the answer a model wrote, or the message asked for.
    // For a new GitHub issue: its title and description, all of what is sent
    let body = null;
    if (answer !== null) body = answer.body;
    else if (tool.name === 'post_to_chat') body = args.message;
    else if (tool.name === 'github_create_issue') body = issueSheetBody(args);
    // For a Zoom Doc: its title and the start of the notes that are saved (as
    // they are now; they are read again when an owner agrees). Owners only
    else if (viaZoom(tool)) body = cutText(`${args.title}\n\n${notesToText(notesToSave)}`, MAX_CHAT_ANSWER_CHARS);
    const opened = approvals.open(meetingId, {
      kind: 'agent_action',
      askedByUserId: req.userId,
      // A spoken request's name is a Zoom display name: shown, short, and never taken as proof
      askedByName: cleanLine(req.name, MAX_SHEET_NAME_CHARS),
      askerVerified: ctx.askerVerified,
      channel: req.channel,
      // With an answer from past meetings on the sheet, the question is whether to post it
      question: (answer !== null && tool.connector === 'zoom_meetings' ? TOOL_TEXTS.answer_from_meeting : texts).question(args),
      primaryLabel: (answer !== null && tool.connector === 'zoom_meetings' ? TOOL_TEXTS.answer_from_meeting : texts).primary(args),
      body,
      request: cleanLine(req.text, MAX_SHEET_REQUEST_CHARS),
      ...(some && { forUserIds: audience }),
      onOutcome: (outcome, by) => ownersAnswered(ctx, action, outcome, by ? by.byUserId : null, answer !== null ? answer.body : null),
    });
    // The owners have as many questions open as they take after all
    if (!opened) return ended(ctx, action, { ok: false, code: 'busy' });
    const approval = approvals.get(meetingId, opened.id);
    if (approval) tellPanels('approval', meetingId, audience, approvalMessageData(meetingId, approval, now()));
    log.log(`Arlo agent: ${tool.name} waiting for approval (${req.channel})`);
    // Whether the sheet is on the panel of the person who typed the request:
    // an owner who is among those asked. Then they are told to look at it
    const askerIsAsked = req.channel === 'panel' && audience.includes(req.userId);
    return {
      status: 'waiting_approval', tool: tool.name, action, askerIsAsked,
    };
  }

  /**
   * An owner answered the choice sheet, or it ran out. `candidates`: what was
   * offered, in the order of the buttons. Pressing a button is the approval
   * of exactly that action: the record becomes that tool's, and it runs as a
   * turn of its own, as the owner who pressed. Anything else runs nothing.
   */
  function choiceAnswered(ctx, action, candidates, outcome, by) {
    const {
      meetingId, state, req, alive,
    } = ctx;
    if (outcome === 'forgotten' || !alive()) return;
    // The button pressed, as the approvals service checked it: one of the ids that were offered
    const index = outcome === 'approved' && isPlainObject(by) && typeof by.option === 'string' ? CHOICE_OPTION_IDS.indexOf(by.option) : -1;
    const picked = index >= 0 && index < candidates.length ? candidates[index] : null;
    if (picked !== null) {
      const chosen = { ...ctx, tool: picked.tool, args: picked.args };
      const approver = isId(by.byUserId) ? by.byUserId : null;
      enqueue(meetingId, state, () => thinkingWhile(meetingId, state, req, toolStep(picked.tool.name, picked.args), async () => {
        // From here on it is that tool's action, in the record and in what the panels are told
        const mine = store.updateAction(meetingId, action.id, {
          status: 'pending', tool: picked.tool.name, label: TOOL_TEXTS[picked.tool.name].asked(picked.args),
        });
        // Nothing the meeting sees is done without a record of it
        if (!mine) return refused('busy');
        return runAndFinish(chosen, mine, approver, { approved: true });
      }, publicToolStep(picked.tool.name))).catch(() => {});
      return;
    }
    // "None of these", no answer, or an answer that names nothing offered: recorded, and nothing is done
    const status = outcome === 'declined' || outcome === 'expired' ? outcome : 'failed';
    finish(meetingId, state, action.id, status);
    log.log(`Arlo agent: choice of ${candidates.length} ${status} (${req.channel})`);
  }

  /**
   * Two or three things fit what was asked and none wins: an owner is asked
   * which one, with a button each ("What should Arlo do?"). `candidates`:
   * [{ tool, args }], each a tool of the table with a button text of its own
   * (`choice`, services/agent/texts.js) and arguments the table accepted.
   * Every text on the sheet is the server's: the question, and per button the
   * tool's fixed label. Nothing a model wrote is on it, and no action that
   * would post text is ever offered.
   *
   * Who is asked: the owners for a spoken request; the owner who typed, alone
   * and in their own panel, for theirs; the owners when someone who is not
   * one typed it. Asked once: whatever the answer, no second sheet follows.
   */
  function askChoice(ctx, candidates) {
    const { meetingId, state, req } = ctx;
    const owners = ownersOf(meetingId);
    const typedByOwner = req.channel === 'panel' && owners.includes(req.userId);
    // "Pause Arlo" pauses the stream of whoever presses it: with it among the
    // buttons, only the owners whose panel announced pausing are asked
    const ownStream = candidates.filter((one) => needsOwnStream(one.tool));
    const able = ownStream.map((one) => hostsAmong(meetingId, one.tool.name));
    const audience = (typedByOwner ? [req.userId] : owners).filter((userId) => able.every((list) => list.includes(userId))).slice(0, MAX_SHEET_OWNERS);
    // None of them: nobody is asked, and the record says who could
    const noStream = audience.length === 0 && ownStream.length > 0 ? noHands(ownStream[0].tool.name) : null;
    const options = candidates.map((one, index) => ({ id: CHOICE_OPTION_IDS[index], label: choiceLabel(one.tool.name) }));
    // Recorded under no tool: which one it is, is the owner's to say
    const record = (status) => store.appendAction(meetingId, {
      tool: NO_TOOL_NAME, label: CHOICE_ASKED_LABEL, askedBy: req.name, channel: req.channel, status, public: true,
    });
    const dropped = (action, code) => {
      let label;
      if (code === 'busy') label = TOO_MANY_WAITING_LABEL;
      else if (code === 'no_hands' && noStream !== null) label = noStream;
      const stored = action ? finish(meetingId, state, action.id, 'failed', label) : null;
      log.log(`Arlo agent: choice of ${candidates.length} failed (${code}) (${req.channel})`);
      return {
        status: 'failed', tool: NO_TOOL_NAME, code, action: stored, ...(code === 'no_hands' && noStream !== null && { reply: noStream }),
      };
    };
    // Nobody to ask, or the owners have as many sheets open as they take
    if (audience.length === 0 || !roomForSheet(meetingId)) {
      const action = record('pending');
      return action ? dropped(action, audience.length === 0 ? 'no_hands' : 'busy') : refused('busy');
    }
    const action = record('waiting_approval');
    if (!action) return refused('busy');
    const opened = approvals.open(meetingId, {
      kind: 'agent_choice',
      askedByUserId: req.userId,
      askedByName: cleanLine(req.name, MAX_SHEET_NAME_CHARS),
      askerVerified: ctx.askerVerified,
      channel: req.channel,
      question: CHOICE_QUESTION,
      options,
      request: cleanLine(req.text, MAX_SHEET_REQUEST_CHARS),
      // What an owner typed in private is theirs to settle: no other owner is shown it
      // and a choice that pauses someone's own stream is shown to those who have one
      ...((typedByOwner || ownStream.length > 0) && { forUserIds: audience }),
      onOutcome: (outcome, by) => choiceAnswered(ctx, action, candidates, outcome, by),
    });
    if (!opened) return dropped(action, 'busy');
    const approval = approvals.get(meetingId, opened.id);
    if (approval) tellPanels('approval', meetingId, audience, approvalMessageData(meetingId, approval, now()));
    log.log(`Arlo agent: choice of ${candidates.length} waiting for approval (${req.channel})`);
    return {
      status: 'waiting_approval', tool: NO_TOOL_NAME, action, askerIsAsked: typedByOwner,
    };
  }

  /**
   * What was asked fits nothing that runs (the tool's `appliesWhen` said no):
   * no sheet, nothing is done, and Arlo says what it found. Recorded: for a
   * spoken request where everyone reads it, like everything spoken; for a
   * typed one as the asker's own, since nothing happened in the meeting.
   */
  function nothingRuns(ctx) {
    const {
      meetingId, state, req, tool, args,
    } = ctx;
    const isPublic = isPublicChannel(req.channel);
    const action = store.appendAction(meetingId, {
      tool: tool.name, label: TOOL_TEXTS[tool.name].asked(args), askedBy: req.name, channel: req.channel, status: 'pending', public: isPublic,
    });
    if (action && !isPublic) {
      if (state.privateAskers.size >= MAX_PRIVATE_ANSWERS) state.privateAskers.delete(state.privateAskers.keys().next().value);
      state.privateAskers.set(action.id, req.userId);
    }
    return ended(ctx, action, { ok: false, code: 'not_running' });
  }

  /**
   * A spoken request that only reads: the text is written now, cleaned, and
   * shown to the owners as what would be posted. Nothing is posted here.
   */
  async function answerThenAsk(ctx) {
    const {
      meetingId, state, req, tool, args, alive,
    } = ctx;
    const action = store.appendAction(meetingId, {
      tool: tool.name, label: TOOL_TEXTS[tool.name].asked(args), askedBy: req.name, channel: req.channel, status: 'pending', public: true,
    });
    // Nothing the meeting sees is prepared without a record of it
    if (!action) return refused('busy');
    // The owners have as many sheets open as they take: dropped before a model is asked
    if (!roomForSheet(meetingId)) return ended(ctx, action, { ok: false, code: 'busy' });
    const result = await runTool(ctx, null);
    if (!alive()) return GONE;
    // What a model wrote is untrusted: one line of plain text, bounded, or nothing.
    // An answer that is not from the meeting says so in its first words
    // (after a web search, that it is from one): they are part of the body
    // the owners see, and so of what is posted. A source is never part of it
    let body = null;
    if (result.ok && typeof result.text === 'string') {
      body = result.general === true ? generalChatBody(result.text, result.searched === true) : chatText(result.text, MAX_CHAT_ANSWER_CHARS);
    }
    if (body === null) return ended(ctx, action, result.ok ? { ok: false, code: 'empty' } : result);
    return askOwners(ctx, { action, body });
  }

  /**
   * A question about past Zoom meetings that an owner the server knows to be
   * speaking asked aloud (owner's decision 2026-12-02: one press), when their
   * own Zoom sign-in has the scopes. Zoom is asked at once, as them, and the
   * answer is written; then they, and nobody else, get the sheet with the
   * answer as what would be posted. Nothing is posted here. The answer is
   * from their meetings: no other owner is shown it, and when they decline it
   * is gone. Anyone else's spoken question looks nothing up: the owners get
   * the sheet first, and Zoom is asked as the owner who agrees (2026-12-03).
   */
  async function pastAnswerThenAsk(ctx, ownerId) {
    const {
      meetingId, req, tool, args, alive,
    } = ctx;
    if (!isId(ownerId) || !connected(ownerId, tool)) return askOwners(ctx);
    const action = store.appendAction(meetingId, {
      tool: tool.name, label: TOOL_TEXTS[tool.name].asked(args), askedBy: req.name, channel: req.channel, status: 'pending', public: true,
    });
    if (!action) return refused('busy');
    // The owners have as many sheets open as they take: dropped before Zoom or a model is asked
    if (!roomForSheet(meetingId)) return ended(ctx, action, { ok: false, code: 'busy' });
    const result = await runTool(ctx, ownerId);
    if (!alive()) return GONE;
    // What a model wrote is untrusted: one line of plain text, bounded, or nothing
    const written = result.ok && isPlainObject(result.result) && typeof result.result.answer === 'string' ? result.result.answer : null;
    const body = written === null ? null : chatText(written, MAX_CHAT_ANSWER_CHARS);
    if (body === null) return ended(ctx, action, result.ok ? { ok: false, code: 'empty' } : result);
    return askOwners(ctx, { action, body, forUserIds: [ownerId] });
  }

  /**
   * The owner who spoke this request, or wrote it in the chat, by the
   * participant id their panel reported, or null: for a typed request, for a
   * speaker or sender nobody reported, and for someone who is not an owner of
   * this meeting (any more).
   */
  function speakingOwner(meetingId, req) {
    if (!isPublicChannel(req.channel)) return null;
    try {
      const userId = speakerOwnerId(meetingId, req.speaker);
      return isId(userId) && ownersOf(meetingId).includes(userId) ? userId : null;
    } catch {
      return null;
    }
  }

  /** Whether this owner lets their voice run things without the sheet. A check that fails says no. */
  function voiceActs(userId) {
    try {
      return actsOnVoice(userId) === true;
    } catch {
      return false;
    }
  }

  /**
   * A spoken request of an owner the server knows to be speaking, for a tool
   * marked `spoken` (services/agent/tools.js): done now, as that owner, with
   * no sheet. What a tool wrote or found goes to that owner's panels and
   * nobody else's (`send.result`); nothing is posted. The record has it like
   * everything spoken, with the server's label and no content.
   */
  async function runSpoken(ctx, ownerId) {
    const {
      meetingId, req, tool, args, alive,
    } = ctx;
    const action = store.appendAction(meetingId, {
      tool: tool.name, label: TOOL_TEXTS[tool.name].asked(args), askedBy: req.name, channel: req.channel, status: 'pending', public: true,
    });
    if (!action) return refused('busy');
    const result = await runTool(ctx, ownerId, action);
    if (!alive()) return GONE;
    if (result.ok && typeof result.text === 'string') {
      // An answer or a summary a model wrote: untrusted, text only, bounded
      const answer = cut(result.text.trim(), MAX_ANSWER_CHARS);
      if (answer.length === 0) return ended(ctx, action, { ok: false, code: 'empty' });
      if (result.general === true) {
        // Not from the meeting: the panel says so under it, and after a web
        // search that it is from one, with the host names it read
        const sources = result.searched === true ? readSourceHosts(result.sources) : [];
        tellResult(meetingId, ownerId, action.id, {
          kind: 'general_answer', answer, ...(result.searched === true && { searched: true }), ...(sources.length > 0 && { sources }),
        });
      } else {
        tellResult(meetingId, ownerId, action.id, { kind: 'meeting_answer', answer });
      }
    } else if (result.ok && isPlainObject(result.result)) {
      tellResult(meetingId, ownerId, action.id, result.result);
    }
    return ended(ctx, action, result);
  }

  /** 'owner' or 'other', decided here: typed by an owner, or spoken by a speaker verified to be one. */
  function askerOf(meetingId, req) {
    try {
      if (req.channel === 'panel') return presence.isOwner(meetingId, req.userId) === true ? 'owner' : 'other';
      return speakingOwner(meetingId, req) !== null ? 'owner' : 'other';
    } catch {
      return 'other';
    }
  }

  /** Steps 2 to 7 for one request. */
  async function work(meetingId, state, req) {
    const alive = () => meetings.get(meetingId) === state && store.has(meetingId);

    let picked = null;
    let pickFailed = false;
    // The request, as one line of plain text, and the meeting's state as
    // fixed sentences: nothing of the transcript or the notes, so what people
    // said cannot steer the pick
    const request = cleanLine(req.text, MAX_REQUEST_CHARS);
    // What the owners are shown of a spoken request nothing could be done
    // with (of a chat request: what was written): the same text an approval
    // sheet would show as what was asked
    const heardText = isPublicChannel(req.channel) ? cleanLine(req.text, MAX_SHEET_REQUEST_CHARS) : null;
    try {
      if (request !== null) {
        setStep(meetingId, state, STEPS.choosing);
        const { lines } = meetingStateNow(meetingId);
        picked = await limited((signal) => choose({ request, state: lines, signal }), chooseLimitMs, state);
      }
    } catch (error) {
      pickFailed = true;
      // The code only, and only one that looks like a code: a message can quote the request
      const code = error && typeof error.code === 'string' && /^[a-z_]{1,40}$/.test(error.code) ? error.code : 'error';
      log.warn(`Arlo agent: no tool could be picked (${code}) (${req.channel})`);
    }
    if (!alive()) return GONE;
    // The owner's panel closed while the model was asked: nobody could see what follows
    const heard = isPublicChannel(req.channel) ? ownerPanelOpen(meetingId) : null;
    if (isPublicChannel(req.channel) && !voiceIsHeard({ ownerPanelOpen: heard })) return { status: 'none' };

    let tool = null;
    let args = null;
    // What fits what was asked after the checks, the model's first pick first
    let candidates = [];
    // The one thing picked is known not to be running: said, not done
    let notRunningNow = false;
    if (pickFailed) {
      if (isPublicChannel(req.channel)) {
        // Dropped without a word in the meeting; the owners can see that it happened
        const stored = store.appendAction(meetingId, {
          tool: NO_TOOL_NAME, label: NOT_UNDERSTOOD_LABEL, askedBy: req.name, channel: req.channel, status: 'failed', public: false, heard: heardText,
        });
        if (stored) tellDid(meetingId, state, stored);
        return {
          status: 'failed', tool: NO_TOOL_NAME, code: 'chooser', action: stored,
        };
      }
      // Typed: no tool, which the policy answers as a question about the meeting
    } else if (isPlainObject(picked)) {
      // Every pick is checked like a single one; a first pick that does not
      // pass is no tool at all, whatever else was named
      const named = [picked, ...(Array.isArray(picked.also) ? picked.also.slice(0, MAX_ALSO_PICKED) : [])];
      const valid = [];
      for (const one of named) {
        const call = isPlainObject(one) ? validateToolCall(one.tool, one.args, toolOptions) : { ok: false };
        if (!call.ok && valid.length === 0) break;
        if (call.ok && !valid.some((other) => other.tool.name === one.tool)) valid.push({ tool: getTool(one.tool, toolOptions), args: call.args });
      }
      // Each must fit what runs in the meeting now: what is known not to run is dropped
      const { facts } = meetingStateNow(meetingId);
      const fits = valid.map((one) => ({ ...one, fit: applies(one.tool, facts) }));
      candidates = fits.filter((one) => one.fit !== 'no');
      // The asker's own words settle it first: a request that is word for word
      // one of them is that one, also when another is known to run and this
      // one is only possible ("stop sharing my screen" with a share the panel
      // never saw start, while the notes are shared, is not about the notes)
      const own = candidates.length > 1 && request !== null
        ? candidates.find((one) => changes(one.tool) && typedRequestCovers(request, one.tool.name, one.args))
        : undefined;
      if (own !== undefined) candidates = [own];
      else if (candidates.some((one) => one.fit === 'yes')) candidates = candidates.filter((one) => one.fit !== 'maybe');
      if (candidates.length > 0) {
        [{ tool, args }] = candidates;
      } else {
        // Nothing is left; when something was dropped because nothing of it runs, that is what Arlo found
        const idle = fits.find((one) => one.fit === 'no');
        if (idle !== undefined) {
          ({ tool, args } = idle);
          notRunningNow = true;
        }
      }
    }
    if (tool === null && !pickFailed && request !== null && isPublicChannel(req.channel)) {
      // Heard, and nothing can be done with it. Not silent for the owners:
      // their panel said "thinking", so it also says how that ended. Nothing
      // in the meeting. The log gets the reason and a tool's name only when
      // it is one of ours (a model's other words are never logged)
      const named = isPlainObject(picked) && typeof picked.tool === 'string' && getTool(picked.tool, toolOptions) !== null;
      // Why, without a word of the request: a code for what the model's
      // answer was, how many words were heard, and what ended the hearing
      const why = isPlainObject(picked) && NO_TOOL_WHYS.has(picked.why) ? picked.why : 'unknown';
      // (a chat request was not heard: nothing ended a hearing)
      const count = `${request.match(HEARD_WORD)?.length ?? 0} words`;
      const tail = req.channel === 'voice' ? `${count}, closed by ${req.closedBy ?? 'unknown'}` : count;
      const how = req.channel === 'voice' ? 'spoken' : 'chat';
      log.log(`Arlo agent: nothing to do for a ${how} request (${named ? `invalid call of ${picked.tool}` : `no tool fits: ${why}`}; ${tail})`);
      const stored = store.appendAction(meetingId, {
        tool: NO_TOOL_NAME, label: NOT_UNDERSTOOD_LABEL, askedBy: req.name, channel: req.channel, status: 'failed', public: false, heard: heardText,
      });
      if (stored) tellDid(meetingId, state, stored);
      return {
        status: 'failed', tool: NO_TOOL_NAME, code: 'no_tool', action: stored,
      };
    }

    const toolKind = tool === null ? 'none' : (changes(tool) ? 'change' : 'read');
    const asker = askerOf(meetingId, req);
    let outcome = decide({
      channel: req.channel, asker, whoCanAsk: store.getMeta(meetingId).whoCanAsk, toolKind, ownerPanelOpen: heard === true,
    });
    if (outcome === 'answer') {
      // The Ask input keeps answering questions about the meeting: the text
      // as typed, the asker's own words, not something a model made of them
      tool = getTool('answer_from_meeting', toolOptions);
      args = { question: req.text };
      outcome = tool === null ? 'refuse' : 'run';
    }
    if (outcome === 'silent') return { status: 'none' };
    if (outcome === 'refuse') return tool === null ? { status: 'none' } : refused('not_allowed');
    // Nothing of it runs: no sheet and nothing done, whoever asked and however
    if (notRunningNow) {
      return nothingRuns({
        meetingId, state, req, tool, args, alive, asker,
      });
    }
    // A Zoom Doc nobody named gets the server's title, here and once: the
    // sheet shows it, and the document that is created has it
    if (viaZoom(tool) && !isDocTitle(args.title)) args = { ...args, title: defaultTitle(now()) };
    // An owner typed it, but a model wrote what would be done: when that is
    // not in the owner's own words, they get the sheet like anyone else
    // (read from the request as the model got it: cleaned, nothing invisible in it)
    if (outcome === 'run' && changes(tool) && (request === null || !typedRequestCovers(request, tool.name, args))) outcome = 'sheet';
    // A document in someone's Zoom account is never created without the sheet, whoever typed what
    if (outcome === 'run' && viaZoom(tool)) outcome = 'sheet';
    // Neither are breakout rooms: only the sheet says that rooms are replaced and "People are assigned automatically."
    if (outcome === 'run' && ALWAYS_SHEET.has(tool.name)) outcome = 'sheet';
    // GitHub is asked as one owner, with their own account. Only an owner's
    // own typed read runs at once, as them; anything else (spoken, typed by
    // someone who is not an owner, or a create) waits for an owner who is
    // connected to agree, and nothing is asked of GitHub before that
    const asksFirst = viaConnector(tool) && !(req.channel === 'panel' && asker === 'owner' && outcome === 'run');

    const ctx = {
      meetingId,
      state,
      req,
      tool,
      args,
      alive,
      asker,
      // Whether the server knows who asked: signed in and typing, or a speaker verified to be an owner
      askerVerified: req.channel === 'panel' || asker === 'owner',
    };
    // Two or three things fit and none wins: an owner is asked which, with a
    // button each. Only when every one of them is fully said by a label of
    // the server's (no arguments, nothing a model wrote to post); otherwise
    // the first one goes on alone, as a single pick
    if (candidates.length > 1 && candidates.length <= CHOICE_OPTION_IDS.length
        && candidates.every((one) => choiceLabel(one.tool.name) !== null && Object.keys(one.args).length === 0 && !viaConnector(one.tool) && !viaZoom(one.tool))) {
      return askChoice(ctx, candidates.map((one) => ({ tool: one.tool, args: one.args })));
    }
    // An answer or a summary that was asked for "in the chat" (the tool's
    // `post`), typed or spoken, by anyone who may ask: written now, and shown
    // to the owners as what would be posted. A model wrote it, so it is never
    // posted unseen, also not for an owner who typed the request
    if (postsWhatItWrites(tool, args)) return answerThenAsk(ctx);
    // An owner the server knows to be speaking, who lets their voice act: the
    // tools marked for it run now, as them. A tool that changes something
    // runs only when what the model made of it is in their own words (as for
    // a typed request); opening the notes for everyone has no arguments and
    // is the owner's own decision of 2026-12-02, unless the words say not to. A connector tool only with
    // their own account. A reaction is one of these since 2026-12-04: the
    // whole sentence must ask for it (spokenSendsReaction, stricter than the
    // typed check: "that deserves a thumbs up" is a remark), and it is sent
    // from the speaker's own panel, as them, never from another owner's.
    // Anything else spoken gets the sheet, as below
    const speaker = speakingOwner(meetingId, req);
    if (speaker !== null && tool.spoken === true && voiceActs(speaker)
        && (!changes(tool) || (request !== null && spokenCovers(request, tool.name, args)))
        && (!viaConnector(tool) || connected(speaker, tool))) {
      return runSpoken(ctx, speaker);
    }
    // Nothing else spoken runs without the sheet, whatever was decided above
    // A question about past meetings, spoken by an owner the server knows: answered
    // first as them, then one sheet to post it. Anyone else's: the sheet first
    if (isPublicChannel(req.channel) && tool.connector === 'zoom_meetings' && speaker !== null) return pastAnswerThenAsk(ctx, speaker);
    if (isPublicChannel(req.channel)) return changes(tool) || asksFirst ? askOwners(ctx) : answerThenAsk(ctx);
    if (outcome === 'sheet' || asksFirst) return askOwners(ctx);

    const isPublic = tool.changesMeeting;
    const action = store.appendAction(meetingId, {
      tool: tool.name, label: TOOL_TEXTS[tool.name].asked(args), askedBy: req.name, channel: req.channel, status: 'pending', public: isPublic,
    });
    // Nothing the meeting sees is done without a record of it
    if (!action && isPublic) return refused('busy');
    if (action && !isPublic) {
      // Bounded like the record itself: the oldest goes first
      if (state.privateAskers.size >= MAX_PRIVATE_ANSWERS) state.privateAskers.delete(state.privateAskers.keys().next().value);
      state.privateAskers.set(action.id, req.userId);
    }
    return runAndFinish(ctx, action, asker === 'owner' ? req.userId : null);
  }

  /**
   * Who wrote a chat request, for counting: their participant id; the name
   * when Zoom gave no id; one sender for everyone with neither. Kept with the
   * meeting's counts and nowhere else.
   */
  function chatSenderKey(speaker) {
    if (speaker.speakerId !== null) return JSON.stringify(['id', speaker.speakerId]);
    if (speaker.speakerLabel !== null) return JSON.stringify(['name', speaker.speakerLabel]);
    return 'nobody';
  }

  /** The times still inside the window per key, without the keys that have none. */
  function pruneCounts(counts, recent) {
    for (const [key, times] of counts) {
      const kept = recent(times);
      if (kept.length === 0) counts.delete(key);
      else counts.set(key, kept);
    }
  }

  /**
   * The budgets this request counts against, each with the times still inside
   * the window: [{ times, limit }]. It is taken only when none of them is
   * full, and then counts in all of them. Spoken requests, and those written
   * in the chat with them, share one per meeting; typed
   * ones have one per person, so nothing said in the meeting can use up what
   * someone may type. A chat request counts twice more inside the spoken
   * budget: against its sender's own, and, unless the sender is an owner the
   * server knows by their participant id, against the one for chat from
   * everyone else. Anyone in the meeting can write in the chat: this is what
   * keeps one person, or all of them, from using up what people say and what
   * the owners ask. null when the meeting already counts as many people as
   * it takes (then the request is turned away).
   */
  function budgetsFor(meetingId, state, req) {
    const at = now();
    const recent = (times) => times.filter((time) => at - time < rateWindowMs);
    if (isPublicChannel(req.channel)) {
      state.spoken = recent(state.spoken);
      const budgets = [{ times: state.spoken, limit: spokenRateLimit }];
      if (req.channel !== 'chat') return budgets;
      pruneCounts(state.chatSenders, recent);
      const sender = chatSenderKey(req.speaker);
      if (!state.chatSenders.has(sender)) {
        if (state.chatSenders.size >= MAX_CHAT_SENDERS) return null;
        state.chatSenders.set(sender, []);
      }
      budgets.push({ times: state.chatSenders.get(sender), limit: chatSenderRateLimit });
      if (speakingOwner(meetingId, req) === null) {
        state.chatOthers = recent(state.chatOthers);
        budgets.push({ times: state.chatOthers, limit: chatOthersRateLimit });
      }
      return budgets;
    }
    pruneCounts(state.typed, recent);
    if (!state.typed.has(req.userId)) {
      if (state.typed.size >= MAX_TYPED_ASKERS) return null;
      state.typed.set(req.userId, []);
    }
    return [{ times: state.typed.get(req.userId), limit: typedRateLimit }];
  }

  async function handle(meetingId, request) {
    try {
      const req = readRequest(request);
      if (!isId(meetingId) || req === null) return refused('invalid');
      if (!store.has(meetingId) || ownersOf(meetingId).length === 0) return refused('no_owner');
      // Spoken while no owner has Arlo open: dropped before any model call, recorded as nothing
      if (isPublicChannel(req.channel) && !voiceIsHeard({ ownerPanelOpen: ownerPanelOpen(meetingId) })) return { status: 'none' };
      if (req.channel === 'panel'
          && !panelMayAsk({ asker: askerOf(meetingId, req), whoCanAsk: store.getMeta(meetingId).whoCanAsk })) {
        return refused('not_allowed');
      }
      const state = stateFor(meetingId);
      const budgets = budgetsFor(meetingId, state, req);
      // Turned away without a word in the chat: nobody approved one
      if (budgets === null || budgets.some((budget) => budget.times.length >= budget.limit)) return refused('rate_limited');
      if (state.busy && state.queue.length >= queueLimit) return refused('busy');
      const taken = now();
      for (const budget of budgets) budget.times.push(taken);
      // Someone waits at a panel for a typed request: it goes ahead of the spoken ones
      // A spoken request was heard; a typed one goes straight to the model that picks a tool
      // (so was one written in the chat: the step is the same fixed sentence)
      const step = isPublicChannel(req.channel) ? STEPS.heard : STEPS.choosing;
      return await enqueue(
        meetingId, state, () => thinkingWhile(meetingId, state, req, step, () => work(meetingId, state, req)), { first: req.channel === 'panel' },
      );
    } catch {
      return { status: 'failed', code: 'error', action: null };
    }
  }

  /**
   * The meeting's actions this person may see, oldest first. `userId` is the
   * signed-in Arlo user, or null.
   */
  function actionsFor(meetingId, userId) {
    if (!isId(meetingId)) return [];
    let owner = false;
    try {
      owner = isId(userId) && presence.isOwner(meetingId, userId) === true;
    } catch {
      owner = false;
    }
    const state = meetings.get(meetingId);
    return store.listActions(meetingId).filter((action) => {
      if (action.public === true) return true;
      if (!owner) return false;
      // A spoken or chat request that was not understood is for the owners; a
      // private answer is for the owner who asked
      if (isPublicChannel(action.channel)) return true;
      return state !== undefined && state.privateAskers.get(action.id) === userId;
    // What Arlo heard is for owners, on an action that is not public. The
    // store keeps it nowhere else; this holds whatever a store hands out
    }).map((action) => (owner && action.public !== true ? action : withoutHeard(action)));
  }

  /** Resolves when nothing of this meeting is being handled or waits for its turn. */
  function whenIdle(meetingId) {
    const state = meetings.get(meetingId);
    if (!state || (!state.busy && state.queue.length === 0)) return Promise.resolve();
    return new Promise((resolve) => { state.idle.push(resolve); });
  }

  return {
    handle, actionsFor, forget, whenIdle, holds: (meetingId) => meetings.has(meetingId), size: () => meetings.size,
  };
}

module.exports = { createAgent };
