import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ACCOUNTS, as, anonymous, cleanUp, questionId, type Account } from './project';

// `api.save_answer`, over the same HTTP interface the app will use. It writes
// the new answer table and keeps the old one right, next to old browser tabs
// that still write the old one themselves.

// Marks what these tests add: a title.
const MARK = 'e2e-save-answer';
test.beforeAll(() => cleanUp(MARK));
test.afterAll(() => cleanUp(MARK));

type Result<T> = { data: T; error: unknown };
const ok = async <T>(query: PromiseLike<Result<T>>) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as NonNullable<T>;
};

// Question 201 is Anna's own private one, 261 is Ben's.
const MINE = questionId(201);
const FOREIGN = questionId(261);

const newSession = async (account: Account, question_ids: string[]) => {
  const db = await as(account);
  const { id } = await ok(
    db
      .from('training_sessions')
      .insert({
        user_id: ACCOUNTS[account].id,
        title: MARK,
        filter_settings: {},
        question_ids,
        total_questions: question_ids.length,
      })
      .select('id')
      .single(),
  );
  return id;
};

/** The letter the question asks for, and one that is wrong. */
const letters = async (question_id: string) => {
  const db = await as('anna');
  const { correct_answer } = await ok(
    db.from('questions').select('correct_answer').eq('id', question_id).single(),
  );
  const right = correct_answer.charAt(0).toUpperCase();
  return { right, wrong: right === 'A' ? 'B' : 'A' };
};

interface Answer {
  id?: string;
  session: string;
  question?: string;
  /** Null: the solution was viewed instead. */
  letter: string | null;
  /** Seconds after the session began. */
  at?: number;
}

const START = Date.now();
const save = async (account: Account | null, answer: Answer) => {
  const db = account ? await as(account) : anonymous;
  return db.schema('api').rpc('save_answer', {
    p_id: answer.id ?? randomUUID(),
    p_session_id: answer.session,
    p_question_id: answer.question ?? MINE,
    // The generated type does not know that a parameter may be null.
    p_answer: answer.letter as string,
    p_solution_viewed: answer.letter === null,
    p_answered_at: new Date(START + (answer.at ?? 0) * 1000).toISOString(),
  });
};

const oldRow = async (session_id: string) => {
  const db = await as('anna');
  return ok(
    db
      .from('session_question_progress')
      .select('id, initial_answer, last_answer, attempts_count, is_correct, viewed_solution')
      .eq('session_id', session_id),
  );
};
const attempts = async (session_id: string) => {
  const db = await as('anna');
  const rows = await ok(
    db
      .from('answer_attempts')
      .select('answer, is_correct, source, attempts_count, answered_at')
      .eq('session_id', session_id)
      .order('answered_at'),
  );
  return rows.map((row) => [row.answer, row.is_correct, row.source, row.attempts_count]);
};
/** Both answers lie in the past, so the server keeps their times. Needs a clock that is right to the second. */
const pause = () => new Promise((resolve) => setTimeout(resolve, 2500));

test('only the first answer can be right, and sending one again changes nothing', async () => {
  const { right, wrong } = await letters(MINE);
  const session = await newSession('anna', [MINE]);
  const id = randomUUID();
  // Three at once, as a client would that got no reply.
  const first = { id, session, letter: wrong };
  for (const { data, error } of await Promise.all([1, 2, 3].map(() => save('anna', first)))) {
    expect(error).toBeNull();
    expect(data).toBe(false);
  }
  expect(await attempts(session)).toEqual([[wrong, false, 'app', 1]]);

  expect(await ok(save('anna', { session, letter: right, at: 60 }))).toBe(false);
  await save('anna', first);
  expect(await attempts(session)).toEqual([
    [wrong, false, 'app', 1],
    [right, false, 'app', 1],
  ]);
  expect(await oldRow(session)).toMatchObject([
    { initial_answer: wrong, last_answer: right, attempts_count: 2, is_correct: false },
  ]);
});

test('viewing the solution leaves a right answer right', async () => {
  const { right } = await letters(MINE);
  const session = await newSession('anna', [MINE]);
  expect(await ok(save('anna', { session, letter: right }))).toBe(true);
  expect(await oldRow(session)).toMatchObject([
    { initial_answer: right, attempts_count: 1, is_correct: true, viewed_solution: false },
  ]);
  expect(await ok(save('anna', { session, letter: null, at: 60 }))).toBe(true);
  expect(await oldRow(session)).toMatchObject([
    { last_answer: 'solution_viewed', attempts_count: 2, is_correct: true, viewed_solution: true },
  ]);
});

test('after the solution no answer is right any more', async () => {
  const { right } = await letters(MINE);
  const session = await newSession('anna', [MINE]);
  expect(await ok(save('anna', { session, letter: null }))).toBe(false);
  const viewed = { last_answer: 'solution_viewed', viewed_solution: true, is_correct: false };
  expect(await oldRow(session)).toMatchObject([{ ...viewed, attempts_count: 1 }]);
  expect(await ok(save('anna', { session, letter: right, at: 60 }))).toBe(false);
  expect(await oldRow(session)).toMatchObject([
    { initial_answer: 'solution_viewed', attempts_count: 2, is_correct: false },
  ]);
  expect(await attempts(session)).toEqual([
    [null, false, 'app', 1],
    [right, false, 'app', 1],
  ]);
});

test('an answer that arrives late takes its place in the order', async () => {
  const { right, wrong } = await letters(MINE);
  const session = await newSession('anna', [MINE]);
  await pause();
  const now = (Date.now() - START) / 1000;
  expect(await ok(save('anna', { session, letter: right, at: now }))).toBe(true);
  expect(await ok(save('anna', { session, letter: wrong, at: now - 1 }))).toBe(false);
  expect(await attempts(session)).toEqual([
    [wrong, false, 'app', 1],
    [right, false, 'app', 1],
  ]);
  expect(await oldRow(session)).toMatchObject([
    { initial_answer: wrong, last_answer: right, attempts_count: 2, is_correct: false },
  ]);
});

test('an answer that arrives late does not make its session look newer', async () => {
  const { right, wrong } = await letters(MINE);
  const times = async (session: string) => {
    const db = await as('anna');
    const [row] = await ok(
      db
        .from('session_question_progress')
        .select('created_at, updated_at')
        .eq('session_id', session),
    );
    return { first: Date.parse(row.created_at), newest: Date.parse(row.updated_at) };
  };
  const session = await newSession('anna', [MINE]);
  const other = await newSession('anna', [MINE]);
  await pause();
  await pause();
  const now = (Date.now() - START) / 1000;
  const clicked = (at: number) => START + Math.round(at * 1000);
  const at = (seconds: number) => Math.round((now + seconds) * 1000) / 1000;

  await ok(save('anna', { session, letter: right, at: at(-3) }));
  await ok(save('anna', { session: other, letter: wrong, at: at(-1.5) }));
  // Clicked before the answer in the other session, but it only gets through now.
  const late = { id: randomUUID(), session, letter: wrong, at: at(-2) };
  await ok(save('anna', late));
  expect(await times(session)).toEqual({ first: clicked(at(-3)), newest: clicked(at(-2)) });
  expect((await times(other)).newest).toBe(clicked(at(-1.5)));

  // Neither the same call again nor an even older answer moves it.
  await ok(save('anna', late));
  await ok(save('anna', { session, letter: null, at: at(-2.5) }));
  expect((await times(session)).newest).toBe(clicked(at(-2)));
  expect(await oldRow(session)).toMatchObject([{ last_answer: wrong, attempts_count: 3 }]);

  // An old tab does not choose the time, it still gets that of its write.
  const db = await as('anna');
  await ok(
    db
      .from('session_question_progress')
      .update({ last_answer: right, attempts_count: 4, updated_at: '2020-01-01T00:00:00Z' })
      .eq('session_id', session)
      .select('id'),
  );
  expect((await times(session)).newest).toBeGreaterThan(clicked(at(-1.5)));
});

test('with a clock that is days slow, answers count in the order they arrive', async () => {
  const { right, wrong } = await letters(MINE);
  // Several times: a random order would be right now and then.
  for (let round = 0; round < 4; round++) {
    const session = await newSession('anna', [MINE]);
    expect(await ok(save('anna', { session, letter: right, at: -200_000 }))).toBe(true);
    expect(await ok(save('anna', { session, letter: null, at: -199_990 }))).toBe(true);
    expect(await ok(save('anna', { session, letter: wrong, at: -200_010 }))).toBe(false);
    expect(await oldRow(session)).toMatchObject([
      { initial_answer: right, last_answer: wrong, attempts_count: 3, is_correct: false },
    ]);
  }
});

test('nobody puts rows into the session of somebody else', async () => {
  const session = await newSession('anna', [MINE]);
  const bensSession = await newSession('ben', [FOREIGN]);
  const bens = await as('ben');
  const row = { user_id: ACCOUNTS.ben.id, question_id: FOREIGN, last_answer: 'B' };
  const { error: inserted } = await bens
    .from('session_question_progress')
    .insert({ ...row, session_id: session });
  expect(inserted?.code).toBe('42501');

  // Nor by way of a session of his own, where the same row is fine.
  const { id } = await ok(
    bens
      .from('session_question_progress')
      .insert({ ...row, session_id: bensSession })
      .select('id')
      .single(),
  );
  const { error: moved } = await bens
    .from('session_question_progress')
    .update({ session_id: session })
    .eq('id', id);
  expect(moved?.code).toBe('42501');
});

// The mirror gives up on a row whose answer is no letter, and on the next write
// as well, because that one brings the row before it along. So these leave
// behind an old row that `answer_attempts` knows nothing or too little about.
test('an old answer the mirror has missed still counts as the first', async () => {
  const { right, wrong } = await letters(MINE);
  const session = await newSession('anna', [MINE]);
  const db = await as('anna');
  const { id } = await ok(
    db
      .from('session_question_progress')
      .insert({
        session_id: session,
        user_id: ACCOUNTS.anna.id,
        question_id: MINE,
        last_answer: 'X',
        initial_answer: wrong,
        attempts_count: 1,
        is_correct: false,
      })
      .select('id')
      .single(),
  );
  await ok(
    db.from('session_question_progress').update({ last_answer: wrong }).eq('id', id).select('id'),
  );
  expect(await attempts(session)).toEqual([]);
  await pause();

  const at = (Date.now() - START) / 1000;
  const answer = { id: randomUUID(), session, letter: right, at };
  expect(await ok(save('anna', answer))).toBe(false);
  expect(await ok(save('anna', answer))).toBe(false);
  expect(await attempts(session)).toEqual([
    [wrong, false, 'legacy', 1],
    [right, false, 'app', 1],
  ]);
  expect(await oldRow(session)).toMatchObject([
    { initial_answer: wrong, last_answer: right, attempts_count: 2, is_correct: false },
  ]);
});

test('with a clock that is behind, an old answer still comes first', async () => {
  const { right, wrong } = await letters(MINE);
  const session = await newSession('anna', [MINE]);
  await pause();
  const db = await as('anna');
  await ok(
    db
      .from('session_question_progress')
      .insert({
        session_id: session,
        user_id: ACCOUNTS.anna.id,
        question_id: MINE,
        last_answer: wrong,
        initial_answer: wrong,
        attempts_count: 1,
        is_correct: false,
      })
      .select('id'),
  );
  // After the session began, but before the old answer. With a clock here that is
  // off by more than a second it is not, and this proves nothing.
  const at = (Date.now() - START) / 1000 - 1.5;
  expect(await ok(save('anna', { session, letter: right, at }))).toBe(false);
  expect(await attempts(session)).toEqual([
    [wrong, false, 'legacy', 1],
    [right, false, 'app', 1],
  ]);
  expect(await oldRow(session)).toMatchObject([
    { initial_answer: wrong, last_answer: right, attempts_count: 2, is_correct: false },
  ]);
});

test('an old row the mirror has lost track of is brought up to date', async () => {
  const { right, wrong } = await letters(MINE);
  const session = await newSession('anna', [MINE]);
  const db = await as('anna');
  const { id } = await ok(
    db
      .from('session_question_progress')
      .insert({
        session_id: session,
        user_id: ACCOUNTS.anna.id,
        question_id: MINE,
        last_answer: right,
        initial_answer: right,
        attempts_count: 1,
        is_correct: true,
      })
      .select('id')
      .single(),
  );
  const update = (row: { last_answer: string; attempts_count: number; is_correct: boolean }) =>
    ok(db.from('session_question_progress').update(row).eq('id', id).select('id'));
  await update({ last_answer: wrong, attempts_count: 2, is_correct: false });
  await update({ last_answer: 'X', attempts_count: 3, is_correct: true });
  await update({ last_answer: 'solution_viewed', attempts_count: 4, is_correct: true });
  expect(await attempts(session)).toEqual([
    [right, true, 'legacy', 1],
    [wrong, false, 'legacy', 1],
  ]);
  await pause();

  // Viewing the solution keeps the result, so it shows which one was read.
  const at = (Date.now() - START) / 1000;
  expect(await ok(save('anna', { session, letter: null, at }))).toBe(true);
  expect(await attempts(session)).toEqual([
    [right, true, 'legacy', 1],
    [null, true, 'legacy', 3],
    [null, true, 'app', 1],
  ]);
  expect(await oldRow(session)).toMatchObject([
    { initial_answer: right, attempts_count: 5, is_correct: true },
  ]);
});

test('an old tab goes on with the same question, and nothing counts twice', async () => {
  const { right, wrong } = await letters(MINE);
  const session = await newSession('anna', [MINE]);
  await ok(save('anna', { session, letter: wrong }));
  await ok(save('anna', { session, letter: 'C', at: 60 }));
  const [{ id }] = await oldRow(session);
  const db = await as('anna');
  // What recordAttempt writes.
  await ok(
    db
      .from('session_question_progress')
      .update({ last_answer: right, attempts_count: 3, is_correct: false, viewed_solution: false })
      .eq('id', id)
      .select('id'),
  );
  expect(await attempts(session)).toEqual([
    [wrong, false, 'app', 1],
    ['C', false, 'app', 1],
    [right, false, 'legacy', 1],
  ]);
});

test('what does not belong to the caller is refused', async () => {
  const session = await newSession('anna', [MINE, FOREIGN]);
  const id = randomUUID();
  await ok(save('anna', { id, session, letter: 'A' }));

  const code = async (query: PromiseLike<{ error: { code: string } | null }>) =>
    (await query).error?.code;
  // Ben's private question, although Anna has put it into her session.
  expect(await code(save('anna', { session, question: FOREIGN, letter: 'A' }))).toBe('42501');
  expect(await code(save('anna', { session, question: questionId(1), letter: 'A' }))).toBe('42501');
  expect(await code(save('ben', { session, question: FOREIGN, letter: 'A' }))).toBe('42501');
  expect(await code(save(null, { session, letter: 'A' }))).toBe('42501');
  // The id of another answer, in the same session and in somebody else's.
  expect(await code(save('anna', { id, session, letter: 'B' }))).toBe('23505');
  const bens = await newSession('ben', [FOREIGN]);
  expect(await code(save('ben', { id, session: bens, question: FOREIGN, letter: 'A' }))).toBe(
    '23505',
  );
  expect(await code(save('anna', { session, letter: 'F' }))).toBe('22023');

  // The writing half is out of reach, and so is the table.
  const db = await as('anna');
  expect(await code(db.schema('private' as 'api').rpc('store_answer' as 'save_answer'))).toBe(
    'PGRST106',
  );
  expect(
    await code(
      db.from('answer_attempts').insert({
        id: randomUUID(),
        user_id: ACCOUNTS.anna.id,
        question_id: MINE,
        answer: 'A',
        is_correct: true,
      }),
    ),
  ).toBe('42501');
  expect(await attempts(session)).toHaveLength(1);
});
