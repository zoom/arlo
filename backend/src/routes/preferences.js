/**
 * Preferences Routes - Demo Mode
 *
 * SECURITY: Preferences are stored in memory only.
 * They persist during the session but are cleared on server restart, but for
 * "Act on my voice" turned off, which travels in the encrypted restore cookie.
 */
const express = require('express');
const router = express.Router();
const { userStore } = require('../lib/memoryStore');
const { requireAuth } = require('../middleware/auth');
const { renewRestoreCookie } = require('../services/sessionRestore');

/**
 * GET /api/preferences
 * Return user preferences from memory
 */
router.get('/', requireAuth, async (req, res) => {
  try {
    const preferences = userStore.getPreferences(req.user.id);
    res.json(preferences);
  } catch (error) {
    console.error('Error fetching preferences:', error);
    res.status(500).json({ error: 'Failed to fetch preferences' });
  }
});

/**
 * PUT /api/preferences
 * Update user preferences (stored in memory only)
 */
router.put('/', requireAuth, async (req, res) => {
  try {
    const body = req.body !== null && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
    // "Act on my voice without asking first" (Settings): what an owner's
    // spoken request may run without the approval sheet depends on it
    // (services/agent/agent.js), so it is true or false and nothing else
    if (Object.prototype.hasOwnProperty.call(body, 'actOnVoice') && typeof body.actOnVoice !== 'boolean') {
      return res.status(400).json({ error: 'Invalid request', message: 'actOnVoice must be true or false' });
    }
    const existing = userStore.getPreferences(req.user.id);
    const merged = { ...existing, ...body };

    userStore.updatePreferences(req.user.id, merged);
    // Turned off, it stays off through a server restart: the choice goes into the restore cookie
    if (Object.prototype.hasOwnProperty.call(body, 'actOnVoice')) {
      const user = userStore.findById(req.user.id);
      if (user) renewRestoreCookie(req, res, user);
    }

    res.json(merged);
  } catch (error) {
    console.error('Error updating preferences:', error);
    res.status(500).json({ error: 'Failed to update preferences' });
  }
});

module.exports = router;
