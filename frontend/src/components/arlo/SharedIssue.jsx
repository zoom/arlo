import React from 'react';
import { ISSUE_STATES } from '../../lib/githubResult';
import Button from '../ui/Button';
import StatusLine from './StatusLine';
import { isPublicChannel } from '../../lib/channel';

/**
 * A GitHub issue as a page, while this owner shows it to the meeting: Zoom
 * screen-shares the owner's whole Arlo view (`shareApp`), and this page is
 * that view (contexts/SharedIssueContext.jsx). It replaces the notes screen
 * for as long as it lasts.
 *
 * THIS IS ON EVERYONE'S SCREEN, so nothing private is on it, as on the notes
 * opened for everyone (components/arlo/CollaborateNotes.jsx): no notes, no
 * Ask Arlo (no question, no answer), no result card, no "who can ask", no
 * sharing or chat actions, no link that leads away, and the owner's GitHub
 * login is not on it. The one bar has the status line, without the stream's
 * controls (they are on the notes screen, and Arlo can be asked aloud), told that Arlo is thinking only for a request said aloud or
 * written in the meeting chat and never the step it is at, and "Stop showing". (A request for the owner's
 * approval rises over it as a reduced sheet: components/arlo/ApprovalHost.jsx.)
 *
 * `shown`: { repo, issue: { number, title, state, labels, body }, phase },
 * already checked and cleaned (lib/githubResult.js). Everything from GitHub
 * is text anyone with access to the repository wrote, and is rendered as
 * text: the body as one text node that keeps its line breaks (CSS).
 * `phase` 'starting': Zoom has not taken the share yet, and the bar says so.
 */
export default function SharedIssue({
  shown, status = null, onStop, stopping = false,
}) {
  const { repo, issue, phase } = shown;
  const state = ISSUE_STATES[issue.state] ?? null;
  const labels = Array.isArray(issue.labels) ? issue.labels : [];
  return (
    <div className="arlo-screen arlo-collab arlo-issue">
      <div className="arlo-collab-bar">
        {status && (
          <StatusLine
            {...status}
            quiet
            thinking={status.thinking === true && isPublicChannel(status.thinkingChannel)}
            // The step can name a person or an issue: not on everyone's screen
            thinkingStep={null}
          />
        )}
        <div className="arlo-collab-bar-actions">
          <span className="arlo-post-status" role="status">{phase === 'starting' ? 'Starting…' : ''}</span>
          <Button variant="outline" size="sm" disabled={stopping} onClick={onStop}>Stop showing</Button>
        </div>
      </div>
      <div className="arlo-scroll">
        <article className="arlo-collab-page">
          <h1 className="arlo-collab-title" tabIndex={-1} data-arlo-focus>{`#${issue.number} ${issue.title}`}</h1>
          {state !== null && <p className="arlo-issue-state" data-state={issue.state}>{state}</p>}
          {labels.length > 0 && <p className="arlo-issue-labels">{labels.join(' · ')}</p>}
          {issue.body !== '' && <p className="arlo-issue-body">{issue.body}</p>}
          <p className="arlo-muted arlo-issue-source">{`${repo} on GitHub · shown by Arlo`}</p>
        </article>
      </div>
    </div>
  );
}
