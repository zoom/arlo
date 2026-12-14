import React from 'react';
import { GENERAL_ANSWER_MARKER, WEB_ANSWER_MARKER, webSourcesLine } from '../../lib/zoomMeetingsResult';

/**
 * The fixed line under a general answer, on the card above the Ask box
 * whether it was typed or asked aloud: that it is not from this meeting and may be wrong, or,
 * when the server says the model searched the web for it (`searched`, its own
 * `true` only), that it is from a web search. Under that second line, the
 * sites the server named, checked again here (lib/zoomMeetingsResult.js
 * `webSources`: lowercase host names, three at most) and shown as one line
 * of text. A site is never a link: nothing here can be pressed.
 */
export default function GeneralAnswerMarker({ searched, sources }) {
  if (searched !== true) return <p className="arlo-general-marker">{GENERAL_ANSWER_MARKER}</p>;
  const from = webSourcesLine(sources);
  return (
    <>
      <p className="arlo-general-marker">{WEB_ANSWER_MARKER}</p>
      {from !== '' && <p className="arlo-general-marker arlo-general-sources">{from}</p>}
    </>
  );
}
