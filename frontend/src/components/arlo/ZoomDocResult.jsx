import React from 'react';
import { useArlo } from '../../contexts/ArloContext';
import { useZoomSdk } from '../../contexts/ZoomSdkContext';
import { useToast } from '../../contexts/ToastContext';
import { openZoomDoc, zoomDocChatMessage } from '../../lib/zoomResult';
import { PostResultToChat } from './GithubResult';
import Button from '../ui/Button';

// Under the message, before "Post": the document is private to this person until they share it in Zoom Docs
const ACCESS_NOTE = 'People can open it once you give them access in Zoom Docs.';

/**
 * The Zoom Doc Arlo last saved the meeting's notes to for this owner
 * (ArloContext `zoomDocResult`, already checked and cleaned by
 * lib/zoomResult.js). Private to the owner, as the document is: rendered on
 * the notes screen only, never in the Collaborate view, on the page that
 * shows an issue to the meeting, in the participant view or in the meeting
 * record.
 *
 * The title is rendered as text. The link is never on the page as a link:
 * "Open" opens it in the system browser (the owner's own look at it; nothing
 * is shared by that), and "Post link to chat" first shows the one message
 * that is then posted, with the link in it. A new result replaces this one;
 * "Close" takes it away. Nothing of it is logged.
 */
export default function ZoomDocResult() {
  const { zoomDocResult: result, dismissZoomDocResult } = useArlo();
  const { zoomSdk, chatSupported, isTestMode } = useZoomSdk();
  const { addToast } = useToast();
  if (!result) return null;

  const open = async () => {
    const opened = await openZoomDoc({ zoomSdk, inZoom: !isTestMode, url: result.url });
    if (!opened) addToast(isTestMode ? 'Couldn\'t open the document. Try again.' : 'Zoom could not open the browser.', 'error');
  };
  const message = chatSupported ? zoomDocChatMessage(result) : '';

  return (
    <section className="arlo-github" aria-label="From Zoom Docs">
      <div aria-live="polite">
        <h2 className="arlo-github-heading">{result.title}</h2>
        <p className="arlo-github-labels">Saved to your Zoom Docs</p>
      </div>
      <div className="arlo-ask-answer-foot">
        <span className="arlo-muted">Only you see this.</span>
        <span className="arlo-github-actions">
          <Button variant="link" size="sm" onClick={open}>Open</Button>
          {/* Another document is another link to post: its own question, its own "posted" */}
          {message !== '' && <PostResultToChat key={message} message={message} label="Post link to chat" note={ACCESS_NOTE} />}
          <Button variant="link" size="sm" onClick={dismissZoomDocResult}>Close</Button>
        </span>
      </div>
    </section>
  );
}
