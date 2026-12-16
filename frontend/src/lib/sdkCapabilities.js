/**
 * Which Zoom Apps SDK APIs the panel asks for, and how it finds out which of
 * them this Zoom client and this Marketplace app will give it.
 *
 * `zoomSdk.config({ capabilities })` can refuse the whole request when one name
 * in it is not available: an older client, or an app whose Marketplace page
 * does not list that API (a published app whose new version is still in
 * review). It can also accept the request and name what it lacks in the
 * answer's `unsupportedApis`. Zoom's reference says only that the capabilities
 * should be the ones added on the Marketplace page, not which of the two
 * happens, so the panel is built for both:
 *
 *   1. Everything is asked for once. Accepted: done, one call.
 *   2. Refused: the set this panel was given last time is asked for, when it
 *      remembers one. Accepted: done, two calls.
 *   3. Otherwise the base set is asked for alone. Refused: the panel cannot
 *      run, and that error is thrown.
 *   4. The groups below are added back, halving the list wherever Zoom
 *      refuses, so a refused group costs only itself and not its neighbours.
 *
 * A group is the APIs that are of no use without each other. Nothing here
 * decides what the panel offers: ZoomSdkContext reads the accepted names (and
 * `unsupportedApis`) and switches each feature on or off.
 */

/** Without these the panel cannot sign in or know its meeting. All were on the app before 2026-11. */
export const BASE_CAPABILITIES = Object.freeze([
  'getAppContext', // signed context the backend verifies to grant meeting-scoped transcript access
  'getMeetingContext',
  'getMeetingUUID',
  'getRunningContext',
  'getUserContext',
  'authorize',
  'onAuthorized',
  'promptAuthorize',
  'callZoomApi', // an SDK method, not a Marketplace API
]);

/**
 * Everything else, in groups. Only what is called is asked for, with one
 * exception: the last group, kept from before and called nowhere.
 * Minimum desktop clients are in docs/reference/setup.md.
 */
export const CAPABILITY_GROUPS = Object.freeze([
  // Into and out of a meeting, and guest to signed in. Without them the panel asks Zoom on a timer
  ['onRunningContextChange'],
  ['onMyUserContextChange'],
  ['showNotification'],
  ['sendMessageToChat'],
  ['openUrl'],
  // Finding a person to mute or unmute
  ['getMeetingParticipants'],
  ['sendAppInvitationToAllParticipants'],
  // The notes opened for everyone (lib/collaborate.js)
  ['startCollaborate'],
  ['endCollaborate'],
  ['leaveCollaborate'],
  ['onCollaborateChange'],
  // The stream. The four calls go through callZoomApi where the status pair is missing
  ['startRTMS', 'stopRTMS'],
  ['pauseRTMS', 'resumeRTMS'],
  ['getRTMSStatus', 'onRTMSStatusChange'],
  // Arlo's status in Zoom's meeting window: never set where it cannot be taken down
  ['setDynamicIndicator', 'removeDynamicIndicator'],
  ['extendDynamicIndicator'],
  ['getWaitingRoomParticipants', 'admitParticipantFromWaitingRoom'],
  ['toggleParticipantMediaAudio'],
  ['setEmojiReaction'],
  ['promptShareScreen'],
  // Arlo's own view shared as a screen, and this person's own screen share
  ['shareApp'],
  ['onShareApp'],
  ['stopShareScreen'],
  ['onShareScreen'],
  // Rooms are created only where they can be opened
  ['createBreakoutRooms', 'openBreakoutRooms'],
  ['closeBreakoutRooms'],
  // Asked for since before 2026-11 and called nowhere in the panel. One group,
  // so an app that does not list them loses nothing else
  ['onMessage', 'postMessage', 'sendAppInvitation', 'showAppInvitationDialog', 'onSendAppInvitation', 'joinCollaborate', 'runRenderingContext'],
]);

export const ALL_CAPABILITIES = Object.freeze([...BASE_CAPABILITIES, ...CAPABILITY_GROUPS.flat()]);

const KNOWN = new Set(ALL_CAPABILITIES);
const inOrder = (names) => {
  const wanted = new Set(names);
  return ALL_CAPABILITIES.filter((name) => wanted.has(name));
};

const STORAGE_KEY = 'arlo-sdk-capabilities';
/** A remembered set is tried for this long; after it the groups are asked for again. */
export const REMEMBER_MS = 6 * 60 * 60 * 1000;

/**
 * The set Zoom gave this panel last time, kept in the webview's localStorage:
 * API names of the list above and a time, nothing of a person or a meeting.
 * A webview without storage remembers nothing, and every step still works.
 */
export function rememberedCapabilities(storage, now = Date.now()) {
  return {
    read() {
      try {
        const held = JSON.parse(storage.getItem(STORAGE_KEY) || 'null');
        if (!held || typeof held !== 'object' || !Array.isArray(held.names)) return null;
        if (typeof held.at !== 'number' || !(now - held.at >= 0) || now - held.at > REMEMBER_MS) return null;
        const names = inOrder(held.names.filter((name) => typeof name === 'string' && KNOWN.has(name)));
        // Not a set this panel could have been given: the base is always in it
        if (!BASE_CAPABILITIES.every((name) => names.includes(name))) return null;
        return names.length < ALL_CAPABILITIES.length ? names : null;
      } catch {
        return null;
      }
    },
    write(names) {
      try {
        storage.setItem(STORAGE_KEY, JSON.stringify({ at: now, names: inOrder(names) }));
      } catch {
        // no storage: asked again next time
      }
    },
    clear() {
      try {
        storage.removeItem(STORAGE_KEY);
      } catch {
        // nothing was kept
      }
    },
  };
}

/**
 * Finds the largest set of capabilities Zoom accepts.
 *
 * `configure(capabilities)` is one `zoomSdk.config` call: it resolves with
 * Zoom's answer or rejects. Returns `{ accepted, response, attempts, refused }`:
 * the names Zoom took (in the order of ALL_CAPABILITIES), its answer to the
 * call that asked for exactly those, how many calls were made, and the names
 * given up. Throws Zoom's error when it refuses the base set too.
 */
export async function negotiateCapabilities(configure, { remembered = null } = {}) {
  let attempts = 0;
  const ask = async (capabilities) => {
    attempts += 1;
    try {
      return { ok: true, response: await configure(capabilities) };
    } catch (error) {
      return { ok: false, error };
    }
  };
  const refusedOf = (accepted) => ALL_CAPABILITIES.filter((name) => !accepted.includes(name));

  const everything = await ask([...ALL_CAPABILITIES]);
  if (everything.ok) {
    remembered?.clear();
    return { accepted: [...ALL_CAPABILITIES], response: everything.response, attempts, refused: [] };
  }

  const before = remembered?.read() || null;
  if (before) {
    const again = await ask(before);
    if (again.ok) return { accepted: before, response: again.response, attempts, refused: refusedOf(before) };
  }

  const base = await ask([...BASE_CAPABILITIES]);
  if (!base.ok) throw base.error;

  let accepted = [...BASE_CAPABILITIES];
  let response = base.response;
  // Whether the last call Zoom accepted asked for exactly `accepted`
  let current = true;

  // Adds what Zoom takes of `groups`. `knownRefused`: a set with these groups in
  // it was refused already, so asking for all of them again would be refused too.
  // Returns whether every group was taken.
  const add = async (groups, knownRefused) => {
    if (groups.length === 0) return true;
    if (!knownRefused || groups.length === 1) {
      const tried = await ask([...accepted, ...groups.flat()]);
      if (tried.ok) {
        accepted = [...accepted, ...groups.flat()];
        response = tried.response;
        current = true;
        return true;
      }
      current = false;
      if (groups.length === 1) return false;
    }
    const middle = Math.ceil(groups.length / 2);
    const firstTaken = await add(groups.slice(0, middle), false);
    // The first half was taken whole: what Zoom refused is in the second
    const secondTaken = await add(groups.slice(middle), firstTaken);
    return firstTaken && secondTaken;
  };
  await add([...CAPABILITY_GROUPS], true);

  accepted = inOrder(accepted);
  if (!current) {
    // A refused call came last: leave Zoom configured with what it took
    const settled = await ask(accepted);
    if (!settled.ok) throw settled.error;
    response = settled.response;
  }
  remembered?.write(accepted);
  return { accepted, response, attempts, refused: refusedOf(accepted) };
}
