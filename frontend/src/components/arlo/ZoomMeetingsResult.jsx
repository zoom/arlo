import React from 'react';
import { useArlo } from '../../contexts/ArloContext';
import { useZoomSdk } from '../../contexts/ZoomSdkContext';
import { sourcesLine, zoomAnswerChatMessage, MEETING_ANSWER, GENERAL_ANSWER } from '../../lib/zoomMeetingsResult';
import GeneralAnswerMarker from './GeneralAnswerMarker';
import { PostResultToChat } from './GithubResult';
import Button from '../ui/Button';

/**
 * Arlo's answer to a question about this owner's past Zoom meetings
 * (ArloContext `zoomMeetingsResult`, already checked and cleaned by
 * lib/zoomMeetingsResult.js): the answer in words, and under it the meetings
 * it is from. It was written from other meetings' content, fetched with this
 * owner's own Zoom sign-in: rendered on their notes screen only, never in the
 * Collaborate view, the participant view or the meeting record.
 *
 * The same card shows an answer from this meeting's transcript to something
 * the owner asked Arlo aloud (`meeting_answer`: no sources, region "Arlo's
 * answer"): a spoken request has no Ask box to answer into. An answer to a
 * general question asked aloud (`general_answer`) is shown the same way, with
 * the fixed line under it that it is not from this meeting and may be wrong,
 * or that it is from a web search, with the sites it names as text.
 *
 * The card says what it is in a small heading, the same words as its region's
 * name. A typed answer is the same card (AskArlo), without "Post to chat".
 *
 * Everything is rendered as text. "Post to chat" first shows the one message
 * that is then posted (the answer, as Arlo; never a meeting's topic or a site): the
 * owner posts what they read. A new result replaces this one; "Close" takes
 * it away. Nothing of it is logged.
 */
export default function ZoomMeetingsResult() {
  const { zoomMeetingsResult: result, dismissZoomMeetingsResult } = useArlo();
  const { chatSupported } = useZoomSdk();
  if (!result) return null;
  const message = chatSupported ? zoomAnswerChatMessage(result) : '';
  const fromPastMeetings = result.kind !== MEETING_ANSWER && result.kind !== GENERAL_ANSWER;
  const title = fromPastMeetings ? 'From your Zoom meetings' : 'Arlo\'s answer';

  return (
    <section className="arlo-github" aria-label={title}>
      <h2 className="arlo-card-heading">{title}</h2>
      <div aria-live="polite">
        <p className="arlo-github-body" style={{ whiteSpace: 'pre-wrap' }}>{result.answer}</p>
        {/* Where it is from, in one line: a list of rows with the same generic topic said nothing more */}
        {result.sources.length > 0 && <p className="arlo-github-labels">{sourcesLine(result.sources)}</p>}
        {result.kind === GENERAL_ANSWER && <GeneralAnswerMarker searched={result.searched} sources={result.webSources} />}
      </div>
      <div className="arlo-ask-answer-foot">
        <span className="arlo-muted">Only you see this.</span>
        <span className="arlo-github-actions">
          {/* Another answer is another message to post: its own question, its own "posted" */}
          {message !== '' && <PostResultToChat key={message} message={message} />}
          <Button variant="link" size="sm" onClick={dismissZoomMeetingsResult}>Close</Button>
        </span>
      </div>
    </section>
  );
}
