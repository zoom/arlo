/**
 * The kinds of meeting (modes) a server offers, as the panel reads them. The
 * list comes from the server (the meeting's state, or the public settings):
 * untrusted input, rebuilt here from the known fields.
 */
export const MODE_ID = /^[a-z]{1,20}$/;
const MAX_MODES = 12;
const MAX_MODE_LABEL_CHARS = 40;

/**
 * [{ id, label }] from what the server sent. A list with anything in it that
 * is not a mode is no list: [].
 */
export function readModeList(value) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MODES) return [];
  const modes = [];
  for (const one of value) {
    if (one === null || typeof one !== 'object' || typeof one.id !== 'string' || !MODE_ID.test(one.id)) return [];
    if (typeof one.label !== 'string' || one.label.trim().length === 0 || one.label.length > MAX_MODE_LABEL_CHARS) return [];
    if (modes.some((mode) => mode.id === one.id)) return [];
    modes.push({ id: one.id, label: one.label.trim() });
  }
  return modes;
}
