import RECORDS, { recordFor } from './index';

describe('the example records', () => {
  test('there is one for each kind of meeting but general', () => {
    expect(Object.keys(RECORDS).sort()).toEqual(['healthcare', 'interviewing', 'legal', 'sales', 'support']);
    expect(recordFor('general')).toBeNull();
    expect(recordFor('constructor')).toBeNull();
    expect(recordFor(undefined)).toBeNull();
  });

  test.each(Object.entries(RECORDS))('%s is well formed and short enough for the panel', (id, record) => {
    const text = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
    expect(text(record.tab, 12)).toBe(true);
    expect(text(record.title, 60)).toBe(true);
    expect(record.facts.length).toBeLessThanOrEqual(3);
    expect(record.facts.every((fact) => text(fact, 40))).toBe(true);
    expect(record.blocks.length).toBeGreaterThan(0);
    expect(record.blocks.length).toBeLessThanOrEqual(5);
    expect(new Set(record.blocks.map((block) => block.key)).size).toBe(record.blocks.length);
    for (const block of record.blocks) {
      expect(text(block.heading, 30)).toBe(true);
      expect(['rows', 'lines', 'alerts']).toContain(block.kind);
      const entries = block.kind === 'rows' ? block.rows : block.lines;
      expect(entries.length).toBeGreaterThan(0);
      expect(entries.length).toBeLessThanOrEqual(5);
      if (block.kind === 'rows') {
        expect(entries.every((row) => text(row.label, 30) && text(row.value, 90))).toBe(true);
        expect(new Set(entries.map((row) => row.label)).size).toBe(entries.length);
      } else {
        expect(entries.every((line) => text(line, 90))).toBe(true);
        expect(new Set(entries).size).toBe(entries.length);
      }
    }
  });
});
