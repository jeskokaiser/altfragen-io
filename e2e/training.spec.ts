import { expect, test } from '@playwright/test';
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

test('login, continue a session, answer, finish', async ({ page }) => {
  const tables = seed();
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

test('a wrong password stays on the login page', async ({ page }) => {
  await fakeSupabase(page, seed());
  await page.goto('/auth');
  await page.getByLabel('E-Mail').fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill('falsch');
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByText('Ungültige Anmeldedaten')).toBeVisible();
  await expect(page).toHaveURL('/auth');
});

test('a select inside a dialog opens above it', async ({ page }) => {
  const tables = seed();
  await fakeSupabase(page, tables);
  await page.addInitScript((id) => localStorage.setItem(`hasSeenTutorial_${id}`, 'true'), USER.id);

  await page.goto('/auth');
  await page.getByLabel('E-Mail').fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL('/dashboard');

  await page.goto('/training/session/s1');
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').filter({ hasText: '3' }).click();
  // Playwright refuses to click an option the dialog covers.
  await page.getByRole('option', { name: '5' }).click();
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect.poll(() => tables.questions[0].difficulty).toBe(5);
});
