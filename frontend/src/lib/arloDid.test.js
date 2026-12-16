import {
  parseAction, mergeActions, recordLine, spokenFailureOf, notUnderstoodOf, MAX_HEARD_CHARS,
} from './arloDid';

// What Arlo heard of a spoken request it could do nothing with (`heard` on an
// action): untrusted input from the server, for owners only.

const PRIVATE = {
  id: 'a1', at: 1000, tool: 'none', label: 'Could not understand a request', askedBy: 'Ben', channel: 'voice', status: 'failed', public: false,
};

describe('parseAction: heard', () => {
  test('a string is kept, cleaned and trimmed', () => {
    expect(parseAction({ ...PRIVATE, heard: 'share the notes' }).heard).toBe('share the notes');
    expect(parseAction({ ...PRIVATE, heard: '  share\u0000 the‮ notes​  ' }).heard).toBe('share the notes');
    expect(parseAction({ ...PRIVATE, heard: 'x'.repeat(MAX_HEARD_CHARS) }).heard).toHaveLength(200);
    // markup is text like any other
    expect(parseAction({ ...PRIVATE, heard: '<img src=x onerror=alert(1)>' }).heard).toBe('<img src=x onerror=alert(1)>');
  });

  test('anything else is null, and the action is still an action', () => {
    [undefined, null, '', '   ', '\u0000​', 5, true, {}, ['share the notes'], 'x'.repeat(201), 'x'.repeat(5000)].forEach((heard) => {
      const action = parseAction({ ...PRIVATE, heard });
      expect(action).not.toBeNull();
      expect(action.heard).toBeNull();
    });
    expect(parseAction(PRIVATE).heard).toBeNull();
  });

  test('never with a public action', () => {
    expect(parseAction({ ...PRIVATE, public: true, heard: 'share the notes' }).heard).toBeNull();
    // only `true` is public, as for the rest of the action
    expect(parseAction({ ...PRIVATE, public: 'true', heard: 'share the notes' }).heard).toBe('share the notes');
  });
});

describe('mergeActions: heard', () => {
  test('a changed heard is a change; the same one is not', () => {
    const held = [parseAction({ ...PRIVATE, heard: 'share the notes' })];
    expect(mergeActions(held, [parseAction({ ...PRIVATE, heard: 'share the notes' })])).toBe(held);
    const changed = mergeActions(held, [parseAction({ ...PRIVATE, heard: 'share the nodes' })]);
    expect(changed).not.toBe(held);
    expect(changed[0].heard).toBe('share the nodes');
    const dropped = mergeActions(held, [parseAction(PRIVATE)]);
    expect(dropped).not.toBe(held);
    expect(dropped[0].heard).toBeNull();
  });
});

describe('recordLine: heard', () => {
  test('a failed action of the owners\' own says what Arlo heard after the label', () => {
    expect(recordLine(parseAction({ ...PRIVATE, heard: 'share the nodes' })))
      .toBe('Could not understand a request · heard “share the nodes” · Ben asked · couldn\'t do it');
    expect(recordLine(parseAction({ ...PRIVATE, askedBy: null, heard: 'share the nodes' })))
      .toBe('Could not understand a request · heard “share the nodes” · couldn\'t do it');
  });

  test('without it, and for every other action, the line is as it was', () => {
    expect(recordLine(parseAction(PRIVATE))).toBe('Could not understand a request · Ben asked · couldn\'t do it');
    expect(recordLine(parseAction({ ...PRIVATE, public: true, heard: 'share the nodes' }))).toBe('Could not understand a request · Ben asked · couldn\'t do it');
    // hand-made, as no parsed action is: a public one, or one that did not fail, never shows it
    expect(recordLine({ ...PRIVATE, public: true, heard: 'x' })).toBe('Could not understand a request · Ben asked · couldn\'t do it');
    expect(recordLine({ ...PRIVATE, status: 'done', heard: 'x' })).toBe('Could not understand a request · Ben asked');
    expect(recordLine({ ...PRIVATE, status: 'declined', heard: 'x' })).toBe('Could not understand a request · Ben asked · declined');
  });
});

describe('spokenFailureOf', () => {
  test('a spoken request that failed: the label, and what was heard when there is any', () => {
    expect(spokenFailureOf(parseAction({ ...PRIVATE, heard: 'share the nodes' })))
      .toEqual({ id: 'a1', label: 'Could not understand a request', heard: 'share the nodes', channel: 'voice' });
    expect(spokenFailureOf(parseAction({ ...PRIVATE, public: true, label: 'Saved the notes to Zoom Docs. Couldn\'t open it.' })))
      .toEqual({ id: 'a1', label: 'Saved the notes to Zoom Docs. Couldn\'t open it.', heard: null, channel: 'voice' });
  });

  test('nothing for a typed one, one that did not fail, or what is not an action', () => {
    expect(spokenFailureOf(parseAction({ ...PRIVATE, channel: 'panel' }))).toBeNull();
    expect(spokenFailureOf(parseAction({ ...PRIVATE, channel: 'radio' }))).toBeNull();
    ['pending', 'waiting_approval', 'done', 'declined', 'expired'].forEach((status) => {
      expect(spokenFailureOf(parseAction({ ...PRIVATE, status }))).toBeNull();
    });
    expect(spokenFailureOf(null)).toBeNull();
    expect(spokenFailureOf(undefined)).toBeNull();
  });
});

describe('notUnderstoodOf', () => {
  const NONE = { ...PRIVATE, tool: 'none' };

  test('a spoken request no tool fits, told to owners only and failed: its id', () => {
    expect(notUnderstoodOf(parseAction(NONE))).toEqual({ id: 'a1' });
    // what was heard is not part of it
    expect(notUnderstoodOf(parseAction({ ...NONE, heard: 'share the nodes' }))).toEqual({ id: 'a1' });
  });

  test('nothing for another tool, a public action, a typed one, one that did not fail, or what is not an action', () => {
    expect(notUnderstoodOf(parseAction({ ...NONE, tool: 'mute_participant' }))).toBeNull();
    expect(notUnderstoodOf(parseAction({ ...NONE, tool: 'None' }))).toBeNull();
    expect(notUnderstoodOf(parseAction({ ...NONE, public: true }))).toBeNull();
    expect(notUnderstoodOf(parseAction({ ...NONE, channel: 'panel' }))).toBeNull();
    expect(notUnderstoodOf(parseAction({ ...NONE, channel: undefined }))).toBeNull();
    ['pending', 'waiting_approval', 'done', 'declined', 'expired'].forEach((status) => {
      expect(notUnderstoodOf(parseAction({ ...NONE, status }))).toBeNull();
    });
    expect(notUnderstoodOf(null)).toBeNull();
    expect(notUnderstoodOf(undefined)).toBeNull();
    expect(notUnderstoodOf('none')).toBeNull();
  });
});
