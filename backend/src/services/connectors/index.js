/**
 * Arlo's connectors: named sets of tools that act outside the meeting, as the
 * person who connected their own account. GitHub is the first one.
 *
 * A connector exists only when the deployment configured it. For GitHub that
 * is the GitHub App a user connects through (GITHUB_APP_CLIENT_ID,
 * GITHUB_APP_CLIENT_SECRET) and GITHUB_DEFAULT_REPO, all three; the
 * repository alone is enough for "open issue 42" (services/agent/tools.js),
 * which calls nothing.
 *
 * There is no token of the deployment's. Each call runs with the token of one
 * user, taken from the connection store for that call
 * (services/connectors/githubConnections.js) and sent to api.github.com
 * (services/connectors/githubRest.js). It goes nowhere else.
 *
 * Zoom is the second (services/connectors/zoom.js): "save the notes as a
 * Zoom Doc", through Zoom's MCP server, as one user with the Zoom access
 * token Arlo holds for them from its own sign-in. It exists only with
 * ZOOM_MCP_ENABLED=true. Its MCP clients are a pool, one per user
 * (mcpPool.js over mcpClient.js), made the first time something is saved and
 * once per process: a deployment with the flag off, or where nobody saves
 * notes, never loads the MCP SDK. GitHub is called through its REST API.
 */

const { createGithubConnector } = require('./github');
const { createGithubRest } = require('./githubRest');

/** Whether the GitHub connector is configured, and for which repository. Never a secret. */
function githubStatus(config) {
  const configured = Boolean(config && config.githubAppClientId && config.githubAppClientSecret && config.githubRepo);
  return { configured, repo: configured ? config.githubRepo : null };
}

/**
 * The GitHub connector for this configuration, or null when it is not
 * configured. `connections`: the per-user store; the running server's when
 * not given, asked for at the time of each call (tests put another in place).
 */
function createGithub({
  config, fetch, timeoutMs, connections,
} = {}) {
  if (!githubStatus(config).configured) return null;
  // eslint-disable-next-line global-require
  const store = () => connections || require('./githubConnections').getGithubConnections();
  return createGithubConnector({
    rest: createGithubRest({ ...(fetch === undefined ? {} : { fetch }), ...(timeoutMs === undefined ? {} : { timeoutMs }) }),
    connections: {
      getAccessToken: (userId) => store().getAccessToken(userId),
      refreshAccessToken: (userId, refused) => store().refreshAccessToken(userId, refused),
      drop: (userId) => store().drop(userId),
      status: (userId) => store().status(userId),
    },
    defaultRepo: config.githubRepo,
  });
}

let github; // undefined until asked for; null when not configured

/** The deployment's GitHub connector (one per process), or null when it is not configured. */
function getGithubConnector() {
  if (github === undefined) {
    // eslint-disable-next-line global-require
    github = createGithub({ config: require('../../config') });
  }
  return github;
}

/** Tests: put another connector in place, or none (undefined: built again from the configuration). */
function _setForTests(replacement) {
  github = replacement;
}

// --- Zoom ------------------------------------------------------------------------------

let zoom; // undefined until asked for; null when the deployment has it off
let zoomPool = null; // made with the first call that needs it, and only then

/** The pool of MCP clients for Zoom, one per signed-in user. Made once per process. */
function getZoomPool() {
  if (zoomPool === null) {
    /* eslint-disable global-require */
    const { createMcpPool } = require('./mcpPool');
    const { ZOOM_MCP_URL } = require('./zoomConfig');
    const { getAccessToken } = require('../zoomApi');
    /* eslint-enable global-require */
    zoomPool = createMcpPool({ url: ZOOM_MCP_URL, tokenFor: getAccessToken });
  }
  return zoomPool;
}

/** The deployment's Zoom connector (one per process), or null when ZOOM_MCP_ENABLED is not on. */
function getZoomConnector() {
  if (zoom === undefined) {
    /* eslint-disable global-require */
    const config = require('../../config');
    if (config.zoomMcpEnabled !== true) {
      zoom = null;
    } else {
      const { createZoomConnector } = require('./zoom');
      const { tokenStore } = require('../../lib/memoryStore');
      zoom = createZoomConnector({
        pool: getZoomPool,
        scopesOf: (userId) => {
          const stored = tokenStore.get(userId);
          return stored ? stored.scopes : null;
        },
      });
    }
    /* eslint-enable global-require */
  }
  return zoom;
}

/**
 * What a user's Settings show about Zoom: { available, docs, meetings }.
 * `available`: the deployment has it on. `docs`: this user's stored Zoom
 * scopes include the one saving a document needs. `meetings`: they include
 * the two that looking up past meetings and their summaries needs. Never a scope list, never a token.
 */
function zoomStatusFor(userId) {
  const connector = getZoomConnector();
  return {
    available: connector !== null,
    docs: connector !== null && connector.hasDocsAccess(userId) === true,
    // Both reads of past meetings: the search, and a meeting's summary
    meetings: connector !== null && connector.hasMeetingsAccess(userId, 'zoom_meeting_summary') === true,
  };
}

/**
 * A user signed out or removed the app: their MCP client is closed and
 * forgotten (it was made with their token). Nothing when no pool was ever
 * made. Not waited for, and never throws or rejects.
 */
function forgetZoomUser(userId) {
  if (zoomPool === null) return;
  try {
    Promise.resolve(zoomPool.close(userId)).catch(() => {});
  } catch {
    // A client that cannot be closed is let go of all the same
  }
}

/** Tests: put another Zoom connector and pool in place, or none (undefined: built again from the configuration). */
function _setZoomForTests(replacement, pool = null) {
  zoom = replacement;
  zoomPool = pool;
}

module.exports = {
  githubStatus, createGithub, getGithubConnector, _setForTests,
  getZoomConnector, zoomStatusFor, forgetZoomUser, _setZoomForTests,
};
