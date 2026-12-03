import { vi } from 'vitest';
import { panelTimeZone } from './timeZone';

// The panel's time zone as the browser names it, sent with a question so a
// date in the answer is this person's date. Anything that is not a short name is none.

const zoneIs = (timeZone) => vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone });

afterEach(() => {
  vi.restoreAllMocks();
});

test('the zone the browser names', () => {
  zoneIs('America/Denver');
  expect(panelTimeZone()).toBe('America/Denver');
  zoneIs('x'.repeat(64));
  expect(panelTimeZone()).toHaveLength(64);
});

test.each([
  ['an empty name', ''],
  ['a name longer than 64 characters', 'x'.repeat(65)],
  ['no name', undefined],
  ['something that is not text', 7],
])('%s is no zone', (_name, value) => {
  zoneIs(value);
  expect(panelTimeZone()).toBeNull();
});

test('a browser that cannot say is no zone', () => {
  vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockImplementation(() => { throw new RangeError('no'); });
  expect(panelTimeZone()).toBeNull();
  vi.restoreAllMocks();
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(() => { throw new Error('no'); });
  expect(panelTimeZone()).toBeNull();
});
