import { vi } from 'vitest';
import { zoomDocsAccessUrl, openZoomDocsAccess } from './zoomDocs';

const ORIGIN = window.location.origin;

afterEach(() => {
  vi.restoreAllMocks();
});

describe('zoomDocsAccessUrl: the one URL "Add access in your browser" opens', () => {
  test('the server\'s web sign-in on this app\'s own origin, with nothing added', () => {
    expect(zoomDocsAccessUrl()).toBe(`${ORIGIN}/api/auth/start`);
    expect(zoomDocsAccessUrl('https://arlo.example')).toBe('https://arlo.example/api/auth/start');
  });

  test.each([[''], [null], [5], ['null'], ['arlo.example'], ['javascript:alert(1)'], ['ftp://arlo.example'], ['https://arlo.example/path'], ['https://ana@arlo.example']])(
    'no URL for the origin %j', (origin) => { expect(zoomDocsAccessUrl(origin)).toBeNull(); },
  );
});

describe('openZoomDocsAccess', () => {
  test('in Zoom: openUrl with exactly that URL', async () => {
    const zoomSdk = { openUrl: vi.fn(async () => ({})) };
    expect(await openZoomDocsAccess({ zoomSdk, inZoom: true })).toBe('opened');
    expect(zoomSdk.openUrl).toHaveBeenCalledTimes(1);
    expect(zoomSdk.openUrl).toHaveBeenCalledWith({ url: `${ORIGIN}/api/auth/start` });
  });

  test('outside Zoom: a new tab that cannot reach back', async () => {
    const open = vi.spyOn(window, 'open').mockImplementation(() => null);
    expect(await openZoomDocsAccess({ zoomSdk: null, inZoom: false })).toBe('opened');
    expect(open).toHaveBeenCalledWith(`${ORIGIN}/api/auth/start`, '_blank', 'noopener,noreferrer');
  });

  test('Zoom refuses, or has no openUrl: refused', async () => {
    const refuses = { openUrl: vi.fn(async () => { throw new Error('10015'); }) };
    expect(await openZoomDocsAccess({ zoomSdk: refuses, inZoom: true })).toBe('refused');
    expect(await openZoomDocsAccess({ zoomSdk: {}, inZoom: true })).toBe('refused');
    expect(await openZoomDocsAccess({ zoomSdk: null, inZoom: true })).toBe('refused');
  });
});
