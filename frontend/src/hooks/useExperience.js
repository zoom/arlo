import { useCallback } from 'react';
import { useArlo } from '../contexts/ArloContext';
import { useServerSettings } from '../contexts/ServerSettingsContext';
import { rememberMode, useSavedMode } from '../lib/savedMode';

/**
 * The experience (kind of meeting, a mode) this person has Arlo set up for,
 * in demo mode: what the home page and the logo's switcher show and change.
 *
 * `modes`: the ones to choose from ([] where the deployment offers none).
 * `current`: for an owner in a meeting, the meeting's own mode (the server's
 * word); otherwise the last choice on this device while it is still offered,
 * otherwise 'general'. null without modes.
 * `choose(id)`: remembers the choice on this device and, for an owner in a
 * meeting, sets the meeting's mode. Resolves false when the server did not
 * take it (the device's choice is then left as it was).
 */
export default function useExperience() {
  const { modes: offered } = useServerSettings();
  const { mode: meetingMode, modes: meetingModes, setMode } = useArlo();
  const saved = useSavedMode();
  const modes = meetingModes.length > 0 ? meetingModes : offered;
  const has = (id) => modes.some((one) => one.id === id);
  let current = null;
  if (modes.length > 0) {
    if (meetingMode !== null && has(meetingMode)) current = meetingMode;
    else current = has(saved) ? saved : 'general';
  }
  const choose = useCallback(async (id) => {
    if (!modes.some((one) => one.id === id)) return false;
    if (meetingMode !== null) {
      if (id !== meetingMode && !(await setMode(id))) return false;
    }
    rememberMode(id);
    return true;
  }, [modes, meetingMode, setMode]);
  return { modes, current, label: modes.find((one) => one.id === current)?.label ?? null, choose };
}
