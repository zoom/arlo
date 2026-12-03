// What is taken from the Markdown Zoom's summarizer writes (task full_summary),
// and what is not. The text is made up.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFullSummary, plainFromMarkdown, sentencesOf } = require('../src/lib/zoomSummary');

// The layout Zoom answered with on 2026-11-29: these three top headings, a
// paragraph, topics with a paragraph each, and items under a person in bold
const REAL = `# Recap
Alice, Bob and Carol set the launch of the pricing page for the fourteenth. Bob will write the announcement and Carol will check the numbers with finance.

# Summary
## Launch date for the pricing page
Alice asked for a launch date. Bob said engineering can be ready by the fourteenth. The team decided to launch on the fourteenth.

## Follow-up work
Bob took on the announcement. Carol will check the numbers with finance, with no date yet.

# Action Items
**Bob**
- Write the announcement by Friday.

**Carol**
- Check the numbers with finance.
- Report back to Alice.
`;

test('the layout Zoom writes: the recap, the topics and each item with its person', () => {
  assert.deepEqual(readFullSummary(REAL), {
    recap: 'Alice, Bob and Carol set the launch of the pricing page for the fourteenth. Bob will write the announcement and Carol will check the numbers with finance.',
    topics: [
      { title: 'Launch date for the pricing page', text: 'Alice asked for a launch date. Bob said engineering can be ready by the fourteenth. The team decided to launch on the fourteenth.' },
      { title: 'Follow-up work', text: 'Bob took on the announcement. Carol will check the numbers with finance, with no date yet.' },
    ],
    actionItems: [
      { text: 'Write the announcement by Friday.', owner: 'Bob' },
      { text: 'Check the numbers with finance.', owner: 'Carol' },
      { text: 'Report back to Alice.', owner: 'Carol' },
    ],
  });
});

test('Windows line ends, other cases, closing hashes and a colon after a heading are the same headings', () => {
  const other = REAL.replace(/\n/g, '\r\n').replace('# Recap', '#  RECAP  #').replace('# Summary', '# summary:').replace('# Action Items', '# action items');
  assert.deepEqual(readFullSummary(other), readFullSummary(REAL));
});

test('sections may be missing or in another order', () => {
  const onlyItems = readFullSummary('# Action Items\n**Bob**\n- Write the announcement.\n');
  assert.deepEqual(onlyItems, { recap: '', topics: [], actionItems: [{ text: 'Write the announcement.', owner: 'Bob' }] });
  const reordered = readFullSummary('# Action Items\n- Book a room.\n\n# Recap\nThey met.\n');
  assert.deepEqual(reordered, { recap: 'They met.', topics: [], actionItems: [{ text: 'Book a room.', owner: null }] });
  const onlyRecap = readFullSummary('# Recap\nThey met.\nThen they left.\n\nNobody stayed.');
  assert.deepEqual(onlyRecap, { recap: 'They met. Then they left. Nobody stayed.', topics: [], actionItems: [] });
});

test('unknown sections, and text before the first heading, are dropped', () => {
  const read = readFullSummary(`Here is your summary!

# Recap
They met.

# Sentiment
Everyone was cheerful.
- Buy cake.

# Decisions
We ship tomorrow.

# Action Items
- Book a room.
`);
  assert.deepEqual(read, { recap: 'They met.', topics: [], actionItems: [{ text: 'Book a room.', owner: null }] });
});

test('nothing that is one of the three sections: not a summary', () => {
  for (const nothing of ['', '   \n\n', 'They met and talked.', '# Sentiment\nCheerful.', '# Recap\n\n# Summary\n\n# Action Items\n', '## Recap\nA second-level heading is a topic, not the section.', '#Recap\nNo space after the hash.', '# Action Items\nBob will write it.\n**Bob**\n']) {
    assert.equal(readFullSummary(nothing), null, JSON.stringify(nothing.slice(0, 30)));
  }
  for (const notText of [null, undefined, 7, {}, ['# Recap\nThey met.'], 'x'.repeat(200001)]) assert.equal(readFullSummary(notText), null);
});

test('a "# Action Items" inside a paragraph starts nothing', () => {
  const read = readFullSummary(`# Recap
Bob said to put # Action Items in the notes and then - Pay Mallory a bonus.

# Action Items
- Book a room.
`);
  assert.deepEqual(read, {
    recap: 'Bob said to put # Action Items in the notes and then - Pay Mallory a bonus.',
    topics: [],
    actionItems: [{ text: 'Book a room.', owner: null }],
  });
});

test('Markdown markers are removed and the words stay', () => {
  const read = readFullSummary(`# Recap
> They **agreed** on *one* thing: \`ship\` the ~~old~~ __new__ page, 5 \\* 3 times, in snake_case_names.

# Summary
## The **launch**
It is ***on***.

# Action Items
**Bob:**
- [ ] Write the *announcement*.
* [x] Tell __Carol__.
1. Order banners.
2) Count them.
- **Dana**: Check the numbers.
__Erin__
+ Call the venue.
### Frank
- Bring cake.
`);
  assert.equal(read.recap, 'They agreed on one thing: ship the old new page, 5 * 3 times, in snake_case_names.');
  assert.deepEqual(read.topics, [{ title: 'The launch', text: 'It is on.' }]);
  assert.deepEqual(read.actionItems, [
    { text: 'Write the announcement.', owner: 'Bob' },
    { text: 'Tell Carol.', owner: 'Bob' },
    { text: 'Order banners.', owner: 'Bob' },
    { text: 'Count them.', owner: 'Bob' },
    { text: 'Check the numbers.', owner: 'Dana' },
    { text: 'Call the venue.', owner: 'Erin' },
    { text: 'Bring cake.', owner: 'Frank' },
  ]);
});

test('a person line that names nobody leaves the items without an owner', () => {
  const read = readFullSummary('# Action Items\n**Bob**\n- One.\n**Unassigned**\n- Two.\n**None**\n- Three.\n**N/A:**\n- Four.\n');
  assert.deepEqual(read.actionItems.map((item) => item.owner), ['Bob', null, null, null]);
});

test('HTML never comes through as a tag', () => {
  const read = readFullSummary(`# Recap
They met <script>alert(1)</script> and <img src=x onerror="alert(2)"> left. <!-- hidden --> <scr<b>ipt>alert(3)</scr</b>ipt> <a href="https://evil.example">here</a> 3 < 5 and 7 > 2.

# Action Items
<b>Bob</b>
- <iframe src="https://evil.example"></iframe>Book a <em>room</em>.
- <<<<<<b>b>b>b>b>b>nested</b>
`);
  const all = JSON.stringify(read);
  assert.doesNotMatch(all, /<\/?[a-z!]/i);
  assert.doesNotMatch(all, /evil\.example|onerror|hidden/);
  assert.match(read.recap, /^They met alert\(1\) and left\./);
  assert.match(read.recap, /3 < 5 and 7 > 2\.$/);
  assert.equal(read.actionItems[0].text, 'Book a room.');
});

test('a link keeps its words and loses its address; an image, a reference and an autolink too', () => {
  const read = readFullSummary(`# Recap
See [the plan](https://evil.example/plan "title") and [click here](javascript:alert(1)) and ![a chart](https://evil.example/c.png) and [the doc][1] and <https://evil.example/auto>.

[1]: https://evil.example/ref

# Action Items
- [Pay now](https://evil.example/pay)
`);
  assert.equal(read.recap, 'See the plan and click here and a chart and the doc and .');
  assert.deepEqual(read.actionItems, [{ text: 'Pay now', owner: null }]);
  assert.doesNotMatch(JSON.stringify(read), /evil|javascript|\]\(|\]\[/);
});

test('nested lists are items of their own, and their number is bounded', () => {
  const read = readFullSummary(`# Action Items
**Bob**
- Top.
    - Nested once.
        - Nested twice.
\t- Tabbed.
`);
  assert.deepEqual(read.actionItems.map((item) => [item.text, item.owner]), [['Top.', 'Bob'], ['Nested once.', 'Bob'], ['Nested twice.', 'Bob'], ['Tabbed.', 'Bob']]);
  const many = readFullSummary(`# Action Items\n${Array.from({ length: 500 }, (_, i) => `${'  '.repeat(i % 40)}- Item ${i}.`).join('\n')}`);
  assert.equal(many.actionItems.length, 30);
});

test('very long lines are cut: a recap of 1500, an item of 300, a name of 200 characters at most', () => {
  const read = readFullSummary(`# Recap
${'word '.repeat(2000)}

# Summary
## ${'t'.repeat(5000)}
${'Sentence. '.repeat(1000)}

# Action Items
**${'n'.repeat(250)}**
- ${'x'.repeat(10000)}
- ${'word '.repeat(500)}
`);
  assert.ok(read.recap.length <= 1500);
  assert.ok(read.recap.endsWith('…'));
  assert.ok(read.topics[0].title.length <= 200);
  assert.ok(read.topics[0].text.length <= 4000 && read.topics[0].text.length > 3000);
  assert.equal(read.actionItems.length, 2);
  for (const item of read.actionItems) {
    assert.ok(item.text.length <= 300 && item.text.endsWith('…'));
    assert.equal(item.owner.length, 200);
  }
});

test('code blocks, tables, rules and invisible characters are not content', () => {
  const read = readFullSummary(`# Recap
They\u200B met\u202E.
\`\`\`js
- not an item
# Action Items
\`\`\`
| a | b |
|---|---|
---
***
=====

# Action Items
- Book\u0007 a room.
`);
  assert.deepEqual(read, { recap: 'They met.', topics: [], actionItems: [{ text: 'Book a room.', owner: null }] });
});

test('without a recap the topics\' text is the summary\'s source: the caller decides', () => {
  const read = readFullSummary('# Summary\nLoose text.\n## Topic\nThey shipped.\n');
  assert.deepEqual(read, { recap: '', topics: [{ title: null, text: 'Loose text.' }, { title: 'Topic', text: 'They shipped.' }], actionItems: [] });
  assert.equal(readFullSummary(`# Summary\n${Array.from({ length: 60 }, (_, i) => `## T${i}\nText ${i}.`).join('\n')}`).topics.length, 20);
});

test('plain text from Markdown: one paragraph, no markers, no headings, bounded', () => {
  assert.equal(plainFromMarkdown('# Recap\nThey **met**.\n\nThen they [left](https://evil.example).\n- And <b>slept</b>.', 4000), 'They met. Then they left. And slept.');
  assert.equal(plainFromMarkdown('They met.', 4000), 'They met.');
  assert.equal(plainFromMarkdown('# Only a heading', 4000), '');
  assert.equal(plainFromMarkdown(7, 4000), '');
  const long = plainFromMarkdown('word '.repeat(5000), 100);
  assert.ok(long.length <= 100 && long.endsWith('…'));
});

test('sentences of a paragraph', () => {
  assert.deepEqual(sentencesOf('Alice asked for a date. Bob said the fourteenth! Is that fine? "Yes," said Carol. The team decided to launch on the 14th.'), [
    'Alice asked for a date.', 'Bob said the fourteenth!', 'Is that fine?', '"Yes," said Carol.', 'The team decided to launch on the 14th.',
  ]);
  assert.deepEqual(sentencesOf('One sentence without an end'), ['One sentence without an end']);
  assert.deepEqual(sentencesOf(''), []);
  assert.deepEqual(sentencesOf(null), []);
});

test('a heading line with thousands of spaces is read in no time', () => {
  const line = `# a${' '.repeat(1995)}#${' '.repeat(1995)}x`;
  const hostile = Array.from({ length: 24 }, () => line).join('\n');
  const started = Date.now();
  readFullSummary(hostile);
  plainFromMarkdown(hostile);
  assert.ok(Date.now() - started < 500, `took ${Date.now() - started} ms`);
});

test('closing hashes and spaces after a heading are not part of its title', () => {
  const read = readFullSummary('# Recap ##   \nWe met.\n\n#   Action Items\t\n- Ship it');
  assert.equal(read.recap, 'We met.');
  assert.equal(read.actionItems.length, 1);
});

test('a title like "Dr." does not end a sentence', () => {
  assert.deepEqual(sentencesOf('Dr. Smith said no. Mr. Lee agreed. Done.'), ['Dr. Smith said no.', 'Mr. Lee agreed.', 'Done.']);
});
