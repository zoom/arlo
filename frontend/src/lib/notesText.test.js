import { notesToText, notesToChatMessage, cleanNotes, CHAT_MESSAGE_MAX_CHARS } from './notesText';

const notes = {
  summary: 'The beta moves to March 3.',
  decisions: ['Beta launch moves to March 3', 'Keep the three-tier pricing'],
  actionItems: [
    { text: 'Send the revised timeline', owner: 'Ana' },
    { text: 'Draft the beta invite email', owner: null },
  ],
  updatedAt: '2026-11-23T12:00:00.000Z',
  throughSeqNo: 12,
};

describe('notesToText', () => {
  test('title, then the three sections', () => {
    expect(notesToText(notes, { title: 'Q1 launch review' })).toBe([
      'Q1 launch review',
      '',
      'Summary',
      'The beta moves to March 3.',
      '',
      'Decisions',
      '- Beta launch moves to March 3',
      '- Keep the three-tier pricing',
      '',
      'Action items',
      '- Send the revised timeline · Ana',
      '- Draft the beta invite email',
    ].join('\n'));
  });

  test('sections with no entries are left out', () => {
    const text = notesToText({ ...notes, decisions: [], actionItems: [] }, { title: 'Sync' });
    expect(text).toBe('Sync\n\nSummary\nThe beta moves to March 3.');
    expect(notesToText({ ...notes, summary: '' }, { title: 'Sync' })).not.toContain('Summary');
  });

  test('works without a title', () => {
    expect(notesToText({ ...notes, decisions: [], actionItems: [] })).toBe('Summary\nThe beta moves to March 3.');
  });

  test('null notes give an empty string', () => {
    expect(notesToText(null, { title: 'Sync' })).toBe('');
    expect(notesToText(undefined)).toBe('');
  });
});

describe('cleanNotes (what the server sent is rebuilt from known fields)', () => {
  test('keeps valid notes', () => {
    expect(cleanNotes(notes)).toEqual(notes);
  });

  test('drops unknown fields and entries of the wrong type', () => {
    expect(cleanNotes({
      summary: 'S',
      decisions: ['a', 4, null, ''],
      actionItems: [{ text: 'do', owner: 7, extra: 1 }, { text: '' }, 'x', null, { text: 'b', owner: 'Ben' }],
      html: '<b>x</b>',
    })).toEqual({
      summary: 'S',
      decisions: ['a'],
      actionItems: [{ text: 'do', owner: null }, { text: 'b', owner: 'Ben' }],
      updatedAt: null,
      throughSeqNo: null,
    });
  });

  test.each([null, undefined, 'text', 42, [], { summary: 42 }])('%j is not notes', (value) => {
    expect(cleanNotes(value)).toBeNull();
  });
});

describe('notesToChatMessage (the notes as one Zoom chat message)', () => {
  const SHORTENED = '… (shortened)';

  test('short notes: "Notes from Arlo", then the three sections', () => {
    expect(notesToChatMessage(notes)).toBe([
      'Notes from Arlo',
      '',
      'Summary',
      'The beta moves to March 3.',
      '',
      'Decisions',
      '- Beta launch moves to March 3',
      '- Keep the three-tier pricing',
      '',
      'Action items',
      '- Send the revised timeline · Ana',
      '- Draft the beta invite email',
    ].join('\n'));
  });

  test('sections with no entries are left out', () => {
    expect(notesToChatMessage({ ...notes, decisions: [], actionItems: [] }))
      .toBe('Notes from Arlo\n\nSummary\nThe beta moves to March 3.');
    expect(notesToChatMessage({ ...notes, summary: '', actionItems: [] }))
      .toBe('Notes from Arlo\n\nDecisions\n- Beta launch moves to March 3\n- Keep the three-tier pricing');
  });

  test('no notes, or notes with nothing in them, give an empty string', () => {
    expect(notesToChatMessage(null)).toBe('');
    expect(notesToChatMessage(undefined)).toBe('');
    expect(notesToChatMessage({ summary: '  ', decisions: [], actionItems: [] })).toBe('');
  });

  test('the limit is 4000 characters', () => {
    expect(CHAT_MESSAGE_MAX_CHARS).toBe(4000);
  });

  test('a message of exactly the limit is not cut', () => {
    const head = 'Notes from Arlo\n\nSummary\n';
    const message = notesToChatMessage({ summary: 'x'.repeat(4000 - head.length), decisions: [], actionItems: [] });
    expect(message).toHaveLength(4000);
    expect(message).not.toContain(SHORTENED);
  });

  test('over the limit: cut after the last whole line that fits, then "… (shortened)"', () => {
    const decisions = Array.from({ length: 200 }, (_, index) => `Decision number ${index + 1} is a line of some length`);
    const message = notesToChatMessage({ ...notes, decisions });
    const lines = message.split('\n');
    const full = notesToText({ ...notes, decisions }, { title: 'Notes from Arlo' }).split('\n');

    expect(message.length).toBeLessThanOrEqual(4000);
    expect(lines[lines.length - 1]).toBe(SHORTENED);
    // Every line before the last is a whole line of the full text, in order
    expect(lines.slice(0, -1)).toEqual(full.slice(0, lines.length - 1));
    // And the next whole line would not have fitted
    const next = full[lines.length - 1];
    expect(`${lines.slice(0, -1).join('\n')}\n${next}\n${SHORTENED}`.length).toBeGreaterThan(4000);
    expect(message).not.toContain('Action items');
  });

  test('the cut never ends on an empty line or on a heading with nothing under it', () => {
    // The summary fills the message so that only "", "Decisions" would still fit
    const head = 'Notes from Arlo\n\nSummary\n';
    const tail = `\n\nDecisions\n${SHORTENED}`;
    const summary = 'y'.repeat(4000 - head.length - tail.length);
    const message = notesToChatMessage({ summary, decisions: ['A decision that does not fit any more'], actionItems: [] });
    expect(message).toBe(`${head}${summary}\n${SHORTENED}`);
  });

  test('one line longer than the whole message is cut inside the line, at a word', () => {
    const summary = Array.from({ length: 1500 }, () => 'word').join(' ');
    const message = notesToChatMessage({ summary, decisions: ['Kept?'], actionItems: [] });
    const lines = message.split('\n');
    expect(message.length).toBeLessThanOrEqual(4000);
    expect(lines.slice(0, 3)).toEqual(['Notes from Arlo', '', 'Summary']);
    expect(lines[3]).toMatch(/^(word )+word$/);
    expect(lines[3].length).toBeGreaterThan(3900);
    expect(lines[4]).toBe(SHORTENED);
    expect(lines).toHaveLength(5);
  });

  test.each([1, 37, 512, 3990, 3999, 4001, 4050, 9000])('never more than 4000 characters (summary of %i)', (size) => {
    const message = notesToChatMessage({ ...notes, summary: 'z'.repeat(size) });
    expect(message.length).toBeLessThanOrEqual(4000);
    expect(message.startsWith('Notes from Arlo\n')).toBe(true);
  });
});

test('who wrote the notes is kept only as one of the two known writers', () => {
  const base = { summary: 'S.', decisions: [], actionItems: [] };
  expect(cleanNotes({ ...base, by: 'zoom' }).by).toBe('zoom');
  expect(cleanNotes({ ...base, by: 'openrouter' }).by).toBe('openrouter');
  for (const by of ['Zoom', '<b>zoom</b>', true, { zoom: 1 }, null, undefined]) {
    expect(Object.prototype.hasOwnProperty.call(cleanNotes({ ...base, by }), 'by')).toBe(false);
  }
});

describe('notes written in a mode', () => {
  const SALES = {
    summary: 'A call about exports.', decisions: [], actionItems: [], updatedAt: '2026-12-10T12:00:00.000Z', throughSeqNo: 4,
    mode: 'sales', notice: 'A draft.',
    sections: [
      { key: 'summary', heading: 'Summary', kind: 'text', text: 'A call about exports.' },
      { key: 'needs', heading: 'What they need', kind: 'list', lines: ['Faster exports'] },
    ],
  };

  test('keep their sections and notice, rebuilt from known fields', () => {
    const clean = cleanNotes({
      ...SALES,
      sections: [
        { ...SALES.sections[0], extra: 1 }, SALES.sections[1], SALES.sections[1],
        { key: 'x', heading: 'X', kind: 'table', rows: [] }, null, 'x',
        { heading: 'No key', kind: 'list', lines: ['a'] }, { key: 'bad key', heading: 'B', kind: 'list', lines: ['a'] },
        { key: 'empty', heading: 'E', kind: 'list', lines: [' ', 7] }, { key: 'text', heading: 'T', kind: 'text', text: 7 },
      ],
      extra: 1,
    });
    expect(clean.sections).toEqual(SALES.sections);
    expect(clean.notice).toBe('A draft.');
    expect(clean.mode).toBe('sales');
    expect('extra' in clean).toBe(false);
  });

  test('at most eight sections are kept', () => {
    const many = [...Array(12)].map((_, i) => ({ key: `k${'a'.repeat(i)}`, heading: 'H', kind: 'list', lines: ['a'] }));
    expect(cleanNotes({ ...SALES, sections: many }).sections).toHaveLength(8);
  });

  test('notes without a mode, or with no well-formed section, have no sections and no notice', () => {
    for (const value of [
      { summary: 'S', decisions: [], actionItems: [], sections: 'x', notice: 'n' },
      { summary: 'S', decisions: [], actionItems: [], sections: SALES.sections, notice: 'n' },
      { ...SALES, mode: '<b>' },
      { ...SALES, sections: [null] },
    ]) {
      const clean = cleanNotes(value);
      expect(['sections' in clean, 'notice' in clean, 'mode' in clean]).toEqual([false, false, false]);
    }
  });

  test('as text: the title, the sections, then the notice', () => {
    expect(notesToText(SALES, { title: 'Planning' })).toBe('Planning\n\nSummary\nA call about exports.\n\nWhat they need\n- Faster exports\n\nA draft.');
  });

  test('as a chat message: the sections, then the notice', () => {
    expect(notesToChatMessage(SALES)).toBe('Notes from Arlo\n\nSummary\nA call about exports.\n\nWhat they need\n- Faster exports\n\nA draft.');
  });

  test('a chat message that is shortened still ends with the notice, and fits', () => {
    const long = { ...SALES, sections: [...Array(8)].map((_, i) => ({ key: `k${'a'.repeat(i)}`, heading: `Part ${i}`, kind: 'list', lines: [...Array(20)].map(() => 'x'.repeat(280)) })) };
    const message = notesToChatMessage(long);
    expect(message.length).toBeLessThanOrEqual(CHAT_MESSAGE_MAX_CHARS);
    expect(message.endsWith('… (shortened)\n\nA draft.')).toBe(true);
  });
});
