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
// it (its WAKE, ABOUT_ARLO, WORD and MIN_WORDS_TO_CLOSE; keep the two alike):
// the name at the start of the line or right after a sentence end, then more
// text. Group 1: the punctuation after the name, if any.
const WAKE = /(?<=^|[.!?]\s+)(?:hey,?\s+)?arlo([,:!.]?)\s+(?=\S)/gi;
// "Arlo is taking notes": about Arlo. "Arlo, is the budget approved?": to Arlo
const ABOUT_ARLO = /^(?:is|was|isn't|wasn't|isn’t|wasn’t)\b/i;
const WORD = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
const MIN_WORDS_TO_CLOSE = 3;
// Where a sentence ends: its punctuation, then a space or the end of the line.
// The same notion as WAKE's "after a sentence end", so "2.5" and "v2.1" end
// none. (The detector closes what it hears at any full stop; this does not.)
const SENTENCE_END = /[.!?]+(?=\s|$)/g;

/**
 * How much of `piece` (what follows the name, up to the next request or the
 * end of the line) was said to Arlo: whole sentences until they have three
 * words or more together, as the detector closes a request, or all of it.
 */
function requestLength(piece) {
  let words = 0;
  let from = 0;
  for (const end of piece.matchAll(SENTENCE_END)) {
    const until = end.index + end[0].length;
    words += (piece.slice(from, until).match(WORD) || []).length;
    if (words >= MIN_WORDS_TO_CLOSE) return until;
    from = until;
  }
  return piece.length;
}

/**
 * What was said without the sentences said to Arlo ("Arlo, set a timer."):
 * a request is not something the meeting decided or has to do. The name goes,
 * and the sentences after it until they have three words or more ("Arlo,
 * please. Share the notes." goes as a whole), or until the name starts the
 * next request, or the line ends.
 *
 * Limits, as accepted: a full stop before a space ends a sentence, so an
 * abbreviation does too ("Arlo, please email Dr. Smith the notes." leaves
 * "Smith the notes."); a request that runs on after its first three words
 * into another sentence, or into the speaker's next line, leaves that part
 * in; and a request longer than the detector's 400 characters goes as a
 * whole here.
 */
function withoutRequests(text) {
  const line = oneLine(text);
  const wakes = [];
  for (const match of line.matchAll(WAKE)) {
    const after = match.index + match[0].length;
    // Talk about Arlo starts no request
    if (match[1] === '' && ABOUT_ARLO.test(line.slice(after, after + 8))) continue;
    wakes.push({ from: match.index, after });
  }
  let kept = '';
  let from = 0;
  wakes.forEach((wake, index) => {
    const until = index + 1 < wakes.length ? wakes[index + 1].from : line.length;
    kept += line.slice(from, wake.from);
    from = wake.after + requestLength(line.slice(wake.after, until));
  });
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
