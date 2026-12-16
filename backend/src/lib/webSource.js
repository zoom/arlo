/**
 * A source of an answer that came from a web search, as Arlo may show one:
 * the host name of the page ("reuters.com") and nothing else of its address.
 *
 * The address comes from OpenRouter's response, which carries what a search
 * engine found on pages anyone can write: it is untrusted. A link is never
 * kept, shown or posted. Of an address only the host is taken, and only when:
 *   - the address is at most 2000 characters and parses as one of the web
 *     (http or https), with nobody signed in to it ("user:pass@");
 *   - the host, in lower case and without a leading "www.", is two or more
 *     labels of a-z, 0-9 and "-" (none starting or ending with "-"), at most
 *     100 characters together, and its last label has a letter: a name
 *     someone can read, never an IP address, "localhost" or a single label.
 * Anything else is no source: dropped, never cleaned up into one.
 *
 * The same check is made again by whoever passes a host name on
 * (services/agent/agent.js, and the panel before it shows one): no layer
 * trusts the one below it.
 */
const MAX_SOURCES = 3;
const MAX_HOST_CHARS = 100;
const MAX_URL_CHARS = 2000;
// How many entries of a list are looked at for those three: a long list is not read to its end
const MAX_SOURCES_READ = 50;
const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]*[a-z0-9])?';
const HOST_FORM = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})+$`);
const LAST_LABEL_HAS_LETTER = /\.[a-z0-9-]*[a-z][a-z0-9-]*$/;

/** Whether this is a host name as Arlo shows one (the form above). */
function isSourceHost(value) {
  return typeof value === 'string' && value.length <= MAX_HOST_CHARS && HOST_FORM.test(value) && LAST_LABEL_HAS_LETTER.test(value);
}

/** The host name of a web address, or null when it is not one Arlo shows. Never throws. */
function sourceHost(url) {
  if (typeof url !== 'string' || url.length === 0 || url.length > MAX_URL_CHARS) return null;
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  if (parsed.username !== '' || parsed.password !== '') return null;
  const host = parsed.hostname.toLowerCase().replace(/^www\./, '');
  return isSourceHost(host) ? host : null;
}

/**
 * The host names of a list, each once, the first MAX_SOURCES: only entries
 * that are host names already (isSourceHost). Anything that is not an array
 * gives none. Never throws.
 */
function readSourceHosts(list) {
  const hosts = [];
  if (!Array.isArray(list)) return hosts;
  for (const one of list.slice(0, MAX_SOURCES_READ)) {
    if (hosts.length >= MAX_SOURCES) break;
    if (isSourceHost(one) && !hosts.includes(one)) hosts.push(one);
  }
  return hosts;
}

module.exports = {
  sourceHost, isSourceHost, readSourceHosts, MAX_SOURCES, MAX_SOURCES_READ,
};
