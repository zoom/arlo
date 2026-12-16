/**
 * Shape checks for what comes from outside (a request body, a model's answer,
 * what Zoom or GitHub sent). One definition, so the check cannot differ
 * between two files.
 */

/** An object that is not null and not an array. */
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

module.exports = { isPlainObject };
