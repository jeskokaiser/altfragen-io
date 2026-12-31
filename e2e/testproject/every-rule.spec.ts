import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { expect, test } from '@playwright/test';
import type { Database } from '../../src/integrations/supabase/types';
import {
  ACCOUNTS,
  anonymous,
  as,
  cleanUp,
  questionId,
  questionNumber,
  range,
  SET_A,
  SPECIAL,
  UNI_A,
  UNI_B,
  type Login,
} from './project';

// Every table, view, function in `public` and bucket, one by one, so that no rule
// goes without a test. What the rules mean for people is in access.spec.ts, and
// the functions in `api` have specs of their own.
//
// Emil and Finn own the rows added here where they can: the other specs count
// what Anna, Ben and Cleo have, and may run at the same time.
//
// These tests see what the API lets through, not each rule by itself: it finds a
// row to change or delete only by reading it. Where people read nothing but their
// own rows, a rule for changing or deleting that is too wide has no effect and
// shows only once the rule for reading is too wide as well.

// Marks what these tests add: a title, a file name or a comment.
const MARK = 'e2e-rules';

type Public = Database['public'];
type Functions = Public['Functions'];

/**
 * Who may do what, per table and view. A new one fails the typecheck until it
 * has a line here.
 */
const TABLES = {
  // Not even the right to ask.
  ai_commentary_pipeline_status: 'closed view',
  ai_commentary_priority: 'closed',
  ai_commentary_priority_open: 'closed view',
  contract_cancellations: 'closed',
  // The server's. Asking is allowed and shows nothing; the seed has a row in each.
  ai_commentary_batch_jobs: 'hidden',
  ai_commentary_job_queue: 'hidden',
  ai_commentary_state: 'hidden',
  ai_private_credits_ledger: 'hidden',
  ai_private_quota_ledger: 'hidden',
  disposable_email_blocklist: 'hidden',
  job_progress: 'hidden',
  subject_jobs: 'hidden',
  // Users read, the server writes (nobody yet in `question_sets` and
  // `question_set_subjects`). Who reads which row: access.spec.ts.
  ai_answer_comments: 'read-only',
  ai_commentary_settings: 'read-only',
  ai_commentary_summaries: 'read-only',
  answer_attempts: 'read-only',
  question_difficulty_ratings: 'read-only',
  question_set_subjects: 'read-only',
  question_sets: 'read-only',
  subscribers: 'read-only',
  universities: 'read-only',
  // Everybody reads and writes what is theirs, see OWN.
  session_question_progress: 'own',
  training_sessions: 'own',
  upcoming_exams: 'own',
  user_ai_comment_usage: 'own',
  user_ignored_questions: 'own',
  user_preferences: 'own',
  user_private_ai_quota: 'own',
  user_progress: 'own',
  // Rules of their own, each with a test below, in access.spec.ts, recall-rooms.spec.ts, recall-comments.spec.ts or
  // uploads.spec.ts.
  campaigns: 'own test',
  profiles: 'own test',
  question_comments: 'own test',
  questions: 'own test',
  recall_cards: 'own test',
  recall_comment_authors: 'own test',
  recall_comments: 'own test',
  recall_confirmations: 'own test',
  recall_entries: 'own test',
  recall_hidden_comments: 'own test',
  recall_hidden_texts: 'own test',
  recall_rooms: 'own test',
  recall_votes: 'own test',
  university_moderators: 'own test',
  upcoming_exam_questions: 'own test',
  uploads: 'own test',
} satisfies Record<
  keyof Public['Tables'] | keyof Public['Views'],
  'closed' | 'closed view' | 'hidden' | 'read-only' | 'own' | 'own test'
>;

type Kind = (typeof TABLES)[keyof typeof TABLES];
type Of<K extends Kind> = {
  [T in keyof typeof TABLES]: (typeof TABLES)[T] extends K ? T : never;
}[keyof typeof TABLES];
const tables = <K extends Kind>(kind: K) =>
  Object.entries(TABLES).flatMap(([table, its]) => (its === kind ? [table as Of<K>] : []));

const { anna, ben, cleo } = ACCOUNTS;
const { dora, emil, finn } = SPECIAL;

/** Without the types: these tests also ask for what the types rule out. */
const untyped = async (login: Login | null) =>
  (login ? await as(login) : anonymous) as unknown as SupabaseClient;

type Row = Record<string, unknown>;
type Result = PromiseLike<{ data: unknown; error: { code?: string; message: string } | null }>;

const ok = async (query: Result) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as Row[];
};
/** Refused by a rule or a missing right, not by a typing mistake in the test. */
const refused = async (query: Result) => {
  const { data, error } = await query;
  expect(error, `allowed, returned ${JSON.stringify(data)}`).toMatchObject({ code: '42501' });
};
/** The rule finds nothing to change, or the right is missing as well. */
const changesNothing = async (query: Result) => {
  const { data, error } = await query;
  if (error) expect(error.code).toBe('42501');
  else expect(data).toEqual([]);
};

const newQuestion = (user_id: string) => ({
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
});

const cleanUpAll = async () => {
  for (const login of ['emil', 'finn'] as const) {
    const db = await untyped(login);
    const mine = await ok(db.from('questions').select('id').like('filename', `${MARK}%`));
    // A question with an answer in the old table cannot be deleted.
    const ids = mine.map(({ id }) => id);
    await ok(db.from('user_progress').delete().in('question_id', ids).select('id'));
    await ok(db.from('upcoming_exams').delete().like('title', `${MARK}%`).select('id'));
  }
  const admin = await untyped('dora');
  await ok(admin.from('campaigns').delete().like('title', `${MARK}%`).select('id'));
  await ok(admin.from('university_moderators').delete().eq('user_id', ben.id).select('id'));
  const pdfs = (await untyped('ben')).storage.from('temp_pdfs');
  const { data: files } = await pdfs.list(ben.id);
  if (files?.length) await pdfs.remove(files.map(({ name }) => `${ben.id}/${name}`));
  // Dora as well: she may delete what Anna has shared here.
  await cleanUp(MARK, ['anna', 'ben', 'dora', 'emil', 'finn']);
};
test.beforeAll(cleanUpAll);
test.afterAll(cleanUpAll);

for (const table of [...tables('closed'), ...tables('closed view')]) {
  test(`${table}: closed`, async () => {
    for (const login of [null, 'ben', 'dora'] as const) {
      const db = await untyped(login);
      await refused(db.from(table).select('*').limit(1));
      if (TABLES[table] === 'closed') await refused(db.from(table).insert({}));
    }
  });
}

/**
 * The row most likely to slip through a rule that is too wide: about the caller,
 * and about a question they can read, for Ben even their own.
 */
const LIKELY: Record<Of<'hidden' | 'read-only'>, (me: string, question: string) => Row> = {
  ai_commentary_batch_jobs: (_, id) => ({ provider: 'e2e', batch_id: MARK, question_ids: [id] }),
  ai_commentary_job_queue: (_, id) => ({ question_id: id }),
  ai_commentary_state: (_, id) => ({ question_id: id }),
  ai_private_credits_ledger: (me) => ({
    user_id: me,
    credits_delta: 1,
    source: MARK,
    ref: randomUUID(),
  }),
  ai_private_quota_ledger: (me, id) => ({ user_id: me, question_id: id, kind: 'full' }),
  disposable_email_blocklist: () => ({ id: MARK }),
  job_progress: () => ({
    id: MARK,
    status: 'pending',
    message: MARK,
    created_at: '2000-01-01',
    updated_at: '2000-01-01',
  }),
  subject_jobs: (me) => ({ id: randomUUID(), user_id: me, type: 'assign', status: 'pending' }),
  ai_answer_comments: (_, id) => ({ question_id: id }),
  ai_commentary_settings: () => ({}),
  ai_commentary_summaries: (_, id) => ({ question_id: id }),
  answer_attempts: (me, id) => ({
    id: randomUUID(),
    user_id: me,
    question_id: id,
    answer: 'A',
    is_correct: true,
  }),
  question_difficulty_ratings: (me, id) => ({ user_id: me, question_id: id, difficulty: 1 }),
  question_set_subjects: () => ({ question_set_id: SET_A, name: MARK }),
  question_sets: () => ({ university_id: UNI_A, name: MARK }),
  subscribers: (me) => ({ user_id: me, email: MARK, subscribed: true }),
  universities: () => ({ name: MARK, email_domain: 'e2e.test' }),
};
const addsNothing = async (table: Of<'hidden' | 'read-only'>) => {
  await refused((await untyped(null)).from(table).insert(LIKELY[table](ben.id, questionId(181))));
  for (const [login, me, question] of [
    ['ben', ben.id, 261],
    ['dora', dora.id, 1],
  ] as const) {
    await refused(
      (await untyped(login)).from(table).insert(LIKELY[table](me, questionId(question))),
    );
  }
};

for (const table of tables('hidden')) {
  test(`${table}: hidden`, async () => {
    for (const login of [null, 'anna', 'ben', 'cleo', 'dora'] as const) {
      const db = await untyped(login);
      expect(await ok(db.from(table).select('*').limit(1)), `${login}`).toEqual([]);
    }
    await addsNothing(table);
  });
}

for (const table of tables('read-only')) {
  test(`${table}: only the server writes`, async () => {
    // What an account can read it could also change, if a rule allowed that.
    for (const login of ['ben', 'dora'] as const) {
      const db = await untyped(login);
      const [row] = await ok(db.from(table).select('*').limit(1));
      if (login === 'ben') expect(row, 'the seed has a row to try it on').toBeTruthy();
      if (!row) continue;
      const [column, value] = Object.entries(row)[0];
      const same = db.from(table).update({ [column]: value });
      await changesNothing(same.eq(column, value).select(column));
      await changesNothing(db.from(table).delete().eq(column, value).select(column));
      expect(await ok(db.from(table).select('*').eq(column, value).limit(1))).toEqual([row]);
    }
    await addsNothing(table);
  });
}

interface Own {
  /** The column that names the owner. */
  owner: string;
  row: (its: { question: string; session: string }) => Row;
  change: Row;
  /** What the owner may do besides reading and adding. */
  may: ('update' | 'delete')[];
  /** For a row that cannot be deleted again: the columns that find it next time. */
  found?: string;
}
const OWN: Record<Of<'own'>, Own> = {
  session_question_progress: {
    owner: 'user_id',
    row: ({ question, session }) => ({ question_id: question, session_id: session }),
    change: { last_answer: 'B' },
    may: ['update', 'delete'],
  },
  training_sessions: {
    owner: 'user_id',
    row: () => ({ title: MARK, filter_settings: {}, question_ids: [], total_questions: 0 }),
    change: { status: 'paused' },
    may: ['update', 'delete'],
  },
  upcoming_exams: {
    owner: 'created_by',
    row: () => ({ title: MARK, due_date: '2099-01-01' }),
    change: { subject: 'Anatomie' },
    may: ['update', 'delete'],
  },
  user_ai_comment_usage: {
    owner: 'user_id',
    row: () => ({ date: '2000-01-01', usage_count: 1 }),
    change: { usage_count: 2 },
    may: ['update'],
    found: 'user_id,date',
  },
  user_ignored_questions: {
    owner: 'user_id',
    row: ({ question }) => ({ question_id: question }),
    change: { marked_unclear_at: '2099-01-01' },
    may: ['delete'],
  },
  user_preferences: {
    owner: 'user_id',
    row: () => ({ enhanced_ai_version: 'none' }),
    change: { immediate_feedback: true },
    may: ['update'],
    found: 'user_id',
  },
  user_private_ai_quota: {
    owner: 'user_id',
    row: () => ({ month_start: '2000-01-01' }),
    change: { free_used_count: 1 },
    may: ['update'],
    found: 'user_id,month_start',
  },
  user_progress: {
    owner: 'user_id',
    row: ({ question }) => ({ question_id: question, user_answer: 'A', is_correct: true }),
    change: { user_answer: 'B' },
    may: ['update', 'delete'],
  },
};

for (const table of tables('own')) {
  test(`${table}: everybody has their own rows`, async () => {
    const { owner, row, change, may, found } = OWN[table];
    const emils = await untyped('emil');
    const finns = await untyped('finn');
    const nobody = await untyped(null);

    /** A new row of this account, not stored yet, with a question and a session to refer to. */
    const prepare = async (db: SupabaseClient, me: string) => {
      const [question] = await ok(db.from('questions').insert(newQuestion(me)).select('id'));
      const [session] = await ok(
        db
          .from('training_sessions')
          .insert({ ...OWN.training_sessions.row({ question: '', session: '' }), user_id: me })
          .select('id'),
      );
      return {
        ...row({ question: question.id as string, session: session.id as string }),
        [owner]: me,
      };
    };
    const emilsRow = await prepare(emils, emil.id);
    const finnsRow = await prepare(finns, finn.id);

    await refused(nobody.from(table).insert(emilsRow));
    await refused(finns.from(table).insert(emilsRow));
    const added = found
      ? emils.from(table).upsert(emilsRow, { onConflict: found })
      : emils.from(table).insert(emilsRow);
    const [before] = await ok(added.select('*'));
    const here = (db: SupabaseClient) => db.from(table).select('*').eq('id', before.id);

    expect(await ok(here(nobody))).toEqual([]);
    expect(await ok(here(finns))).toEqual([]);
    expect(await ok(finns.from(table).update(change).eq('id', before.id).select('id'))).toEqual([]);
    expect(await ok(finns.from(table).delete().eq('id', before.id).select('id'))).toEqual([]);
    // Taking the row over does not work either.
    await refused(finns.from(table).upsert({ ...finnsRow, id: before.id }));
    expect(await ok(here(emils))).toEqual([before]);

    const mine = await ok(emils.from(table).update(change).eq('id', before.id).select('*'));
    if (may.includes('update')) {
      expect(mine).toMatchObject([{ id: before.id, [owner]: emil.id }]);
      await refused(
        emils
          .from(table)
          .update({ [owner]: finn.id })
          .eq('id', before.id),
      );
    } else {
      expect(mine).toEqual([]);
    }
    const gone = await ok(emils.from(table).delete().eq('id', before.id).select('id'));
    expect(gone).toHaveLength(may.includes('delete') ? 1 : 0);
  });
}

test('upcoming_exam_questions: the owner of the exam decides', async () => {
  const emils = await untyped('emil');
  const finns = await untyped('finn');
  const [exam] = await ok(
    emils
      .from('upcoming_exams')
      .insert({ title: MARK, due_date: '2099-01-01', created_by: emil.id })
      .select('id'),
  );
  // A public question, so only the exam keeps Finn out.
  const row = { exam_id: exam.id, question_id: questionId(181), source: 'personal' };
  const table = (db: SupabaseClient) => db.from('upcoming_exam_questions');
  const here = (db: SupabaseClient) => table(db).select('source').eq('exam_id', exam.id);

  await refused(table(await untyped(null)).insert(row));
  await refused(table(finns).insert(row));
  expect(await ok(table(emils).insert(row).select('source'))).toHaveLength(1);

  expect(await ok(here(emils))).toHaveLength(1);
  expect(await ok(here(finns))).toEqual([]);
  expect(await ok(here(await untyped(null)))).toEqual([]);
  expect(await ok(table(finns).delete().eq('exam_id', exam.id).select('source'))).toEqual([]);
  // Nobody changes a link, not even its owner: it is removed and added.
  const changed = table(emils).update({ source: 'university' }).eq('exam_id', exam.id);
  expect(await ok(changed.select('source'))).toEqual([]);
  expect(await ok(table(emils).delete().eq('exam_id', exam.id).select('source'))).toHaveLength(1);
});

test('question_comments: only the author changes a comment', async () => {
  const bens = await untyped('ben');
  const comments = (db: SupabaseClient) => db.from('question_comments');
  // One of each university, away from the questions with comments in the seed.
  const [OF_A, OF_B] = [questionId(150), questionId(180)];
  // Public and on a question of their university: Ben reads it.
  const [ofAnna] = await ok(
    comments(await untyped('anna'))
      .insert({ question_id: OF_A, user_id: anna.id, content: MARK, is_private: false })
      .select('*'),
  );
  const here = () => comments(bens).select('*').eq('id', ofAnna.id);
  expect(await ok(here())).toEqual([ofAnna]);
  const change = { content: `${MARK} geändert` };
  expect(await ok(comments(bens).update(change).eq('id', ofAnna.id).select('id'))).toEqual([]);
  expect(await ok(comments(bens).delete().eq('id', ofAnna.id).select('id'))).toEqual([]);
  await refused(comments(bens).upsert({ ...ofAnna, user_id: ben.id }));
  expect(await ok(here())).toEqual([ofAnna]);

  const [mine] = await ok(
    comments(bens)
      .insert({ question_id: OF_A, user_id: ben.id, content: MARK, is_private: false })
      .select('id'),
  );
  expect(await ok(comments(bens).update(change).eq('id', mine.id).select('id'))).toHaveLength(1);
  await refused(comments(bens).update({ user_id: anna.id }).eq('id', mine.id));
  // The other university does not get to read it, on no way.
  await refused(comments(bens).update({ question_id: OF_B }).eq('id', mine.id));
  await ok(comments(bens).update({ is_private: true }).eq('id', mine.id).select('id'));
  await ok(comments(bens).update({ question_id: OF_B }).eq('id', mine.id).select('id'));
  await refused(comments(bens).update({ is_private: false }).eq('id', mine.id));
  expect(await ok(comments(bens).delete().eq('id', mine.id).select('id'))).toHaveLength(1);
});

test('campaigns: everybody reads the running ones, only an admin writes', async () => {
  const campaigns = (db: SupabaseClient) => db.from('campaigns');
  const seeded = (db: SupabaseClient) =>
    campaigns(db).select('id, title').not('title', 'like', `${MARK}%`);
  expect(await ok(seeded(await untyped(null)))).toEqual([]);

  const bens = await untyped('ben');
  // Not the one that is switched off, nor the one that has ended.
  const [running, ...more] = await ok(seeded(bens));
  expect([running.title, more]).toEqual(['Künftige Kampagne', []]);
  const row = { title: MARK, description: 'Künstlich.', start_date: '2099-01-01' };
  await refused(campaigns(bens).insert(row));
  const taken = campaigns(bens).update({ title: running.title }).eq('id', running.id);
  expect(await ok(taken.select('id'))).toEqual([]);
  expect(await ok(campaigns(bens).delete().eq('id', running.id).select('id'))).toEqual([]);

  const admin = await untyped('dora');
  const [{ id }] = await ok(campaigns(admin).insert(row).select('id'));
  const change = { description: 'Geändert.' };
  expect(await ok(campaigns(admin).update(change).eq('id', id).select('id'))).toHaveLength(1);
  expect(await ok(campaigns(admin).delete().eq('id', id).select('id'))).toHaveLength(1);
});

test('university_moderators: visible in the university, only an admin writes', async () => {
  const moderators = (db: SupabaseClient) => db.from('university_moderators');
  const seen = async (login: Login | null) => {
    const rows = await ok(
      moderators(await untyped(login))
        .select('user_id')
        .neq('user_id', ben.id),
    );
    return rows.map((row) => row.user_id).sort();
  };
  expect(await seen(null)).toEqual([]);
  expect(await seen('finn')).toEqual([]);
  expect(await seen('ben')).toEqual([anna.id]);
  expect(await seen('cleo')).toEqual([cleo.id]);
  expect(await seen('dora')).toEqual([anna.id, cleo.id]);

  const bens = await untyped('ben');
  const row = { university_id: UNI_A, user_id: ben.id };
  await refused(moderators(bens).insert(row));
  const taken = moderators(bens).update({ user_id: ben.id }).eq('user_id', anna.id);
  expect(await ok(taken.select('id'))).toEqual([]);
  expect(await ok(moderators(bens).delete().eq('user_id', anna.id).select('id'))).toEqual([]);

  const admin = await untyped('dora');
  const [{ id }] = await ok(moderators(admin).insert(row).select('id'));
  const moved = moderators(admin).update({ university_id: UNI_B }).eq('id', id);
  expect(await ok(moved.select('id'))).toHaveLength(1);
  expect(await ok(moderators(admin).delete().eq('id', id).select('id'))).toHaveLength(1);
});

const PUBLIC_QUESTIONS = range(181, 200);
const readable = async (db: SupabaseClient) => {
  const rows = await ok(db.from('questions').select('id'));
  return rows
    .map(({ id }) => questionNumber(id as string))
    .filter((n) => n !== null)
    .sort((a, b) => a - b);
};

for (const [name, me, why] of [
  ['emil', emil, 'an unconfirmed address'],
  ['finn', finn, 'no university'],
] as const) {
  test(`questions: with ${why} only public and own ones, and nothing to share`, async () => {
    const db = await untyped(name);
    expect(await readable(db)).toEqual(PUBLIC_QUESTIONS);
    expect(await ok(db.from('question_comments').select('id'))).toEqual([]);
    expect(await ok(db.from('ai_answer_comments').select('id'))).toEqual([]);

    const question = newQuestion(me.id);
    const [{ id }] = await ok(db.from('questions').insert(question).select('id'));
    for (const shared of [
      { visibility: 'university', university_id: UNI_A },
      { visibility: 'public', university_id: null },
    ]) {
      await refused(db.from('questions').insert({ ...question, ...shared }));
      await refused(db.from('questions').update(shared).eq('id', id));
    }
    const comment = { user_id: me.id, content: MARK, question_id: questionId(1) };
    await refused(db.from('question_comments').insert({ ...comment, is_private: false }));
    expect(await ok(db.from('questions').delete().eq('id', id).select('id'))).toHaveLength(1);
  });
}

test('questions: an admin deletes what the own university shares, and edits public ones', async () => {
  const admin = await untyped('dora');
  // Reading is no different from other members: nothing private, no other university.
  expect(await readable(admin)).toEqual([...range(1, 150), ...PUBLIC_QUESTIONS]);
  expect(await ok(admin.from('profiles').select('id'))).toEqual([{ id: dora.id }]);

  const annas = await untyped('anna');
  const shared = { ...newQuestion(anna.id), visibility: 'university', university_id: UNI_A };
  const [{ id }] = await ok(annas.from('questions').insert(shared).select('id'));
  await refused(admin.from('questions').update({ user_id: dora.id }).eq('id', id));
  await refused(
    admin.from('questions').update({ visibility: 'public', university_id: null }).eq('id', id),
  );
  expect(await ok(admin.from('questions').delete().eq('id', id).select('id'))).toHaveLength(1);

  // Question 181 is Anna's and public. The value it already has: nothing changes.
  const ofAnna = questionId(181);
  const same = admin.from('questions').update({ difficulty: 2 }).eq('id', ofAnna);
  expect(await ok(same.select('id'))).toHaveLength(1);
  expect(await ok(admin.from('questions').delete().eq('id', ofAnna).select('id'))).toEqual([]);
});

// Per function: who may call it, and arguments to try it with, which can depend
// on the caller. A new one fails the typecheck until it has a line here.
const SOMEBODY = anna.id;
const NOBODY = '00000000-0000-4000-b000-000000000000';
const FUNCTIONS: {
  [F in keyof Functions]: [
    'server' | 'users' | 'everybody' | 'leftover',
    Functions[F]['Args'] | ((me: string) => Functions[F]['Args']),
  ];
} = {
  ai_commentary_claim_next_batch: ['server', { batch_size: 1, worker_id: MARK }],
  ai_question_content_hash: ['server', { p_question_id: questionId(1) }],
  check_user_university_match: ['server', { user_uuid: SOMEBODY, university_uuid: UNI_A }],
  // Nobody's id: were this allowed, it would really delete the account.
  delete_user_account: ['server', { p_user_id: NOBODY }],
  get_question_session_id: ['server', { question_uuid: questionId(1) }],
  has_role: ['server', { _user_id: SOMEBODY, _role: 'admin' }],
  is_premium_user: ['server', { p_user_id: SOMEBODY }],
  is_verified_in_university: ['server', { p_university_id: UNI_A }],
  store_legacy_answer: [
    'server',
    {
      p_id: NOBODY,
      p_user_id: NOBODY,
      p_question_id: NOBODY,
      p_session_id: NOBODY,
      p_first_answer: 'A',
      p_last_answer: 'A',
      p_is_correct: true,
      p_attempts_count: 1,
      p_created_at: '2000-01-01',
      p_updated_at: '2000-01-01',
      p_overwrite: false,
    },
  ],
  update_question_answer_stats: ['server', {}],
  // The services that read uploads.
  claim_upload: ['server', { p_reader: MARK }],
  report_upload: ['server', { p_id: NOBODY, p_attempt: 1 }],
  finish_upload: ['server', { p_id: NOBODY, p_attempt: 1, p_questions: [] }],
  fail_upload: ['server', { p_id: NOBODY, p_attempt: 1, p_error: MARK }],
  list_upload_leftovers: ['server', {}],
  exam_recon_assign_tasks: ['server', { p_workspace_id: NOBODY }],
  exam_recon_create_split_canonical: ['server', { p_from: NOBODY }],
  exam_recon_is_member: ['server', { p_workspace_id: NOBODY }],
  exam_recon_is_moderator: ['server', { p_workspace_id: NOBODY }],
  exam_recon_mark_stale_tasks: ['server', { p_workspace_id: NOBODY }],
  exam_recon_merge_canonicals: ['server', { p_from: NOBODY, p_to: NOBODY }],
  exam_recon_publish_workspace: ['server', { p_workspace_id: NOBODY }],
  exam_recon_split_move_slots: ['server', { p_from: NOBODY, p_new: NOBODY, p_slot_ids: [] }],
  // Those that take a user answer only for the caller, see access.spec.ts.
  ai_private_credits_remaining: ['users', (me) => ({ p_user_id: me })],
  ai_private_full_used_30d: ['users', (me) => ({ p_user_id: me })],
  get_exam_cohort_stats: ['users', (me) => ({ p_exam_id: NOBODY, p_user_id: me })],
  // Counts on a day long gone.
  increment_ai_comment_usage: ['users', { p_date: '2000-01-01' }],
  list_question_exam_names: ['users', {}],
  list_question_subjects: ['users', {}],
  is_admin: ['everybody', {}],
  public_landing_stats: ['everybody', {}],
  public_offer_settings: ['everybody', {}],
  exam_recon_normalize_text: ['everybody', { p_text: 'a' }],
  exam_recon_prompt_hash: ['everybody', { p_text: 'a' }],
  // Everybody may call these two of a removed feature. They fail: its tables are gone.
  exam_recon_find_similar_canonicals: [
    'leftover',
    { p_workspace_id: NOBODY, p_canonical_id: NOBODY },
  ],
  exam_recon_resolve_canonical: ['leftover', { p_canonical_id: NOBODY }],
};

for (const [name, [who, args]] of Object.entries(FUNCTIONS)) {
  test(`function ${name}: for ${who}`, async () => {
    const answer = async (login: 'ben' | 'dora' | null) => {
      const me = login ? { ben, dora }[login].id : NOBODY;
      const db = await untyped(login);
      const { error } = await db.rpc(name, typeof args === 'function' ? args(me) : args);
      return error?.code ?? 'fine';
    };
    const [yes, no] = [who === 'leftover' ? '42P01' : 'fine', '42501'];
    expect(await answer(null), 'without a login').toBe(
      who === 'server' || who === 'users' ? no : yes,
    );
    expect(await answer('ben'), 'a user').toBe(who === 'server' ? no : yes);
    // No more than any other user.
    expect(await answer('dora'), 'an admin').toBe(who === 'server' ? no : yes);
  });
}

test('functions: those in `api` need a login', async () => {
  const nobody = (await untyped(null)).schema('api');
  await refused(
    nobody.rpc('create_session', {
      p_id: NOBODY,
      p_title: MARK,
      p_filter_settings: {},
      p_question_ids: [],
    }),
  );
  await refused(nobody.rpc('load_session_questions', { p_session_id: NOBODY }));
  await refused(nobody.rpc('save_session_state', { p_session_id: NOBODY, p_current_index: 0 }));
});

test('functions: the internal schema is not part of the API', async () => {
  for (const login of [null, 'ben'] as const) {
    const { error } = await (await untyped(login)).schema('private').rpc('store_answer', {});
    expect(error?.code).toBe('PGRST106');
  }
});

test('functions: credits are told to their owner', async () => {
  const credits = { p_user_id: cleo.id };
  const { data } = await (await untyped('cleo')).rpc('ai_private_credits_remaining', credits);
  expect(data).toBe(5);
  await refused((await untyped('dora')).rpc('ai_private_credits_remaining', credits));
});

const upload = async (login: Login | null, bucket: string, path: string, type: string) =>
  (await untyped(login)).storage.from(bucket).upload(path, new Blob(['künstlich'], { type }));
const uploadRefused = async (...file: Parameters<typeof upload>) => {
  const { error } = await upload(...file);
  expect(error, `${file[0]} may upload ${file[2]}`).toMatchObject({ statusCode: '403' });
};
/** Neither replaced nor deleted. */
const untouchable = async (login: Login, bucket: string, path: string) => {
  const files = (await untyped(login)).storage.from(bucket);
  const other = new Blob([randomUUID()], { type: 'image/png' });
  expect((await files.upload(path, other, { upsert: true })).error, `${login}`).not.toBeNull();
  expect((await files.update(path, other)).error, `${login}`).not.toBeNull();
  expect((await files.remove([path])).data, `${login}`).toEqual([]);
};
/** Whether everybody who has the address gets the file: a private bucket is not even found. */
const isPublic = async (bucket: string) => {
  const response = await fetch(
    anonymous.storage.from(bucket).getPublicUrl(`${MARK}.png`).data.publicUrl,
  );
  return response.ok || !(await response.text()).includes('Bucket not found');
};

// Images of a card have rules of their own, see recall-images.spec.ts.
test('exam-images: only an admin uploads past the parser', async () => {
  for (const login of [null, 'anna', 'emil'] as const) {
    await uploadRefused(login, 'exam-images', `${MARK}-${randomUUID()}.png`, 'image/png');
  }
  // Nobody can delete it again, so there is one name for all runs.
  const { error } = await upload('dora', 'exam-images', `${MARK}.png`, 'image/png');
  if (error) expect(error).toMatchObject({ statusCode: '409' });

  const seenBy = async (login: Login) => {
    const { data } = await (await untyped(login)).storage.from('exam-images').list();
    return data?.some(({ name }) => name === `${MARK}.png`);
  };
  // The admin sees the own upload, others only once a question uses it.
  expect([await seenBy('dora'), await seenBy('ben')]).toEqual([true, false]);

  const images = (await untyped('dora')).storage.from('exam-images');
  const content = async () => (await images.download(`${MARK}.png`)).data?.text();
  const before = await content();
  expect(before).toBeTruthy();
  for (const login of ['ben', 'dora'] as const) {
    await untouchable(login, 'exam-images', `${MARK}.png`);
  }
  expect(await seenBy('dora')).toBe(true);
  expect(await content()).toBe(before);
  expect(await isPublic('exam-images')).toBe(false);
});

test('temp_pdfs: a folder for everybody, and nothing outside of it', async () => {
  const pdf = 'application/pdf';
  const file = `${ben.id}/${MARK}-${randomUUID()}.pdf`;
  await uploadRefused(null, 'temp_pdfs', file, pdf);
  await uploadRefused('cleo', 'temp_pdfs', file, pdf);
  await uploadRefused('ben', 'temp_pdfs', `${MARK}.pdf`, pdf);
  expect((await upload('ben', 'temp_pdfs', file, pdf)).error).toBeNull();

  const files = async (login: Login | null) => (await untyped(login)).storage.from('temp_pdfs');
  for (const login of [null, 'cleo', 'dora'] as const) {
    expect((await (await files(login)).download(file)).data, `${login}`).toBeNull();
    expect((await (await files(login)).remove([file])).data, `${login}`).toEqual([]);
  }
  expect(await isPublic('temp_pdfs')).toBe(false);
  expect((await (await files('ben')).download(file)).error).toBeNull();
  expect((await (await files('ben')).remove([file])).data).toHaveLength(1);
});

test('questions, the bucket for OCR, is the server’s', async () => {
  for (const login of [null, 'ben', 'dora'] as const) {
    await uploadRefused(login, 'questions', `${MARK}.pdf`, 'application/pdf');
    // The seed has a file there.
    const { data } = await (await untyped(login)).storage.from('questions').list();
    expect(data, `${login}`).toEqual([]);
  }
  expect(await isPublic('questions')).toBe(false);
});
