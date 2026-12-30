import { expect, test } from '@playwright/test';
import { ACCOUNTS, as, cleanUp, login, NAMES, questionId, sessionId } from './project';

// Marks what these tests add: a title, a file name or a comment.
const MARK = 'e2e-app';
test.beforeAll(() => cleanUp(MARK));
test.afterAll(() => cleanUp(MARK));

for (const name of NAMES) {
  test(`${name} logs in and finds the own sessions`, async ({ page }) => {
    const problems = await login(page, name);
    await page.goto('/training/sessions');
    await expect(page.getByText('Angefangene Session')).toBeVisible();
    await expect(page.getByText('Neue Session', { exact: true })).not.toHaveCount(0);
    expect(problems).toEqual([]);
  });
}

test('a session from the dialog to its analysis, with the answers stored', async ({ page }) => {
  const db = await as('ben');
  const problems = await login(page, 'ben');
  const title = `${MARK} ${Date.now()}`;

  await page.goto('/training/sessions');
  // Exact: the seed has a session of that name, with a button to delete it.
  await page.getByRole('button', { name: 'Neue Session', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Titel').fill(title);
  await dialog.getByLabel('Fragensatz').click();
  await page.getByRole('option', { name: 'Testklausur 1', exact: true }).click();
  await dialog.getByRole('button', { name: 'Alle Fächer' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Biochemie' }).click();
  await expect(dialog.getByText('5 Fragen werden in dieser Session sein')).toBeVisible();
  await dialog.getByRole('button', { name: 'Session erstellen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 5' })).toBeVisible();

  const stored = async () => {
    const { data, error } = await db
      .from('training_sessions')
      .select('id, status, current_index, question_ids')
      .eq('title', title)
      .single();
    if (error) throw error;
    return data;
  };
  const session = await stored();
  // Biochemistry in the first exam; the solution of each is C.
  expect([...session.question_ids].sort()).toEqual([2, 8, 14, 20, 26].map(questionId));
  const answers = async () => {
    const { data, error } = await db
      .from('session_question_progress')
      .select('question_id, initial_answer, last_answer, attempts_count, is_correct')
      .eq('session_id', session.id);
    if (error) throw error;
    return session.question_ids.flatMap((id) => data.filter((row) => row.question_id === id));
  };
  const [first, second] = session.question_ids;
  const next = page.getByRole('button', { name: 'Weiter' });

  // Wrong first, then right.
  await page.getByRole('button', { name: /^Antwort B: / }).click();
  await expect.poll(answers).toMatchObject([{ question_id: first, initial_answer: 'B' }]);
  await page.getByRole('button', { name: /^Antwort C: / }).click();
  const wrongFirst = {
    question_id: first,
    initial_answer: 'B',
    last_answer: 'C',
    attempts_count: 2,
    is_correct: false,
  };
  await expect.poll(answers).toEqual([wrongFirst]);
  // Commentary comes from a table of its own.
  await expect(page.getByText('Künstlicher Kommentar 1.')).toBeVisible();

  await next.click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 5' })).toBeVisible();
  await page.getByRole('button', { name: /^Antwort C: / }).click();
  const rightAtOnce = { question_id: second, initial_answer: 'C', attempts_count: 1 };
  await expect
    .poll(answers)
    .toMatchObject([wrongFirst, { ...rightAtOnce, last_answer: 'C', is_correct: true }]);
  await expect.poll(async () => (await stored()).current_index).toBe(1);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 5' })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Antwort C: .*, richtig$/ })).toBeVisible();

  for (const n of [3, 4, 5]) {
    await next.click();
    await expect(page.getByRole('heading', { name: `Frage ${n} von 5` })).toBeVisible();
    await page.getByRole('button', { name: /^Antwort C: / }).click();
    await expect.poll(async () => (await answers()).length).toBe(n);
  }
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page).toHaveURL(`/training/session/${session.id}/analytics`);
  await expect(page.getByText('5 von 5 Fragen beantwortet (100%)')).toBeVisible();
  await expect(page.getByText('4 von 5 Fragen richtig (80%)')).toBeVisible();
  expect(await stored()).toMatchObject({ status: 'completed' });

  // Each answer is also a row of its own, written by `api.save_answer`.
  const { data: attempts } = await db
    .from('answer_attempts')
    .select('answer, is_correct, source')
    .eq('session_id', session.id)
    .order('answered_at');
  expect(attempts).toEqual([
    { answer: 'B', is_correct: false, source: 'app' },
    { answer: 'C', is_correct: false, source: 'app' },
    ...Array(4).fill({ answer: 'C', is_correct: true, source: 'app' }),
  ]);
  expect(problems).toEqual([]);
});

test('a session of somebody else does not open', async ({ page }) => {
  const problems = await login(page, 'cleo');
  await page.goto(`/training/session/${sessionId('cleo', 1)}/analytics`);
  await expect(page.getByText('20 von 20 Fragen beantwortet (100%)')).toBeVisible();
  await page.goto(`/training/session/${sessionId('anna', 1)}/analytics`);
  await expect(page.getByText('Session nicht gefunden')).toBeVisible();
  expect(problems).toEqual([]);
});

test('an uploaded CSV is stored for its owner only', async ({ page }) => {
  const problems = await login(page, 'anna');
  await expect(page.getByText(/Universität Testuniversität A/)).toBeVisible();
  const filename = `${MARK}-${Date.now()}.csv`;
  await page
    .getByRole('tabpanel', { name: 'CSV-Datei' })
    .locator('input[type=file]')
    .setInputFiles({
      name: filename,
      mimeType: 'text/csv',
      buffer: Buffer.from(
        'Frage,A,B,C,D,E,Fach,Antwort,Kommentar,Jahr,Semester\n' +
          'Welcher Knochen?,Femur,Tibia,Fibula,Talus,Patella,Anatomie,B,Merken,2024,WS',
      ),
    });
  await expect(page.getByText(`1 Fragen aus "${filename}" geladen`)).toBeVisible();

  const rows = async (name: 'anna' | 'ben') => {
    const { data, error } = await (
      await as(name)
    )
      .from('questions')
      .select('user_id, visibility, university_id, correct_answer, exam_year')
      .eq('filename', filename);
    if (error) throw error;
    return data;
  };
  expect(await rows('anna')).toEqual([
    {
      user_id: ACCOUNTS.anna.id,
      visibility: 'private',
      university_id: null,
      correct_answer: 'B',
      exam_year: '2024',
    },
  ]);
  expect(await rows('ben')).toEqual([]);
  expect(problems).toEqual([]);
});
