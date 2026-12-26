import { expect, test, type Page } from '@playwright/test';
import { fakeSupabase, PASSWORD, USER, type Tables } from './fakeSupabase';

const now = '2026-01-01T00:00:00Z';

const question = (id: string, text: string, correct: string) => ({
  id,
  question: text,
  option_a: 'Alpha',
  option_b: 'Beta',
  option_c: 'Gamma',
  option_d: 'Delta',
  option_e: 'Epsilon',
  correct_answer: correct,
  subject: 'Anatomie',
  difficulty: 3,
  visibility: 'private',
  user_id: USER.id,
  created_at: now,
});

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: null, is_email_verified: true, username: 'e2e' }],
  subscribers: [{ user_id: USER.id, subscribed: true, subscription_tier: 'Premium' }],
  questions: [question('q1', 'Erste Frage?', 'A'), question('q2', 'Zweite Frage?', 'C')],
  training_sessions: [
    {
      id: 's1',
      user_id: USER.id,
      title: 'Testsession',
      filter_settings: {},
      question_ids: ['q1', 'q2'],
      current_index: 0,
      total_questions: 2,
      status: 'active',
      created_at: now,
      updated_at: now,
    },
  ],
  session_question_progress: [],
});

/** Log in and continue the seeded session at its first question. */
const openSession = async (page: Page, tables: Tables) => {
  await fakeSupabase(page, tables);
  // The first visit redirects to the tutorial; this user has seen it.
  await page.addInitScript((id) => localStorage.setItem(`hasSeenTutorial_${id}`, 'true'), USER.id);

  await page.goto('/auth');
  await page.getByLabel('E-Mail').fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL('/dashboard');

  await page.goto('/training/sessions');
  await page.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 2' })).toBeVisible();
};

test('login, continue a session, answer, finish', async ({ page }) => {
  const tables = seed();
  await openSession(page, tables);

  const next = page.getByRole('button', { name: 'Weiter' });
  const progress = (id: string) =>
    tables.session_question_progress.find((row) => row.question_id === id);

  // Wrong first, then right: the question counts as wrong and keeps the first answer.
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();
  await expect(next).toBeDisabled();
  await expect
    .poll(() => progress('q1'))
    .toMatchObject({
      user_id: USER.id,
      session_id: 's1',
      initial_answer: 'B',
      attempts_count: 1,
      is_correct: false,
    });
  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();
  await expect
    .poll(() => progress('q1'))
    .toMatchObject({
      initial_answer: 'B',
      last_answer: 'A',
      attempts_count: 2,
      is_correct: false,
    });

  // Right at once.
  await next.click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Antwort C: Gamma' }).click();
  await expect
    .poll(() => progress('q2'))
    .toMatchObject({
      initial_answer: 'C',
      attempts_count: 1,
      is_correct: true,
    });

  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page).toHaveURL('/training/session/s1/analytics');
  expect(tables.training_sessions[0].status).toBe('completed');
});

test('ignoring a question leaves the AI comments of the next one closed', async ({ page }) => {
  const tables = seed();
  tables.ai_answer_comments = ['q1', 'q2'].map((id) => ({
    id: `c-${id}`,
    question_id: id,
    processing_status: 'completed',
    chatgpt_chosen_answer: 'A',
    chatgpt_general_comment: `Allgemein ${id}`,
    chatgpt_comment_a: `Kommentar A ${id}`,
    chatgpt_comment_b: `Kommentar B ${id}`,
  }));
  await openSession(page, tables);

  // A wrong answer opens its comment without revealing the solution.
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await expect(page.getByText('Kommentar B q1')).toBeVisible();

  const comments = page.waitForResponse((response) =>
    /ai_answer_comments.*q2/.test(response.url()),
  );
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();
  expect(tables.user_ignored_questions).toMatchObject([{ user_id: USER.id, question_id: 'q1' }]);
  await comments;

  // The chevron state exists only once the comments of q2 have arrived.
  const answerB = page.getByRole('button', { name: 'Antwort B: Beta' });
  await expect(answerB).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Kommentar B q2')).toBeHidden();

  // It still opens on the first answer, by keyboard as well.
  await page.keyboard.press('2');
  await expect(page.getByText('Kommentar B q2')).toBeVisible();
});

for (const { action, button } of [
  { action: 'asking for the solution', button: 'Lösung anzeigen' },
  { action: 'a right answer', button: 'Antwort A: Alpha' },
]) {
  test(`free user: ${action} never reveals the next question`, async ({ page }) => {
    const tables = seed();
    tables.subscribers = [];
    await openSession(page, tables);

    // Free users wait for the usage count before anything is shown; hold it back.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/rpc/increment_ai_comment_usage', async (route) => {
      if (route.request().method() === 'POST') await released;
      await route.fallback();
    });

    const counting = page.waitForRequest('**/rpc/increment_ai_comment_usage');
    await page.getByRole('button', { name: button }).click();
    await counting;
    await page.getByRole('button', { name: 'Frage ignorieren' }).click();
    await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();

    const counted = page.waitForResponse('**/rpc/increment_ai_comment_usage');
    release();
    await counted;
    // Let the page handle the late answer before looking at the question.
    await page.waitForTimeout(500);
    await expect(page.getByText('Protokollierte Antwort')).toBeHidden();
    await expect(
      page.getByRole('button', { name: /^Antwort .*, (richtig|falsch|gewählt)$/ }),
    ).toHaveCount(0);
    expect(tables.session_question_progress.map((row) => row.question_id)).not.toContain('q2');
  });
}

test('a wrong password stays on the login page', async ({ page }) => {
  await fakeSupabase(page, seed());
  await page.goto('/auth');
  await page.getByLabel('E-Mail').fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill('falsch');
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByText('Ungültige Anmeldedaten')).toBeVisible();
  await expect(page).toHaveURL('/auth');
});
