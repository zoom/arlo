// Notes written in a mode, as the text of an approval sheet and as the
// Markdown that is saved as a document.
const test = require('node:test');
const assert = require('node:assert/strict');
const { notesToText, notesToMarkdown, hasNotes } = require('../src/lib/notesText');

const SALES = {
  summary: 'A call about exports.', decisions: [], actionItems: [], mode: 'sales',
  sections: [
    { key: 'summary', heading: 'Summary', kind: 'text', text: 'A call about exports.' },
    { key: 'needs', heading: 'What they need', kind: 'list', lines: ['Faster exports', '[click](http://x) <b>now</b>'] },
  ],
};

test('notes in a mode are written section by section, in order, and stay text', () => {
  assert.equal(notesToText(SALES), 'Summary\nA call about exports.\n\nWhat they need\n- Faster exports\n- [click](http://x) <b>now</b>');
  const markdown = notesToMarkdown(SALES, { title: 'Notes' });
  assert.equal(markdown, '# Notes\n\n## Summary\n\nA call about exports.\n\n## What they need\n\n- Faster exports\n- \\[click\\]\\(http\\://x\\) \\<b\\>now\\</b\\>\n');
});

test('a heading that tries to be Markdown stays text, and a line cannot hold control characters', () => {
  const notes = { ...SALES, sections: [{ key: 'needs', heading: '[x](http://y) # H', kind: 'list', lines: ['a‮b\nc'] }] };
  assert.equal(notesToMarkdown(notes, { title: 'Notes' }), '# Notes\n\n## \\[x\\]\\(http\\://y\\) \\# H\n\n- ab c\n');
});

test('the notice of a mode is the last line of the text and of the document', () => {
  const notes = { ...SALES, notice: 'A draft. Not a [record](x).' };
  assert.ok(notesToText(notes).endsWith('\n\nA draft. Not a [record](x).'));
  assert.ok(notesToMarkdown(notes, { title: 'Notes' }).endsWith('\n\nA draft. Not a \\[record\\]\\(x\\).\n'));
});

test('a notice alone is not notes, and general notes never carry one', () => {
  assert.equal(notesToText({ summary: '', decisions: [], actionItems: [], sections: [], notice: 'A draft.' }), '');
  assert.equal(hasNotes({ sections: [], notice: 'A draft.' }), false);
  assert.equal(notesToText({ summary: 'S', decisions: [], actionItems: [], notice: 'A draft.' }), 'Summary\nS');
  assert.equal(notesToMarkdown({ summary: 'S', decisions: [], actionItems: [], notice: 'A draft.' }, { title: 'N' }), '# N\n\n## Summary\n\nS\n');
});

test('sections that are not sections are left out; with none left the three old fields are read', () => {
  const broken = { ...SALES, sections: [null, { heading: 7 }, { heading: 'Empty', kind: 'list', lines: [' '] }, 'x'] };
  assert.equal(notesToText(broken), 'Summary\nA call about exports.');
  const many = { ...SALES, sections: [...Array(12)].map((_, i) => ({ key: `k${i}`, heading: `H${i}`, kind: 'list', lines: ['a'] })) };
  assert.equal(notesToText(many).split('\n\n').length, 8);
});
