import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  ACCOUNTS,
  as,
  anonymous,
  cleanUp,
  questionId,
  range,
  sessionId,
  type Account,
} from './project';

// `api.load_session_questions`, over the same HTTP interface the app will use.
// It has to say the same as the reads the training screen makes today.

// Marks what these tests add: a title, a comment.
const MARK = 'e2e-load-questions';
test.beforeAll(() => cleanUp(MARK));
test.afterAll(() => cleanUp(MARK));

type Result<T> = { data: T; error: unknown };
const ok = async <T>(query: PromiseLike<Result<T>>) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as NonNullable<T>;
};

type Fields = Record<string, unknown>;
interface LoadedQuestion {
  position: number;
  question_id: string;
  question: Fields | null;
  ai_comments: Fields | null;
  session_answer: Fields | null;
  user_progress: Fields | null;
  is_ignored: boolean;
  comments: Fields[];
}
interface Package {
  current_index: number;
  total_questions: number;
  questions: LoadedQuestion[];
}

const call = async (
  account: Account | null,
  args: { p_session_id: string; p_from?: number; p_count?: number },
) => {
  const db = account ? await as(account) : anonymous;
  return db.schema('api').rpc('load_session_questions', args);
};
/** jsonb, so the generated type says nothing about what is in it. */
const load = async (account: Account, session: string, from?: number, count?: number) =>
  (await ok(
    call(account, { p_session_id: session, p_from: from, p_count: count }),
  )) as unknown as Package;

const newSession = async (account: Account, question_ids: string[], current_index = 0) => {
  const db = await as(account);
  const { id } = await ok(
    db
      .from('training_sessions')
      .insert({
        user_id: ACCOUNTS[account].id,
        title: MARK,
        filter_settings: {},
        question_ids,
        current_index,
        total_questions: question_ids.length,
      })
      .select('id')
      .single(),
  );
  return id;
};

const filled = (row: Fields) =>
  Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null));

// What the package leaves out on purpose: the screen shows none of it.
const NOT_IN_QUESTION = [
  'ai_commentary_processed_at',
  'ai_commentary_queued_at',
  'ai_commentary_status',
  'is_unclear',
  'marked_unclear_at',
  'question_exam_number',
  'updated_at',
];
const NOT_IN_COMMENTS =
  /^(id|question_id|processing_status|created_at|updated_at|.*_model_version)$/;
// The app shows the three old models only where no new one has a general comment.
const OLD_MODELS = /^(openai|claude|gemini)_(general_)?comment/;
const NEW_MODELS = ['chatgpt', 'gemini_new', 'claude_new', 'mistral', 'perplexity', 'deepseek'];
const hasNewModel = (row: Fields) =>
  NEW_MODELS.map((model) => row[`${model}_general_comment`]).some(
    (comment) => comment && !String(comment).startsWith('Fehler:'),
  );
const without = (row: Fields, left: (key: string) => boolean) =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !left(key)));

for (const account of ['anna', 'ben', 'cleo'] as const) {
  test(`a package says the same as the reads of today: ${account}`, async () => {
    const db = await as(account);
    for (const n of [1, 2, 3] as const) {
      const session = sessionId(account, n);
      const { question_ids, current_index } = await ok(
        db
          .from('training_sessions')
          .select('question_ids, current_index')
          .eq('id', session)
          .single(),
      );
      const parts = await Promise.all([
        load(account, session, 0, 10),
        load(account, session, 10, 10),
      ]);
      for (const part of parts) {
        expect(part).toMatchObject({ current_index, total_questions: question_ids.length });
      }
      const loaded = parts.flatMap((part) => part.questions);
      expect(loaded.map((q) => [q.position, q.question_id])).toEqual(
        question_ids.slice(0, 20).map((id, position) => [position, id]),
      );

      const ids = loaded.map((q) => q.question_id);
      const [questions, aiComments, answers, progress, ignored, comments] = await Promise.all([
        ok(db.from('questions').select('*').in('id', ids)),
        ok(db.from('ai_answer_comments').select('*').in('question_id', ids)),
        ok(
          db
            .from('session_question_progress')
            .select(
              'question_id, initial_answer, last_answer, attempts_count, is_correct, viewed_solution',
            )
            .eq('session_id', session)
            .in('question_id', ids),
        ),
        ok(
          db
            .from('user_progress')
            .select('question_id, attempts_count, user_difficulty')
            .in('question_id', ids),
        ),
        ok(db.from('user_ignored_questions').select('question_id').in('question_id', ids)),
        ok(db.from('question_comments').select('*').in('question_id', ids)),
      ]);

      for (const q of loaded) {
        const isIts = (row: { question_id: string | null }) => row.question_id === q.question_id;
        const own = (rows: ({ question_id: string | null } & Fields)[]) => {
          const row = rows.find(isIts);
          return row ? without(row, (key) => key === 'question_id') : null;
        };
        const question = questions.find((row) => row.id === q.question_id);
        expect(q.question).toEqual(without(question ?? {}, (key) => NOT_IN_QUESTION.includes(key)));
        const ai = aiComments.find(isIts);
        expect(q.ai_comments).toEqual(
          ai
            ? filled(
                without(
                  ai,
                  (key) => NOT_IN_COMMENTS.test(key) || (hasNewModel(ai) && OLD_MODELS.test(key)),
                ),
              )
            : null,
        );
        expect(q.session_answer).toEqual(own(answers));
        expect(q.user_progress).toEqual(own(progress));
        expect(q.is_ignored).toBe(ignored.some(isIts));
        // Without what another spec adds while this one reads.
        const seeded = (c: Fields) => !String(c.content).startsWith('e2e-');
        // The name comes from `profiles`, where everybody reads only their own.
        expect(new Set(q.comments.filter(seeded))).toEqual(
          new Set(
            comments
              .filter((c) => isIts(c) && seeded(c))
              .map((c) => ({
                ...c,
                user_name: c.user_id === ACCOUNTS[account].id ? account : null,
              })),
          ),
        );
      }
    }
  });
}

test('without a position it begins where the session stands', async () => {
  const session = await newSession('anna', [1, 2, 3, 4, 5, 6, 7, 8, 9].map(questionId), 2);
  const positions = async (from?: number, count?: number) =>
    (await load('anna', session, from, count)).questions.map((q) => q.position);
  expect(await positions()).toEqual([2, 3, 4, 5, 6]);
  expect(await positions(0, 1)).toEqual([0]);
  expect(await positions(7, 10)).toEqual([7, 8]);
  for (const beyond of [9, 2147483647]) {
    expect(await load('anna', session, beyond)).toEqual({
      current_index: 2,
      total_questions: 9,
      questions: [],
    });
  }
});

test('a session its owner has written by hand does not break the limits', async () => {
  const db = await as('anna');
  const ids = range(1, 40).map(questionId);
  const session = await newSession('anna', ids);
  const change = async (to: { question_ids?: string[]; current_index?: number }) => {
    const { error } = await db.from('training_sessions').update(to).eq('id', session);
    expect(error).toBeNull();
  };
  // The column takes a nested list, and one slice of that holds all of them.
  await change({ question_ids: [ids] as unknown as string[] });
  expect((await load('anna', session, 0, 2)).questions).toHaveLength(2);
  await change({ question_ids: ids, current_index: 2147483647 });
  expect((await load('anna', session)).questions).toEqual([]);
  await change({ current_index: -5 });
  expect((await load('anna', session)).questions[0].position).toBe(0);
});

test('a question that cannot be read keeps its place, without content', async () => {
  // 261 is Ben's private one, 151 belongs to the other university, one is gone.
  const ids = [questionId(261), questionId(1), questionId(151), randomUUID(), questionId(201)];
  const { questions } = await load('anna', await newSession('anna', ids));
  expect(questions.map((q) => q.question?.id ?? null)).toEqual([null, ids[1], null, null, ids[4]]);
  for (const position of [0, 2, 3]) {
    expect(questions[position]).toEqual({ position, question_id: ids[position], question: null });
  }
});

test('an answer is there right away, whichever path has saved it', async () => {
  const db = await as('anna');
  const [first, second] = [questionId(201), questionId(202)];
  const session = await newSession('anna', [first, second]);
  await ok(
    db.schema('api').rpc('save_answer', {
      p_id: randomUUID(),
      p_session_id: session,
      p_question_id: first,
      p_answer: 'E',
      p_solution_viewed: false,
      p_answered_at: new Date().toISOString(),
    }),
  );
  const { error } = await db.from('session_question_progress').insert({
    session_id: session,
    user_id: ACCOUNTS.anna.id,
    question_id: second,
    initial_answer: 'solution_viewed',
    last_answer: 'solution_viewed',
    attempts_count: 1,
    is_correct: false,
    viewed_solution: true,
  });
  expect(error).toBeNull();

  const { questions } = await load('anna', session);
  expect(questions.map((q) => q.session_answer)).toEqual([
    {
      initial_answer: 'E',
      last_answer: 'E',
      attempts_count: 1,
      is_correct: false,
      viewed_solution: false,
    },
    {
      initial_answer: 'solution_viewed',
      last_answer: 'solution_viewed',
      attempts_count: 1,
      is_correct: false,
      viewed_solution: true,
    },
  ]);
  // The same question in another session is still open.
  const other = await load('anna', await newSession('anna', [first]));
  expect(other.questions[0].session_answer).toBeNull();
});

test('a private note stays with its author', async () => {
  const session = { anna: '', ben: '' };
  for (const account of ['anna', 'ben'] as const) {
    session[account] = await newSession(account, [questionId(2)]);
  }
  const ben = await as('ben');
  for (const is_private of [true, false]) {
    const { error } = await ben.from('question_comments').insert({
      question_id: questionId(2),
      user_id: ACCOUNTS.ben.id,
      content: `${MARK} ${is_private}`,
      is_private,
    });
    expect(error).toBeNull();
  }
  const contents = async (account: 'anna' | 'ben') =>
    (await load(account, session[account])).questions[0].comments.map((c) => c.content);
  expect(await contents('ben')).toEqual([`${MARK} true`, `${MARK} false`]);
  expect(await contents('anna')).toEqual([`${MARK} false`]);
});

test('only the own session, and only a sensible package', async () => {
  const refused = async (code: string, ...args: Parameters<typeof call>) => {
    const { data, error } = await call(...args);
    expect(data).toBeNull();
    expect((error as { code?: string } | null)?.code).toBe(code);
  };
  await refused('42501', 'anna', { p_session_id: sessionId('ben', 1) });
  await refused('42501', 'anna', { p_session_id: randomUUID() });
  await refused('42501', null, { p_session_id: sessionId('anna', 1) });
  await refused('22023', 'anna', { p_session_id: sessionId('anna', 1), p_from: -1 });
  await refused('22023', 'anna', { p_session_id: sessionId('anna', 1), p_count: 0 });
  await refused('22023', 'anna', { p_session_id: sessionId('anna', 1), p_count: 11 });
});
