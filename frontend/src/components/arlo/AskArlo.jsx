import React, { useEffect, useId, useState } from 'react';
import { ArrowUp } from 'lucide-react';
import { useArlo } from '../../contexts/ArloContext';
import { ENDED } from '../../lib/arloDid';
import { GENERAL_ANSWER_MARKER } from '../../lib/zoomMeetingsResult';
import Button from '../ui/Button';
import Input from '../ui/Input';

const MAX_QUESTION_CHARS = 500;
// How long "Waiting for approval…" stays without word of how it ended
// (the server lets an approval wait a minute)
const WAITING_MS = 70 * 1000;

/**
 * One input for a private question or request. The answer comes from the
 * server and is shown to the asker only, above the input. When what was asked
 * needs an owner's approval first, a line under the answer says so until the
 * server says how that request ended (an `arlo.did` for the action's id, in
 * ArloContext `actions`; another person's request for the same thing is
 * another id). When WAITING_MS pass without that word, the line says there
 * was no answer, until the answer is cleared or something else is asked.
 *
 * An answer the server marks as general (`general: true`: written from what
 * the model knows, not from this meeting) has the fixed line under it that
 * says so, for as long as that answer is shown.
 */
export default function AskArlo() {
  const {
    ask, asking, actions, githubResult, zoomDocResult, zoomMeetingsResult,
  } = useArlo();
  const inputId = useId();
  const [question, setQuestion] = useState('');
  // null, or { text, general }: what Arlo answered, and whether it is not from this meeting
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  // null, or { id }: the action whose outcome is waited for
  const [waiting, setWaiting] = useState(null);
  // The wait ran out without word of how it ended
  const [unanswered, setUnanswered] = useState(false);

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
    setAnswer(result.inResult === true ? null : { text: result.answer, general: result.general === true });
    setQuestion('');
    setWaiting(result.action?.status === 'waiting_approval' ? { id: result.action.id } : null);
  };

  // One place for what Arlo last answered: a result that arrives (over the
  // socket, after an approval or for something said aloud) takes this answer's place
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
      {answer !== null && (
        <div className="arlo-ask-answer" aria-live="polite">
          <p className="arlo-ask-answer-text">{answer.text}</p>
          {answer.general && <p className="arlo-general-marker">{GENERAL_ANSWER_MARKER}</p>}
          <div className="arlo-ask-answer-foot">
            <span className="arlo-muted">Only you see this.</span>
            <Button variant="link" size="sm" onClick={clear}>Clear</Button>
          </div>
        </div>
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
          disabled={asking}
        />
        <Button type="submit" size="icon" aria-label="Ask" disabled={asking}>
          <ArrowUp size={16} aria-hidden="true" />
        </Button>
      </form>
    </div>
  );
}
