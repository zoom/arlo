/**
 * The switch on the Settings screen: a checkbox drawn as a track and a thumb.
 * Every other prop goes to the checkbox itself (`id`, `checked`, `onChange`,
 * `disabled`), so a `<label htmlFor>` beside it names it as before.
 */
export default function SettingsToggle({ small = false, ...input }) {
  return (
    <label className={small ? 'settings-toggle settings-toggle-sm' : 'settings-toggle'}>
      <input type="checkbox" {...input} />
      <span className="settings-toggle-track" />
      <span className="settings-toggle-thumb" />
    </label>
  );
}
