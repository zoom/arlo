/**
 * This panel's time zone as the browser names it ("America/Denver"), sent
 * with a question and with what the panel can do, so "next Monday" in an
 * answer is this person's Monday. The server checks the name against the
 * zones it knows and drops any other. Nothing here is shown, kept or logged.
 */
const MAX_TIME_ZONE_CHARS = 64;

/** The zone's name, or null when the browser cannot say or names none. */
export function panelTimeZone() {
  try {
    const zone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.length > 0 && zone.length <= MAX_TIME_ZONE_CHARS ? zone : null;
  } catch {
    return null;
  }
}
