import { expect, test, type Page } from '@playwright/test';
import { login, USER, type Tables } from './fakeSupabase';

const now = '2026-01-01T00:00:00Z';

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: null, is_email_verified: true, username: 'e2e' }],
  subscribers: [{ user_id: USER.id, subscribed: true, subscription_tier: 'Premium' }],
  questions: Array.from({ length: 12 }, (_, n) => ({
    id: `q${n + 1}`,
    question: `Frage Nummer ${n + 1}?`,
    option_a: 'Alpha',
    option_b: 'Beta',
    option_c: 'Gamma',
    option_d: 'Delta',
    option_e: 'Epsilon',
    correct_answer: 'A',
    subject: 'Anatomie',
    exam_name: 'Testklausur',
    exam_year: '2025',
    difficulty: 3,
    visibility: 'private',
    user_id: USER.id,
    created_at: now,
  })),
  training_sessions: [],
  session_question_progress: [],
});

const openDialog = async (page: Page, tables: Tables) => {
  await login(page, tables);
  await page.goto('/training/sessions');
  // Without a session the empty list offers the same button once more.
  await page.getByRole('button', { name: 'Neue Session' }).first().click();
  const dialog = page.getByRole('dialog');
  await expect(
    dialog.getByText(`${tables.questions.length} Fragen werden in dieser Session sein`),
  ).toBeVisible();
  return { dialog, submit: dialog.getByRole('button', { name: 'Session erstellen' }) };
};

type Fate = 'lost on the way' | 'reply lost' | 'arrives' | 'refused';
/** Decides what becomes of each call, the last one for all that follow, and records them. */
const createCalls = async (page: Page, fates: Fate[]) => {
  const calls: { p_id: string; p_title: string; p_question_ids: string[] }[] = [];
  await page.route('**/rpc/create_session', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const fate = fates[Math.min(calls.length, fates.length - 1)];
    calls.push(route.request().postDataJSON());
    if (fate === 'arrives') return route.fallback();
    if (fate === 'refused') {
      return route.fulfill({
        status: 400,
        json: { code: '22023', message: 'create_session: no' },
        headers: { 'access-control-allow-origin': '*' },
      });
    }
    // The database has it, the browser never hears of it.
    if (fate === 'reply lost') stored.push(route.request().postDataJSON());
    return route.abort();
  });
  const stored: Record<string, unknown>[] = [];
  return { calls, stored };
};

test('a new session opens with the chosen questions', async ({ page }) => {
  const tables = seed();
  const { dialog, submit } = await openDialog(page, tables);

  await dialog.getByLabel('Titel').fill('Meine Session');
  await submit.click();

  await expect(page.getByRole('heading', { name: 'Frage 1 von 12' })).toBeVisible();
  const [session, ...others] = tables.training_sessions;
  expect(others).toEqual([]);
  expect(session).toMatchObject({
    title: 'Meine Session',
    filter_settings: { questionCount: 20, subjects: [] },
    current_index: 0,
    total_questions: 12,
  });
  await expect(page).toHaveURL(`/training/session/${session.id}`);
  expect([...(session.question_ids as string[])].sort()).toEqual(
    tables.questions.map((row) => row.id).sort(),
  );
});

test('a session whose reply gets lost is sent again by itself, as the same one', async ({
  page,
}) => {
  const tables = seed();
  const { submit } = await openDialog(page, tables);
  const { calls, stored } = await createCalls(page, ['reply lost', 'lost on the way', 'arrives']);

  await submit.click();

  await expect(page.getByRole('heading', { name: 'Frage 1 von 12' })).toBeVisible({
    timeout: 10_000,
  });
  expect(calls).toHaveLength(3);
  expect(calls[1]).toEqual(calls[0]);
  expect(calls[2]).toEqual(calls[0]);
  expect(stored).toEqual([calls[0]]);
  expect(tables.training_sessions.map((row) => row.id)).toEqual([calls[0].p_id]);
});

test('after a failure the next click sends the same session, a changed one is new', async ({
  page,
}) => {
  const tables = seed();
  const { dialog, submit } = await openDialog(page, tables);
  const { calls } = await createCalls(page, [...Array<Fate>(9).fill('lost on the way'), 'arrives']);
  const failed = page.getByText('Fehler beim Erstellen der Session');

  await submit.click();
  await expect(failed).toHaveCount(1, { timeout: 10_000 });
  await expect(dialog).toBeVisible();
  await submit.click();
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(6);
  expect(new Set(calls.map((call) => JSON.stringify(call))).size).toBe(1);

  await expect(submit).toBeEnabled();
  await dialog.getByLabel('Titel').fill('Anders');
  await submit.click();
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(9);
  expect(calls[6].p_title).toBe('Anders');
  expect(calls[6].p_id).not.toBe(calls[0].p_id);

  await expect(submit).toBeEnabled();
  await submit.click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 12' })).toBeVisible();
  expect(tables.training_sessions.map((row) => row.id)).toEqual([calls[6].p_id]);
});

test('a session the database refuses is not sent again', async ({ page }) => {
  const { dialog, submit } = await openDialog(page, seed());
  const { calls } = await createCalls(page, ['refused']);

  await submit.click();
  await expect(page.getByText('Fehler beim Erstellen der Session')).toBeVisible();
  // Time for another attempt that should not come.
  await page.waitForTimeout(1500);
  expect(calls).toHaveLength(1);
  await expect(dialog).toBeVisible();
});

test('closing the dialog on the way does not open the session later', async ({ page }) => {
  const tables = seed();
  const { dialog, submit } = await openDialog(page, tables);
  const { calls } = await createCalls(page, ['lost on the way', 'arrives']);

  await submit.click();
  await expect.poll(() => calls.length).toBe(1);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();

  await expect.poll(() => tables.training_sessions.length).toBe(1);
  await expect(page.getByRole('button', { name: 'Fortsetzen' })).toBeVisible();
  await expect(page).toHaveURL('/training/sessions');
});

test('after closing the dialog a failed session is not sent again', async ({ page }) => {
  const { dialog, submit } = await openDialog(page, seed());
  const { calls } = await createCalls(page, ['lost on the way']);

  await submit.click();
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(3);
  await expect(submit).toBeEnabled();
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toBeHidden();

  // Title and filters are the same as before.
  await page.getByRole('button', { name: 'Neue Session' }).first().click();
  await submit.click();
  await expect.poll(() => calls.length, { timeout: 10_000 }).toBe(4);
  expect(calls[3].p_title).toBe(calls[0].p_title);
  expect(calls[3].p_id).not.toBe(calls[0].p_id);
});

/** The calls that choose questions, not those that only count them. */
const picks = (page: Page) => {
  const calls: Record<string, unknown>[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'POST' || !request.url().endsWith('/rpc/pick_session_questions'))
      return;
    const call = request.postDataJSON();
    if (call.p_count) calls.push(call);
  });
  return calls;
};

test('without a connection it says so instead of waiting for one', async ({ page, context }) => {
  const { submit } = await openDialog(page, seed());
  const { calls } = await createCalls(page, ['lost on the way']);
  const picked = picks(page);
  await page.route('**/rpc/pick_session_questions', (route) => route.abort());

  await context.setOffline(true);
  await submit.click();
  await expect(page.getByText('Fehler beim Erstellen der Session')).toBeVisible({
    timeout: 10_000,
  });
  expect(picked).toHaveLength(3);
  expect(calls).toHaveLength(0);
});

test('a connection lost after choosing the questions is said as well', async ({
  page,
  context,
}) => {
  const { submit } = await openDialog(page, seed());
  const { calls } = await createCalls(page, ['lost on the way']);
  await page.route('**/rpc/pick_session_questions', async (route) => {
    await context.setOffline(true);
    return route.fallback();
  });

  await submit.click();
  await expect(page.getByText('Fehler beim Erstellen der Session')).toBeVisible({
    timeout: 10_000,
  });
  expect(calls).toHaveLength(3);
});

test('title and number of questions stay within what the database takes', async ({ page }) => {
  const tables = seed();
  const { dialog, submit } = await openDialog(page, tables);

  const title = dialog.getByLabel('Titel');
  await title.fill('');
  await title.pressSequentially('x'.repeat(505), { delay: 0 });
  await expect(title).toHaveValue('x'.repeat(500));

  await dialog.getByRole('combobox').filter({ hasText: '20 Fragen' }).click();
  await page.getByRole('option', { name: 'Benutzerdefinierte Anzahl' }).click();
  const count = dialog.getByPlaceholder('Gewünschte Anzahl');
  await count.fill('123456');
  await expect(count).toHaveValue('9999');
  await count.fill('3');

  await submit.click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 3' })).toBeVisible();
  expect(tables.training_sessions[0]).toMatchObject({ title: 'x'.repeat(500), total_questions: 3 });
});

test('no screen loads the questions to choose from', async ({ page }) => {
  const reads: string[] = [];
  page.on('request', (request) => {
    if (request.url().includes('/rest/v1/questions')) reads.push(request.url());
  });
  await login(page, seed());

  await expect(page.getByRole('heading', { name: 'Dashboard' })).toBeVisible();
  await page.getByRole('button', { name: 'Neue Session' }).click();
  await expect(
    page.getByRole('dialog').getByText('12 Fragen werden in dieser Session sein'),
  ).toBeVisible();
  await page.goto('/training/sessions');
  await expect(page.getByRole('heading', { name: 'Meine Trainings-Sessions' })).toBeVisible();
  expect(reads).toEqual([]);
});

test('question set and subject narrow the session, and a late count changes nothing', async ({
  page,
}) => {
  const tables = seed();
  tables.questions.slice(0, 5).forEach((row) => (row.exam_name = 'Andere Klausur'));
  tables.questions.slice(0, 2).forEach((row) => (row.subject = 'Chirurgie'));
  const { dialog, submit } = await openDialog(page, tables);
  const count = (n: number) => dialog.getByText(`${n} Fragen werden in dieser Session sein`);

  // The count for the set alone arrives after the one for set and subject.
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let late = 0;
  await page.route('**/rpc/pick_session_questions', async (route) => {
    const call = route.request().postDataJSON();
    if (call?.p_exam_names && !call.p_subjects) {
      late += 1;
      await held;
    }
    return route.fallback();
  });

  await dialog.getByLabel('Fragensatz').click();
  await expect(page.getByRole('option').first()).toHaveText('Alle Fragensätze (12 Fragen)');
  await page.getByRole('option', { name: 'Andere Klausur' }).click();
  await expect.poll(() => late).toBe(1);
  await dialog.getByRole('button', { name: 'Alle Fächer' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Chirurgie' }).click();
  await page.keyboard.press('Escape');
  await expect(count(2)).toBeVisible();
  const arrived = page.waitForResponse('**/rpc/pick_session_questions');
  release();
  await arrived;
  // Time for the wrong number to show.
  await page.waitForTimeout(500);
  await expect(count(2)).toBeVisible();

  await submit.click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 2' })).toBeVisible();
  expect(tables.training_sessions[0]).toMatchObject({
    question_ids: ['q1', 'q2'],
    filter_settings: { examName: 'Andere Klausur', subjects: ['Chirurgie'] },
  });
});

test('questions without a year are left out only by a filter for the year', async ({ page }) => {
  const tables = seed();
  tables.questions.slice(0, 3).forEach((row) => (row.exam_year = null));
  const { dialog, submit } = await openDialog(page, tables); // counts all 12

  await dialog.getByLabel('Prüfungsjahr').click();
  await page.getByRole('option', { name: '2025' }).click();
  await expect(dialog.getByText('9 Fragen werden in dieser Session sein')).toBeVisible();
  await dialog.getByLabel('Prüfungsjahr').click();
  await page.getByRole('option', { name: 'Alle Jahre' }).click();
  await expect(dialog.getByText('12 Fragen werden in dieser Session sein')).toBeVisible();

  await submit.click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 12' })).toBeVisible();
});

test("the user's own difficulty goes before that of the question", async ({ page }) => {
  const tables = seed();
  tables.user_progress = [{ user_id: USER.id, question_id: 'q7', user_difficulty: 5 }];
  const { dialog, submit } = await openDialog(page, tables);

  await dialog.getByLabel('Schwierigkeitsgrad').click();
  await page.getByRole('option', { name: '5 (Sehr schwer)' }).click();
  await expect(dialog.getByText('1 Frage werden in dieser Session sein')).toBeVisible();
  await submit.click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 1' })).toBeVisible();
  expect(tables.training_sessions[0].question_ids).toEqual(['q7']);
});

test('a session for an exam chooses from its question sets', async ({ page }) => {
  const tables = seed();
  tables.questions.slice(0, 4).forEach((row) => (row.exam_name = 'Andere Klausur'));
  tables.questions.slice(4, 6).forEach((row) => (row.exam_name = 'Fremde Klausur'));
  tables.upcoming_exams = [
    {
      id: 'e1',
      title: 'Meine Prüfung',
      due_date: '2099-01-01',
      created_by: USER.id,
      exam_name: 'Testklausur, Andere Klausur',
      created_at: now,
    },
  ];
  await login(page, tables);

  await page.getByRole('button', { name: 'Neue Session erstellen' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Titel')).toHaveValue(/ – Meine Prüfung$/);
  await expect(dialog.getByText('10 Fragen werden in dieser Session sein')).toBeVisible();
  await dialog.getByLabel('Fragensatz').click();
  await expect(page.getByRole('option')).toHaveText([
    'Alle Fragensätze (10 Fragen)',
    'Andere Klausur',
    'Testklausur',
  ]);
  await page.keyboard.press('Escape');

  await dialog.getByRole('button', { name: 'Session erstellen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 10' })).toBeVisible();
  expect(tables.training_sessions[0].filter_settings).toMatchObject({
    source: 'exam',
    examId: 'e1',
  });
});

test('when the question sets do not load, the dialog says so and tries again', async ({ page }) => {
  await login(page, seed());
  let broken = true;
  await page.route('**/rpc/load_session_choices', (route) =>
    broken ? route.abort() : route.fallback(),
  );
  await page.goto('/training/sessions');
  await page.getByRole('button', { name: 'Neue Session' }).first().click();
  const dialog = page.getByRole('dialog');
  const submit = dialog.getByRole('button', { name: 'Session erstellen' });

  await expect(dialog.getByText('Die Fragensätze konnten nicht geladen werden.')).toBeVisible({
    timeout: 10_000,
  });
  await expect(submit).toBeDisabled();
  broken = false;
  await dialog.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(dialog.getByText('12 Fragen werden in dieser Session sein')).toBeVisible();
  await expect(submit).toBeEnabled();
});

test('without a connection an exam says so, and opens nothing later', async ({ page, context }) => {
  const tables = seed();
  tables.upcoming_exams = [
    {
      id: 'e1',
      title: 'Meine Prüfung',
      due_date: '2099-01-01',
      created_by: USER.id,
      exam_name: 'Testklausur',
      created_at: now,
    },
  ];
  await login(page, tables);
  const start = page.getByRole('button', { name: 'Neue Session erstellen' });
  await expect(start).toBeVisible();

  let connected = false;
  await page.route('**/rpc/load_session_choices', (route) =>
    connected ? route.fallback() : route.abort(),
  );
  await context.setOffline(true);
  await start.click();
  await expect(page.getByText('Fehler beim Laden der Fragen für die Prüfung')).toBeVisible({
    timeout: 10_000,
  });
  connected = true;
  await context.setOffline(false);
  await page.waitForTimeout(500);
  await expect(page.getByRole('dialog')).toBeHidden();
});

test('order and switches of the form reach the database', async ({ page }) => {
  const { dialog, submit } = await openDialog(page, seed());
  const picked = picks(page);

  await dialog.getByLabel('Nur falsche Fragen').click();
  await dialog.getByLabel('Nach Versuchen sortieren').click();
  await submit.click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 12' })).toBeVisible();
  expect(picked).toEqual([
    expect.objectContaining({ p_only_wrong: true, p_order: 'most_attempts', p_count: 20 }),
  ]);
});

test('a year that arrives later keeps the filters and is part of the session', async ({ page }) => {
  await page.clock.install();
  const tables = seed();
  const { dialog } = await openDialog(page, tables);
  await dialog.getByRole('button', { name: 'Abbrechen' }).click();
  await expect(dialog).toBeHidden();

  tables.questions.push({ ...tables.questions[0], id: 'q13', exam_year: '2026' });
  await page.clock.fastForward(11_000);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rpc/load_session_choices', async (route) => {
    await held;
    return route.fallback();
  });
  await page.getByRole('button', { name: 'Neue Session' }).first().click();
  await dialog.getByRole('button', { name: 'Alle Fächer' }).click();
  await page.getByRole('menuitemcheckbox', { name: 'Anatomie' }).click();
  await page.keyboard.press('Escape');
  await expect(dialog.getByText('2025 - 2025')).toBeVisible();

  release();
  await expect(dialog.getByText('2025 - 2026')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Anatomie' })).toBeVisible();
  await expect(dialog.getByText('13 Fragen werden in dieser Session sein')).toBeVisible();
});
