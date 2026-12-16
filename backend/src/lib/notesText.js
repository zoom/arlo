/**
 * A meeting's notes as text, on the server: the plain text an approval sheet
 * shows before the notes are saved somewhere, and the Markdown that is saved
 * (a Zoom Doc, services/connectors/zoom.js).
 *
 * Notes as the meeting store holds them:
 *   { summary, decisions: string[], actionItems: [{ text, owner | null }], … }
 * and, written in a mode (services/modes), also
 *   { mode, sections: [{ key, heading, kind: 'text', text } | { key, heading, kind: 'list', lines }], notice? }
 * Notes with sections are written out section by section, with the notice
 * as the last line; without any, from the three fields above. The same
 * sections, in the same order and with the same words, as the panel's own
 * notes-to-text (frontend/src/lib/notesText.js).
 *
 * The notes are written by a model from what people said: untrusted text.
 * Every piece is read as text or dropped, becomes one line without control or
 * invisible characters, and in Markdown is escaped so that it stays text: it
 * cannot make a link, an image, HTML, a heading, a list, a quote, a table or
 * a code block of its own. The only structure in the Markdown is what this
 * file writes ("# ", "## ", "- ").
 *
 * Nothing is logged here.
 */

const { isPlainObject } = require('./shape');

// Control characters, invisible format characters (a direction override, a
// zero-width space), private use, unassigned, lone surrogates. The two
// joiners that names and emoji sequences need stay, as in
// services/agent/texts.js. Line and paragraph separators are whitespace
// here: they end up as one space
const UNSHOWN = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Co}\p{Cn}\p{Cs}]/gu;

const MAX_PIECE_CHARS = 4000;
const MAX_LIST_ENTRIES = 100;
const MAX_SECTIONS = 8;
const ELLIPSIS = '…';

/** One line of plain text ('' when nothing is left, or `value` is not text). */
function plainLine(value) {
  if (typeof value !== 'string') return '';
  return value.slice(0, MAX_PIECE_CHARS).normalize('NFC')
    .replace(/[\s\p{Zl}\p{Zp}]+/gu, ' ')
    .replace(UNSHOWN, '')
    .replace(/ {2,}/g, ' ')
    .trim();
}

/** The lines of a text of several lines, each a plain line, the empty ones left out. */
function plainLines(value) {
  if (typeof value !== 'string') return [];
  return value.slice(0, MAX_PIECE_CHARS).split(/\r\n?|\n|[\p{Zl}\p{Zp}]/u).map(plainLine).filter((line) => line.length > 0);
}

/**
 * The notes' sections that have entries, in order, as plain lines:
 * [{ heading, lines: string[], list: boolean }]. [] when `notes` is not notes
 * or says nothing.
 */
function noteSections(notes) {
  if (!isPlainObject(notes)) return [];
  // Notes in a mode's shape: its sections, as they are held
  const held = (Array.isArray(notes.sections) ? notes.sections.slice(0, MAX_SECTIONS) : [])
    .map((one) => {
      if (!isPlainObject(one)) return null;
      const heading = plainLine(one.heading);
      const lines = one.kind === 'text'
        ? plainLines(one.text)
        : (Array.isArray(one.lines) ? one.lines.slice(0, MAX_LIST_ENTRIES) : []).map(plainLine).filter((line) => line.length > 0);
      return heading.length > 0 && lines.length > 0 ? { heading, lines, list: one.kind !== 'text' } : null;
    })
    .filter((one) => one !== null);
  if (held.length > 0) return held;
  const sections = [];
  const summary = plainLines(notes.summary);
  if (summary.length > 0) sections.push({ heading: 'Summary', lines: summary, list: false });
  const decisions = (Array.isArray(notes.decisions) ? notes.decisions.slice(0, MAX_LIST_ENTRIES) : [])
    .map(plainLine).filter((line) => line.length > 0);
  if (decisions.length > 0) sections.push({ heading: 'Decisions', lines: decisions, list: true });
  const items = (Array.isArray(notes.actionItems) ? notes.actionItems.slice(0, MAX_LIST_ENTRIES) : [])
    .map((item) => {
      if (!isPlainObject(item)) return '';
      const text = plainLine(item.text);
      const owner = plainLine(item.owner);
      // "text · owner", as the panel writes an action item
      return text.length > 0 && owner.length > 0 ? `${text} · ${owner}` : text;
    })
    .filter((line) => line.length > 0);
  if (items.length > 0) sections.push({ heading: 'Action items', lines: items, list: true });
  return sections;
}

/** The fixed line a mode puts under its notes, as one plain line; '' for notes without sections or without one. */
const noticeOf = (notes) => (isPlainObject(notes) && Array.isArray(notes.sections) ? plainLine(notes.notice) : '');

/** Whether there are notes that say something. */
const hasNotes = (notes) => noteSections(notes).length > 0;

/**
 * The notes as plain text: Summary, Decisions and Action items (or a mode's
 * sections and its notice), the sections without entries left out. '' when
 * there are no notes.
 */
function notesToText(notes) {
  const blocks = noteSections(notes)
    .map(({ heading, lines, list }) => [heading, ...lines.map((line) => (list ? `- ${line}` : line))].join('\n'));
  const notice = noticeOf(notes);
  if (blocks.length > 0 && notice.length > 0) blocks.push(notice);
  return blocks.join('\n\n');
}

/**
 * At most `max` characters of a text of several lines: cut at a word (a space
 * or a line break) where there is one, with an ellipsis, never ending in half
 * an emoji.
 */
function cutText(value, max) {
  if (value.length <= max) return value;
  let kept = value.slice(0, max - 1);
  const gap = Math.max(kept.lastIndexOf(' '), kept.lastIndexOf('\n'));
  // A word that fills more than half of what is allowed is cut inside
  if (!/\s/.test(value[max - 1]) && gap >= max / 2) kept = kept.slice(0, gap);
  return `${kept.replace(/[\uD800-\uDBFF]$/, '').trimEnd()}${ELLIPSIS}`;
}

// What means something to a Markdown reader inside a line: emphasis, code,
// links and images, HTML and autolinks, entities, tables, strikethrough,
// headings, and the backslash itself
const MARKDOWN_INLINE = /[\\`*_[\]()<>#|~!&]/g;

/**
 * One plain line as Markdown that reads as that same text. Besides the
 * characters above: a bare address is not written as one a reader would turn
 * into a link ("://", "www.", "@"), and what would start a block at the
 * beginning of a line (a list marker, "1.", a rule or a heading underline of
 * "-" or "=") is escaped there.
 */
function escapeMarkdown(line) {
  return line
    .replace(MARKDOWN_INLINE, '\\$&')
    .replace(/:(?=\/\/)/g, '\\:')
    .replace(/(www)\./gi, '$1\\.')
    .replace(/@/g, '\\@')
    .replace(/^(\d+)\./, '$1\\.')
    .replace(/^[-+=]/, '\\$&');
}

/**
 * The notes as a Markdown document: "# <title>", then "## Summary",
 * "## Decisions" and "## Action items" for the parts that exist (for notes in
 * a mode: "## <heading>" per section, then its notice as a last line). At most
 * `max` characters: a longer one is cut after a whole line and ends with a
 * line "…". '' when the title is not text.
 */
function notesToMarkdown(notes, { title, max = 20000 } = {}) {
  const heading = plainLine(title);
  if (heading.length === 0) return '';
  const lines = [`# ${escapeMarkdown(heading)}`];
  for (const section of noteSections(notes)) {
    lines.push('', `## ${escapeMarkdown(section.heading)}`, '');
    section.lines.forEach((line, index) => {
      if (section.list) lines.push(`- ${escapeMarkdown(line)}`);
      // Lines of the summary are paragraphs of their own
      else lines.push(...(index > 0 ? [''] : []), escapeMarkdown(line));
    });
  }
  const notice = noticeOf(notes);
  if (lines.length > 1 && notice.length > 0) lines.push('', escapeMarkdown(notice));
  const full = `${lines.join('\n')}\n`;
  if (full.length <= max) return full;
  // Whole lines only, with room for the last line
  const room = max - ELLIPSIS.length - 2;
  const kept = [];
  let length = 0;
  for (const line of lines) {
    if (length + line.length + 1 > room) break;
    kept.push(line);
    length += line.length + 1;
  }
  // Not a gap or a heading with nothing under it at the end
  while (kept.length > 1 && (kept[kept.length - 1] === '' || kept[kept.length - 1].startsWith('## '))) kept.pop();
  if (kept.length === 0) kept.push(cutText(lines[0], Math.max(room, 1)));
  return `${kept.join('\n')}\n\n${ELLIPSIS}\n`;
}

module.exports = {
  plainLine, noteSections, hasNotes, notesToText, notesToMarkdown, escapeMarkdown, cutText,
};
