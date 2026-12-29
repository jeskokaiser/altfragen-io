import { expect, test } from '@playwright/test';
import { ACCOUNTS, as, cleanUp } from './project';

// Until the new answer path takes over, the triggers `mirror_answer` copy every
// write to the two old answer tables into the new ones. The writes below are the
// ones the app makes: recordAttempt, setUserDifficulty and recordAnswerAttempt.

// Marks what these tests add: a title or a file name.
const MARK = 'e2e-mirror';

type Result<T> = { data: T; error: unknown };
const ok = async <T>(query: PromiseLike<Result<T>>) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as NonNullable<T>;
};

/** An answer without a session keeps its question from being deleted. */
const cleanAnswers = async () => {
  const db = await as('anna');
  const mine = await ok(db.from('questions').select('id').like('filename', `${MARK}%`));
  const ids = mine.map((row) => row.id);
  await ok(db.from('user_progress').delete().in('question_id', ids).select('id'));
  await cleanUp(MARK);
};
test.beforeAll(cleanAnswers);
test.afterAll(cleanAnswers);

const user_id = ACCOUNTS.anna.id;

const addQuestion = async () => {
  const db = await as('anna');
  const { id } = await ok(
    db
      .from('questions')
      .insert({
        user_id,
        question: 'Neue Frage?',
        option_a: 'Alpha',
        option_b: 'Beta',
        option_c: 'Gamma',
        option_d: 'Delta',
        option_e: 'Epsilon',
        correct_answer: 'A',
        subject: 'Anatomie',
        difficulty: 3,
        filename: `${MARK}.csv`,
      })
      .select('id')
      .single(),
  );
  return id;
};

const attempts = async (question_id: string) => {
  const db = await as('anna');
  return ok(
    db
      .from('answer_attempts')
      .select(
        'answer, is_correct, attempts_count, solution_viewed, session_id, source, answered_at',
      )
      .eq('question_id', question_id)
      .order('answered_at'),
  );
};
const ratings = async (question_id: string) => {
  const db = await as('anna');
  return ok(
    db
      .from('question_difficulty_ratings')
      .select('user_id, difficulty')
      .eq('question_id', question_id),
  );
};

test('answers in a session reach the new table, each attempt as its own', async () => {
  const db = await as('anna');
  const question_id = await addQuestion();
  const { id: session_id } = await ok(
    db
      .from('training_sessions')
      .insert({
        user_id,
        title: MARK,
        filter_settings: {},
        question_ids: [question_id],
        total_questions: 1,
      })
      .select('id')
      .single(),
  );
  // A new builder per call: a used one keeps its filters.
  const progress = () => db.from('session_question_progress');
  const { id } = await ok(
    progress()
      .insert({
        session_id,
        user_id,
        question_id,
        last_answer: 'A',
        initial_answer: 'A',
        attempts_count: 1,
        is_correct: true,
      })
      .select('id')
      .single(),
  );
  const kept = { session_id, source: 'legacy' };
  const first = {
    ...kept,
    answer: 'A',
    is_correct: true,
    attempts_count: 1,
    solution_viewed: false,
  };
  expect(await attempts(question_id)).toMatchObject([first]);

  const update = (last_answer: string, attempts_count: number) =>
    ok(
      progress()
        .update({
          last_answer,
          attempts_count,
          is_correct: false,
          viewed_solution: last_answer === 'solution_viewed',
        })
        .eq('id', id)
        .select('id'),
    );
  await update('B', 2);
  const second = { ...first, answer: 'B', is_correct: false };
  expect(await attempts(question_id)).toMatchObject([first, second]);
  await update('solution_viewed', 3);
  const later = { ...second, answer: null, attempts_count: 2, solution_viewed: true };
  expect(await attempts(question_id)).toMatchObject([first, later]);

  await ok(db.from('training_sessions').delete().eq('id', session_id).select('id'));
  expect(await attempts(question_id)).toEqual([]);
});

test('a rating is not an answer, before one or after one', async () => {
  const db = await as('anna');
  const question_id = await addQuestion();
  const progress = () => db.from('user_progress');
  await ok(
    progress()
      .insert({ user_id, question_id, user_difficulty: 4, attempts_count: 0 })
      .select('id')
      .single(),
  );
  expect(await ratings(question_id)).toEqual([{ user_id, difficulty: 4 }]);
  expect(await attempts(question_id)).toEqual([]);

  const update = (row: { user_difficulty: number } | { user_answer: string }) =>
    ok(
      progress()
        .update('user_answer' in row ? { ...row, attempts_count: 2, is_correct: true } : row)
        .eq('question_id', question_id)
        .select('id'),
    );
  await update({ user_answer: 'A' });
  const answered = await attempts(question_id);
  // The old path counts the rating as a first attempt, and the mirror follows it.
  expect(answered).toMatchObject([
    { answer: null, is_correct: null, attempts_count: 1 },
    { answer: 'A', is_correct: true, attempts_count: 1 },
  ]);

  await update({ user_difficulty: 2 });
  expect(await ratings(question_id)).toEqual([{ user_id, difficulty: 2 }]);
  // Not even the time of the answer has moved.
  expect(await attempts(question_id)).toEqual(answered);
});

test('a value the new table refuses does not stop the old one', async () => {
  const db = await as('anna');
  const question_id = await addQuestion();
  await ok(
    db
      .from('user_progress')
      .insert({ user_id, question_id, user_answer: 'X', is_correct: false })
      .select('id')
      .single(),
  );
  expect(await attempts(question_id)).toEqual([]);
});
