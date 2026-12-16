import React from 'react';
import { actionItemText } from '../../lib/notesText';
import { doneActions } from '../../lib/arloDid';
import ArloDid from './ArloDid';
import NotesBy from './NotesBy';

/**
 * The notes as one document: Summary, Decisions, Action items. A section with
 * nothing in it is not rendered. Only the summary is announced when it changes.
 * Notes written in a mode (a kind of meeting; lib/notesText.js cleanNotes kept
 * only well-formed sections) are shown in that mode's sections instead, with
 * the mode's notice as the last line. Every heading and line is rendered as text.
 * `listening` is false when Arlo is not in the meeting (it left, or is on its way back).
 * `actions`: what Arlo was asked and did (ArloContext `actions`); the ones that
 * were done are listed last, under "Arlo did", also before the first notes.
 * `emptyText`: what stands in for notes that are not written yet, when the
 * screen has its own words for it.
 * `stalled`: the server said its last run failed; said in fixed words, never why.
 * "Arlo will try again" only while `listening`: after Arlo has left nothing is tried.
 * Under notes that say something, on a deployment where Zoom AI Services
 * write them: the line "Notes by Zoom AI Services" (NotesBy). Every screen
 * that shows notes shows them through this component, so it is on all of them.
 */
const BEHIND_EMPTY = 'Arlo couldn\'t write the notes yet. It will try again.';
const BEHIND = 'These notes are behind.';
const BEHIND_RETRYING = 'These notes are behind. Arlo will try again.';

export default function NotesDocument({ notes, listening = true, actions = null, emptyText = null, stalled = false }) {
  const summary = typeof notes?.summary === 'string' ? notes.summary.trim() : '';
  const decisions = Array.isArray(notes?.decisions) ? notes.decisions : [];
  const actionItems = Array.isArray(notes?.actionItems) ? notes.actionItems : [];

  const sections = Array.isArray(notes?.sections) && notes.sections.length > 0 ? notes.sections : null;
  const notice = sections && typeof notes?.notice === 'string' ? notes.notice : '';

  const empty = !sections && !summary && decisions.length === 0 && actionItems.length === 0;
  const did = doneActions(actions).length > 0;
  const waiting = emptyText ?? (listening ? 'Arlo is listening. Notes appear after the first minute or so.' : 'No notes yet.');
  const nothingYet = stalled && listening ? BEHIND_EMPTY : waiting;

  if (empty && !did) {
    return (
      <div className="arlo-notes">
        <p className="arlo-notes-empty">
          {nothingYet}
        </p>
      </div>
    );
  }

  return (
    <article className="arlo-notes" aria-label="Notes">
      {empty && (
        <p className="arlo-notes-empty">
          {nothingYet}
        </p>
      )}
      {sections && sections.map((section, at) => (
        <section key={section.key}>
          <h2 className="arlo-notes-heading">{section.heading}</h2>
          {section.kind === 'text'
            ? <p aria-live={at === 0 ? 'polite' : undefined}>{section.text}</p>
            : <ul>{section.lines.map((line, index) => <li key={`${index}-${line}`}>{line}</li>)}</ul>}
        </section>
      ))}
      {!sections && summary && (
        <section>
          <h2 className="arlo-notes-heading">Summary</h2>
          <p aria-live="polite">{summary}</p>
        </section>
      )}
      {!sections && decisions.length > 0 && (
        <section>
          <h2 className="arlo-notes-heading">Decisions</h2>
          <ul>
            {decisions.map((decision, index) => (
              <li key={`${index}-${decision}`}>{decision}</li>
            ))}
          </ul>
        </section>
      )}
      {!sections && actionItems.length > 0 && (
        <section>
          <h2 className="arlo-notes-heading">Action items</h2>
          <ul>
            {actionItems.map((item, index) => (
              <li key={`${index}-${item.text}`}>{actionItemText(item)}</li>
            ))}
          </ul>
        </section>
      )}
      <ArloDid actions={actions} />
      {!empty && <NotesBy by={notes?.by ?? null} />}
      {notice && <p className="arlo-notes-notice">{notice}</p>}
      {stalled && !empty && <p className="arlo-notes-notice" role="status">{listening ? BEHIND_RETRYING : BEHIND}</p>}
    </article>
  );
}
