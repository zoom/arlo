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
 *
 * A meeting that is over for this panel (it ended, or this person left it) has
 * no mode to set any more, though its notes may still be on screen with the
 * owner's state: it counts as no meeting here. A choice is then kept on the
 * device only, nothing is asked of the server, and `current` is the device's.
 */
export default function useExperience() {
  const { modes: offered } = useServerSettings();
  const { mode: heldMode, modes: meetingModes, setMode, meetingOver } = useArlo();
  const meetingMode = meetingOver ? null : heldMode;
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
