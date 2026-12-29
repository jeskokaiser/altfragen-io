import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SupabaseResult } from '@/test/supabaseDouble';

const reportError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/errorReporting', () => ({ reportError }));

const NO_REPLY: SupabaseResult = { error: { message: 'Failed to fetch', code: '' }, status: 0 };
const refusal = (code: string, status = 400): SupabaseResult => ({
  error: { message: 'no', code },
  status,
});

/** Stands in for the browser's: `Object.keys` lists what is stored. */
const fakeStorage = () =>
  Object.defineProperties({} as Record<string, string>, {
    getItem: { value: (key: string) => storage[key] ?? null },
    setItem: { value: (key: string, value: string) => void (storage[key] = value) },
    removeItem: { value: (key: string) => void delete storage[key] },
  });
let storage: Record<string, string>;

const answer = (questionId: string, letter = 'A', userId = 'u1') => ({
  userId,
  sessionId: 's1',
  questionId,
  answer: letter,
  isCorrect: true,
  isFirstAttempt: true,
});
const calls = () =>
  double.queriesFor('save_answer').map(({ ops }) => ops[0].args[0] as Record<string, unknown>);
const sent = () => calls().map((call) => `${call.p_question_id}${call.p_answer}`);
const settle = () => vi.advanceTimersByTimeAsync(0);

let outbox: typeof import('./answerOutbox');
let double: typeof import('@/test/supabaseDouble');
/** A page load: the queue lives in the module, and so does what the double has recorded. */
const loadPage = async () => {
  vi.resetModules();
  double = await import('@/test/supabaseDouble');
  double.setUsualResponse('save_answer', { data: true });
  double.setUsualResponse('save_session_state', { data: null, status: 204 });
  const auth = {
    getSession: async () => ({ data: { session: loggedIn && { user: { id: loggedIn } } } }),
  };
  vi.doMock('@/integrations/supabase/client', () => ({
    supabase: { ...double.supabaseDouble, auth },
  }));
  outbox = await import('./answerOutbox');
};
let events: string[];
/** The account the browser is logged in with, which another tab may change. */
let loggedIn: string | null;
const start = (userId = 'u1') => {
  loggedIn = userId;
  return outbox.startAnswerOutbox(userId, ({ type }) => events.push(type));
};

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-01-01T10:00:00Z') });
  vi.spyOn(Math, 'random').mockReturnValue(1);
  storage = fakeStorage();
  vi.stubGlobal('localStorage', storage);
  reportError.mockClear();
  events = [];
  await loadPage();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('saving', () => {
  it('sends the click with its own id and time, and forgets it once confirmed', async () => {
    start();
    outbox.saveSessionAnswer(answer('q1', 'B'));
    expect(Object.keys(storage)).toHaveLength(1);
    await settle();

    expect(calls()).toEqual([
      {
        p_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
        p_session_id: 's1',
        p_question_id: 'q1',
        p_answer: 'B',
        p_solution_viewed: false,
        p_answered_at: '2026-01-01T10:00:00.000Z',
      },
    ]);
    expect(events).toEqual(['saved']);
    expect(Object.keys(storage)).toEqual([]);
    expect(outbox.waitingAnswers('s1')).toEqual([]);
  });

  it('sends the viewed solution without a letter', async () => {
    start();
    outbox.saveSessionAnswer(answer('q1', 'solution_viewed'));
    await settle();
    expect(calls()[0]).toMatchObject({ p_answer: null, p_solution_viewed: true });
  });

  it('sends one after the other, in order', async () => {
    start();
    await settle();
    outbox.saveSessionAnswer(answer('q1', 'B'));
    outbox.saveSessionAnswer(answer('q1', 'A'));
    outbox.saveSessionAnswer(answer('q2', 'C'));
    while (sent().length === 0) await Promise.resolve();
    expect(sent()).toEqual(['q1B']);
    await settle();
    expect(sent()).toEqual(['q1B', 'q1A', 'q2C']);
  });
});

describe('sendAnswers', () => {
  it('leaves room for an answer that comes the moment a round ends', async () => {
    start();
    await outbox.sendAnswers();
    outbox.saveSessionAnswer(answer('q1'));
    await settle();
    expect(events).toEqual(['saved']);
  });
});

describe('without a connection', () => {
  it('sends the same call again until it is confirmed', async () => {
    double.queueResponse('save_answer', NO_REPLY);
    double.queueResponse('save_answer', NO_REPLY);
    start();
    outbox.saveSessionAnswer(answer('q1'));
    await settle();
    expect(outbox.waitingAnswers('s1')).toHaveLength(1);
    expect(events).toEqual([]);

    await vi.advanceTimersByTimeAsync(2_000);
    expect(events).toEqual(['stuck']);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(calls()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);

    expect(calls()).toHaveLength(3);
    expect(calls()[2]).toEqual(calls()[0]);
    expect(events).toEqual(['stuck', 'saved', 'recovered']);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('does not try the other answers in the same round', async () => {
    double.queueResponse('save_answer', NO_REPLY);
    start();
    outbox.saveSessionAnswer(answer('q1'));
    outbox.saveSessionAnswer(answer('q2'));
    await settle();
    expect(sent()).toEqual(['q1A']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent()).toEqual(['q1A', 'q1A', 'q2A']);
  });

  it('never waits longer than a minute', async () => {
    for (let i = 0; i < 20; i += 1) double.queueResponse('save_answer', NO_REPLY);
    start();
    outbox.saveSessionAnswer(answer('q1'));
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    const before = calls().length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls().length).toBe(before + 1);
  });

  it.each([
    ['an expired login', refusal('42501', 401)],
    ['a gateway without a database behind it', { error: { message: '<html>' }, status: 502 }],
    ['an API that is not ready', refusal('PGRST002', 503)],
    // Both of these come without an error from the client library.
    ['an empty reply', { data: null, status: 204 }],
    ['a reply that is not from the function', { data: [], status: 200 }],
  ])('keeps the answer after %s', async (_name, response) => {
    double.queueResponse('save_answer', response);
    start();
    outbox.saveSessionAnswer(answer('q1'));
    outbox.saveSessionAnswer(answer('q2'));
    await settle();
    expect(sent()).toEqual(['q1A']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(events).toEqual(['saved', 'saved']);
  });
});

describe('errors of the database', () => {
  it('holds back only the later answers to the same question', async () => {
    double.queueResponse('save_answer', refusal('57014', 500));
    double.queueResponse('save_answer', { data: true });
    double.queueResponse('save_answer', refusal('57014', 500));
    start();
    outbox.saveSessionAnswer(answer('q1', 'B'));
    outbox.saveSessionAnswer(answer('q1', 'A'));
    outbox.saveSessionAnswer(answer('q2', 'C'));
    await settle();
    expect(sent()).toEqual(['q1B', 'q2C']);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(sent()).toEqual(['q1B', 'q2C', 'q1B']);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(sent()).toEqual(['q1B', 'q2C', 'q1B', 'q1B', 'q1A']);
    // Not once per retry.
    expect(reportError).toHaveBeenCalledTimes(1);
  });

  it.each(['42501', '22023', '23505', '23514'])('gives up on %s and says so', async (code) => {
    double.queueResponse('save_answer', refusal(code, 403));
    start();
    outbox.saveSessionAnswer(answer('q1'));
    await settle();
    expect(events).toEqual(['refused']);
    expect(Object.keys(storage)).toEqual([]);
    expect(reportError).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls()).toHaveLength(1);
  });

  it('saves on the old path for an account without a profile', async () => {
    double.queueResponse('save_answer', refusal('23503', 409));
    double.queueResponse('session_question_progress', { data: null });
    start();
    outbox.saveSessionAnswer(answer('q1'));
    await settle();
    expect(
      double.payloadOf(double.queriesFor('session_question_progress')[1], 'insert'),
    ).toMatchObject({
      session_id: 's1',
      user_id: 'u1',
      question_id: 'q1',
      last_answer: 'A',
      is_correct: true,
      viewed_solution: false,
    });
    expect(events).toEqual(['saved']);
  });

  it('marks a viewed solution on that path, and leaves a right answer right', async () => {
    double.queueResponse('save_answer', refusal('23503', 409));
    double.queueResponse('session_question_progress', {
      data: { id: 'p1', attempts_count: 1, is_correct: true, initial_answer: 'A' },
    });
    start();
    outbox.saveSessionAnswer(answer('q1', 'solution_viewed'));
    await settle();
    expect(double.payloadOf(double.queriesFor('session_question_progress')[1], 'update')).toEqual({
      last_answer: 'solution_viewed',
      attempts_count: 2,
      is_correct: true,
      viewed_solution: true,
    });
  });
});

describe('the state of a session', () => {
  const state = (index: number, status?: 'paused' | 'completed') => ({
    userId: 'u1',
    sessionId: 's1',
    index,
    status,
  });
  const states = () =>
    double
      .queriesFor('save_session_state')
      .map(({ ops }) => ops[0].args[0] as Record<string, unknown>)
      .map((call) => [call.p_session_id, call.p_current_index, call.p_status]);

  it('goes out after the answers before it, and is not kept for the next visit', async () => {
    start();
    outbox.saveSessionAnswer(answer('q1'));
    outbox.saveSessionState(state(1));
    expect(Object.keys(storage)).toHaveLength(1);
    expect(outbox.waitingState('s1')).toMatchObject({ index: 1 });
    expect(outbox.waitingAnswers('s1')).toHaveLength(1);
    await settle();
    expect(states()).toEqual([['s1', 1, undefined]]);
    expect(events).toEqual(['saved', 'state-settled']);
    expect(outbox.waitingState('s1')).toBeUndefined();
  });

  it('sends only the newest, also when that comes while an older one is out', async () => {
    start();
    outbox.saveSessionState(state(1));
    while (states().length === 0) await Promise.resolve();
    outbox.saveSessionState(state(2));
    outbox.saveSessionState(state(3));
    await outbox.sendAnswers();
    expect(states().map(([, index]) => index)).toEqual([1, 3]);
    expect(outbox.waitingState('s1')).toBeUndefined();
  });

  it('is sent again until it is confirmed, without a word about answers', async () => {
    double.queueResponse('save_session_state', NO_REPLY);
    double.queueResponse('save_session_state', refusal('57014', 500));
    // Successful, but not from the function.
    double.queueResponse('save_session_state', { data: '<html>', status: 200 });
    start();
    outbox.saveSessionState(state(2, 'completed'));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states()).toEqual(Array(4).fill(['s1', 2, 'completed']));
    expect(events).toEqual(['state-settled']);
  });

  it('keeps the end when a step follows, and takes a newer end', async () => {
    for (let i = 0; i < 3; i += 1) double.queueResponse('save_session_state', NO_REPLY);
    start();
    outbox.saveSessionState(state(2, 'completed'));
    await settle();
    outbox.saveSessionState(state(1));
    await outbox.sendAnswers();
    outbox.saveSessionState(state(1, 'paused'));
    await outbox.sendAnswers();
    expect(states()).toEqual([
      ['s1', 2, 'completed'],
      ['s1', 1, 'completed'],
      ['s1', 1, 'paused'],
    ]);
  });

  it('does not hold up answers or other sessions when the database refuses to store it', async () => {
    double.queueResponse('save_session_state', refusal('57014', 500));
    start();
    outbox.saveSessionState(state(1));
    outbox.saveSessionState({ ...state(4), sessionId: 's2' });
    outbox.saveSessionAnswer(answer('q1'));
    await settle();
    expect(events).toEqual(['state-settled', 'saved']);
    expect(outbox.waitingState('s1')).toMatchObject({ index: 1 });
  });

  it('is given up when it is refused, without bothering the user', async () => {
    double.queueResponse('save_session_state', refusal('42501', 403));
    start();
    outbox.saveSessionState(state(1));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states()).toHaveLength(1);
    // The page reads again what the database has.
    expect(events).toEqual(['state-settled']);
    expect(reportError).toHaveBeenCalledWith(expect.anything(), 'save-session-state');
  });

  it('never goes out under another account', async () => {
    double.queueResponse('save_session_state', NO_REPLY);
    const stop = start('u1');
    outbox.saveSessionState(state(1));
    await settle();
    stop();
    const stopOther = start('u2');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states()).toHaveLength(1);
    stopOther();
    start('u1');
    await settle();
    expect(states()).toHaveLength(2);
  });

  it('does not keep the notice about answers once those are through', async () => {
    double.queueResponse('save_answer', NO_REPLY);
    double.queueResponse('save_answer', NO_REPLY);
    double.queueResponse('save_session_state', NO_REPLY);
    start();
    outbox.saveSessionAnswer(answer('q1'));
    await settle();
    outbox.saveSessionState(state(1));
    await settle();
    // A step waits for the next attempt instead of making one more.
    expect(calls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(events).toEqual(['stuck']);
    await vi.advanceTimersByTimeAsync(4_000);
    expect(events).toEqual(['stuck', 'saved', 'recovered']);
    expect(outbox.waitingState('s1')).toMatchObject({ index: 1 });
  });
});

describe('across visits', () => {
  it('sends what an earlier visit left behind, oldest first', async () => {
    double.queueResponse('save_answer', NO_REPLY);
    start()();
    outbox.saveSessionAnswer(answer('q1', 'B'));
    vi.setSystemTime(new Date('2026-01-01T10:00:05Z'));
    outbox.saveSessionAnswer(answer('q1', 'A'));
    const stored = Object.entries(storage).reverse();
    expect(stored).toHaveLength(2);

    storage = fakeStorage();
    stored.forEach(([key, value]) => (storage[key] = value));
    vi.stubGlobal('localStorage', storage);
    await loadPage();
    start();
    expect(outbox.waitingAnswers('s1').map((row) => row.answer)).toEqual(['B', 'A']);
    await settle();
    expect(sent()).toEqual(['q1B', 'q1A']);
    expect(Object.keys(storage)).toEqual([]);
  });

  it('leaves the answers of another account alone until it is back', async () => {
    double.queueResponse('save_answer', NO_REPLY);
    const stop = start('u1');
    outbox.saveSessionAnswer(answer('q1'));
    await settle();
    stop();
    await outbox.sendAnswers();

    const stopOther = start('u2');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls()).toHaveLength(1);
    stopOther();

    start('u1');
    await settle();
    expect(calls()).toHaveLength(2);
  });

  it('waits while another tab is logged in with another account', async () => {
    start();
    await settle();
    loggedIn = 'u2';
    outbox.saveSessionAnswer(answer('q1'));
    await settle();
    expect(calls()).toHaveLength(0);
    loggedIn = 'u1';
    await vi.advanceTimersByTimeAsync(2_000);
    expect(events).toEqual(['saved']);
  });

  it('does not give up an answer that went out under another account', async () => {
    start();
    await settle();
    double.queueResponse('save_answer', refusal('42501', 403));
    outbox.saveSessionAnswer(answer('q1'));
    while (calls().length === 0) await Promise.resolve();
    loggedIn = 'u2';
    await settle();
    expect(events).toEqual([]);
    expect(outbox.waitingAnswers('s1')).toHaveLength(1);
  });

  it('skips a stored answer that cannot be read', async () => {
    storage.unsaved_answer_u1_broken = '{';
    storage.unsaved_answer_u1_x = JSON.stringify({ ...answer('q1'), id: 'x', answeredAt: '1' });
    start();
    await settle();
    expect(sent()).toEqual(['q1A']);
  });

  it('keeps the answer in memory where nothing can be stored', async () => {
    vi.stubGlobal('localStorage', undefined);
    double.queueResponse('save_answer', NO_REPLY);
    start();
    outbox.saveSessionAnswer(answer('q1'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(events).toEqual(['saved']);
  });
});
