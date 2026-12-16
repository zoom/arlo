import healthcare from './healthcare';
import sales from './sales';
import legal from './legal';
import interviewing from './interviewing';
import support from './support';

/**
 * The example record of each kind of meeting: what a builder's own app would
 * read from its records system, CRM or case files and show beside the call.
 * Invented data that ships with the code; nothing is fetched, stored or sent
 * anywhere. This file is the seam: an app with real data answers `recordFor`
 * from its own source, in the same shape:
 *
 *   { tab, title, facts: [string], blocks: [
 *       { key, heading, kind: 'rows', rows: [{ label, value }] }
 *     | { key, heading, kind: 'lines' | 'alerts', lines: [string] } ] }
 *
 * A general meeting has no record.
 */
const RECORDS = Object.freeze({ healthcare, sales, legal, interviewing, support });

export const RECORD_NOTICE = 'Example record. Nothing here is real.';

export function recordFor(modeId) {
  return typeof modeId === 'string' && Object.hasOwn(RECORDS, modeId) ? RECORDS[modeId] : null;
}

export default RECORDS;
