import React from 'react';
import { useArlo } from '../../contexts/ArloContext';
import { ZOOM_MEETINGS, meetingDay, meetingWhen } from '../../lib/zoomMeetingsResult';
import Button from '../ui/Button';

/**
 * What Zoom last answered about this owner's past meetings (ArloContext
 * `zoomMeetingsResult`, already checked and cleaned by
 * lib/zoomMeetingsResult.js): a list of meetings, or Zoom's summary of one.
 * It is other meetings' content, fetched with this owner's own Zoom sign-in:
 * rendered on their notes screen only, never in the Collaborate view, the
 * participant view or the meeting record, and there is no button that posts
 * it. Everything is rendered as text. A new result replaces this one;
 * "Close" takes it away. Nothing of it is logged.
 */
export default function ZoomMeetingsResult() {
  const { zoomMeetingsResult: result, dismissZoomMeetingsResult } = useArlo();
  if (!result) return null;

  return (
    <section className="arlo-github" aria-label="From your Zoom meetings">
      <div aria-live="polite">
        {result.kind === ZOOM_MEETINGS ? (
          <>
            <h2 className="arlo-github-heading">Past meetings</h2>
            <ul className="arlo-github-list">
              {result.meetings.map((meeting, index) => (
                <li key={`${index}-${meeting.startedAt}`}>
                  <span className="arlo-github-issue">{meeting.topic}</span>
                  <span className="arlo-github-labels">{`${meetingWhen(meeting)}${meeting.hasSummary ? ' · has a summary' : ''}`}</span>
                </li>
              ))}
            </ul>
            {result.total > result.meetings.length && (
              <p className="arlo-github-more">{`Showing ${result.meetings.length} of ${result.total}.`}</p>
            )}
          </>
        ) : (
          <>
            <h2 className="arlo-github-heading">{result.meeting.topic}</h2>
            {result.summary === null ? (
              <>
                <p className="arlo-github-labels">{meetingDay(result.meeting.startedAt)}</p>
                <p className="arlo-github-body">Zoom has no summary for that meeting.</p>
              </>
            ) : (
              <>
                <p className="arlo-github-labels">{`${meetingDay(result.meeting.startedAt)} · From Zoom's summary of that meeting`}</p>
                <p className="arlo-github-body" style={{ whiteSpace: 'pre-wrap' }}>{result.summary}</p>
              </>
            )}
          </>
        )}
      </div>
      <div className="arlo-ask-answer-foot">
        <span className="arlo-muted">Only you see this.</span>
        <span className="arlo-github-actions">
          <Button variant="link" size="sm" onClick={dismissZoomMeetingsResult}>Close</Button>
        </span>
      </div>
    </section>
  );
}
