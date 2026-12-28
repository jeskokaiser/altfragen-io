import { expect, test } from '@playwright/test';
import { fakeSupabase, login, USER, type Tables } from './fakeSupabase';

// React refuses to render an object as text, so a row like this makes its page throw.
const unrenderable = { not: 'text' };

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: null, is_email_verified: true, username: 'e2e' }],
  subscribers: [{ user_id: USER.id, subscribed: true, subscription_tier: 'Premium' }],
  training_sessions: [
    {
      id: 's1',
      user_id: USER.id,
      title: 'Testsession',
      filter_settings: {},
      question_ids: ['q1'],
      current_index: 0,
      total_questions: 1,
      status: 'active',
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
  ],
});

test('a page that fails to render shows the error page and recovers', async ({ page }) => {
  const tables = seed();
  await login(page, tables);
  const [session] = tables.training_sessions;
  session.title = unrenderable;
  await page.goto('/training/sessions');

  const alert = page.getByRole('alert');
  await expect(alert.getByRole('heading', { name: 'Etwas ist schiefgelaufen' })).toBeVisible();

  // The navigation still works, and another page of the same layout is not stuck on the error.
  await page.getByRole('link', { name: 'Suchen' }).click();
  await expect(page).toHaveURL('/search');
  await expect(page.getByRole('main').getByRole('heading', { level: 1 })).toBeVisible();
  await expect(alert).toBeHidden();
  await page.goBack();
  await expect(alert).toBeVisible();

  session.title = 'Testsession';
  await alert.getByRole('button', { name: 'Seite neu laden' }).click();
  await expect(page.getByText('Testsession')).toBeVisible();
  await expect(alert).toBeHidden();
});

test('a failure outside the pages shows the error page with the legal links', async ({ page }) => {
  // The landing page has no layout around it, so this reaches the outermost boundary.
  await page.addInitScript({
    content: `window.IntersectionObserver = class {
      constructor() { throw new Error('broken on purpose'); }
    };`,
  });
  await fakeSupabase(page, {});
  await page.goto('/');

  await expect(page.getByRole('heading', { name: 'Etwas ist schiefgelaufen' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Verträge hier kündigen' })).toBeVisible();
  await page.getByRole('link', { name: 'Impressum' }).click();
  await expect(page.getByRole('heading', { name: 'Impressum', level: 1 })).toBeVisible();
});
