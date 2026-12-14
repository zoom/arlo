const crypto = require('crypto');
const express = require('express');
const axios = require('axios');
const { userStore, tokenStore } = require('../lib/memoryStore');
const { encryptToken, decryptToken, generateToken, verifySessionToken } = require('../services/auth');
const {
  AppContextError,
  verifyMeetingAppContext,
  issueMeetingAccessToken,
  ACCESS_TOKEN_TTL_MS,
} = require('../services/zoomAppContext');
const { requireAuth, optionalAuth, devAuthBypass } = require('../middleware/auth');
const { displayNameFrom } = require('../lib/displayName');
const config = require('../config');
const deauthorized = require('../lib/deauthorized');
const oauthState = require('../services/oauthState');
const apiTokens = require('../lib/apiTokens');
const { createDeeplink } = require('../services/deeplink');
const { setRestoreCookie, clearRestoreCookie } = require('../services/sessionRestore');
const { forgetGithubUser } = require('../services/connectors/githubConnections');
const { forgetZoomUser } = require('../services/connectors');
const { getAiProvider } = require('../services/aiProvider');
const { MODE_LIST } = require('../services/modes');
const { logScopes } = require('../lib/scopeLog');

const router = express.Router();

// The meeting-access cookie's options, for setting it and for removing it
const MEETING_ACCESS_COOKIE = Object.freeze({ httpOnly: true, secure: config.secureCookies, sameSite: 'lax' });

// OAuth state is self-validating and the PKCE verifier is derived from it, so a
// server restart in the middle of a sign-in does not break it (services/oauthState.js).

/**
 * GET /api/auth/start
 * Initiate web-based OAuth by redirecting to Zoom's authorization page.
 * Used when installing from Marketplace or clicking "Install" on the landing page.
 */
router.get('/start', (req, res) => {
  try {
    // PKCE (S256), as in Zoom's own Zoom Apps sample: the verifier never leaves
    // the server and is sent with the token exchange, so an intercepted
    // authorization code is useless on its own. The state is valid for 5 minutes.
    const { state, codeVerifier } = oauthState.issue('web');
    const codeChallenge = crypto.createHash('sha256').update(codeVerifier).digest('base64url');

    const params = new URLSearchParams({
      response_type: 'code',
      client_id: config.zoomClientId,
      redirect_uri: config.redirectUri,
      code_challenge: codeChallenge,
      code_challenge_method: 'S256',
      state,
    });

    res.redirect(`${config.zoomOAuthUrl}/authorize?${params.toString()}`);
  } catch (error) {
    console.error('Error starting web OAuth:', error);
    res.redirect(`${config.publicUrl}/#/auth-error?error=server_error&message=${encodeURIComponent('Failed to start authentication')}`);
  }
});

/**
 * GET /api/auth/callback
 * Handle browser redirect from Zoom after OAuth consent.
 *
 * Two flows arrive here:
 * 1. Web OAuth (Marketplace install) — exchanges code with client_secret, redirects to frontend
 * 2. In-client PKCE OAuth (from zoomSdk.authorize()) — stores code for frontend to retrieve, shows close page
 */
router.get('/callback', async (req, res) => {
  try {
    const { code, state, error: oauthError } = req.query;

    // Handle OAuth denial or error from Zoom
    if (oauthError) {
      console.log('OAuth denied by user:', oauthError);
      return res.redirect(`${config.publicUrl}/#/auth-error?error=${encodeURIComponent(oauthError)}`);
    }

    if (!code) {
      return res.redirect(`${config.publicUrl}/#/auth-error?error=missing_code&message=${encodeURIComponent('No authorization code received')}`);
    }

    // A state names its own flow. An in-client sign-in (zoomSdk.authorize())
    // can come back through the browser: keep the code for the panel to pick up.
    const verifiedState = state ? oauthState.verify(state) : null;
    if (verifiedState?.kind === 'inclient') {
      console.log('In-client PKCE OAuth detected, holding code for the panel');
      // The code is exchanged by the POST callback, with the code_verifier
      oauthState.holdCode(state, code);

      // Return a page that tells the user to return to Zoom
      // and tries to close the window
      return res.send(`
        <!DOCTYPE html>
        <html>
        <head>
          <title>Authorization Complete</title>
          <style>
            body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                   display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0;
                   background: #f5f5f5; }
            .container { text-align: center; padding: 40px; background: white; border-radius: 12px; box-shadow: 0 2px 10px rgba(0,0,0,0.1); }
            h1 { color: #333; margin-bottom: 16px; }
            p { color: #666; }
          </style>
        </head>
        <body>
          <div class="container">
            <h1>✓ Authorization Complete</h1>
            <p>You can close this window and return to Zoom.</p>
            <p style="font-size: 14px; margin-top: 20px;">This window will close automatically...</p>
          </div>
          <script>
            // Try to close the window after a short delay
            setTimeout(function() {
              window.close();
            }, 1500);
          </script>
        </body>
        </html>
      `);
    }

    // Validate state for web OAuth if present (Marketplace installs may not include state)
    let webCodeVerifier = null;
    if (state) {
      const consumed = oauthState.consume(state, 'web');
      if (!consumed) {
        return res.redirect(`${config.publicUrl}/#/auth-error?error=invalid_state&message=${encodeURIComponent('This sign-in link has expired or was already used. Please start again.')}`);
      }
      webCodeVerifier = consumed.codeVerifier;
    }

    // Exchange code for tokens. A sign-in started here carries its PKCE
    // verifier; an install started from the Marketplace has none.
    const tokenResponse = await axios.post(
      `${config.zoomOAuthUrl}/token`,
      new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: config.redirectUri,
        ...(webCodeVerifier && { code_verifier: webCodeVerifier }),
      }),
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.zoomClientId}:${config.zoomClientSecret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );

    const { access_token, refresh_token, expires_in, scope } = tokenResponse.data;
    // Which scopes this authorization came with: names only (lib/scopeLog.js)
    logScopes('authorized', scope);

    // Get user info — try API first, fall back to JWT decoding
    let zoomUser;
    try {
      const userResponse = await axios.get(`${config.zoomApiUrl}/users/me`, {
        headers: { Authorization: `Bearer ${access_token}` },
      });
      zoomUser = userResponse.data;
    } catch (apiError) {
      const tokenPayload = JSON.parse(Buffer.from(access_token.split('.')[1], 'base64').toString());
      console.log('Falling back to JWT token payload for user info');
      zoomUser = {
        id: tokenPayload.uid,
        email: tokenPayload.email || `${tokenPayload.uid}@zoom.user`,
        first_name: tokenPayload.first_name || '',
        last_name: tokenPayload.last_name || '',
        pic_url: null,
      };
    }

    // Check if user already exists (for first-install detection)
    const isFirstInstall = !userStore.exists(zoomUser.id);

    // Create or update user (in-memory only - no persistent storage)
    // A fresh authorization lifts a lock left by an earlier deauthorization
    deauthorized.clear(zoomUser.id);
    const user = userStore.upsert(zoomUser.id, {
      email: zoomUser.email,
      // '' when Zoom gave no name (the token-payload fallback has none): never a blank
      displayName: displayNameFrom(zoomUser),
      avatarUrl: zoomUser.pic_url,
    });

    // Store encrypted tokens in memory (cleared on server restart)
    const expiresAt = new Date(Date.now() + expires_in * 1000);
    tokenStore.store(user.id, {
      accessToken: encryptToken(access_token),
      refreshToken: encryptToken(refresh_token),
      expiresAt,
      scopes: scope.split(' '),
    });

    // Generate session JWT (24 hours)
    const sessionToken = generateToken({
      userId: user.id,
      zoomUserId: user.zoomUserId,
      exp: Date.now() + 24 * 60 * 60 * 1000,
    });

    // Set session cookie (sameSite: lax required for cross-origin OAuth redirect)
    res.cookie('sessionToken', sessionToken, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'lax',
      maxAge: 24 * 60 * 60 * 1000,
    });
    // Lets the server rebuild this session after a restart (see services/sessionRestore.js)
    setRestoreCookie(res, { user, refreshToken: refresh_token, scopes: scope.split(' ') });

    // Redirect to frontend onboarding page
    // launch=1: the welcome page opens Arlo in the Zoom client right away
    const redirectUrl = isFirstInstall
      ? `${config.publicUrl}/#/welcome?first=true&launch=1`
      : `${config.publicUrl}/#/welcome?launch=1`;
    console.log(`Web OAuth success — redirecting to ${redirectUrl} (first install: ${isFirstInstall})`);
    res.redirect(redirectUrl);
  } catch (error) {
    console.error('Web OAuth callback error:', error.response?.data || error.message);
    const message = error.response?.data?.message || error.message || 'Authentication failed';
    res.redirect(`${config.publicUrl}/#/auth-error?error=token_exchange_failed&message=${encodeURIComponent(message)}`);
  }
});

/**
 * GET /api/auth/poll-code
 * Poll for authorization code after browser OAuth redirect (fallback for in-client OAuth)
 * Used when onAuthorized event doesn't fire but browser callback completed
 */
router.get('/poll-code', (req, res) => {
  const { state } = req.query;
  // OAuth codes must never be cached; clients poll until ready.
  res.set('Cache-Control', 'no-store');

  if (!state) {
    return res.status(400).json({ error: 'Missing state parameter' });
  }

  if (oauthState.verify(state)?.kind !== 'inclient') {
    return res.status(404).json({ error: 'State not found or expired', ready: false });
  }

  const code = oauthState.heldCode(state);
  if (!code) {
    // Code not yet received from browser callback
    return res.json({ ready: false });
  }

  // Code is ready - return it for the frontend to exchange
  console.log('Poll-code: returning code for pending OAuth state');
  return res.json({ ready: true, code });
});

/**
 * GET /api/auth/authorize
 * Generate PKCE challenge for in-client OAuth
 */
router.get('/authorize', (req, res) => {
  try {
    // Zoom's in-client authorize() only works with the "plain" PKCE method,
    // where the challenge is the verifier. The state is valid for 5 minutes.
    const { state, codeVerifier } = oauthState.issue('inclient');
    const codeChallenge = codeVerifier;

    res.json({
      codeChallenge,
      state,
      clientId: config.zoomClientId,
    });
  } catch (error) {
    console.error('Error generating PKCE:', error);
    res.status(500).json({ error: 'Failed to generate auth challenge' });
  }
});

/**
 * POST /api/auth/callback
 * Exchange authorization code for access token
 */
router.post('/callback', async (req, res) => {
  try {
    const { code, state } = req.body;

    if (!code || !state) {
      return res.status(400).json({ error: 'Missing code or state' });
    }

    // The state proves this sign-in was started here and yields its verifier
    const consumed = oauthState.consume(state, 'inclient');
    if (!consumed) {
      return res.status(400).json({ error: 'Invalid or expired state' });
    }

    const { codeVerifier } = consumed;
    oauthState.releaseCode(state);

    // Build token request params
    // NOTE: For in-client OAuth (PKCE flow), redirect_uri should NOT be included
    // The code was issued for PKCE exchange, not browser redirect
    const tokenParams = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      code_verifier: codeVerifier,
    });

    // Exchange code for token
    const tokenResponse = await axios.post(
      `${config.zoomOAuthUrl}/token`,
      tokenParams,
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.zoomClientId}:${config.zoomClientSecret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );

    const { access_token, refresh_token, expires_in, scope } = tokenResponse.data;
    // Which scopes this authorization came with: names only (lib/scopeLog.js)
    logScopes('authorized', scope);

    // Get user info — try API first, fall back to JWT decoding if scope is missing
    let zoomUser;
    try {
      const userResponse = await axios.get(`${config.zoomApiUrl}/users/me`, {
        headers: {
          Authorization: `Bearer ${access_token}`,
        },
      });
      zoomUser = userResponse.data;
    } catch (apiError) {
      // Decode the JWT access token to extract user ID when user:read scope is missing
      const tokenPayload = JSON.parse(Buffer.from(access_token.split('.')[1], 'base64').toString());
      console.log('Falling back to JWT token payload for user info');
      zoomUser = {
        id: tokenPayload.uid,
        email: tokenPayload.email || `${tokenPayload.uid}@zoom.user`,
        first_name: tokenPayload.first_name || '',
        last_name: tokenPayload.last_name || '',
        pic_url: null,
      };
    }

    // Create or update user (in-memory only - no persistent storage)
    // A fresh authorization lifts a lock left by an earlier deauthorization
    deauthorized.clear(zoomUser.id);
    const user = userStore.upsert(zoomUser.id, {
      email: zoomUser.email,
      // '' when Zoom gave no name (the token-payload fallback has none): never a blank
      displayName: displayNameFrom(zoomUser),
      avatarUrl: zoomUser.pic_url,
    });

    // Store encrypted tokens in memory (cleared on server restart)
    const expiresAt = new Date(Date.now() + expires_in * 1000);
    tokenStore.store(user.id, {
      accessToken: encryptToken(access_token),
      refreshToken: encryptToken(refresh_token),
      expiresAt,
      scopes: scope.split(' '),
    });

    // Generate JWT for session (24 hours)
    const sessionToken = generateToken({
      userId: user.id,
      zoomUserId: user.zoomUserId,
      exp: Date.now() + 24 * 60 * 60 * 1000, // 24 hours
    });

    // The session token stays in the httpOnly cookie. It is never returned to
    // page JavaScript; the WebSocket is authenticated by the same cookie.

    // Set httpOnly cookie for session management
    res.cookie('sessionToken', sessionToken, {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'lax',
      maxAge: 24 * 60 * 60 * 1000, // 24 hours
    });
    // Lets the server rebuild this session after a restart (see services/sessionRestore.js)
    setRestoreCookie(res, { user, refreshToken: refresh_token, scopes: scope.split(' ') });

    res.json({
      user: {
        id: user.id,
        zoomUserId: user.zoomUserId,
        email: user.email,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
      },
      expiresAt: expiresAt.toISOString(),
      // Include demo mode flag so frontend knows data isn't persisted
      demoMode: config.demoMode,
      // Whether a general question may be answered after a web search here
      webSearch: config.webSearchEnabled === true,
    });
  } catch (error) {
    console.error('OAuth callback error:', error.response?.data || error.message);
    res.status(500).json({ error: 'Authentication failed' });
  }
});

/**
 * GET /api/auth/me
 * Get current authenticated user
 */
router.get('/me', async (req, res) => {
  try {
    // Apply auth middleware
    await new Promise((resolve, reject) => {
      requireAuth(req, res, (err) => {
        if (err) return reject(err);
        devAuthBypass(req, res, resolve);
      });
    });

    const user = userStore.findById(req.user.id);

    if (!user) {
      // A valid session token for a user the server no longer holds (restarted,
      // and no usable restore cookie). The session is over: say so and remove
      // the dead cookies so the next load starts clean.
      res.clearCookie('sessionToken', { httpOnly: true, secure: config.secureCookies, sameSite: 'lax' });
      clearRestoreCookie(res);
      return res.status(401).json({ error: 'Unauthorized', message: 'Session expired' });
    }

    res.json({
      user: {
        id: user.id,
        zoomUserId: user.zoomUserId,
        email: user.email,
        displayName: user.displayName,
        avatarUrl: user.avatarUrl,
        createdAt: user.createdAt,
      },
      demoMode: config.demoMode,
      webSearch: config.webSearchEnabled === true,
    });
  } catch (error) {
    console.error('Get user error:', error);
    if (error.message === 'Unauthorized') {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    res.status(500).json({ error: 'Failed to get user' });
  }
});

/**
 * POST /api/auth/refresh
 * Refresh access token
 */
router.post('/refresh', async (req, res) => {
  try {
    // Apply auth middleware
    await new Promise((resolve, reject) => {
      requireAuth(req, res, (err) => {
        if (err) return reject(err);
        devAuthBypass(req, res, resolve);
      });
    });

    const userId = req.user.id;

    // Get user token from memory store
    const userToken = tokenStore.get(userId);

    if (!userToken) {
      return res.status(404).json({ error: 'No token found' });
    }

    // Check if token needs refresh (within 5 minutes of expiry)
    const needsRefresh = new Date(userToken.expiresAt).getTime() - Date.now() < 5 * 60 * 1000;

    if (!needsRefresh) {
      return res.json({ message: 'Token still valid', expiresAt: userToken.expiresAt });
    }

    // Decrypt refresh token
    const refreshToken = decryptToken(userToken.refreshToken);

    // Request new access token
    const tokenResponse = await axios.post(
      `${config.zoomOAuthUrl}/token`,
      new URLSearchParams({
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      }),
      {
        headers: {
          Authorization: `Basic ${Buffer.from(`${config.zoomClientId}:${config.zoomClientSecret}`).toString('base64')}`,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
      }
    );

    const { access_token, refresh_token: new_refresh_token, expires_in, scope } = tokenResponse.data;
    logScopes('refreshed', scope);

    // Update token in memory store
    const expiresAt = new Date(Date.now() + expires_in * 1000);
    tokenStore.update(userId, {
      accessToken: encryptToken(access_token),
      refreshToken: encryptToken(new_refresh_token),
      expiresAt,
      scopes: scope.split(' '),
    });
    // Zoom rotates the refresh token on use: keep the restore cookie current
    const refreshedUser = userStore.findById(userId);
    if (refreshedUser) {
      setRestoreCookie(res, { user: refreshedUser, refreshToken: new_refresh_token, scopes: scope.split(' ') });
    }

    res.json({
      message: 'Token refreshed',
      expiresAt: expiresAt.toISOString(),
    });
  } catch (error) {
    console.error('Token refresh error:', error.response?.data || error.message);
    if (error.message === 'Unauthorized') {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    res.status(500).json({ error: 'Failed to refresh token' });
  }
});

const PRIVACY_NOTICE = 'Arlo keeps this meeting\'s transcript and notes in memory while the meeting is running, and they are deleted when the meeting ends. Nothing is written to disk or kept between meetings.';
// Added where Zoom AI Services write the notes: who is sent the transcript
const PRIVACY_NOTICE_ZOOM_AI = 'Notes and summaries are written by Zoom AI Services from the transcript, or by OpenRouter when the person who brought Arlo in chooses it for the meeting. Questions to Arlo, and the classic dashboard\'s AI features, send transcript text to OpenRouter.';
// Added where Arlo can look up past meetings (ZOOM_MCP_ENABLED): what leaves Zoom for the model that answers
const PRIVACY_NOTICE_PAST_MEETINGS = 'When someone who brought Arlo in asks about their earlier Zoom meetings, what Zoom returns about them (topics, times and Zoom\'s summaries) is sent to OpenRouter to write the answer, and is not kept.';

/**
 * GET /api/auth/settings
 * Return public server settings/feature flags (no auth required). The one
 * thing that is not public is the deployment's GitHub repository (it can be
 * a private one): only a request with a valid session gets it, anyone else null.
 */
router.get('/settings', optionalAuth, (req, res) => {
  // What is answered depends on the session: never from a cache
  res.set('Cache-Control', 'no-store');
  const signedIn = req.user !== undefined && req.user !== null && typeof req.user.id === 'string';
  res.json({
    // In demo mode, no data is persisted
    demoMode: config.demoMode,
    // Whether a general question to Arlo may be answered after a web search on
    // this deployment (WEB_SEARCH_ENABLED and an OpenRouter key). For everyone:
    // a flag, nothing of the key or the engine
    webSearch: config.webSearchEnabled === true,
    meetingPersistenceEnabled: false, // Always false in demo mode - no data stored
    // Features available in demo mode
    features: {
      liveTranscription: true,      // Works - real-time only
      realtimeAISuggestions: true,  // Works - in-memory only
      demoData: true,               // Works - sample data for demos
      meetingHistory: false,        // Disabled - requires database
      search: false,                // Disabled - requires database
      upcomingMeetings: false,      // Disabled - requires database
      autoOpen: false,              // Disabled - requires database
      aiChat: false,                // Disabled - requires database
      autoStart: config.autoStartRtms, // AUTO_START_RTMS=true; off by default
      ownStream: config.ownStream,     // On by default; ALLOW_OWN_ARLO_STREAM=false hides it
      // The deployment's GitHub repository (GITHUB_DEFAULT_REPO, "owner/name"),
      // or null: the panel opens an issue only at exactly
      // https://github.com/ + this + /issues/ + the number. Signed-in only
      github: { repo: signedIn ? config.githubRepo : null },
      // Whether Arlo can save a meeting's notes as a Zoom Doc on this
      // deployment (ZOOM_MCP_ENABLED). For everyone: nothing secret
      zoomDocs: { enabled: config.zoomMcpEnabled === true },
      // Who writes the live notes and summaries on this deployment: 'zoom'
      // (Zoom AI Services, ZOOM_AI_SERVICES_KEY is set) or 'openrouter'.
      // Asked of the one place that decides it (services/aiProvider.js).
      // For everyone: nothing secret, and never anything of the key
      ai: { provider: getAiProvider().providerFor('notes') },
      // The kinds of meeting to choose from (services/modes), in demo mode
      // only: ids and labels, the deployment's own fixed words. For everyone,
      // so the home page can offer them before there is a meeting
      ...(config.demoMode === true && { modes: MODE_LIST }),
    },
    privacyNotice: [
      PRIVACY_NOTICE,
      ...(getAiProvider().providerFor('notes') === 'zoom' ? [PRIVACY_NOTICE_ZOOM_AI] : []),
      ...(config.zoomMcpEnabled === true ? [PRIVACY_NOTICE_PAST_MEETINGS] : []),
    ].join(' '),
  });
});

/**
 * POST /api/auth/logout
 * Logout user (revoke token)
 */
router.post('/logout', async (req, res) => {
  try {
    // Apply auth middleware
    await new Promise((resolve, reject) => {
      requireAuth(req, res, (err) => {
        if (err) return reject(err);
        devAuthBypass(req, res, resolve);
      });
    });

    // Their MCP client for Zoom was made with their token: closed and
    // forgotten (not waited for; nothing when none was ever made)
    forgetZoomUser(req.user.id);
    // Delete user tokens from memory, and revoke their API tokens
    tokenStore.delete(req.user.id);
    apiTokens.revokeAllFor(req.user.id);
    // Their GitHub connection goes with the session (and a connect flow they
    // had started). GitHub is asked to delete the grant too, which is not
    // waited for: signing out never hangs on GitHub
    forgetGithubUser(req.user.id);

    // Their open panels stop being theirs now: the sockets are closed, and a
    // panel that reconnects comes back as a guest.
    // Required here: the socket server's neighbours require this module
    // eslint-disable-next-line global-require
    require('../services/websocket').disconnectUser(req.user.id, 'Signed out');
    // That it happened, never who
    console.log('User signed out: session ended, sockets closed');

    // Clear the session cookies, and the meeting-access cookie with them: it
    // was issued to the signed-in user. Same options as when each was set.
    res.clearCookie('sessionToken', {
      httpOnly: true,
      secure: config.secureCookies,
      sameSite: 'lax',
    });
    clearRestoreCookie(res);
    res.clearCookie('meetingAccess', MEETING_ACCESS_COOKIE);

    res.json({ message: 'Logged out successfully' });
  } catch (error) {
    console.error('Logout error:', error);
    if (error.message === 'Unauthorized') {
      return res.status(401).json({ error: 'Unauthorized' });
    }
    res.status(500).json({ error: 'Failed to logout' });
  }
});

/**
 * POST /api/auth/deeplink
 * A link that opens the Zoom client straight into Arlo, for the signed-in user.
 * Generated on demand; never cached or logged. See services/deeplink.js.
 */
router.post('/deeplink', requireAuth, async (req, res) => {
  const before = tokenStore.get(req.user.id)?.refreshToken;
  const result = await createDeeplink(req.user.id);

  // Zoom rotates the refresh token when it is used. Keep the restore cookie
  // current, or a later server restart would bring back a dead token.
  const after = tokenStore.get(req.user.id);
  const user = userStore.findById(req.user.id);
  if (user && after?.refreshToken && after.refreshToken !== before) {
    setRestoreCookie(res, { user, refreshToken: decryptToken(after.refreshToken), scopes: after.scopes });
  }

  res.set('Cache-Control', 'no-store');
  res.json(result);
});

/**
 * POST /api/auth/meeting-access
 * Body: { appContext } — the token from zoomSdk.getAppContext().
 *
 * Proves the caller has Arlo open inside a specific meeting (works for guests,
 * no OAuth needed) and sets an httpOnly `meetingAccess` cookie that the
 * WebSocket server uses to scope the connection to that meeting only.
 */
router.post('/meeting-access', (req, res) => {
  const appContext = req.body?.appContext;
  let verified;
  try {
    verified = verifyMeetingAppContext(appContext);
  } catch (error) {
    if (error instanceof AppContextError) {
      console.warn('Meeting access denied:', error.message);
      return res.status(403).json({ error: 'Could not verify your meeting', reason: error.message });
    }
    console.error('Meeting access error:', error.message);
    return res.status(500).json({ error: 'Could not verify your meeting' });
  }

  // Link the signed-in Arlo user, if any, so per-user features keep working.
  let userId = null;
  const sessionToken = req.cookies?.sessionToken;
  if (sessionToken) {
    try {
      userId = verifySessionToken(sessionToken).userId;
    } catch {
      userId = null;
    }
  }

  const token = issueMeetingAccessToken({
    meetingId: verified.meetingId,
    zoomUserId: verified.zoomUserId,
    userId,
  });
  res.cookie('meetingAccess', token, { ...MEETING_ACCESS_COOKIE, maxAge: ACCESS_TOKEN_TTL_MS });

  res.json({
    verified: true,
    meetingId: verified.meetingId,
    isGuest: !userId,
    expiresInMs: ACCESS_TOKEN_TTL_MS,
  });
});

module.exports = router;
