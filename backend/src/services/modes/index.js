/**
 * Arlo's modes: what the live notes hold for one kind of meeting. A mode is
 * data (a profile), the same engine serves them all, and they exist only on a
 * deployment in demo mode (the route and the state check that, not this file).
 *
 * A profile:
 *   id        one of six fixed words
 *   label     what the picker shows
 *   notice    a fixed line shown under the notes, or null
 *   sections  the notes' parts, in order: { key, heading, kind, ask }
 *             kind 'text' is one paragraph, 'list' is plain lines
 *             ask is the one sentence the model is given for that part
 *
 * `ask` and `heading` are this deployment's own fixed words. Nothing a user
 * or a model wrote is ever part of a profile.
 */
const general = require('./general');
const sales = require('./sales');
const healthcare = require('./healthcare');
const interviewing = require('./interviewing');
const support = require('./support');
const legal = require('./legal');

const MAX_SECTIONS = 8;
const MAX_LABEL_CHARS = 40;
const MAX_HEADING_CHARS = 60;
const MAX_ASK_CHARS = 300;
const MAX_NOTICE_CHARS = 200;
const ID = /^[a-z]{1,20}$/;
const KEY = /^[a-z][A-Za-z]{0,29}$/;
const KINDS = new Set(['text', 'list']);

const isText = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;

/** null when the profile is well formed, otherwise a word for what is wrong. */
function checkProfile(profile) {
  if (profile === null || typeof profile !== 'object') return 'profile';
  if (typeof profile.id !== 'string' || !ID.test(profile.id)) return 'id';
  if (!isText(profile.label, MAX_LABEL_CHARS)) return 'label';
  if (profile.notice !== null && !isText(profile.notice, MAX_NOTICE_CHARS)) return 'notice';
  if (!Array.isArray(profile.sections) || profile.sections.length === 0 || profile.sections.length > MAX_SECTIONS) return 'sections';
  const keys = new Set();
  for (const section of profile.sections) {
    if (section === null || typeof section !== 'object') return 'section';
    if (typeof section.key !== 'string' || !KEY.test(section.key)) return 'key';
    if (keys.has(section.key)) return 'duplicate key';
    keys.add(section.key);
    if (!isText(section.heading, MAX_HEADING_CHARS)) return 'heading';
    if (!KINDS.has(section.kind)) return 'kind';
    if (!isText(section.ask, MAX_ASK_CHARS)) return 'ask';
  }
  return null;
}

const freeze = (profile) => Object.freeze({
  ...profile,
  sections: Object.freeze(profile.sections.map((section) => Object.freeze({ ...section }))),
});

const MODES = Object.freeze([general, sales, healthcare, interviewing, support, legal].map(freeze));
for (const profile of MODES) {
  const wrong = checkProfile(profile);
  if (wrong !== null) throw new Error(`Mode profile "${profile.id}" is not well formed: ${wrong}`);
}
const BY_ID = new Map(MODES.map((profile) => [profile.id, profile]));
const GENERAL = BY_ID.get('general');

const isModeId = (value) => typeof value === 'string' && BY_ID.has(value);
/** The profile of a mode; general for anything that is not a mode id. */
const profileOf = (id) => (isModeId(id) ? BY_ID.get(id) : GENERAL);
/** What a picker needs: ids and labels, nothing else. */
const MODE_LIST = Object.freeze(MODES.map(({ id, label }) => Object.freeze({ id, label })));

module.exports = {
  MODES, MODE_LIST, GENERAL, profileOf, isModeId, checkProfile, MAX_SECTIONS,
};
