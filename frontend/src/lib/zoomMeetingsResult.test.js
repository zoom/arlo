import {
  parseZoomMeetingsResult, zoomAnswerChatMessage, meetingDay, sourcesLine, GENERAL_ANSWER_MARKER,
  WEB_ANSWER_MARKER, webSources, webSourcesLine, generalAnswerOrigin,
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

// Stage 2: the model may have searched the web for a general answer. The
// server says so with `searched: true` and names the sites as host names.

test('the sites a searched answer is from: lowercase host names, three at most, each once', () => {
  expect(webSources(['weather.gov', 'en.wikipedia.org', 'a-b.example.co.uk'])).toEqual(['weather.gov', 'en.wikipedia.org', 'a-b.example.co.uk']);
  // A fourth is left out, also when an earlier one was dropped
  expect(webSources(['a.com', 'b.org', 'c.net', 'd.io'])).toEqual(['a.com', 'b.org', 'c.net']);
  expect(webSources(['Bad.com', 'a.com', 'b.org', 'c.net', 'd.io'])).toEqual(['a.com', 'b.org', 'c.net']);
  expect(webSources(['a.com', 'a.com', 'b.org', 'a.com'])).toEqual(['a.com', 'b.org']);
});

test('a source that is not exactly a host name is dropped, never repaired', () => {
  const long = `${'a'.repeat(97)}.com`;
  expect(long).toHaveLength(101);
  for (const bad of [
    'Weather.gov', 'WEATHER.GOV', 'https://weather.gov', 'weather.gov/denver', 'weather.gov?x=1', 'weather.gov:443',
    'weather gov', ' weather.gov', 'weather.gov ', 'weather.gov\n', 'localhost', 'weather.', '.gov', 'a..b', 'a_b.com',
    'user@weather.gov', 'wéather.gov', 'javascript:alert(1)', '<b>a.com</b>', '', long,
    7, null, undefined, true, ['a.com'], { host: 'a.com' },
  ]) {
    expect(webSources([bad])).toEqual([]);
    expect(webSources([bad, 'ok.example'])).toEqual(['ok.example']);
  }
  expect(webSources([`${'a'.repeat(96)}.com`])).toHaveLength(1);
});

test('sources that are not a list are none', () => {
  for (const value of [undefined, null, 'a.com', 7, true, { 0: 'a.com', length: 1 }, { sources: ['a.com'] }]) {
    expect(webSources(value)).toEqual([]);
  }
  expect(webSourcesLine([])).toBe('');
  expect(webSourcesLine(undefined)).toBe('');
  expect(webSourcesLine(['a.com', 'b.org'])).toBe('Sources: a.com, b.org');
  // Checked again where the line is made
  expect(webSourcesLine(['a.com', 'https://evil.example/x', 'b.org'])).toBe('Sources: a.com, b.org');
});

test('where a general answer is from: searched only for the server\'s own true, and sources only then', () => {
  expect(generalAnswerOrigin({ searched: true, sources: ['a.com', 'B.org'] })).toEqual({ searched: true, webSources: ['a.com'] });
  expect(generalAnswerOrigin({ searched: true })).toEqual({ searched: true, webSources: [] });
  for (const searched of ['true', 1, 'yes', {}, [], null, undefined, false]) {
    expect(generalAnswerOrigin({ searched, sources: ['a.com'] })).toEqual({ searched: false, webSources: [] });
  }
  for (const value of [null, undefined, 'x', 7, ['a.com']]) {
    expect(generalAnswerOrigin(value)).toEqual({ searched: false, webSources: [] });
  }
});

test('a general answer that searched the web says so, with its sites; any other is as it was', () => {
  expect(WEB_ANSWER_MARKER).toBe('From a web search. May be wrong.');
  expect(parseZoomMeetingsResult({ kind: 'general_answer', answer: 'Sunny, 12 degrees.', searched: true, sources: ['weather.gov', 'https://evil.example', 'weather.gov'] }))
    .toEqual({ kind: 'general_answer', answer: 'Sunny, 12 degrees.', sources: [], searched: true, webSources: ['weather.gov'] });
  expect(parseZoomMeetingsResult({ kind: 'general_answer', answer: 'Sunny.', searched: true }))
    .toEqual({ kind: 'general_answer', answer: 'Sunny.', sources: [], searched: true, webSources: [] });
  for (const searched of ['true', 1, false, null, undefined]) {
    expect(parseZoomMeetingsResult({ kind: 'general_answer', answer: 'January 1.', searched, sources: ['a.com'] }))
      .toEqual({ kind: 'general_answer', answer: 'January 1.', sources: [] });
  }
  // Only a general answer is ever from a web search
  expect(parseZoomMeetingsResult({ kind: 'meeting_answer', answer: 'Friday.', searched: true, sources: ['a.com'] }))
    .toEqual({ kind: 'meeting_answer', answer: 'Friday.', sources: [] });
  expect(parseZoomMeetingsResult({ ...RESULT, searched: true })).toEqual(RESULT);
});

test('what is posted for a searched answer says that it is from a web search, without its sites', () => {
  expect(zoomAnswerChatMessage({ kind: 'general_answer', answer: 'Sunny,\n12 degrees.', sources: [], searched: true, webSources: ['weather.gov'] }))
    .toBe('Arlo: From a web search: Sunny, 12 degrees.');
  for (const searched of ['true', 1, false, undefined]) {
    expect(zoomAnswerChatMessage({ kind: 'general_answer', answer: 'January 1.', sources: [], searched, webSources: ['weather.gov'] }))
      .toBe('Arlo: From general knowledge: January 1.');
  }
  // Only a general answer has a prefix
  expect(zoomAnswerChatMessage({ kind: 'meeting_answer', answer: 'Friday.', sources: [], searched: true })).toBe('Arlo: Friday.');
  // Over the chat's limit there is nothing to post
  expect(zoomAnswerChatMessage({ kind: 'general_answer', answer: 'x'.repeat(3975), sources: [], searched: true, webSources: [] })).toHaveLength(4000);
  expect(zoomAnswerChatMessage({ kind: 'general_answer', answer: 'x'.repeat(3976), sources: [], searched: true, webSources: [] })).toBe('');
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

it('takes a source only in the form the server gives one: no IP address, no label that starts or ends with "-"', () => {
  expect(webSources(['127.0.0.1', '1.2', '-a.com', 'a-.com', '-.-', 'a.-b', 'a..b', 'weather.gov', 'sub.news-site.co.uk', 'a.b2c'])).toEqual(['weather.gov', 'sub.news-site.co.uk', 'a.b2c']);
});
