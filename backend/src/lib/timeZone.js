/**
 * A time zone as a panel may give one ("America/Denver", from the browser's
 * Intl.DateTimeFormat().resolvedOptions().timeZone): where the asker of a
 * general question is, so the model that answers knows what day it is there
 * (services/openrouter.js answerGeneral).
 *
 * It comes from a client, so it is a zone name or it is nothing: never
 * cleaned up. Two checks, both needed:
 *   - the form: 'UTC', or an area and a place ("Area/Place",
 *     "Area/Region/Place"), each part starting with a capital and made of
 *     letters, digits, "_", "+" and "-" only. The name is written into a
 *     prompt as it is, which is safe only because of this;
 *   - the runtime knows it as a zone. Asked of the runtime itself and not of
 *     Intl.supportedValuesOf('timeZone'): that list holds one name per zone,
 *     and a browser may report the other one ("Asia/Kolkata" where the list
 *     has "Asia/Calcutta", "Europe/Kyiv" for "Europe/Kiev").
 *
 * A zone says roughly where someone is. It is used for the one model call and
 * is never logged, stored with the meeting or sent to a panel.
 */
const MAX_ZONE_CHARS = 64;
const ZONE_FORM = /^[A-Z][A-Za-z0-9_+-]*(?:\/[A-Z][A-Za-z0-9_+-]*){1,2}$/u;

/** Whether the runtime takes this as a time zone. */
function known(name) {
  try {
    // Throws a RangeError for a name it does not know
    return new Intl.DateTimeFormat('en-US', { timeZone: name }).resolvedOptions().timeZone.length > 0;
  } catch {
    return false;
  }
}

/** Whether this is a time zone name: 'UTC', or a string of at most 64 characters in the form above that the runtime knows. */
function isTimeZone(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > MAX_ZONE_CHARS) return false;
  return value === 'UTC' || (ZONE_FORM.test(value) && known(value));
}

module.exports = { isTimeZone, MAX_ZONE_CHARS };
