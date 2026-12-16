/**
 * Meetings Routes
 *
 * What the server holds in memory for one meeting while it runs (the
 * transcript and the timeline), for the panels the server placed in it.
 * Nothing is persisted: there is no list of meetings and no stored meeting.
 */
const express = require('express');
const { requireAuth, requireMeetingAccess, devAuthBypass } = require('../middleware/auth');
const config = require('../config');
const { getMeetingStore } = require('../storage');

const router = express.Router();

router.use(devAuthBypass);

/**
 * PATCH /api/meetings/by-zoom-id/:zoomMeetingId/topic
 * Update meeting title - Accepts but doesn't persist in demo mode
 */
router.patch('/by-zoom-id/:zoomMeetingId/topic', requireAuth, requireMeetingAccess, async (req, res) => {
  // Accept the request but explain it won't be persisted
  return res.json({
    updated: false,
    demoMode: true,
    message: 'Meeting titles are not persisted in demo mode.',
  });
});

/**
 * GET /api/meetings/by-zoom-id/:zoomMeetingId
 * Get meeting details by Zoom ID - Demo mode response
 */
router.get('/by-zoom-id/:zoomMeetingId', requireMeetingAccess, async (req, res) => {
  return res.json({
    meeting: null,
    demoMode: true,
    pending: false,
    message: 'Meeting details are not stored in demo mode. Live transcription works in real-time via WebSocket.',
  });
});

/**
 * GET /api/meetings/by-zoom-id/:zoomMeetingId/transcript
 * What has been said in this meeting so far, for a panel that opened late or
 * reconnected. Only for someone verified to be in that meeting. Empty once the
 * meeting's data has been flushed.
 */
router.get('/by-zoom-id/:zoomMeetingId/transcript', requireMeetingAccess, async (req, res) => {
  // Meeting content must not outlive the meeting in a browser or proxy cache
  res.set('Cache-Control', 'no-store');
  return res.json({
    segments: getMeetingStore().listSegments(req.params.zoomMeetingId),
    meetingDbId: null,
    demoMode: config.demoMode,
  });
});

/**
 * GET /api/meetings/by-zoom-id/:zoomMeetingId/participant-events
 * This meeting's timeline so far (joins, leaves, transcription started/stopped).
 */
router.get('/by-zoom-id/:zoomMeetingId/participant-events', requireMeetingAccess, async (req, res) => {
  // Meeting content must not outlive the meeting in a browser or proxy cache
  res.set('Cache-Control', 'no-store');
  return res.json({
    events: getMeetingStore().listEvents(req.params.zoomMeetingId),
    demoMode: config.demoMode,
  });
});

module.exports = router;
