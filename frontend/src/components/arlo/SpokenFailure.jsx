import React from 'react';

/**
 * How a request that was said aloud ended when Arlo could not do it, for the
 * owner: the server's sentence, and under it what Arlo heard, when the server
 * sent that (a request no tool fits). Quiet, and gone after a few seconds
 * (contexts/ArloContext.jsx `spokenFailure`). What was heard is words someone
 * said in the meeting: text only, and on the owner's notes screen only, never
 * on a page that others can see (the Collaborate page, a shown issue).
 *
 * A request written in the meeting chat (`failure.channel` 'chat') is told
 * the same way, with what was written where a spoken one has what was heard.
 */
export default function SpokenFailure({ failure }) {
  return (
    <div className="arlo-spoken-failure" role="status">
      {failure && (
        <>
          <p className="arlo-spoken-failure-label">{failure.label}</p>
          {failure.heard !== null && <p className="arlo-spoken-failure-heard">{`${failure.channel === 'chat' ? 'Written in the chat' : 'Arlo heard'}: “${failure.heard}”`}</p>}
        </>
      )}
    </div>
  );
}
