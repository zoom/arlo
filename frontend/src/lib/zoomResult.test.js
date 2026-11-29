import { vi } from 'vitest';
import {
  parseZoomResult, zoomDocChatMessage, openZoomDoc, ZOOM_RESULT_LIMITS,
} from './zoomResult';

const URL_1 = 'https://us01docs.zoom.us/doc/AbC-123_xyz';
const CREATED = { kind: 'zoom_doc_created', title: 'Meeting notes, 2026-11-29', url: URL_1 };

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseZoomResult: a saved document, rebuilt from known fields', () => {
  test('the kind, the title and the link, and nothing else', () => {
    expect(parseZoomResult(CREATED)).toEqual(CREATED);
    expect(parseZoomResult({ ...CREATED, file_id: 'f-1', html: '<b>x</b>', repo: 'acme/arlo-app' })).toEqual(CREATED);
  });

  test('a title is plain text: control and invisible characters go, breaks are a space', () => {
    expect(parseZoomResult({ ...CREATED, title: '  Meeting\u0000 notes\u202E\n for\tMonday\u200B ' }).title).toBe('Meeting notes for Monday');
    // Markup stays text: it is only ever rendered as text
    expect(parseZoomResult({ ...CREATED, title: '<img src=x onerror=alert(1)>' }).title).toBe('<img src=x onerror=alert(1)>');
    expect(parseZoomResult({ ...CREATED, title: 'a'.repeat(120) }).title).toBe('a'.repeat(120));
    expect(parseZoomResult({ ...CREATED, title: 'x' }).title).toBe('x');
    expect(ZOOM_RESULT_LIMITS.title).toBe(120);
  });

  test.each([
    ['no title', { ...CREATED, title: undefined }],
    ['an empty title', { ...CREATED, title: '' }],
    ['a title of nothing that shows', { ...CREATED, title: ' \u200B\u0007\n\u202E' }],
    ['a title of 121 characters', { ...CREATED, title: 'a'.repeat(121) }],
    ['a title that is not text', { ...CREATED, title: ['Meeting notes'] }],
    ['no link', { ...CREATED, url: undefined }],
    ['a link to another site', { ...CREATED, url: 'https://evil.example/doc/abc' }],
    ['a link that only ends like zoom.us', { ...CREATED, url: 'https://evilzoom.us/doc/abc' }],
    ['a link with a user name', { ...CREATED, url: 'https://ana@docs.zoom.us/doc/abc' }],
    ['a link over plain http', { ...CREATED, url: 'http://docs.zoom.us/doc/abc' }],
    ['a javascript: link', { ...CREATED, url: 'javascript:alert(1)' }],
    ['a link of 301 characters', { ...CREATED, url: `https://docs.zoom.us/${'a'.repeat(301 - 'https://docs.zoom.us/'.length)}` }],
    ['a link with a line break', { ...CREATED, url: `${URL_1}\nhttps://evil.example` }],
    ['a link that is an object', { ...CREATED, url: { href: URL_1 } }],
    ['another kind', { ...CREATED, kind: 'zoom_doc' }],
    ['a GitHub kind', { ...CREATED, kind: 'github_issue_created' }],
    ['no kind', { title: CREATED.title, url: URL_1 }],
    ['a list', [CREATED]],
    ['text', JSON.stringify(CREATED)],
    ['nothing', null],
    ['undefined', undefined],
  ])('%s: no result', (_name, value) => {
    expect(parseZoomResult(value)).toBeNull();
  });
});

describe('zoomDocChatMessage: what "Post link to chat" posts', () => {
  test('one line, as Arlo, with the link as it was checked', () => {
    expect(zoomDocChatMessage(parseZoomResult(CREATED))).toBe(`Arlo: Meeting notes as a Zoom Doc: ${URL_1}`);
  });

  test('never the title: it is the owner\'s', () => {
    expect(zoomDocChatMessage(parseZoomResult({ ...CREATED, title: 'Salary talks' }))).not.toContain('Salary');
  });

  test('nothing to post without a result, or with a link this panel would not open', () => {
    expect(zoomDocChatMessage(null)).toBe('');
    expect(zoomDocChatMessage({ kind: 'zoom_doc_created', title: 'x', url: 'https://evil.example/' })).toBe('');
    expect(zoomDocChatMessage({ kind: 'github_issue_created', title: 'x', url: URL_1 })).toBe('');
  });
});

describe('openZoomDoc', () => {
  test('in Zoom: openUrl with exactly the link', async () => {
    const zoomSdk = { openUrl: vi.fn(async () => ({})) };
    expect(await openZoomDoc({ zoomSdk, inZoom: true, url: URL_1 })).toBe(true);
    expect(zoomSdk.openUrl).toHaveBeenCalledTimes(1);
    expect(zoomSdk.openUrl).toHaveBeenCalledWith({ url: URL_1 });
  });

  test('outside Zoom: a new tab that cannot reach back', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(await openZoomDoc({ zoomSdk: null, inZoom: false, url: URL_1 })).toBe(true);
    expect(open).toHaveBeenCalledWith(URL_1, '_blank', 'noopener,noreferrer');
  });

  test('a link that is not a Zoom one is never opened, in Zoom or outside', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    const zoomSdk = { openUrl: vi.fn(async () => ({})) };
    for (const url of ['https://evil.example/doc', 'http://docs.zoom.us/doc', 'javascript:alert(1)', undefined, null, { href: URL_1 }]) {
      expect(await openZoomDoc({ zoomSdk, inZoom: true, url })).toBe(false);
      expect(await openZoomDoc({ zoomSdk, inZoom: false, url })).toBe(false);
    }
    expect(zoomSdk.openUrl).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
  });

  test('Zoom refuses, or has no openUrl: false', async () => {
    const refuses = { openUrl: vi.fn(async () => { throw new Error('10015'); }) };
    expect(await openZoomDoc({ zoomSdk: refuses, inZoom: true, url: URL_1 })).toBe(false);
    expect(await openZoomDoc({ zoomSdk: {}, inZoom: true, url: URL_1 })).toBe(false);
    expect(await openZoomDoc({ zoomSdk: null, inZoom: true, url: URL_1 })).toBe(false);
  });
});
