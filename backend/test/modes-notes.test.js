const test = require('node:test');
const assert = require('node:assert/strict');
const { createMemoryMeetingStore } = require('../src/storage/memoryMeetingStore');

const ID = 'MEETING-1==';
const held = () => {
  const store = createMemoryMeetingStore();
  store.appendSegment(ID, { text: 'Hello', speakerId: '1', speakerLabel: 'Ana', tStartMs: 1, tEndMs: 2 });
  return store;
};
const section = (extra) => ({ key: 'needs', heading: 'What they need', kind: 'list', lines: ['Faster exports'], ...extra });

test('a meeting is general until an owner chose, and the mode goes with the meeting', () => {
  const store = held();
  assert.equal(store.getMeta(ID).mode, 'general');
  assert.equal(store.setMeta(ID, { mode: 'sales' }).mode, 'sales');
  assert.equal(store.setMeta(ID, { mode: 'Sales' }).mode, 'sales'); // not a mode id: left as it was
  assert.equal(store.setMeta(ID, { mode: '__proto__' }).mode, 'sales');
  store.deleteMeeting(ID);
  assert.equal(store.getMeta(ID).mode, 'general');
});

test('notes in a mode keep its sections, bounded, and a copy is handed out', () => {
  const store = held();
  const stored = store.setNotes(ID, {
    summary: 'A call about exports.', throughSeqNo: 3, mode: 'sales', notice: 'x'.repeat(500),
    sections: [
      { key: 'summary', heading: 'Summary', kind: 'text', text: 'A call about exports.' },
      section({ lines: [...Array(40)].map((_, i) => `line ${i} ${'y'.repeat(400)}`) }),
    ],
  });
  assert.equal(stored.mode, 'sales');
  assert.equal(stored.notice.length, 200);
  assert.deepEqual(stored.sections[0], { key: 'summary', heading: 'Summary', kind: 'text', text: 'A call about exports.' });
  assert.equal(stored.sections[1].lines.length, 20);
  assert.ok(stored.sections[1].lines.every((line) => line.length <= 300));
  stored.sections[1].lines.push('changed outside');
  assert.equal(store.getNotes(ID).sections[1].lines.length, 20);
});

test('what is not a section is dropped, and notes without a mode have no sections', () => {
  const store = held();
  const stored = store.setNotes(ID, {
    summary: '', throughSeqNo: 1, mode: 'sales',
    sections: [
      section(), section(), // the same key twice: the first only
      section({ key: 'bad key' }), section({ key: 'other', kind: 'table' }), section({ key: 'empty', lines: [' ', 7] }),
      { key: 'text', heading: 'T', kind: 'text', text: 7 }, null, 'x',
      ...[...Array(12)].map((_, i) => section({ key: `k${'a'.repeat(i + 1)}` })),
    ],
  });
  assert.equal(stored.sections.length, 8);
  assert.deepEqual(stored.sections.map((one) => one.key).slice(0, 2), ['needs', 'ka']);
  const general = store.setNotes(ID, { summary: 'Plain.', throughSeqNo: 2, sections: [section()], notice: 'n' });
  assert.equal('sections' in general, false);
  assert.equal('mode' in general, false);
  assert.equal('notice' in general, false);
});
