import React, { useEffect, useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { Tabs } from '@base-ui/react';
import StatusLine from './StatusLine';
import SpokenFailure from './SpokenFailure';
import LastDid from './LastDid';
import NotesDocument from './NotesDocument';
import AskArlo from './AskArlo';
import GithubResult from './GithubResult';
import ZoomDocResult from './ZoomDocResult';
import ZoomMeetingsResult from './ZoomMeetingsResult';
import PostNotesToChat from './PostNotesToChat';
import ShareNotes from './ShareNotes';
import OpenNotesForEveryone from './OpenNotesForEveryone';
import ModeRecord from './ModeRecord';
import TryAsking from './TryAsking';
import { recordFor } from '../../modes/records';
import { notesToChatMessage } from '../../lib/notesText';
import Button from '../ui/Button';

/**
 * The owner's screen while Arlo is (or was) in the meeting: the notes, and one
 * input. The status line says where Arlo is, also while it is on its way back.
 * Under the notes, next to the record link, one "Share" button opens the
 * owner's three ways of giving them to the meeting: share them with
 * everyone in the meeting (live in their panels, until the owner stops) and
 * post them to the chat (a one-time copy), and open them for everyone as a
 * document (Zoom's Collaborate mode; while it lasts this screen gives way to
 * components/arlo/CollaborateNotes.jsx).
 * Above the input: what Arlo last found or did on GitHub for this owner
 * (components/arlo/GithubResult.jsx), or the Zoom Doc it saved the notes to
 * (components/arlo/ZoomDocResult.jsx), private like an answer.
 * When someone asks the owner for something, a sheet rises over this screen
 * as over any other (components/arlo/ApprovalHost.jsx, in the app shell).
 * What Arlo was asked and did is in the meeting record (the link under the
 * notes), and "who can ask" is in Settings: this screen is the notes, one
 * place for what Arlo last answered, and one input. Of what Arlo did, one
 * line under the status line names the one finished last (components/arlo/LastDid.jsx),
 * for someone who may control Arlo.
 * `thinking`: Arlo is handling a request right now; the status line says so,
 * with what it is doing (`thinkingStep`) and how it was asked (`thinkingChannel`).
 * What Arlo answered or found before is dimmed for that time (`data-stale`).
 * `spokenFailure`: a request said aloud that Arlo just could not do; said
 * under the status line for a moment, with what Arlo heard. On this screen
 * only: it is the owner's own, and no other page shows it.
 * `notesStalled`: the server said its last run to write the notes failed; the
 * notes document says so in fixed words.
 * `mode`: in demo mode, the kind of meeting (chosen on the home page, on
 * "Bring Arlo in" or in Settings; this screen has no picker).
 * A kind other than general also has an example record (a patient, an
 * account, a matter, a candidate, a customer; modes/records/): the notes then
 * sit under two tabs, "Notes" and the record's own, for that person only.
 * The screen opens on the notes, and a change of kind returns to them.
 * While Arlo is in the meeting and there are no notes yet, someone who may
 * control Arlo has three example requests under the notes' first line
 * (components/arlo/TryAsking.jsx); pressing one fills the input, and sends nothing.
 * Not while Arlo is paused (this person's own stream, or every stream in the
 * meeting): the line above them says to say it aloud, and a paused Arlo hears nothing.
 */
/**
 * The owner's ways of giving the notes to the meeting, behind one "Share"
 * button: share them with everyone (live in their panels, until stopped),
 * open them for everyone as a document, post them to the chat. Closed, the
 * button says whether the notes are shared right now; it starts open when
 * they are, so "Stop sharing" is one press away.
 */
function ShareControls({ notes, notesShared, onShareNotesChange }) {
  const [open, setOpen] = useState(notesShared === true);
  // Shared from somewhere else (a request approved, Arlo asked aloud): opened, so stopping is in reach
  useEffect(() => {
    if (notesShared === true) setOpen(true);
  }, [notesShared]);
  const panelId = useId();
  return (
    <>
      <Button variant="link" size="sm" aria-expanded={open} aria-controls={panelId} onClick={() => setOpen((was) => !was)}>
        {notesShared ? 'Sharing with everyone' : 'Share'}
      </Button>
      {open && (
        <div className="arlo-share-controls" id={panelId}>
          {onShareNotesChange && <ShareNotes shared={notesShared} onChange={onShareNotesChange} />}
          <OpenNotesForEveryone notes={notes} />
          <PostNotesToChat notes={notes} />
        </div>
      )}
    </>
  );
}

export default function LiveNotes({
  notes, present, paused, myStreamPaused, myStreamLive, canControl, recordPath,
  notesShared = false, onShareNotesChange, thinking = false, thinkingStep = null, thinkingChannel = null,
  spokenFailure = null, mode = null, notesStalled = false,
}) {
  const record = canControl ? recordFor(mode) : null;
  const [tab, setTab] = useState('notes');
  // Another kind of meeting is another record: back to the notes
  useEffect(() => {
    setTab('notes');
  }, [mode]);
  // What an example request put into the Ask box: { text, n } (n: a press of the same one counts again)
  const [suggestion, setSuggestion] = useState(null);
  const noNotesYet = notesToChatMessage(notes) === '';
  // Paused as the status line reads it for an owner (their own stream), or for the whole meeting
  const arloPaused = myStreamPaused === true || paused === true;
  const notesPane = (
    <div className="arlo-scroll">
      {/* What Arlo was asked and did is in the meeting record, not under the notes */}
      <NotesDocument notes={notes} listening={present} stalled={notesStalled} />
      {canControl && present && !arloPaused && noNotesYet && (
        <TryAsking onPick={(text) => setSuggestion((was) => ({ text, n: (was?.n ?? 0) + 1 }))} />
      )}
    </div>
  );
  return (
    <div className="arlo-screen">
      <h1 className="arlo-sr-only" tabIndex={-1} data-arlo-focus>Your notes</h1>
      <StatusLine
        present={present}
        paused={paused}
        myStreamPaused={myStreamPaused}
        myStreamLive={myStreamLive}
        canControl={canControl}
        thinking={thinking}
        thinkingStep={thinkingStep}
        thinkingChannel={thinkingChannel}
      />
      <SpokenFailure failure={spokenFailure} />
      {/* The thing Arlo finished last, for someone who may control Arlo; the list is in the meeting record */}
      {canControl && <LastDid />}
      {record ? (
        <Tabs.Root className="arlo-tabs" value={tab} onValueChange={setTab}>
          <Tabs.List className="arlo-tabs-list">
            <Tabs.Tab className="arlo-tab" value="notes">Notes</Tabs.Tab>
            <Tabs.Tab className="arlo-tab" value="record">{record.tab}</Tabs.Tab>
          </Tabs.List>
          <Tabs.Panel className="arlo-tabs-panel" value="notes">{notesPane}</Tabs.Panel>
          <Tabs.Panel className="arlo-tabs-panel" value="record">
            <div className="arlo-scroll">
              <ModeRecord record={record} />
            </div>
          </Tabs.Panel>
        </Tabs.Root>
      ) : notesPane}
      <div className="arlo-notes-actions">
        <Link className="arlo-link" to={recordPath}>Meeting record</Link>
        {canControl && (
          <ShareControls notes={notes} notesShared={notesShared} onShareNotesChange={onShareNotesChange} />
        )}
      </div>
      {/* What Arlo last found or answered, for this owner only, on this screen
          only: on GitHub, the Zoom Doc it saved the notes to, what Zoom answered
          about their past meetings. While Arlo handles the next request these
          step back: they are about the one before */}
      <div className="arlo-results" data-stale={thinking ? 'true' : undefined}>
        <GithubResult />
        <ZoomDocResult />
        <ZoomMeetingsResult />
      </div>
      <AskArlo suggestion={suggestion} stale={thinking} />
    </div>
  );
}
