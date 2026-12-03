import {
  parseZoomMeetingsResult, zoomAnswerChatMessage, meetingDay, sourcesLine, GENERAL_ANSWER_MARKER,
} from './zoomMeetingsResult';

// Arlo's answer from past meetings, as the server sends it to one owner: read
// as untrusted input and rebuilt from known fields.

const SOURCE = { topic: 'Pricing sync', startedAt: '2026-11-25T16:00:00.000Z' };
const RESULT = { kind: 'zoom_meetings_answer', answer: 'You last met about pricing on November 25.\nBen sends the offer.', sources: [SOURCE] };

test('the answer keeps its lines as plain text, and the sources their topic and time', () => {
  expect(parseZoomMeetingsResult({ ...RESULT, url: 'https://evil.example', sources: [{ ...SOURCE, joinUrl: 'https://zoom.us/j/1', summary: 'x' }] })).toEqual(RESULT);
  expect(parseZoomMeetingsResult({ ...RESULT, answer: ' a‮\u0007b ' }).answer).toBe('ab');
});

test('an answer that is empty, too long or not text is no result', () => {
  for (const answer of ['', '   ', 'x'.repeat(1501), 7, null, { text: 'x' }, ['x']]) {
    expect(parseZoomMeetingsResult({ ...RESULT, answer })).toBeNull();
  }
});

test('sources that are not in the form are left out, three are kept at most, and none is still an answer', () => {
  const odd = [null, 'Pricing', { ...SOURCE, topic: '' }, { ...SOURCE, topic: 'x'.repeat(201) }, { ...SOURCE, startedAt: 'yesterday' }, { ...SOURCE, startedAt: 1764086400000 }];
  expect(parseZoomMeetingsResult({ ...RESULT, sources: odd }).sources).toEqual([]);
  expect(parseZoomMeetingsResult({ ...RESULT, sources: 'all' }).sources).toEqual([]);
  const many = [1, 2, 3, 4, 5].map((n) => ({ ...SOURCE, topic: `Sync ${n}` }));
  expect(parseZoomMeetingsResult({ ...RESULT, sources: many }).sources.map((one) => one.topic)).toEqual(['Sync 1', 'Sync 2', 'Sync 3']);
  expect(parseZoomMeetingsResult({ ...RESULT, sources: [{ ...SOURCE, topic: 'A‮b\nc' }] }).sources).toEqual([{ topic: 'Ab c', startedAt: SOURCE.startedAt }]);
});

test('anything else is no result: also the lists the server used to send', () => {
  for (const value of [null, undefined, 'zoom_meetings_answer', [], { kind: 'zoom_doc_created' }, { kind: 'zoom_meetings', meetings: [] }, { kind: 'zoom_meeting_summary', summary: 'x' }]) {
    expect(parseZoomMeetingsResult(value)).toBeNull();
  }
});

test('what is posted: the answer on one line, as Arlo, and nothing of a meeting\'s topic', () => {
  expect(zoomAnswerChatMessage(RESULT)).toBe('Arlo: You last met about pricing on November 25. Ben sends the offer.');
  expect(zoomAnswerChatMessage(RESULT)).not.toMatch(/Pricing sync/);
  expect(zoomAnswerChatMessage(null)).toBe('');
  expect(zoomAnswerChatMessage({ kind: 'zoom_doc_created', answer: 'x' })).toBe('');
});

test('a meeting\'s day is written in the reader\'s own time zone', () => {
  expect(meetingDay(SOURCE.startedAt)).toBe(new Date(SOURCE.startedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' }));
});

test('an answer from this meeting that Arlo was asked aloud: the text, up to 4000 characters, and no sources', () => {
  expect(parseZoomMeetingsResult({ kind: 'meeting_answer', answer: 'On Friday.\nBen writes the notes.', sources: [SOURCE], extra: 1 }))
    .toEqual({ kind: 'meeting_answer', answer: 'On Friday.\nBen writes the notes.', sources: [] });
  expect(parseZoomMeetingsResult({ kind: 'meeting_answer', answer: 'x'.repeat(4000) }).answer).toHaveLength(4000);
  expect(parseZoomMeetingsResult({ kind: 'meeting_answer', answer: 'x'.repeat(4001) })).toBeNull();
  expect(parseZoomMeetingsResult({ kind: 'meeting_answer', answer: '  ' })).toBeNull();
  expect(zoomAnswerChatMessage({ kind: 'meeting_answer', answer: 'On Friday.', sources: [] })).toBe('Arlo: On Friday.');
});

test('an answer to a general question that Arlo was asked aloud: read as an answer from the meeting, under its own kind', () => {
  expect(GENERAL_ANSWER_MARKER).toBe('Not from this meeting. May be wrong.');
  expect(parseZoomMeetingsResult({ kind: 'general_answer', answer: 'January 1.\nNew Year\'s Day.', sources: [SOURCE], general: false, url: 'https://evil.example' }))
    .toEqual({ kind: 'general_answer', answer: 'January 1.\nNew Year\'s Day.', sources: [] });
  expect(parseZoomMeetingsResult({ kind: 'general_answer', answer: 'x'.repeat(4000) }).answer).toHaveLength(4000);
  for (const answer of ['', '  ', 'x'.repeat(4001), 7, null, undefined, ['x'], { text: 'x' }]) {
    expect(parseZoomMeetingsResult({ kind: 'general_answer', answer })).toBeNull();
  }
});

test('what is posted for a general answer says that it is one, or nothing is posted', () => {
  expect(zoomAnswerChatMessage({ kind: 'general_answer', answer: 'January 1.\nNew Year\'s Day.', sources: [] }))
    .toBe('Arlo: From general knowledge: January 1. New Year\'s Day.');
  expect(zoomAnswerChatMessage({ kind: 'general_answer', answer: 'x'.repeat(4000), sources: [] })).toBe('');
});

test('where an answer is from, in one line', () => {
  const day = (iso, options) => new Date(iso).toLocaleDateString('en-US', options);
  const short = { month: 'short', day: 'numeric' };
  expect(sourcesLine([SOURCE])).toBe(`From: Pricing sync · ${meetingDay(SOURCE.startedAt)}`);
  const three = [SOURCE, { topic: 'B', startedAt: '2026-11-25T18:00:00.000Z' }, { topic: 'C', startedAt: '2026-11-20T10:00:00.000Z' }];
  expect(sourcesLine(three)).toBe(`From 3 meetings: ${[...new Set(three.map((one) => day(one.startedAt, short)))].join(', ')}`);
  expect(sourcesLine([])).toBe('');
  expect(sourcesLine(null)).toBe('');
});
