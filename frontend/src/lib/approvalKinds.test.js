import {
  AGENT_CHOICE, CHOICE_LIMITS, parseApproval, approvalTexts, firstShowableApproval, splitQuestion,
} from './approvalKinds';

// 'agent_choice': Arlo asks which of two or three things was meant. Read as
// untrusted input: one that is not exactly right is not an approval.

const ID = '11111111-1111-4111-8111-111111111111';
const TWO = [{ id: '0', label: 'Stop sharing the notes' }, { id: '1', label: 'Close the notes for everyone' }];
const THREE = [...TWO, { id: '2', label: 'Stop the screen share' }];
const choice = (extra = {}) => ({
  id: ID, kind: 'agent_choice', askedBy: 'Ben', expiresAt: 1000, askerVerified: true, channel: 'voice',
  question: 'What should Arlo do?', options: TWO, ...extra,
});

describe('parseApproval: an agent_choice', () => {
  test('rebuilt from known fields: the question, the options as given, who asked and how', () => {
    expect(AGENT_CHOICE).toBe('agent_choice');
    expect(parseApproval(choice({ request: 'stop the notes', extra: 'x', body: 'never shown', primaryLabel: 'Do it' }))).toEqual({
      id: ID,
      kind: 'agent_choice',
      askedBy: 'Ben',
      expiresAt: 1000,
      expiresInMs: null,
      question: 'What should Arlo do?',
      primaryLabel: null,
      body: null,
      request: 'stop the notes',
      askerVerified: true,
      channel: 'voice',
      options: TWO,
    });
    expect(parseApproval(choice({ options: THREE })).options).toEqual(THREE);
    // nothing but id and label is kept of an option
    const parsed = parseApproval(choice({ options: [{ id: '0', label: 'A', tool: 'mute_participant', url: 'https://x' }, { id: '1', label: 'B' }] }));
    expect(parsed.options).toEqual([{ id: '0', label: 'A' }, { id: '1', label: 'B' }]);
    // a label is shown exactly as given: 60 characters are still one, and nothing is trimmed or cut
    const long = 'x'.repeat(CHOICE_LIMITS.label);
    expect(long).toHaveLength(60);
    expect(parseApproval(choice({ options: [{ id: '0', label: long }, { id: '1', label: ' B ' }] })).options)
      .toEqual([{ id: '0', label: long }, { id: '1', label: ' B ' }]);
  });

  test('the other kinds have no options', () => {
    expect(parseApproval({ id: ID, kind: 'share_notes', expiresAt: 1000, options: TWO }).options).toBeNull();
    expect(parseApproval({ id: ID, kind: 'agent_action', expiresAt: 1000, question: 'Mute Ben?', options: TWO }).options).toBeNull();
  });

  test.each([
    ['one option', [TWO[0]]],
    ['four options', [...THREE, { id: '3', label: 'D' }]],
    ['four options with known ids', [...THREE, { id: '0', label: 'D' }]],
    ['none', []],
    ['no list', undefined],
    ['null', null],
    ['a list that is not one', { 0: TWO[0], 1: TWO[1], length: 2 }],
    ['text', 'Stop sharing the notes'],
    ['the same id twice', [{ id: '0', label: 'A' }, { id: '0', label: 'B' }]],
    ['an id that is not one of the three', [{ id: '0', label: 'A' }, { id: '3', label: 'B' }]],
    ['an id that is a number', [{ id: 0, label: 'A' }, { id: '1', label: 'B' }]],
    ['an id with a space', [{ id: '0', label: 'A' }, { id: ' 1', label: 'B' }]],
    ['no id', [{ label: 'A' }, { id: '1', label: 'B' }]],
    ['a label that is not text', [{ id: '0', label: 7 }, { id: '1', label: 'B' }]],
    ['a label that is a list', [{ id: '0', label: ['A'] }, { id: '1', label: 'B' }]],
    ['a label that is an object', [{ id: '0', label: { toString: () => 'A' } }, { id: '1', label: 'B' }]],
    ['no label', [{ id: '0' }, { id: '1', label: 'B' }]],
    ['an empty label', [{ id: '0', label: '' }, { id: '1', label: 'B' }]],
    ['a blank label', [{ id: '0', label: '   ' }, { id: '1', label: 'B' }]],
    ['a label of 61 characters', [{ id: '0', label: 'x'.repeat(61) }, { id: '1', label: 'B' }]],
    ['an option that is not an object', ['A', { id: '1', label: 'B' }]],
    ['an option that is null', [null, { id: '1', label: 'B' }]],
    ['an option that is a list', [['0', 'A'], { id: '1', label: 'B' }]],
  ])('%s: not an approval', (_name, options) => {
    expect(parseApproval(choice({ options }))).toBeNull();
    expect(approvalTexts(choice({ options }))).toBeNull();
  });

  test.each([
    ['no question', { question: undefined }],
    ['a blank question', { question: '  ' }],
    ['a question that is not text', { question: 7 }],
    ['a question longer than 200 characters', { question: 'x'.repeat(201) }],
    ['a request that is not text', { request: 7 }],
    ['a request longer than 200 characters', { request: 'x'.repeat(201) }],
    ['a name that is not text', { askedBy: { name: 'Ben' } }],
    ['a name longer than 60 characters', { askedBy: 'x'.repeat(61) }],
  ])('%s: not an approval', (_name, extra) => {
    expect(parseApproval(choice(extra))).toBeNull();
    expect(approvalTexts(choice(extra))).toBeNull();
  });
});

describe('approvalTexts: an agent_choice', () => {
  test('the question, the options, "None of these", who asked as far as the server knows, and no primary button or text to post', () => {
    const texts = approvalTexts(parseApproval(choice({ request: 'stop the notes', body: 'never shown', primaryLabel: 'Do it' })));
    expect(texts).toMatchObject({
      question: 'What should Arlo do?',
      options: TWO,
      secondary: 'None of these',
      primary: null,
      body: null,
      request: 'stop the notes',
      detail: 'Ben asked Arlo to do this.',
      doneToast: null,
      failedToast: 'Arlo couldn\'t do that.',
      unsentToast: 'Arlo didn\'t get your answer. Try again.',
    });
    expect(approvalTexts(choice({ askerVerified: false })).detail).toBe('Someone shown as “Ben” asked by voice. Arlo can\'t confirm who spoke.');
    expect(approvalTexts(choice({ askerVerified: false, askedBy: null, channel: 'panel' })).detail).toBe('Someone in the meeting asked.');
  });

  test('the other kinds have no options; one that cannot be shown is passed over', () => {
    expect(approvalTexts({ id: ID, kind: 'share_notes', askedBy: null, options: TWO }).options).toBeNull();
    expect(approvalTexts({ id: ID, kind: 'agent_action', question: 'Mute Ben?', options: TWO }).options).toBeNull();
    const good = choice({ id: 'b' });
    expect(firstShowableApproval([choice({ id: 'a', options: [TWO[0]] }), good])).toBe(good);
  });
});

describe('splitQuestion: the question, then what follows from it', () => {
  const ROOMS = 'Create 4 breakout rooms and open them? Any rooms that exist are replaced. People are assigned automatically.';
  const PAUSE = 'Pause your Arlo? It stops listening until you resume. Resume later?';

  test('cut after the first "? "', () => {
    expect(splitQuestion(ROOMS))
      .toEqual(['Create 4 breakout rooms and open them?', 'Any rooms that exist are replaced. People are assigned automatically.']);
    // A second question mark does not cut again
    expect(splitQuestion(PAUSE)).toEqual(['Pause your Arlo?', 'It stops listening until you resume. Resume later?']);
  });

  test('a text with nothing after its question is all heading', () => {
    expect(splitQuestion('Mute everyone in the meeting?')).toEqual(['Mute everyone in the meeting?', '']);
    expect(splitQuestion('No question mark here')).toEqual(['No question mark here', '']);
    expect(splitQuestion('What?No space')).toEqual(['What?No space', '']);
    // Nothing but blanks after the "?": not cut, so not one of them is lost
    expect(splitQuestion('Mute everyone?  ')).toEqual(['Mute everyone?  ', '']);
  });

  test('nothing is dropped or changed: the parts with one space between them are the question', () => {
    for (const question of [ROOMS, PAUSE, 'A?  B', 'A? ?', '? x', `${'q'.repeat(100)}? ${'r'.repeat(98)}`]) {
      const [heading, rest] = splitQuestion(question);
      expect(rest).not.toBe('');
      expect(`${heading} ${rest}`).toBe(question);
    }
  });
});

test('what was asked is quoted after "Asked:", and what was written in the chat as before', () => {
  const approval = { id: ID, kind: 'agent_action', expiresAt: 1000, question: 'Mute everyone in the meeting?', primaryLabel: 'Mute everyone', request: 'mute all' };
  expect(approvalTexts(parseApproval({ ...approval, channel: 'voice' })).requestLine).toBe('Asked: \u201cmute all\u201d');
  expect(approvalTexts(parseApproval({ ...approval, channel: 'chat' })).requestLine).toBe('They wrote in the chat: \u201cmute all\u201d');
});
