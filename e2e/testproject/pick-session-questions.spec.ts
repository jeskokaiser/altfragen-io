import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ACCOUNTS, as, anonymous, cleanUp, questionId, type Account } from './project';
import type { Database } from '../../src/integrations/supabase/types';

// `api.load_session_choices` and `api.pick_session_questions`, over the same HTTP
// interface the app uses for the dialog of a new session. They have to say the same
// as loading everything and filtering it here.

// Marks what these tests add: a file name, a title.
const MARK = 'e2e-pick-questions';
// A rating keeps its question from being deleted, so it goes first.
const clean = async () => {
  const db = await as('anna');
  const { data } = await db.from('questions').select('id').like('filename', `${MARK}%`);
  const ids = (data ?? []).map((row) => row.id);
  const { error } = await db.from('user_progress').delete().in('question_id', ids);
  if (error) throw error;
  await cleanUp(MARK);
};
test.beforeAll(clean);
test.afterAll(clean);

type Args = Database['api']['Functions']['pick_session_questions']['Args'];
type Result<T> = { data: T; error: unknown };
const ok = async <T>(query: PromiseLike<Result<T>>) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as NonNullable<T>;
};

const pick = async (account: Account, args: Args) =>
  ok((await as(account)).schema('api').rpc('pick_session_questions', args).single());
const offered = async (account: Account, p_exam_names?: string[]) =>
  ok((await as(account)).schema('api').rpc('load_session_choices', { p_exam_names }));

const newQuestion = async (
  account: Account,
  fields: Partial<Database['public']['Tables']['questions']['Insert']>,
) => {
  const db = await as(account);
  const id = randomUUID();
  const { error } = await db.from('questions').insert({
    id,
    user_id: ACCOUNTS[account].id,
    visibility: 'private',
    filename: MARK,
    question: MARK,
    option_a: 'A',
    option_b: 'B',
    option_c: '',
    option_d: '',
    option_e: '',
    correct_answer: 'A',
    subject: MARK,
    ...fields,
  });
  expect(error).toBeNull();
  return id;
};

/** What the dialog once worked out itself, from the same tables, without the function. */
const readTables = async (account: Account) => {
  const db = await as(account);
  const [questions, inSessions, outside, ignored] = await Promise.all([
    ok(db.from('questions').select('*').not('filename', 'like', 'e2e-%')),
    ok(db.from('session_question_progress').select('*')),
    ok(db.from('user_progress').select('*')),
    ok(db.from('user_ignored_questions').select('question_id')),
  ]);
  const left = new Set(ignored.map((row) => row.question_id));
  return questions
    .filter((q) => !left.has(q.id))
    .map((q) => {
      const [session] = inSessions
        .filter((row) => row.question_id === q.id)
        .sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
      const rated = outside.find((row) => row.question_id === q.id);
      const answer = session ?? rated;
      const lastAt = [answer?.created_at, answer?.updated_at].filter((at) => !!at).sort();
      return {
        ...q,
        difficulty: rated?.user_difficulty ?? q.difficulty,
        isNew: !answer,
        result: answer?.is_correct ?? null,
        attempts: answer?.attempts_count ?? 0,
        lastAt: lastAt.at(-1) ?? null,
      };
    });
};
type Row = Awaited<ReturnType<typeof readTables>>[number];

const FILTERS: [string, Args, (q: Row) => boolean][] = [
  ['no filter', {}, () => true],
  ['only wrong', { p_only_wrong: true }, (q) => q.result === false],
  ['only new', { p_only_new: true }, (q) => q.isNew],
  ['both at once', { p_only_new: true, p_only_wrong: true }, () => false],
  ['with an image', { p_with_image: true }, (q) => !!q.image_key?.trim()],
  ['own difficulty first', { p_difficulty: 2 }, (q) => q.difficulty === 2],
  [
    'subjects',
    { p_subjects: ['Anatomie', 'Pathologie'] },
    (q) => ['Anatomie', 'Pathologie'].includes(q.subject),
  ],
  ['no subject at all', { p_subjects: [] }, () => false],
  ['years', { p_years: ['2023', '2024'] }, (q) => ['2023', '2024'].includes(q.exam_year ?? '')],
  [
    'one year and semester',
    { p_years: ['2025'], p_semester: 'WS' },
    (q) => q.exam_year === '2025' && q.exam_semester === 'WS',
  ],
  [
    'question sets',
    { p_exam_names: ['Testklausur 1', 'Testklausur 7'] },
    (q) => ['Testklausur 1', 'Testklausur 7'].includes(q.exam_name ?? ''),
  ],
  [
    'several together',
    { p_exam_names: ['Testklausur 1'], p_subjects: ['Anatomie'], p_only_wrong: true },
    (q) => q.exam_name === 'Testklausur 1' && q.subject === 'Anatomie' && q.result === false,
  ],
];

for (const account of ['anna', 'ben', 'cleo'] as const) {
  test(`every filter finds what the dialog finds today: ${account}`, async () => {
    // Other specs answer questions of the same accounts meanwhile, so each filter
    // reads the tables for itself and may try again.
    const check = (name: string, filter: (rows: Row[]) => [Args, (q: Row) => boolean]) =>
      expect(async () => {
        const rows = await readTables(account);
        const [args, fits] = filter(rows);
        const expected = rows.filter(fits).map((q) => q.id);
        const { total, question_ids } = await pick(account, { ...args, p_count: 1000 });
        const seeded = question_ids.filter((id) => rows.some((q) => q.id === id));
        expect([...seeded].sort(), name).toEqual(expected.sort());
        expect(total, name).toBe(question_ids.length);
      }).toPass({ timeout: 15_000 });

    await Promise.all([
      ...FILTERS.map(([name, args, fits]) => check(name, () => [args, fits])),
      // The dialog asks for today. The answers of the seed are older, so the line is drawn
      // in the middle of them.
      check('not since', (rows) => {
        const times = rows.flatMap((q) => q.lastAt ?? []).sort();
        const since = times[Math.floor(times.length / 2)];
        return [{ p_not_answered_since: since }, (q) => !q.lastAt || q.lastAt < since];
      }),
    ]);
  });

  test(`the choice is the one of the dialog: ${account}`, async () => {
    const db = await as(account);
    const questions = await ok(db.from('questions').select('*').not('filename', 'like', 'e2e-%'));
    const sorted = (values: (string | null)[]) =>
      [...new Set(values.filter((v): v is string => !!v))].sort();
    const sets = (await offered(account)).filter((s) => s.exam_name?.startsWith('Testklausur'));
    expect(sets.map((s) => s.exam_name)).toEqual(sorted(questions.map((q) => q.exam_name)));
    for (const set of sets) {
      const its = questions.filter((q) => q.exam_name === set.exam_name);
      expect(set).toEqual({
        exam_name: set.exam_name,
        questions: its.length,
        subjects: sorted(its.map((q) => q.subject)),
        years: sorted(its.map((q) => q.exam_year)),
      });
    }
    expect(await offered(account, [sets[0].exam_name, 'gibt es nicht'])).toEqual([sets[0]]);
    expect(await offered(account, [])).toEqual([]);
  });
}

test('the order puts new questions first, then wrong ones, or goes by attempts', async () => {
  const names = Array.from({ length: 9 }, (_, n) => `Testklausur ${n + 1}`);
  const ascending = (values: number[]) => expect(values).toEqual([...values].sort((a, b) => a - b));
  const rank = (q: Row) => (q.result === null ? 0 : q.result ? 2 : 1);
  // Ben has questions of all three kinds: own ones, shared ones and public ones.
  const place = (q: Row) => (q.user_id === ACCOUNTS.ben.id ? 0 : q.visibility === 'public' ? 2 : 1);

  await expect(async () => {
    const byId = new Map((await readTables('ben')).map((q) => [q.id, q]));
    const order = async (p_order: string) =>
      (await pick('ben', { p_exam_names: names, p_order, p_count: 1000 })).question_ids.map((id) =>
        byId.get(id)!,
      );

    const [first, second] = [await order('new_first'), await order('new_first')];
    ascending(first.map(rank));
    expect(new Set(first.map(rank)).size).toBe(3);
    // Shuffled within: more than a hundred questions never come the same way twice.
    expect(first.map((q) => q.id)).not.toEqual(second.map((q) => q.id));

    ascending((await order('fewest_attempts')).map((q) => q.attempts));
    const random = (await order('random')).map(rank);
    expect(random).not.toEqual([...random].sort());
    expect(random).toHaveLength(first.length);

    // Equal attempts: own questions, then shared ones, then public ones, the newest first.
    const most = await order('most_attempts');
    expect(new Set(most.map(place)).size).toBe(3);
    expect(most.map((q) => q.id)).toEqual(
      [...most]
        .sort(
          (a, b) =>
            b.attempts - a.attempts ||
            place(a) - place(b) ||
            Date.parse(b.created_at) - Date.parse(a.created_at),
        )
        .map((q) => q.id),
    );
  }).toPass({ timeout: 20_000 });
});

test('the count limits the questions, not the total', async () => {
  const args = { p_exam_names: ['Testklausur 1'] };
  const all = await pick('anna', { ...args, p_count: 10000 });
  expect(all.total).toBeGreaterThan(5);
  expect(await pick('anna', args)).toEqual({ total: all.total, question_ids: [] });
  const five = await pick('anna', { ...args, p_count: 5 });
  expect(five.total).toBe(all.total);
  expect(new Set(five.question_ids).size).toBe(5);
});

test('odd values in own questions neither fail nor slip in', async () => {
  const years = { empty: '', none: null, text: 'WS alt', both: '2023/24' };
  const ids: Record<string, string> = {};
  for (const [name, exam_year] of Object.entries(years)) {
    ids[name] = await newQuestion('anna', { exam_year, exam_name: MARK, image_key: '' });
  }
  for (const exam_name of ['', null]) await newQuestion('anna', { exam_name, subject: '' });
  const found = async (args: Args) =>
    new Set((await pick('anna', { p_exam_names: [MARK], p_count: 100, ...args })).question_ids);

  expect((await found({})).size).toBe(4);
  // An empty string stands for questions without a year.
  expect(await found({ p_years: [''] })).toEqual(new Set([ids.empty, ids.none]));
  expect(await found({ p_years: ['2023/24'] })).toEqual(new Set([ids.both]));
  expect((await found({ p_years: ['2023', '2024'] })).size).toBe(0);
  expect((await found({ p_with_image: true })).size).toBe(0);

  const sets = await offered('anna');
  expect(sets.find((s) => s.exam_name === MARK)).toEqual({
    exam_name: MARK,
    questions: 4,
    subjects: [MARK],
    years: ['2023/24', 'WS alt'],
  });
  // Questions without a set are counted under an empty name, a single line for all of them.
  const [none, ...others] = sets.filter((s) => !s.exam_name);
  expect(others).toEqual([]);
  expect(none.exam_name).toBe('');
  expect(none.questions).toBeGreaterThanOrEqual(2);
  expect(none.subjects).not.toContain('');
});

test('an answer and a rating count at once, an ignored question is gone', async () => {
  const db = await as('anna');
  const exam_name = `${MARK} answers`;
  const [answered, rated, ignored, untouched] = await Promise.all(
    [1, 2, 3, 4].map(() => newQuestion('anna', { exam_name, difficulty: 3 })),
  );
  const session = randomUUID();
  await ok(
    db
      .from('training_sessions')
      .insert({
        id: session,
        user_id: ACCOUNTS.anna.id,
        title: MARK,
        filter_settings: {},
        question_ids: [answered],
        total_questions: 1,
      })
      .select(),
  );
  const { error } = await db.schema('api').rpc('save_answer', {
    p_id: randomUUID(),
    p_session_id: session,
    p_question_id: answered,
    p_answer: 'B',
    p_solution_viewed: false,
    p_answered_at: new Date().toISOString(),
  });
  expect(error).toBeNull();
  for (const [table, row] of [
    ['user_progress', { question_id: rated, attempts_count: 0, user_difficulty: 5 }],
    ['user_ignored_questions', { question_id: ignored }],
  ] as const) {
    const { error } = await db.from(table).insert({ user_id: ACCOUNTS.anna.id, ...row } as never);
    expect(error).toBeNull();
  }

  const found = async (args: Args) =>
    (await pick('anna', { p_exam_names: [exam_name], p_count: 100, ...args })).question_ids.sort();
  expect(await found({})).toEqual([answered, rated, untouched].sort());
  expect(await found({ p_only_wrong: true })).toEqual([answered]);
  // Rated just now, never answered: as in the dialog neither new nor left for today.
  expect(await found({ p_only_new: true })).toEqual([untouched]);
  expect(
    await found({ p_not_answered_since: new Date(Date.now() - 60 * 60 * 1000).toISOString() }),
  ).toEqual([untouched]);
  expect(await found({ p_difficulty: 5 })).toEqual([rated]);
  expect(await found({ p_difficulty: 3 })).toEqual([answered, untouched].sort());
});

test('nobody is offered or given what they cannot read', async () => {
  const [annas, bens] = [ACCOUNTS.anna, ACCOUNTS.ben].map((a) => a.questions.map(questionId));
  const all = Array.from({ length: 10 }, (_, n) => `Testklausur ${n + 1}`);
  for (const [account, own] of [
    ['anna', annas],
    ['ben', bens],
  ] as const) {
    for (const p_exam_names of [undefined, all]) {
      const { question_ids } = await pick(account, { p_exam_names, p_count: 10000 });
      const seeded = question_ids.filter((id) => id.startsWith('00000000-'));
      expect(seeded.length).toBeGreaterThan(100);
      expect(seeded.filter((id) => !own.includes(id))).toEqual([]);
    }
  }
  // This set holds private questions of Ben and Cleo and nothing else.
  expect(await offered('anna', ['Testklausur 10'])).toEqual([]);
  expect(await pick('anna', { p_exam_names: ['Testklausur 10'], p_count: 10 })).toEqual({
    total: 0,
    question_ids: [],
  });
});

test('refused: without a login, with a senseless count or order', async () => {
  const code = async (query: PromiseLike<{ error: { code?: string } | null }>) =>
    (await query).error?.code;
  const db = (await as('anna')).schema('api');
  expect(await code(anonymous.schema('api').rpc('load_session_choices'))).toBe('42501');
  expect(await code(anonymous.schema('api').rpc('pick_session_questions', {}))).toBe('42501');
  expect(await code(db.rpc('pick_session_questions', { p_count: -1 }))).toBe('22023');
  expect(await code(db.rpc('pick_session_questions', { p_count: 10001 }))).toBe('22023');
  expect(await code(db.rpc('pick_session_questions', { p_order: 'anders' }))).toBe('22023');
});
