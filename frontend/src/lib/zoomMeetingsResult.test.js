import { parseZoomMeetingsResult, meetingWhen } from './zoomMeetingsResult';

// What Zoom answered about past meetings, as the server sends it to one
// owner: read as untrusted input and rebuilt from known fields.

const ONE = { topic: 'Pricing sync', startedAt: '2026-11-25T16:00:00.000Z', durationMinutes: 45, hasSummary: true };
const LIST = { kind: 'zoom_meetings', meetings: [ONE, { topic: 'Weekly', startedAt: '2026-11-20T10:00:00.000Z', durationMinutes: null, hasSummary: false }], total: 2 };
const SUMMARY = { kind: 'zoom_meeting_summary', meeting: { topic: 'Pricing sync', startedAt: '2026-11-25T16:00:00.000Z' }, summary: 'They agreed.\nBen sends the offer.' };

test('a list is rebuilt from topic, time, length and whether there is a summary', () => {
  expect(parseZoomMeetingsResult({ ...LIST, extra: 'x', meetings: [{ ...ONE, joinUrl: 'https://zoom.us/j/1', attendees: ['a@example.test'] }, LIST.meetings[1]] })).toEqual(LIST);
});

test('meetings that are not in the form are dropped; at most 10 are kept; none left is no result', () => {
  const many = Array.from({ length: 30 }, (unused, i) => ({ ...ONE, topic: `Meeting ${i}` }));
  expect(parseZoomMeetingsResult({ ...LIST, meetings: many, total: 30 }).meetings).toHaveLength(10);
  const odd = [
    null, 'Pricing', { ...ONE, topic: '' }, { ...ONE, topic: 'x'.repeat(201) }, { ...ONE, topic: 7 }, { ...ONE, startedAt: 'yesterday' },
    { ...ONE, startedAt: 1764086400000 },
  ];
  expect(parseZoomMeetingsResult({ ...LIST, meetings: odd })).toBeNull();
  const kept = parseZoomMeetingsResult({ ...LIST, meetings: [{ ...ONE, topic: 'A‮b\nc', durationMinutes: -5, hasSummary: 'yes' }], total: 'many' });
  expect(kept).toEqual({ kind: 'zoom_meetings', meetings: [{ topic: 'Ab c', startedAt: ONE.startedAt, durationMinutes: null, hasSummary: false }], total: 1 });
});

test('a summary keeps its lines as plain text; none is null; too long is no result', () => {
  expect(parseZoomMeetingsResult({ ...SUMMARY, url: 'https://docs.zoom.us/doc/x' })).toEqual(SUMMARY);
  expect(parseZoomMeetingsResult({ ...SUMMARY, summary: null })).toEqual({ ...SUMMARY, summary: null });
  expect(parseZoomMeetingsResult({ ...SUMMARY, summary: '  ' })).toEqual({ ...SUMMARY, summary: null });
  expect(parseZoomMeetingsResult({ ...SUMMARY, summary: 'a‮\u0007b' }).summary).toBe('ab');
  expect(parseZoomMeetingsResult({ ...SUMMARY, summary: 'x'.repeat(4001) })).toBeNull();
  expect(parseZoomMeetingsResult({ ...SUMMARY, summary: { text: 'x' } })).toBeNull();
  expect(parseZoomMeetingsResult({ ...SUMMARY, meeting: { topic: '', startedAt: ONE.startedAt } })).toBeNull();
  expect(parseZoomMeetingsResult({ ...SUMMARY, meeting: null })).toBeNull();
});

test('anything else is no result', () => {
  for (const value of [null, undefined, 'zoom_meetings', [], { kind: 'zoom_doc_created' }, { kind: 'zoom_meetings' }, { kind: 'zoom_meetings', meetings: 'none' }]) {
    expect(parseZoomMeetingsResult(value)).toBeNull();
  }
});

test('when a meeting was: the day, and its length when known', () => {
  const day = new Date(ONE.startedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
  expect(meetingWhen(ONE)).toBe(`${day} · 45 min`);
  expect(meetingWhen({ ...ONE, durationMinutes: null })).toBe(day);
});
