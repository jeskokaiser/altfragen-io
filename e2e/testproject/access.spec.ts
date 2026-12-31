import { expect, test } from '@playwright/test';
import {
  ACCOUNTS,
  anonymous,
  as,
  cleanUp,
  NAMES,
  questionId,
  questionNumber,
  sessionId,
  SPECIAL,
  UNI_A,
  UNI_B,
  type Client,
  type Login,
} from './project';

// The access rules, asked directly: what a curious user could do with their own
// token and without the app.

// Marks what these tests add: a title, a file name or a comment.
const MARK = 'e2e-access';
test.beforeAll(() => cleanUp(MARK));
test.afterAll(() => cleanUp(MARK));

type Result<T> = { data: T; error: { code: string; message: string } | null };

const read = async <T>(query: PromiseLike<Result<T>>) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as NonNullable<T>;
};

/** Refused by a rule or a missing right, not by a typing mistake in the test. */
const expectRefused = async (query: PromiseLike<Result<unknown>>) => {
  const { data, error } = await query;
  expect(error, `allowed, returned ${JSON.stringify(data)}`).toMatchObject({ code: '42501' });
};

const numbers = (rows: { id: string | null }[]) =>
  rows
    .map((row) => questionNumber(row.id ?? ''))
    .filter((n) => n !== null)
    .sort((a, b) => a - b);

const NOBODY = '00000000-0000-4000-b000-000000000000';

const newQuestion = (owner: string) => ({
  user_id: owner,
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

test('without a login no personal data is readable', async () => {
  for (const table of [
    'questions',
    'profiles',
    'subscribers',
    'user_progress',
    'training_sessions',
    'session_question_progress',
    'ai_answer_comments',
    'ai_commentary_summaries',
    'question_comments',
    'upcoming_exams',
    'upcoming_exam_questions',
    'user_ignored_questions',
    'user_preferences',
  ] as const) {
    expect(await read(anonymous.from(table).select('*').limit(5)), table).toEqual([]);
  }
  expect(await read(anonymous.from('universities').select('id'))).toHaveLength(2);
  await expectRefused(anonymous.from('questions').insert(newQuestion(ACCOUNTS.anna.id)));
});

for (const name of NAMES) {
  const me = ACCOUNTS[name];

  test(`${name} reads the questions of the own university, public and own ones`, async () => {
    const db = await as(name);
    expect(numbers(await read(db.from('questions').select('id')))).toEqual(me.questions);
  });

  test(`${name} reads commentary and images exactly where the question is readable`, async () => {
    const db = await as(name);
    const commented = me.questions.filter((n) => n <= 60 || (n >= 201 && n <= 205));
    for (const table of ['ai_answer_comments', 'ai_commentary_summaries'] as const) {
      const rows = await read(db.from(table).select('id:question_id'));
      expect(numbers(rows), table).toEqual(commented);
    }

    const images = [
      { file: 'testbild-uni-a.png', question: 120 },
      { file: 'testbild-anna.png', question: 205 },
    ];
    const { data, error } = await db.storage.from('exam-images').list();
    expect(error).toBeNull();
    // Without the images of a card, which have rules of their own (recall-images.spec.ts), and
    // without the second image of a question, which is below.
    const ofQuestions = data
      ?.map((image) => image.name)
      .filter((key) => !/^(recall-|e2e-)/.test(key));
    expect(ofQuestions?.sort()).toEqual(
      images
        .filter(({ question }) => me.questions.includes(question))
        .map(({ file }) => file)
        .sort(),
    );
  });

  test(`${name} reads only the own answers, sessions, exams and account`, async () => {
    const db = await as(name);
    const tables = [
      { table: 'user_progress', owner: 'user_id' },
      { table: 'training_sessions', owner: 'user_id' },
      { table: 'session_question_progress', owner: 'user_id' },
      { table: 'answer_attempts', owner: 'user_id' },
      { table: 'question_difficulty_ratings', owner: 'user_id' },
      { table: 'user_ignored_questions', owner: 'user_id' },
      { table: 'subscribers', owner: 'user_id' },
      { table: 'upcoming_exams', owner: 'created_by' },
      { table: 'profiles', owner: 'id' },
    ] as const;
    for (const { table, owner } of tables) {
      const rows = await read(
        db.from(table).select(`owner:${owner}`) as unknown as PromiseLike<
          Result<{ owner: string }[]>
        >,
      );
      expect(
        rows.filter((row) => row.owner !== me.id),
        table,
      ).toEqual([]);
      // Nothing at all would pass the line above as well.
      const none =
        (table === 'subscribers' && name !== 'ben') ||
        (table === 'upcoming_exams' && name === 'ben') ||
        (table === 'user_ignored_questions' && name !== 'anna');
      expect(rows.length > 0, `${table} has rows`).toBe(!none);
    }
  });
}

test('question sets and their subjects are for the members of their university', async () => {
  const sets = async (login: Login) => {
    const db = await as(login);
    const query = db.from('question_sets').select('name, subjects:question_set_subjects(name)');
    return (await read(query.order('name'))).map(
      ({ name, subjects }) => `${name}: ${subjects.length}`,
    );
  };
  const uniA = [1, 2, 3, 4, 5].map((n) => `Testklausur ${n}: 6`);
  for (const login of ['anna', 'ben', 'dora'] as const) expect(await sets(login)).toEqual(uniA);
  expect(await sets('cleo')).toEqual(['Testklausur 6: 6']);

  // Neither the sets nor, asked past them, the subjects. Emil's address is unconfirmed,
  // Finn has no university.
  for (const login of ['emil', 'finn'] as const) {
    expect(await sets(login), login).toEqual([]);
    const subjects = (await as(login)).from('question_set_subjects').select('name');
    expect(await read(subjects), login).toEqual([]);
  }
  const cleos = (await as('cleo')).from('question_set_subjects').select('name');
  expect(await read(cleos)).toHaveLength(6);
  await expectRefused(anonymous.from('question_sets').select('id'));
  await expectRefused(anonymous.from('question_set_subjects').select('id'));
});

test('comments: private ones stay private, public ones within the university', async () => {
  // Without what other specs add at the same time.
  const seeded = (db: Client) =>
    db.from('question_comments').select('content').not('content', 'like', 'e2e-%');
  const contents = async (db: Client) => (await read(seeded(db))).map((row) => row.content).sort();
  const shared = ['Antwort von Ben.', 'Öffentlicher Kommentar von Anna.'];
  expect(await contents(await as('anna'))).toEqual([...shared, 'Private Notiz von Anna.'].sort());
  expect(await contents(await as('ben'))).toEqual(shared);
  expect(await contents(await as('cleo'))).toEqual(['Öffentlicher Kommentar von Cleo.']);

  const cleo = await as('cleo');
  const comment = { user_id: ACCOUNTS.cleo.id, content: MARK, is_private: false };
  await expectRefused(
    cleo.from('question_comments').insert({ ...comment, question_id: questionId(1) }),
  );
  await expectRefused(
    cleo
      .from('question_comments')
      .insert({ ...comment, question_id: questionId(151), user_id: ACCOUNTS.anna.id }),
  );
  await read(
    cleo
      .from('question_comments')
      .insert({ ...comment, question_id: questionId(151) })
      .select('id'),
  );
});

test('a user changes neither the own university, premium nor admin status', async () => {
  const cleo = await as('cleo');
  const me = ACCOUNTS.cleo.id;
  for (const change of [
    { university_id: UNI_A },
    { is_email_verified: true },
    { is_premium: true },
    { is_admin: true },
    { email: 'cleo@uni-a.test' },
  ]) {
    await expectRefused(cleo.from('profiles').update(change).eq('id', me));
  }
  await expectRefused(cleo.from('profiles').delete().eq('id', me));
  await expectRefused(cleo.from('profiles').insert({ id: me, email: 'cleo@uni-b.test' }));
  // The control: this one is allowed.
  expect(
    await read(cleo.from('profiles').update({ username: 'cleo' }).eq('id', me).select('username')),
  ).toEqual([{ username: 'cleo' }]);

  await expectRefused(
    cleo.from('subscribers').insert({ user_id: me, email: 'cleo@uni-b.test', subscribed: true }),
  );
  const ben = await as('ben');
  expect(
    await read(
      ben
        .from('subscribers')
        .update({ subscription_end: '2099-01-01' })
        .eq('user_id', ACCOUNTS.ben.id)
        .select('id'),
    ),
  ).toEqual([]);
});

test('questions are shared with the own university only', async () => {
  const cleo = await as('cleo');
  const question = newQuestion(ACCOUNTS.cleo.id);
  for (const wrong of [
    { visibility: 'university', university_id: UNI_A },
    { visibility: 'university', university_id: null },
    { visibility: 'public', university_id: UNI_B },
    { visibility: 'private', university_id: UNI_B },
    { visibility: 'private', user_id: ACCOUNTS.anna.id },
  ]) {
    await expectRefused(cleo.from('questions').insert({ ...question, ...wrong }));
  }

  const [{ id }] = await read(
    cleo
      .from('questions')
      .insert({ ...question, visibility: 'private' })
      .select('id'),
  );
  const seenBy = async (name: 'anna' | 'cleo') =>
    (await read((await as(name)).from('questions').select('id').eq('id', id))).length;
  expect([await seenBy('cleo'), await seenBy('anna')]).toEqual([1, 0]);

  const change = (to: object) => cleo.from('questions').update(to).eq('id', id).select('id');
  await expectRefused(change({ visibility: 'university', university_id: UNI_A }));
  await expectRefused(change({ visibility: 'university' }));
  await expectRefused(change({ user_id: ACCOUNTS.anna.id }));
  expect(await read(change({ visibility: 'university', university_id: UNI_B }))).toHaveLength(1);
  expect(await seenBy('anna')).toBe(0);
  expect(await read(change({ visibility: 'public', university_id: null }))).toHaveLength(1);
  expect(await seenBy('anna')).toBe(1);
});

test('members edit shared questions, but do not take, hide or delete them', async () => {
  // Question 1 is Anna's and shared with University A.
  const ofAnna = questionId(1);
  const change = async (name: 'ben' | 'cleo', to: object) =>
    (await as(name)).from('questions').update(to).eq('id', ofAnna).select('id');

  // The value it already has: allowed, and nothing changes.
  expect(await read(change('ben', { difficulty: 2 }))).toEqual([{ id: ofAnna }]);
  expect(await read(change('cleo', { difficulty: 2 }))).toEqual([]);

  await expectRefused(change('ben', { user_id: ACCOUNTS.ben.id }));
  await expectRefused(change('ben', { visibility: 'private', university_id: null }));
  for (const name of ['ben', 'cleo'] as const) {
    const db = await as(name);
    expect(await read(db.from('questions').delete().eq('id', ofAnna).select('id'))).toEqual([]);
  }
  expect(
    await read(
      (await as('anna'))
        .from('questions')
        .select('user_id, visibility, university_id, difficulty')
        .eq('id', ofAnna),
    ),
  ).toEqual([
    { user_id: ACCOUNTS.anna.id, visibility: 'university', university_id: UNI_A, difficulty: 2 },
  ]);
});

test('a public question is readable for everybody, but only its owner changes it', async () => {
  // Question 181 is Anna's. Cleo reads it, so only the rules for writing stop her.
  const cleo = await as('cleo');
  const question = () => cleo.from('questions');
  const id = questionId(181);
  expect(await read(question().select('id').eq('id', id))).toHaveLength(1);
  expect(await read(question().update({ difficulty: 2 }).eq('id', id).select('id'))).toEqual([]);
  expect(await read(question().delete().eq('id', id).select('id'))).toEqual([]);
});

test('an owner deletes a private question', async () => {
  const anna = await as('anna');
  const [{ id }] = await read(
    anna.from('questions').insert(newQuestion(ACCOUNTS.anna.id)).select('id'),
  );
  const remove = async (name: 'anna' | 'ben' | 'cleo') =>
    read((await as(name)).from('questions').delete().eq('id', id).select('id'));

  expect(await remove('ben')).toEqual([]);
  expect(await remove('cleo')).toEqual([]);
  expect(await remove('anna')).toEqual([{ id }]);
});

test('a shared question stays shared, and its owner cannot delete it', async () => {
  const anna = await as('anna');
  const [{ id }] = await read(
    anna.from('questions').insert(newQuestion(ACCOUNTS.anna.id)).select('id'),
  );
  const change = (to: object) => anna.from('questions').update(to).eq('id', id).select('id');
  const university = { visibility: 'university', university_id: UNI_A };
  const everybody = { visibility: 'public', university_id: null };

  for (const shared of [university, everybody, university]) {
    expect(await read(change(shared))).toHaveLength(1);
    // Taking it back first would be the way around the rule for deleting.
    await expectRefused(change({ visibility: 'private', university_id: null }));
    await expectRefused(change({ visibility: 'private' }));
    await expectRefused(change({ visibility: null, university_id: null }));
    // An upsert is an update as well.
    await expectRefused(
      anna
        .from('questions')
        .upsert({
          ...newQuestion(ACCOUNTS.anna.id),
          id,
          visibility: 'private',
          university_id: null,
        })
        .select('id'),
    );
    expect(await read(anna.from('questions').delete().eq('id', id).select('id'))).toEqual([]);
    expect(
      await read(anna.from('questions').select('visibility, university_id').eq('id', id)),
    ).toEqual([shared]);
  }
  // Its content is still the owner's to edit.
  expect(await read(change({ difficulty: 2 }))).toHaveLength(1);
});

for (const column of ['image_key', 'solution_image_key'] as const) {
  test(`a question only takes an image its editor can read: ${column}`, async () => {
    const ben = await as('ben');
    const question = { ...newQuestion(ACCOUNTS.ben.id), visibility: 'private' };
    const withImage = (image: string) =>
      ben
        .from('questions')
        .insert({ ...question, [column]: image })
        .select('id');
    await expectRefused(withImage('testbild-anna.png'));
    const [{ id }] = await read(withImage('testbild-uni-a.png'));
    await expectRefused(
      ben
        .from('questions')
        .update({ [column]: 'testbild-anna.png' })
        .eq('id', id)
        .select('id'),
    );
  });
}

test('who reads a question sees its second image, and nobody else', async () => {
  // Uploaded by an admin, once and for all: nobody may delete it.
  const image = `${MARK}.png`;
  const dora = await as('dora');
  const { error } = await dora.storage
    .from('exam-images')
    .upload(image, new Blob(['e2e'], { type: 'image/png' }));
  if (error) expect(error).toMatchObject({ statusCode: '409' });
  await read(
    dora
      .from('questions')
      .insert({
        ...newQuestion(SPECIAL.dora.id),
        visibility: 'university',
        university_id: UNI_A,
        solution_image_key: image,
      })
      .select('id'),
  );
  for (const [account, sees] of [
    ['anna', true],
    ['cleo', false],
  ] as const) {
    const { data } = await (
      await as(account)
    ).storage
      .from('exam-images')
      .createSignedUrl(image, 60);
    expect(!!data, account).toBe(sees);
  }
});

test('nobody writes answers or sessions for somebody else', async () => {
  const ben = await as('ben');
  const anna = ACCOUNTS.anna.id;
  await expectRefused(
    ben.from('user_progress').insert({ user_id: anna, question_id: questionId(3) }),
  );
  await expectRefused(
    ben.from('training_sessions').insert({
      user_id: anna,
      title: MARK,
      filter_settings: {},
      question_ids: [],
      total_questions: 0,
    }),
  );
  await expectRefused(
    ben.from('session_question_progress').insert({
      user_id: anna,
      session_id: sessionId('anna', 3),
      question_id: questionId(11),
    }),
  );
  // Ben cannot read these rows, and the API finds a row to change only by
  // reading it. So this shows the result, not that the write rules hold alone.
  for (const table of ['user_progress', 'session_question_progress'] as const) {
    expect(
      await read(ben.from(table).update({ is_correct: true }).eq('user_id', anna).select('id')),
    ).toEqual([]);
    expect(await read(ben.from(table).delete().eq('user_id', anna).select('id'))).toEqual([]);
  }
  const sessions = ben.from('training_sessions');
  expect(await read(sessions.delete().eq('user_id', anna).select('id'))).toEqual([]);
});

test('the new answer tables are read-only, also for the own answers', async () => {
  for (const table of ['answer_attempts', 'question_difficulty_ratings'] as const) {
    await expectRefused(anonymous.from(table).select('user_id').limit(1));
  }

  const ben = await as('ben');
  const mine = { user_id: ACCOUNTS.ben.id, question_id: questionId(1) };
  const attempts = ben.from('answer_attempts');
  await expectRefused(
    attempts.insert({ ...mine, id: crypto.randomUUID(), answer: 'A', is_correct: true }),
  );
  await expectRefused(attempts.update({ is_correct: true }).eq('user_id', mine.user_id));
  await expectRefused(attempts.delete().eq('user_id', mine.user_id));
  const ratings = ben.from('question_difficulty_ratings');
  await expectRefused(ratings.insert({ ...mine, difficulty: 1 }));
  await expectRefused(ratings.update({ difficulty: 1 }).eq('user_id', mine.user_id));
  await expectRefused(ratings.delete().eq('user_id', mine.user_id));
});

test('settings, jobs and credits are out of reach', async () => {
  const ben = await as('ben');
  const me = ACCOUNTS.ben.id;

  const settings = ben.from('ai_commentary_settings');
  expect(await read(settings.select('id'))).toHaveLength(1);
  expect(
    await read(
      settings.update({ free_ai_daily_limit: 50 }).gte('created_at', '2000-01-01').select('id'),
    ),
  ).toEqual([]);

  await expectRefused(
    ben
      .from('ai_private_credits_ledger')
      .insert({ user_id: me, credits_delta: 1, source: MARK, ref: MARK }),
  );
  await expectRefused(
    ben
      .from('subject_jobs')
      .insert({ id: questionId(1), user_id: me, status: 'pending', type: 'assign' }),
  );
  await expectRefused(ben.from('campaigns').insert({ title: MARK, description: MARK }));
  await expectRefused(ben.from('universities').insert({ name: MARK, email_domain: 'e2e.test' }));

  expect(await read(ben.rpc('ai_private_credits_remaining', { p_user_id: me }))).toBe(0);
  await expectRefused(ben.rpc('ai_private_credits_remaining', { p_user_id: ACCOUNTS.anna.id }));
  await expectRefused(ben.rpc('ai_private_full_used_30d', { p_user_id: ACCOUNTS.anna.id }));
  await expectRefused(
    ben.rpc('get_exam_cohort_stats', {
      p_exam_id: '00000000-0000-4000-f000-000000000001',
      p_user_id: ACCOUNTS.anna.id,
    }),
  );
  await expectRefused(ben.rpc('is_premium_user', { p_user_id: ACCOUNTS.anna.id }));
  // Nobody's id: were this allowed, it would really delete the account.
  await expectRefused(ben.rpc('delete_user_account', { p_user_id: NOBODY }));
});
