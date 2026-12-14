/**
 * Stored transcript segments as lines of model input: "<speaker>: <text>", one
 * line per segment, oldest first.
 *
 * What was said and who said it are untrusted text. Line breaks inside either
 * are folded into spaces, so one segment is always exactly one line and
 * cannot pass itself off as several. When the lines are longer than
 * `maxChars` together (line breaks counted), the newest are kept; a single
 * line over the limit is cut, not skipped.
 */
const oneLine = (value) => String(value ?? '').replace(/\s+/g, ' ').trim();

function newestLines(segments, maxChars) {
  const lines = [];
  let used = 0;
  for (let i = segments.length - 1; i >= 0; i -= 1) {
    const room = maxChars - used - (lines.length > 0 ? 1 : 0); // 1 = the line break
    let line = `${oneLine(segments[i].speakerLabel)}: ${oneLine(segments[i].text)}`;
    if (line.length > room) {
      if (lines.length > 0) break;
      line = line.slice(0, Math.max(room, 0));
    }
    used += line.length + (lines.length > 0 ? 1 : 0);
    lines.unshift(line);
  }
  return { lines };
}

// Where a request to Arlo starts, as services/agent/commandDetector.js hears
// it (its WAKE and ABOUT_ARLO; keep the two alike): the name at the start of
// the line or right after a sentence end, then more text. Group 1: the
// punctuation after the name, if any.
const WAKE = /(?<=^|[.!?]\s+)(?:hey,?\s+)?arlo([,:!.]?)\s+(?=\S)/gi;
// "Arlo is taking notes": about Arlo. "Arlo, is the budget approved?": to Arlo
const ABOUT_ARLO = /^(?:is|was|isn't|wasn't|isn’t|wasn’t)\b/i;
// From there to the end of the sentence, with the punctuation that ends it
const REST_OF_SENTENCE = /^[^.!?]*[.!?]*/;

/**
 * What was said without the sentences said to Arlo ("Arlo, set a timer."):
 * a request is not something the meeting decided or has to do. Only the
 * sentence that follows the name goes; a request that runs on into a second
 * sentence or into the speaker's next line leaves that part in.
 */
function withoutRequests(text) {
  const line = oneLine(text);
  let kept = '';
  let from = 0;
  for (const match of line.matchAll(WAKE)) {
    const after = match.index + match[0].length;
    const rest = line.slice(after);
    // Inside a request that is already left out, or talk about Arlo
    if (match.index < from || (match[1] === '' && ABOUT_ARLO.test(rest))) continue;
    kept += line.slice(from, match.index);
    from = after + REST_OF_SENTENCE.exec(rest)[0].length;
  }
  return oneLine(kept + line.slice(from));
}

/** newestLines() for the notes: without the requests to Arlo, and without a line that was nothing else. */
function notesLines(segments, maxChars) {
  const kept = segments
    .map((segment) => ({ ...segment, text: withoutRequests(segment.text) }))
    .filter((segment) => segment.text.length > 0);
  return newestLines(kept, maxChars);
}

module.exports = { newestLines, withoutRequests, notesLines };
