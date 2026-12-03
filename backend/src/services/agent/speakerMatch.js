/**
 * Which of the meeting's owners said a transcript line, if any.
 *
 * The line's speaker id (RTMS) is compared with the participant id each
 * owner's panel reported for this meeting (POST …/arlo/identity, the Apps
 * SDK's `participantId`; kept with the meeting and deleted with it). Exact
 * equality after trimming, and only when exactly one person reported that id.
 * Measured 2026-12-02 (GET …/arlo/identity-check): 26 of 26 lines of an
 * owner carried their `participantId`, none their `participantUUID`.
 *
 * A name is never used: anyone can rename themselves in a meeting. The id is
 * the panel's own word (only an owner's panel may report one), and it says
 * whose microphone it was, not who stood at it.
 *
 * The answer is an Arlo user id or null. Whether that person is still an
 * owner, and what their voice may then do without the approval sheet, is the
 * agent's to decide (services/agent/agent.js).
 */
const MAX_ID_CHARS = 200;

function createSpeakerMatch({ store } = {}) {
  /** (meetingId, { speakerId, speakerLabel }) -> Arlo user id | null. Never throws. */
  return function speakerOwnerId(meetingId, speaker) {
    if (speaker === null || typeof speaker !== 'object' || typeof speaker.speakerId !== 'string') return null;
    const speakerId = speaker.speakerId.trim();
    // 'unknown' is what the store writes for a line without a speaker id
    if (speakerId.length === 0 || speakerId.length > MAX_ID_CHARS || speakerId === 'unknown') return null;
    try {
      const userId = store.ownerOfParticipantId(meetingId, speakerId);
      return typeof userId === 'string' && userId.length > 0 ? userId : null;
    } catch {
      return null;
    }
  };
}

module.exports = { createSpeakerMatch };
