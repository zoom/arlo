/**
 * What Arlo takes from the Markdown that Zoom's summarizer writes.
 *
 * The task `full_summary` answers with a document of three top headings
 * (seen 2026-11-29):
 *
 *   # Recap          a paragraph
 *   # Summary        "## <topic>" and a paragraph, repeated
 *   # Action Items   "**<person>**" and "- item" lines, repeated
 *
 * A model wrote it from what people said in a meeting: untrusted text. So
 * this reader is strict about what it takes and tolerant about what it finds:
 *
 *   - a section starts at a level-one heading on a line of its own whose text
 *     is "Recap", "Summary" or "Action Items" (any case, a colon or closing
 *     hashes allowed). They may be missing, repeated or in any order. Every
 *     other level-one section, and whatever stands before the first heading,
 *     is dropped;
 *   - Recap: its paragraph lines, joined into one paragraph;
 *   - Summary: topics, each a "## title" (any deeper level too) and the
 *     paragraph lines under it; lines before the first title are a topic
 *     without one;
 *   - Action Items: list lines ("- ", "* ", "+ ", "1. ", at any depth), each
 *     with the person named on the last line that was a name in bold on its
 *     own ("**Bob**", "**Bob:**", "- **Bob**") or a deeper heading; an item
 *     written "- **Bob**: text" has its own. Lines that are not list lines
 *     are dropped there;
 *   - code blocks, tables, rules and link definitions are never content.
 *
 * Everything taken becomes plain text on one line: Markdown markers removed,
 * a link or image reduced to its words (its address is dropped), HTML tags
 * and comments removed, control and invisible characters removed, and each
 * piece cut to its limit. The result is text to show as text; it is never
 * HTML. With nothing in any of the three sections the answer is not a
 * summary (null).
 *
 * Nothing is logged here.
 */
const { plainLine, cutText } = require('./notesText');

const MAX_DOCUMENT_CHARS = 200000;
const MAX_LINES = 5000;
// plainLine() reads at most this much of a line
const MAX_LINE_CHARS = 4000;
// As the meeting store keeps them (storage/memoryMeetingStore.js)
const MAX_RECAP_CHARS = 1500;
const MAX_ITEM_CHARS = 300;
const MAX_NAME_CHARS = 200;
const MAX_ITEMS = 30;
const MAX_TOPICS = 20;
const MAX_TITLE_CHARS = 200;
const MAX_TOPIC_CHARS = 4000;
const MAX_SENTENCES = 200;

const SECTIONS = new Map([['recap', 'recap'], ['summary', 'summary'], ['action items', 'actions'], ['action item', 'actions']]);
// What stands on a person line when nobody was named
const NOBODY = new Set(['null', 'none', 'n/a', 'unknown', 'unassigned', 'no owner', 'nobody', 'tbd']);

const LINE_BREAK = /\r\n?|\n|[\u2028\u2029]/;
// Only the start of a heading line is matched by a pattern. Its end (spaces,
// closing hashes) is cut with string code: one pattern for the whole line
// backtracks for seconds on a line with thousands of spaces in it
const HEADING_START = /^ {0,3}(#{1,6})[ \t]+/;
const isBlank = (char) => char === ' ' || char === '\t';

/** A heading line as { level, text }, or null. */
function headingOf(line) {
  const start = HEADING_START.exec(line);
  if (!start) return null;
  let end = line.length;
  while (end > start[0].length && isBlank(line[end - 1])) end -= 1;
  let hashes = end;
  while (hashes > start[0].length && line[hashes - 1] === '#') hashes -= 1;
  // Closing hashes count only after a space ("# Recap ##"), as in Markdown
  if (hashes < end && (hashes === start[0].length || isBlank(line[hashes - 1]))) end = hashes;
  while (end > start[0].length && isBlank(line[end - 1])) end -= 1;
  return { level: start[1].length, text: line.slice(start[0].length, end) };
}
const LIST_ITEM = /^[ \t]*(?:[-*+]|[0-9]{1,3}[.)])[ \t]+(.*)$/;
const CHECKBOX = /^\[[ xX]\][ \t]+/;
const QUOTE = /^[ \t]*(?:>[ \t]?)+/;
const FENCE = /^[ \t]*(?:`{3,}|~{3,})/;
const RULE = /^[ \t]*([-*_=])(?:[ \t]*\1){2,}[ \t]*$/;
const TABLE = /^[ \t]*\|/;
const LINK_DEFINITION = /^ {0,3}\[[^\]]{1,200}\]:/;
// "**Bob**", "**Bob:**", "**Bob**:" and what follows on the line; "__Bob__" too
const BOLD_NAME = /^(\*\*|__)([^*_]{1,300}?)\1[ \t]*:?[ \t]*(.*)$/;

const COMMENT = /<!--[\s\S]*?(?:-->|$)/g;
const TAG = /<[/!?]?[A-Za-z][^<>]*>/g;
const INLINE_LINK = /!?\[([^[\]]{0,500})\]\((?:[^()\s]|\([^()\s]*\))*(?:[ \t]+"[^"]{0,200}")?\)/g;
const REFERENCE_LINK = /!?\[([^[\]]{0,500})\]\[[^[\]]{0,200}\]/g;

/** One line of Markdown as plain text: its words, without markers, links' addresses or HTML. */
function plainInline(raw) {
  if (typeof raw !== 'string') return '';
  let text = raw.slice(0, MAX_LINE_CHARS);
  text = text.replace(INLINE_LINK, '$1').replace(REFERENCE_LINK, '$1');
  // Removing a tag can leave a new one behind ("<scr<b>ipt>"): again, a few
  // times, and then no angle bracket is left to make one
  text = text.replace(COMMENT, ' ');
  for (let pass = 0; pass < 5 && TAG.test(text); pass += 1) {
    TAG.lastIndex = 0;
    text = text.replace(TAG, '');
  }
  TAG.lastIndex = 0;
  if (TAG.test(text)) text = text.replace(/[<>]/g, ' ');
  TAG.lastIndex = 0;
  text = text
    .replace(/(?<!\\)(?:\*+|~~+|`+)/g, '')
    // Underscores only where they mark emphasis: a_name_like_this keeps its own
    .replace(/(?<![\p{L}\p{N}\\_])_{1,3}(?=[^\s_])|(?<=[^\s_])(?<!\\_*)_{1,3}(?![\p{L}\p{N}_])/gu, '')
    .replace(/\\([!-/:-@[-`{-~])/g, '$1');
  return plainLine(text);
}

/** The lines of a document, at most MAX_LINES; [] when it is not text or too long. */
function linesOf(markdown) {
  if (typeof markdown !== 'string' || markdown.length > MAX_DOCUMENT_CHARS) return [];
  return markdown.split(LINE_BREAK, MAX_LINES);
}

/** A person line's name as text, or null when it names nobody. */
function personOf(raw) {
  const name = plainInline(raw).replace(/[ :]+$/, '').slice(0, MAX_NAME_CHARS).replace(/[\uD800-\uDBFF]$/, '').trim();
  return name.length === 0 || NOBODY.has(name.toLowerCase()) ? null : name;
}

/**
 * Zoom's `full_summary` as { recap, topics: [{ title | null, text }],
 * actionItems: [{ text, owner | null }] }, or null when none of the three
 * sections holds anything.
 */
function readFullSummary(markdown) {
  const recap = [];
  const topics = [];
  const actionItems = [];
  let section = null;
  let topic = null;
  let owner = null;
  let fenced = false;

  for (const whole of linesOf(markdown)) {
    if (FENCE.test(whole)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || whole.trim().length === 0 || RULE.test(whole) || TABLE.test(whole) || LINK_DEFINITION.test(whole)) continue;

    const heading = headingOf(whole.slice(0, MAX_LINE_CHARS));
    if (heading) {
      const title = plainInline(heading.text);
      if (heading.level === 1) {
        section = SECTIONS.get(title.toLowerCase().replace(/[ :]+$/, '')) || 'unknown';
        topic = null;
        owner = null;
      } else if (section === 'summary') {
        topic = topics.length < MAX_TOPICS ? { title: title.length > 0 ? cutText(title, MAX_TITLE_CHARS) : null, lines: [] } : { lines: null };
        if (topic.lines !== null) topics.push(topic);
      } else if (section === 'actions') {
        owner = personOf(heading.text);
      }
      continue;
    }
    if (section === null || section === 'unknown') continue;

    const line = whole.slice(0, MAX_LINE_CHARS).replace(QUOTE, '');
    const item = LIST_ITEM.exec(line);
    if (section === 'actions') {
      const rest = (item ? item[1] : line.trim()).replace(CHECKBOX, '');
      const named = BOLD_NAME.exec(rest);
      if (named && named[3].trim().length === 0) {
        // A person on a line of their own: the items that follow are theirs
        owner = personOf(named[2]);
      } else if (item && actionItems.length < MAX_ITEMS) {
        const text = plainInline(named ? named[3] : rest);
        if (text.length > 0) actionItems.push({ text: cutText(text, MAX_ITEM_CHARS), owner: named ? personOf(named[2]) : owner });
      }
      continue;
    }
    const text = plainInline(item ? item[1].replace(CHECKBOX, '') : line);
    if (text.length === 0) continue;
    if (section === 'recap') recap.push(text);
    else {
      if (topic === null) {
        topic = topics.length < MAX_TOPICS ? { title: null, lines: [] } : { lines: null };
        if (topic.lines !== null) topics.push(topic);
      }
      if (topic.lines !== null) topic.lines.push(text);
    }
  }

  const read = {
    recap: cutText(recap.join(' '), MAX_RECAP_CHARS),
    topics: topics
      .map((one) => ({ title: one.title, text: cutText(one.lines.join(' '), MAX_TOPIC_CHARS) }))
      .filter((one) => one.text.length > 0),
    actionItems,
  };
  return read.recap.length === 0 && read.topics.length === 0 && read.actionItems.length === 0 ? null : read;
}

/**
 * Markdown as one paragraph of plain text, at most `max` characters: every
 * line's words, headings left out. '' when nothing is left. For an answer
 * that is asked for as a paragraph (the task `recap`).
 */
function plainFromMarkdown(markdown, max = MAX_RECAP_CHARS) {
  const kept = [];
  let fenced = false;
  for (const whole of linesOf(markdown)) {
    if (FENCE.test(whole)) {
      fenced = !fenced;
      continue;
    }
    if (fenced || whole.trim().length === 0 || RULE.test(whole) || TABLE.test(whole) || LINK_DEFINITION.test(whole)) continue;
    const line = whole.slice(0, MAX_LINE_CHARS);
    if (headingOf(line) !== null) continue;
    const item = LIST_ITEM.exec(line.replace(QUOTE, ''));
    const text = plainInline(item ? item[1].replace(CHECKBOX, '') : line.replace(QUOTE, ''));
    if (text.length > 0) kept.push(text);
  }
  return cutText(kept.join(' '), max);
}

/** The sentences of a paragraph of plain text, in order (at most 200). */
function sentencesOf(text) {
  const paragraph = plainLine(text);
  if (paragraph.length === 0) return [];
  return paragraph
    .split(/(?<!\b(?:Dr|Mr|Mrs|Ms|Prof|Sr|Jr|St|vs|etc|No|Inc|Ltd|Co|e\.g|i\.e)\.)(?<=[.!?…]["')\]]?)\s+(?=["'(\[]?[\p{Lu}\p{N}])/u, MAX_SENTENCES)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

module.exports = {
  readFullSummary, plainFromMarkdown, sentencesOf, plainInline,
};
