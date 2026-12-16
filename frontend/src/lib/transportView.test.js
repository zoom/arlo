import { getTransportView } from './transportView';
import { initialRtmsState, rtmsReducer } from './rtmsMachine';

const base = {
  phase: 'idle', active: false, paused: false, waitingLong: false, error: null, guest: false,
};
const view = (overrides) => getTransportView({ ...base, ...overrides });

describe('getTransportView', () => {
  test('not started: the stream may be asked for', () => {
    expect(view({})).toEqual({ message: null, hint: null, canStart: true });
  });

  test('requested: nothing to press until it is clearly waiting on the host', () => {
    expect(view({ phase: 'requested' })).toEqual({ message: null, hint: null, canStart: false });
  });

  test('waiting on the host: a hint, and asking again (Zoom does not say when the host allows it)', () => {
    expect(view({ phase: 'requested', waitingLong: true })).toEqual({ message: null, hint: 'Has the host allowed Arlo?', canStart: true });
  });

  test('starting, live or paused: there is nothing to ask for', () => {
    expect(view({ phase: 'starting' }).canStart).toBe(false);
    expect(view({ phase: 'active', active: true }).canStart).toBe(false);
    expect(view({ phase: 'paused', paused: true }).canStart).toBe(false);
  });

  test('a denied, expired or failed start shows the reason and may be asked for again', () => {
    for (const phase of ['denied', 'expired', 'failed', 'stopped']) {
      expect(view({ phase, error: { action: 'start', message: 'x' } })).toEqual({ message: 'x', hint: null, canStart: true });
    }
  });

  test('a rejected pause keeps the stream and shows why', () => {
    expect(view({ phase: 'active', active: true, error: { action: 'pause', message: 'No permission' } }))
      .toEqual({ message: 'No permission', hint: null, canStart: false });
  });

  test('guests never get a control, a hint or a reason', () => {
    const nothing = { message: null, hint: null, canStart: false };
    expect(view({ guest: true })).toEqual(nothing);
    expect(view({ guest: true, phase: 'active', active: true })).toEqual(nothing);
    expect(view({ guest: true, phase: 'denied', error: { action: 'start', message: 'x' } })).toEqual(nothing);
    expect(view({ guest: true, phase: 'requested', waitingLong: true })).toEqual(nothing);
  });
});

// The single-action Arlo screens have no "Start" button and no "transcription":
// the action there is "Bring Arlo into this meeting" or "Ask the host to bring
// Arlo in".
describe('wording for the Arlo screens', () => {
  const run = (...events) => events.reduce(rtmsReducer, initialRtmsState);
  const requested = { type: 'REQUEST', action: 'start' };
  const active = { type: 'STATUS', status: 'started', source: 'server' };
  const sdkStarted = { type: 'STATUS', status: 'started', source: 'sdk' };
  const requestStatus = (status) => run(requested, { type: 'REQUEST_STATUS', status });

  const cases = [
    ['the host may have declined', run(requested, { type: 'STATUS', status: 'stopped', source: 'sdk' }), 'Arlo did not join. The host may have declined the request.'],
    ['no answer in 60 seconds', run(requested, { type: 'EXPIRE' }), 'No answer from the host (Zoom cancels a request after 60 seconds). Try again.'],
    ['Zoom denied', requestStatus(1), 'Zoom declined the request to bring Arlo in.'],
    ['app owner not in the meeting', requestStatus(2), 'Arlo can\'t join because the app owner is not in the meeting.'],
    ['the host declined', requestStatus(3), 'The host declined the request to bring Arlo in.'],
    ['not enabled for the account', requestStatus(4), 'Arlo can\'t join: live transcripts are not enabled for this app\'s account (license expired or feature turned off).'],
    ['no concurrency limit', requestStatus(5), 'Arlo can\'t join: no RTMS concurrency limit is set for this app\'s account.'],
    ['Zoom\'s server failed', requestStatus(6), 'Zoom\'s transcript server failed. Try again.'],
    ['Arlo could not join the stream', run(requested, { type: 'STATUS', status: 'failed', source: 'server' }), 'Arlo could not connect to the meeting\'s transcript. Try again.'],
    ['a stream fault', run(active, { type: 'STATUS', status: 'stopped', source: 'server', fault: true }), 'Arlo left because of a connection problem.'],
    ['allowed but nothing streams', run(sdkStarted, { type: 'STALL' }), 'Zoom allows Arlo, but it has not joined yet. Try again.'],
    ['an unconfirmed control', run(active, { type: 'REQUEST', action: 'pause' }, { type: 'TIMEOUT' }), 'Zoom did not confirm the request. Try again.'],
  ];

  test.each(cases)('%s', (name, state, expected) => {
    expect(state.error).not.toBeNull();
    const arlo = view({ phase: state.phase, error: state.error });
    expect(arlo.message).toBe(expected);
    expect(arlo.message).not.toMatch(/transcription|start button|start it here|start again/i);
  });

  test('Zoom\'s own reason is passed on as it is', () => {
    const state = run(requested, { type: 'REQUEST_FAILED', action: 'start', code: '10301', message: 'RTMS is not enabled for this app' });
    expect(view({ phase: state.phase, error: state.error }).message).toBe('RTMS is not enabled for this app');
  });

  test('guests still see no reason', () => {
    const state = requestStatus(3);
    expect(view({ phase: state.phase, error: state.error, guest: true }).message).toBeNull();
  });
});
