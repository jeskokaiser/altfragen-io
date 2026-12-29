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

test('without a connection it says so instead of waiting for one', async ({ page, context }) => {
  const { submit } = await openDialog(page, seed());
  const { calls } = await createCalls(page, ['lost on the way']);

  await context.setOffline(true);
  await submit.click();
  await expect(page.getByText('Fehler beim Erstellen der Session')).toBeVisible({
    timeout: 10_000,
  });
  expect(calls).toHaveLength(3);
});

test('a question that was loaded twice is in the session once', async ({ page }) => {
  const tables = seed();
  tables.questions.push(tables.questions[0]);
  const { dialog, submit } = await openDialog(page, tables);
  await dialog.getByLabel('Titel').fill('Einmal');
  await submit.click();

  await expect(page.getByRole('heading', { name: 'Frage 1 von 12' })).toBeVisible();
  expect(new Set(tables.training_sessions[0].question_ids as string[]).size).toBe(12);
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
