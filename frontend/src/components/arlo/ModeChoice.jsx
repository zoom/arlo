import React, { useId } from 'react';

/**
 * The kind of meeting Arlo is set up for: one of the modes the server offers
 * (demo mode only), as one radio group. Labels are the server's fixed words.
 * `onChange(id)`. Nothing is rendered without a list. `label` names the group
 * ("Experience" in the home page's switcher).
 * `zoomWrites`: Zoom AI Services write this meeting's notes, so a kind's own
 * sections do not apply; said under the choice when another kind than the
 * general one is chosen.
 */
export default function ModeChoice({
  value, modes, onChange, disabled = false, zoomWrites = false, label = 'Kind of meeting',
}) {
  const groupId = useId();
  if (!Array.isArray(modes) || modes.length === 0) return null;
  return (
    <div className="arlo-choice" role="radiogroup" aria-labelledby={`${groupId}-label`}>
      <span className="arlo-choice-label" id={`${groupId}-label`}>{label}</span>
      <div className="arlo-choice-options">
        {modes.map((mode) => (
          <label key={mode.id} className="arlo-choice-option">
            <input
              type="radio"
              name={`${groupId}-mode`}
              value={mode.id}
              checked={value === mode.id}
              disabled={disabled}
              onChange={() => onChange(mode.id)}
            />
            <span>{mode.label}</span>
          </label>
        ))}
      </div>
      {zoomWrites && value !== 'general' && (
        <p className="arlo-choice-hint">
          Zoom AI Services write this meeting&apos;s notes, in their usual shape. For this kind of meeting&apos;s notes, turn off &quot;Notes by Zoom AI Services&quot; in Settings.
        </p>
      )}
    </div>
  );
}
