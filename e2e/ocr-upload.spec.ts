import { truncate, writeFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';
import { fakeSupabase, PASSWORD, USER, type Tables } from './fakeSupabase';

const FILE = 'klausur.pdf';

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: null, is_email_verified: true, username: 'e2e' }],
  subscribers: [{ user_id: USER.id, subscribed: true, subscription_tier: 'Premium' }],
  // What the OCR service has saved by the time it answers.
  questions: [
    {
      id: 'q1',
      question: 'Erste Frage?',
      option_a: 'Ja',
      option_b: 'Nein',
      option_c: '',
      option_d: '',
      option_e: '',
      correct_answer: 'A',
      subject: 'Anatomie',
      difficulty: 3,
      visibility: 'private',
      user_id: USER.id,
      filename: FILE,
      created_at: '2026-01-01T00:00:00Z',
    },
  ],
});

async function openOcrUpload(page: Page) {
  await page.addInitScript((id) => localStorage.setItem(`hasSeenTutorial_${id}`, 'true'), USER.id);

  await page.goto('/auth');
  await page.getByLabel('E-Mail').fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL('/dashboard');

  await page.getByRole('tab', { name: 'OCR Upload' }).click();
  return page.getByRole('tabpanel', { name: 'OCR Upload' }).locator('input[type=file]');
}

for (const { skipped, shown } of [
  { skipped: 43, shown: '43 Fragen übersprungen' },
  { skipped: 1, shown: '1 Frage übersprungen' },
  { skipped: 0, shown: null },
  { skipped: undefined, shown: null }, // a backend from before the field existed
]) {
  test(`OCR upload with ${skipped} skipped questions`, async ({ page }) => {
    await fakeSupabase(page, seed());
    await page.route('https://api.altfragen.io/ocr-service/process', (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fulfill({
            status: 204,
            headers: {
              'access-control-allow-origin': '*',
              'access-control-allow-headers': '*, authorization',
            },
          })
        : route.fulfill({
            json: { success: true, questions_extracted: 37, questions_skipped: skipped },
            headers: { 'access-control-allow-origin': '*' },
          }),
    );
    const input = await openOcrUpload(page);
    await input.setInputFiles({
      name: FILE,
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4'),
    });
    await page.getByRole('button', { name: 'Dokument hochladen und Fragen extrahieren' }).click();

    await expect(page.getByText('37 Fragen wurden aus der Datei extrahiert')).toBeVisible();
    const note = page.getByText(/übersprungen$/);
    if (shown) await expect(note).toHaveText(shown);
    else await expect(note).toHaveCount(0);
  });
}

// The service accepts exactly 50 MB and refuses anything above. Playwright
// takes only less than 50 MB as a buffer, so the files are written to disk.
for (const { name, bytes, accepted } of [
  { name: 'exactly 50 MB', bytes: 50 * 1024 * 1024, accepted: true },
  { name: 'one byte more', bytes: 50 * 1024 * 1024 + 1, accepted: false },
]) {
  test(`OCR file of ${name}`, async ({ page }, testInfo) => {
    const path = testInfo.outputPath(FILE);
    await writeFile(path, '');
    await truncate(path, bytes);

    await fakeSupabase(page, seed());
    const input = await openOcrUpload(page);
    await input.setInputFiles(path);

    const upload = page.getByRole('button', {
      name: 'Dokument hochladen und Fragen extrahieren',
    });
    const refusal = page.getByRole('alert').filter({ hasText: 'Maximum erlaubte Größe ist 50MB' });
    if (accepted) {
      await expect(upload).toBeEnabled();
      await expect(refusal).toHaveCount(0);
    } else {
      await expect(refusal).toBeVisible();
      await expect(upload).toBeDisabled();
    }
  });
}
