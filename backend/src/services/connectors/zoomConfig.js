/**
 * Where Zoom's remote MCP server is, and the one Zoom scope Arlo needs there.
 *
 * A user's Zoom access token is sent to this URL and to no other
 * (services/connectors/mcpPool.js makes one client per user for it). Seen
 * working on 2026-11-29 with a user's token from Arlo's own sign-in.
 */
const ZOOM_MCP_URL = 'https://mcp.zoom.us/mcp/zoom/streamable';

// The Zoom scope `create_new_file_with_markdown` needs on the user's token;
// without it Zoom answers a bare HTTP 403
const ZOOM_DOCS_SCOPE = 'docs:write:import';

module.exports = { ZOOM_MCP_URL, ZOOM_DOCS_SCOPE };
