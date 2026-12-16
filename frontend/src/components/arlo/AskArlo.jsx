import React, { useEffect, useId, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { useArlo } from '../../contexts/ArloContext';
import { ENDED } from '../../lib/arloDid';
import GeneralAnswerMarker from './GeneralAnswerMarker';
import Button from '../ui/Button';
import Input from '../ui/Input';

const MAX_QUESTION_CHARS = 500;
// How long "Waiting for approval…" stays without word of how it ended
// (the server lets an approval wait a minute)
const WAITING_MS = 70 * 1000;

/**
 * One input for a private question or request. The answer comes from the
 * server and is shown to the asker only, above the input, as the same card as
 * an answer to something said aloud (ZoomMeetingsResult): the heading "Arlo's
 * answer", the text, "Only you see this." and "Close". It has no "Post to
 * chat": a participant who may ask uses this box too, and posting is an
 * owner's act on the spoken answer's card. When what was asked
 * needs an owner's approval first, a line under the answer says so until the
 * server says how that request ended (an `arlo.did` for the action's id, in
 * ArloContext `actions`; another person's request for the same thing is
 * another id). When WAITING_MS pass without that word, the line says there
 * was no answer, until the answer is cleared or something else is asked.
 *
 * An answer the server marks as general (`general: true`: written from what
 * the model knows, not from this meeting) has the fixed line under it that
 * says so, for as long as that answer is shown; one written after a web
 * search (`searched: true`) says that instead, with the sites it names.
 *
 * `suggestion`: `{ text, n }` from an example request; it fills the box and
 * is never sent by itself: only a press of Enter (not one repeated by a held
 * key) or of the button sends. One that arrives while a question is being
 * answered stays in the box when the answer comes.
 *
 * `stale`: marks the answer's card (`data-stale`).
 */
export default function AskArlo({ suggestion = null, stale = false }) {
  const {
    ask, asking, actions, githubResult, zoomDocResult, zoomMeetingsResult,
  } = useArlo();
  const inputId = useId();
  const [question, setQuestion] = useState('');
  // null, or { text, general, searched, sources }: what Arlo answered, whether it is
  // not from this meeting, and then whether a web search was made for it and its sites
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  // null, or { id }: the action whose outcome is waited for
  const [waiting, setWaiting] = useState(null);
  // The wait ran out without word of how it ended
  const [unanswered, setUnanswered] = useState(false);

  // An example the owner pressed: its words go into the box, for them to send or change
  useEffect(() => {
    if (suggestion === null || typeof suggestion.text !== 'string') return;
    setQuestion(suggestion.text.slice(0, MAX_QUESTION_CHARS));
    document.getElementById(inputId)?.focus();
  }, [suggestion, inputId]);

  const submit = async (event) => {
    event.preventDefault();
    if (asking) return;
    setError(null);
    setUnanswered(false);
    const result = await ask(question);
    if (result.error) {
      setError(result.error);
      return;
    }
    // An answer that is on the screen as a result (from past meetings) is not shown here as well
    setAnswer(result.inResult === true ? null : {
      text: result.answer,
      general: result.general === true,
      searched: result.general === true && result.searched === true,
      sources: result.sources,
    });
    // The box is emptied only when it still holds what was sent: an example pressed meanwhile stays
    setQuestion((now) => (now === question ? '' : now));
    setWaiting(result.action?.status === 'waiting_approval' ? { id: result.action.id } : null);
  };

  // An Enter that repeats because the key is held sends nothing: the key that
  // pressed an example is still down when the focus arrives in the box
  const holdRepeatedEnter = (event) => {
    if (event.key === 'Enter' && event.repeat) event.preventDefault();
  };

  // One place for what Arlo last answered: a result that arrives (over the
  // socket, after an approval or for something said aloud) takes this answer's place.
  // The answer is not drawn beside a result even for the one frame before the
  // effect below has dropped it: two regions "Arlo's answer" are never on screen
  const shownResult = githubResult ?? zoomDocResult ?? zoomMeetingsResult ?? null;
  useEffect(() => {
    if (shownResult !== null) setAnswer(null);
  }, [shownResult]);

  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => {
      setWaiting(null);
      setUnanswered(true);
    }, WAITING_MS);
    return () => clearTimeout(timer);
  }, [waiting]);

  // That action ended: the wait is over
  useEffect(() => {
    if (!waiting) return;
    if (actions.some((one) => one.id === waiting.id && ENDED.has(one.status))) setWaiting(null);
  }, [waiting, actions]);

  const clear = () => {
    setAnswer(null);
    setWaiting(null);
    setUnanswered(false);
  };

  return (
    <div className="arlo-ask">
      {answer !== null && shownResult === null && (
        <section className="arlo-github" aria-label="Arlo's answer" data-stale={stale ? 'true' : undefined}>
          <h2 className="arlo-card-heading">Arlo&apos;s answer</h2>
          <div aria-live="polite">
            <p className="arlo-github-body" style={{ whiteSpace: 'pre-wrap' }}>{answer.text}</p>
            {answer.general && <GeneralAnswerMarker searched={answer.searched} sources={answer.sources} />}
          </div>
          <div className="arlo-ask-answer-foot">
            <span className="arlo-muted">Only you see this.</span>
            <Button variant="link" size="sm" onClick={clear}>Close</Button>
          </div>
        </section>
      )}
      {waiting && <p className="arlo-muted" role="status">Waiting for approval…</p>}
      {unanswered && <p className="arlo-muted" role="status">No answer to that request.</p>}
      {error && <p className="arlo-error" role="alert">{error}</p>}
      <form className="arlo-ask-form" onSubmit={submit}>
        <label className="arlo-sr-only" htmlFor={inputId}>Ask Arlo</label>
        <Input
          id={inputId}
          type="text"
          placeholder="Ask Arlo, or say “Arlo, …”"
          autoComplete="off"
          maxLength={MAX_QUESTION_CHARS}
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          onKeyDown={holdRepeatedEnter}
          disabled={asking}
        />
        <Button type="submit" size="icon" aria-label="Ask" disabled={asking}>
          <ArrowUp size={16} aria-hidden="true" />
        </Button>
      </form>
    </div>
  );
}
