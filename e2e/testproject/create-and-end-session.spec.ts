import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ACCOUNTS, as, anonymous, cleanUp, questionId, range, type Account } from './project';

// `api.create_session` and `api.save_session_state`, over the same HTTP interface the
// app will use. They have to leave the rows that `TrainingSessionService` leaves.

// Marks what these tests add: a title.
const MARK = 'e2e-session';
test.beforeAll(() => cleanUp(MARK));
test.afterAll(() => cleanUp(MARK));

type Result<T> = { data: T; error: unknown };
const ok = async <T>(query: PromiseLike<Result<T>>) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as NonNullable<T>;
};
const refused = async (code: string, query: PromiseLike<Result<unknown>>) => {
  const { data, error } = await query;
  expect(data).toBeNull();
  expect((error as { code?: string } | null)?.code).toBe(code);
};

const api = async (account: Account | null) =>
  (account ? await as(account) : anonymous).schema('api');

const QUESTIONS = [5, 3, 201, 1].map(questionId);
const FILTER = { subjects: ['Kardiologie'], questionCount: 4, source: 'exam', examId: 'none' };
const newSession = (id: string = randomUUID()) => ({
  p_id: id,
  p_title: MARK,
  p_filter_settings: FILTER,
  p_question_ids: QUESTIONS,
});
const create = async (account: Account | null, args: Record<string, unknown> = {}) => {
  const session = { ...newSession(), ...args };
  return (await api(account)).rpc('create_session', session);
};
const created = async (account: Account) => {
  const session = newSession();
  await ok((await api(account)).rpc('create_session', session));
  return session.p_id;
};
const save = async (
  account: Account | null,
  args: { p_session_id: string; p_current_index: number; p_status?: string },
) => (await api(account)).rpc('save_session_state', args);
const read = async (account: Account, id: string) =>
  ok((await as(account)).from('training_sessions').select('*').eq('id', id).single());

test('a new session is the row the app writes today', async () => {
  const db = await as('anna');
  const today = await ok(
    db
      .from('training_sessions')
      .insert({
        user_id: ACCOUNTS.anna.id,
        title: MARK,
        filter_settings: FILTER,
        question_ids: QUESTIONS,
        current_index: 0,
        total_questions: QUESTIONS.length,
        status: 'active',
      })
      .select('*')
      .single(),
  );
  const session = await read('anna', await created('anna'));
  const own = { id: '', created_at: '', updated_at: '' };
  expect({ ...session, ...own }).toEqual({ ...today, ...own });
  expect(session.updated_at).toBe(session.created_at);
});

test('sent again, also at the same moment, it stays one session', async () => {
  const session = newSession();
  const anna = await api('anna');
  await Promise.all(range(1, 5).map(() => ok(anna.rpc('create_session', session))));
  // The app takes this status for the reply of the function.
  expect(await anna.rpc('create_session', session)).toMatchObject({ error: null, status: 204 });
  await ok(save('anna', { p_session_id: session.p_id, p_current_index: 2, p_status: 'paused' }));
  const before = await read('anna', session.p_id);
  await ok(anna.rpc('create_session', session));
  expect(await read('anna', session.p_id)).toEqual(before);
});

test('an id that is taken is refused, whoever has it', async () => {
  const id = await created('anna');
  const before = await read('anna', id);
  await refused('23505', create('anna', { p_id: id, p_question_ids: [...QUESTIONS].reverse() }));
  await refused('23505', create('ben', { p_id: id }));
  expect(await read('anna', id)).toEqual(before);
});

test('a session without sense is refused', async () => {
  for (const args of [
    { p_id: null },
    { p_title: null },
    { p_title: 'x'.repeat(501) },
    { p_filter_settings: null },
    { p_filter_settings: ['Kardiologie'] },
    { p_filter_settings: { subjects: ['x'.repeat(20000)] } },
    { p_question_ids: null },
    { p_question_ids: [] },
    { p_question_ids: [QUESTIONS[0], null] },
    { p_question_ids: [QUESTIONS[0], QUESTIONS[0]] },
    { p_question_ids: [QUESTIONS] },
    { p_question_ids: range(1, 10001).map(questionId) },
  ]) {
    await refused('22023', create('anna', args));
  }
  await refused('42501', create(null));
});

test('position and end are stored', async () => {
  const id = await created('anna');
  const state = async () => {
    const { current_index, status } = await read('anna', id);
    return [current_index, status];
  };
  const { updated_at } = await read('anna', id);

  // The app takes this status for the reply of the function.
  expect(await save('anna', { p_session_id: id, p_current_index: 2 })).toMatchObject({
    error: null,
    status: 204,
  });
  expect(await state()).toEqual([2, 'active']);
  // The lists show the session used last first.
  expect((await read('anna', id)).updated_at > updated_at).toBe(true);

  await ok(save('anna', { p_session_id: id, p_current_index: 2, p_status: 'paused' }));
  expect(await state()).toEqual([2, 'paused']);
  // Going on with a paused session leaves it paused, as today.
  await ok(save('anna', { p_session_id: id, p_current_index: 0 }));
  expect(await state()).toEqual([0, 'paused']);
  // Sent twice, and a step that arrives late does not open it again.
  await ok(save('anna', { p_session_id: id, p_current_index: 3, p_status: 'completed' }));
  await ok(save('anna', { p_session_id: id, p_current_index: 3, p_status: 'completed' }));
  await ok(save('anna', { p_session_id: id, p_current_index: 3 }));
  expect(await state()).toEqual([3, 'completed']);
  // Whoever goes back into it and quits has paused it, as today.
  await ok(save('anna', { p_session_id: id, p_current_index: 1, p_status: 'paused' }));
  expect(await state()).toEqual([1, 'paused']);
});

test('only the own session, and only a position it has', async () => {
  const id = await created('anna');
  const before = await read('anna', id);
  const done = { p_session_id: id, p_current_index: 3, p_status: 'completed' };
  await refused('42501', save('ben', done));
  await refused('42501', save(null, done));
  await refused('42501', save('anna', { ...done, p_session_id: randomUUID() }));
  await refused('22023', save('anna', { ...done, p_current_index: -1 }));
  await refused('22023', save('anna', { ...done, p_current_index: 4 }));
  await refused('22023', save('anna', { ...done, p_current_index: null as unknown as number }));
  await refused('22023', save('anna', { ...done, p_status: 'active' }));
  await refused('22023', save('anna', { ...done, p_status: 'done' }));
  expect(await read('anna', id)).toEqual(before);
});

test('a whole session through the four functions', async () => {
  const id = await created('anna');
  const anna = await api('anna');
  const answered: boolean[] = [];
  for (const [position, question] of QUESTIONS.entries()) {
    const loaded = await ok(anna.rpc('load_session_questions', { p_session_id: id, p_count: 1 }));
    expect(loaded).toMatchObject({
      current_index: position,
      questions: [{ question_id: question }],
    });
    const answer = {
      p_id: randomUUID(),
      p_session_id: id,
      p_question_id: question,
      p_answer: 'A',
      p_solution_viewed: false,
      p_answered_at: new Date().toISOString(),
    };
    answered.push(await ok(anna.rpc('save_answer', answer)));
    await ok(
      save('anna', {
        p_session_id: id,
        ...(position + 1 < QUESTIONS.length
          ? { p_current_index: position + 1 }
          : { p_current_index: position, p_status: 'completed' }),
      }),
    );
  }
  expect(await read('anna', id)).toMatchObject({ current_index: 3, status: 'completed' });
  const rows = await ok(
    (await as('anna'))
      .from('session_question_progress')
      .select('question_id, is_correct')
      .eq('session_id', id),
  );
  expect(new Map(rows.map((row) => [row.question_id, row.is_correct]))).toEqual(
    new Map(QUESTIONS.map((question, index) => [question, answered[index]])),
  );
});
