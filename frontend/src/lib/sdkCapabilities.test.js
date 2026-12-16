import {
  ALL_CAPABILITIES, BASE_CAPABILITIES, CAPABILITY_GROUPS, REMEMBER_MS,
  negotiateCapabilities, rememberedCapabilities,
} from './sdkCapabilities';

// A Zoom client that refuses a request when one of `refused` is in it
function zoomRefusing(refused = []) {
  const calls = [];
  const configure = async (capabilities) => {
    calls.push(capabilities);
    const hit = refused.find((name) => capabilities.includes(name));
    if (hit) throw new Error('refused');
    return { asked: capabilities.length };
  };
  return { configure, calls };
}

function memoryStorage(initial = {}) {
  const held = new Map(Object.entries(initial));
  return {
    getItem: (key) => (held.has(key) ? held.get(key) : null),
    setItem: (key, value) => { held.set(key, String(value)); },
    removeItem: (key) => { held.delete(key); },
  };
}
const KEY = 'arlo-sdk-capabilities';

test('every API is in the list once, and the base set is not in a group', () => {
  expect(new Set(ALL_CAPABILITIES).size).toBe(ALL_CAPABILITIES.length);
  for (const name of BASE_CAPABILITIES) expect(CAPABILITY_GROUPS.flat()).not.toContain(name);
  for (const name of ALL_CAPABILITIES) expect(name).toMatch(/^[A-Za-z]+$/);
});

test('a client that takes everything is asked once', async () => {
  const zoom = zoomRefusing();
  const result = await negotiateCapabilities(zoom.configure);
  expect(result.accepted).toEqual([...ALL_CAPABILITIES]);
  expect(result.refused).toEqual([]);
  expect(result.attempts).toBe(1);
  expect(result.response).toEqual({ asked: ALL_CAPABILITIES.length });
});

test.each(CAPABILITY_GROUPS.map((group) => [group.join(', '), group]))('one refused API takes its group and nothing else: %s', async (_name, group) => {
  const zoom = zoomRefusing([group[0]]);
  const result = await negotiateCapabilities(zoom.configure);
  expect(result.accepted).toEqual(ALL_CAPABILITIES.filter((name) => !group.includes(name)));
  expect(result.refused).toEqual(group);
  // The last call is the one Zoom is left with, and its answer is the one handed back
  expect(zoom.calls.at(-1)).toEqual(result.accepted);
  expect(result.response).toEqual({ asked: result.accepted.length });
  // Halving: far fewer calls than one per group
  expect(result.attempts).toBeLessThanOrEqual(14);
});

test('every group refused: the base set alone, and no more calls than two per group', async () => {
  const zoom = zoomRefusing(CAPABILITY_GROUPS.map((group) => group[0]));
  const result = await negotiateCapabilities(zoom.configure);
  expect(result.accepted).toEqual([...BASE_CAPABILITIES]);
  expect(result.refused).toEqual(CAPABILITY_GROUPS.flat());
  expect(result.attempts).toBeLessThanOrEqual(2 * CAPABILITY_GROUPS.length + 3);
  expect(zoom.calls.at(-1)).toEqual([...BASE_CAPABILITIES]);
});

test('the base set refused: Zoom\'s error is thrown, and nothing more is asked', async () => {
  const zoom = zoomRefusing(['getAppContext']);
  await expect(negotiateCapabilities(zoom.configure)).rejects.toThrow('refused');
  expect(zoom.calls).toHaveLength(2);
  expect(zoom.calls[1]).toEqual([...BASE_CAPABILITIES]);
});

test('a group is given up only after Zoom refused it by itself, never by inference', async () => {
  // A client that refuses any request of more than 12 names, whatever is in it
  const calls = [];
  const configure = async (capabilities) => {
    calls.push(capabilities);
    if (capabilities.length > 12) throw new Error('too many');
    return {};
  };
  const result = await negotiateCapabilities(configure);
  expect(result.accepted.length).toBe(12);
  for (const group of CAPABILITY_GROUPS) {
    if (group.every((name) => result.accepted.includes(name))) continue;
    // asked for on top of what was held at that moment, alone
    expect(calls.some((asked) => group.every((name) => asked.includes(name))
      && asked.filter((name) => !BASE_CAPABILITIES.includes(name) && !group.includes(name))
        .every((name) => result.accepted.includes(name)))).toBe(true);
  }
});

describe('what the panel remembers', () => {
  const NOW = 1_800_000_000_000;
  const refused = ['getRTMSStatus', 'removeDynamicIndicator'];
  const given = ALL_CAPABILITIES.filter((name) => !['getRTMSStatus', 'onRTMSStatusChange', 'setDynamicIndicator', 'removeDynamicIndicator'].includes(name));

  test('the set Zoom gave is kept, and tried right after everything was refused again', async () => {
    const storage = memoryStorage();
    const first = zoomRefusing(refused);
    await negotiateCapabilities(first.configure, { remembered: rememberedCapabilities(storage, NOW) });
    expect(JSON.parse(storage.getItem(KEY))).toEqual({ at: NOW, names: given });

    const second = zoomRefusing(refused);
    const result = await negotiateCapabilities(second.configure, { remembered: rememberedCapabilities(storage, NOW + 60000) });
    expect(second.calls).toHaveLength(2);
    expect(result.accepted).toEqual(given);
    expect(result.refused).toEqual(ALL_CAPABILITIES.filter((name) => !given.includes(name)));
  });

  test('Zoom takes everything: what was remembered is dropped', async () => {
    const storage = memoryStorage({ [KEY]: JSON.stringify({ at: NOW, names: given }) });
    const result = await negotiateCapabilities(zoomRefusing().configure, { remembered: rememberedCapabilities(storage, NOW + 1) });
    expect(result.attempts).toBe(1);
    expect(storage.getItem(KEY)).toBeNull();
  });

  test('a remembered set Zoom no longer takes is not trusted: the groups are asked for again and the new set kept', async () => {
    const storage = memoryStorage({ [KEY]: JSON.stringify({ at: NOW, names: given }) });
    const zoom = zoomRefusing([...refused, 'setEmojiReaction']);
    const result = await negotiateCapabilities(zoom.configure, { remembered: rememberedCapabilities(storage, NOW + 1) });
    expect(result.accepted).toEqual(given.filter((name) => name !== 'setEmojiReaction'));
    expect(JSON.parse(storage.getItem(KEY)).names).toEqual(result.accepted);
  });

  test.each([
    ['older than six hours', JSON.stringify({ at: NOW - REMEMBER_MS - 1, names: given })],
    ['from the future', JSON.stringify({ at: NOW + 5000, names: given })],
    ['not JSON', '{names:'],
    ['not an object', '"getAppContext"'],
    ['names that are not a list', JSON.stringify({ at: NOW, names: 'getAppContext' })],
    ['without the base set', JSON.stringify({ at: NOW, names: ['openUrl', 'showNotification'] })],
    ['no time', JSON.stringify({ names: given })],
    ['everything, which is nothing to remember', JSON.stringify({ at: NOW, names: [...ALL_CAPABILITIES] })],
  ])('what is kept is not used when it is %s', (_name, kept) => {
    expect(rememberedCapabilities(memoryStorage({ [KEY]: kept }), NOW).read()).toBeNull();
  });

  test('names that are not the panel\'s own are left out, and the order is the panel\'s', () => {
    const kept = JSON.stringify({ at: NOW, names: ['openUrl', '__proto__', 7, 'cloudRecording', ...[...BASE_CAPABILITIES].reverse()] });
    expect(rememberedCapabilities(memoryStorage({ [KEY]: kept }), NOW).read()).toEqual([...BASE_CAPABILITIES, 'openUrl']);
  });

  test('a webview whose storage throws remembers nothing and breaks nothing', async () => {
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
      removeItem: () => { throw new Error('denied'); },
    };
    const remembered = rememberedCapabilities(broken, NOW);
    expect(remembered.read()).toBeNull();
    const result = await negotiateCapabilities(zoomRefusing(refused).configure, { remembered });
    expect(result.accepted).toEqual(given);
    await expect(negotiateCapabilities(zoomRefusing().configure, { remembered })).resolves.toMatchObject({ attempts: 1 });
  });
});
