import { expect, test, type Page } from '@playwright/test';
import { fakeFunction, login, USER, type Tables } from './fakeSupabase';

const question = (exam_name: string, subject: string, university_id: string | null) => ({
  id: crypto.randomUUID(),
  exam_name,
  subject,
  university_id,
});

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: 'u1', is_email_verified: true, is_admin: true }],
  universities: [
    { id: 'u1', name: 'Testuni' },
    { id: 'u2', name: 'Andere Uni' },
  ],
  subscribers: [],
  questions: [
    question('G3', 'Chirurgie', 'u1'),
    question('G3', '', 'u1'),
    question('G3', '', 'u1'),
    question('F1', 'Innere Medizin', 'u1'),
    question('Meine Sammlung', '', null),
  ],
});

const choose = async (page: Page, field: string, option: string) => {
  await page.getByLabel(field, { exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
};

const startButton = (page: Page) => page.getByRole('button', { name: 'Zuordnung starten' });
const tile = (page: Page, label: string) =>
  page.getByText(label, { exact: true }).locator('xpath=..');

/** A row of `subject_jobs` as the worker leaves it. */
const job = (changes: object) => ({
  status: 'processing',
  progress: 0,
  total: 0,
  errors: 0,
  message: null,
  result: null,
  updated_at: new Date().toISOString(),
  ...changes,
});

/** `reassign-subjects` with one state of the job each time it is asked, the last one for good. */
const fakeJob = async (page: Page, states: ReturnType<typeof job>[]) => {
  const orders: unknown[] = [];
  await fakeFunction(page, 'reassign-subjects', (request) => {
    if (request.method() === 'POST') {
      orders.push(request.postDataJSON());
      return { json: { success: true, jobId: 'job-1' } };
    }
    return { json: states.length > 1 ? states.shift() : states[0] };
  });
  return orders;
};

const openForm = async (page: Page, tables = seed()) => {
  await login(page, tables);
  await page.goto('/ai-commentary');
  // The own university is chosen once the profile is there.
  await expect(page.getByLabel('Universität', { exact: true })).toHaveText('Testuni');
};

test('the form shows how many questions it would change before it starts', async ({ page }) => {
  await openForm(page);
  await page.getByRole('textbox', { name: 'Fächer' }).fill('Chirurgie, Urologie');
  await expect(startButton(page)).toBeDisabled();

  await choose(page, 'Fragensatz', 'G3');
  await expect(page.getByText('Treffer: 3')).toBeVisible();
  await expect(page.getByText('Schon mit Fach: 1.')).toBeVisible();
  await expect(startButton(page)).toBeEnabled();

  await choose(page, 'Welche Fragen', 'Nur Fragen ohne Fach');
  await expect(page.getByText('Treffer: 2')).toBeVisible();
  await expect(startButton(page)).toBeEnabled();
});

test('without a hit there is nothing to start', async ({ page }) => {
  await openForm(page);
  await page.getByRole('textbox', { name: 'Fächer' }).fill('Chirurgie');
  await choose(page, 'Welche Fragen', 'Nur Fragen ohne Fach');

  await choose(page, 'Fragensatz', 'F1');
  await expect(page.getByText('Alle haben schon ein Fach.')).toBeVisible();
  await expect(startButton(page)).toBeDisabled();

  await choose(page, 'Fragensatz', 'Meine Sammlung');
  await expect(page.getByText('Diese Uni hat keine Fragen aus „Meine Sammlung“.')).toBeVisible();
  await expect(startButton(page)).toBeDisabled();

  await choose(page, 'Fragensatz', 'G3');
  await expect(startButton(page)).toBeEnabled();
  await choose(page, 'Universität', 'Andere Uni');
  await expect(page.getByText('Fragen anderer Unis sind hier nicht sichtbar.')).toBeVisible();
  await expect(startButton(page)).toBeDisabled();
});

test('a job runs from the chosen question set to its result', async ({ page }) => {
  const tables = seed();
  await openForm(page, tables);
  const orders = await fakeJob(page, [
    job({ progress: 1, total: 2, errors: 1 }),
    job({
      status: 'completed',
      progress: 2,
      total: 2,
      errors: 1,
      result: { successful: 1, unmatched: 1 },
    }),
  ]);

  await choose(page, 'Fragensatz', 'G3');
  await choose(page, 'Welche Fragen', 'Nur Fragen ohne Fach');
  await page.getByRole('textbox', { name: 'Fächer' }).fill('• Chirurgie\n- Urologie, ');
  await expect(page.getByText('Erkannte Fächer: 2')).toBeVisible();
  await startButton(page).click();

  await expect(page.getByText('Die Zuordnung läuft …')).toBeVisible();
  // Not yet called an error: the worker says only at the end what it was.
  await expect(tile(page, 'Nicht zugeordnet')).toHaveText('Nicht zugeordnet1');
  expect(orders).toEqual([
    {
      examName: 'G3',
      universityId: 'u1',
      onlyNullSubjects: true,
      availableSubjects: ['Chirurgie', 'Urologie'],
    },
  ]);
  tables.questions[1].subject = 'Urologie';

  await expect(page.getByRole('alert')).toContainText(
    'Nicht alle Fragen konnten zugeordnet werden.',
  );
  await expect(tile(page, 'Nicht zugeordnet')).toContainText('Kein Fach passte: 1, Fehler: 0');
  await expect(page.getByText('Ergebnis für „G3“')).toBeVisible();
  // Counted again: one question is still without a subject.
  await expect(page.getByText('Treffer: 1')).toBeVisible();
  await expect(startButton(page)).toBeEnabled();
});

test('a job that found no question is not reported as a success', async ({ page }) => {
  await openForm(page);
  await fakeJob(page, [
    job({
      status: 'completed',
      message: 'No questions found matching the criteria',
      result: { successful: 0 },
    }),
  ]);

  await choose(page, 'Fragensatz', 'G3');
  await page.getByRole('textbox', { name: 'Fächer' }).fill('Chirurgie');
  await startButton(page).click();

  await expect(page.getByRole('alert')).toContainText('Keine passenden Fragen gefunden');
  await expect(page.getByText(/erfolgreich|Alle Fragen haben ein Fach/)).toHaveCount(0);
});

test('a new job clears the result of the one before, even if it does not start', async ({
  page,
}) => {
  await openForm(page);
  // As the worker that does not say how often it has guessed.
  await fakeJob(page, [job({ status: 'completed', progress: 3, result: { successful: 3 } })]);
  await choose(page, 'Fragensatz', 'G3');
  await page.getByRole('textbox', { name: 'Fächer' }).fill('Chirurgie');
  await startButton(page).click();
  await expect(page.getByText('Alle Fragen haben ein Fach aus der Liste bekommen.')).toBeVisible();
  await expect(page.getByText('Wie oft, meldet er nicht.')).toBeVisible();

  await fakeFunction(page, 'reassign-subjects', () => ({ status: 500, json: {} }));
  await startButton(page).click();
  await expect(page.getByText('Die Zuordnung konnte nicht gestartet werden.')).toBeVisible();
  await expect(page.getByText('Ergebnis für „G3“')).toHaveCount(0);
  await expect(startButton(page)).toBeEnabled();
});

test('a job that no longer moves does not lock the form for good', async ({ page }) => {
  await openForm(page);
  const updated_at = new Date(Date.now() - 11 * 60_000).toISOString();
  await fakeJob(page, [job({ progress: 1, total: 3 }), job({ progress: 1, total: 3, updated_at })]);
  await choose(page, 'Fragensatz', 'G3');
  await page.getByRole('textbox', { name: 'Fächer' }).fill('Chirurgie');
  await startButton(page).click();

  const reset = page.getByRole('button', { name: 'Zurücksetzen' });
  await expect(page.getByText('Die Zuordnung läuft …')).toBeVisible();
  await expect(reset).toBeDisabled();

  await expect(page.getByRole('alert')).toContainText('Seit über 10 Minuten kein Fortschritt.');
  await reset.click();
  await expect(page.getByText('Ergebnis für „G3“')).toHaveCount(0);
  // Ready for another try with the same question set and subjects.
  await expect(page.getByLabel('Fragensatz', { exact: true })).toHaveText('G3');
  await expect(startButton(page)).toBeEnabled();
});

test('a job whose state cannot be read lets go of the form, and stays that way', async ({
  page,
}) => {
  await openForm(page);
  await fakeFunction(page, 'reassign-subjects', (request) =>
    request.method() === 'POST' ? { json: { jobId: 'job-1' } } : { status: 500, json: {} },
  );
  await choose(page, 'Fragensatz', 'G3');
  await page.getByRole('textbox', { name: 'Fächer' }).fill('Chirurgie');
  await startButton(page).click();

  const reset = page.getByRole('button', { name: 'Zurücksetzen' });
  const hint = page.getByText('Der Stand lässt sich gerade nicht abrufen.');
  await expect(hint).toBeVisible({ timeout: 10_000 });
  // The next attempt is on its way.
  await page.waitForRequest((request) => request.url().includes('jobId=job-1'));
  await expect(hint).toBeVisible({ timeout: 100 });
  await expect(reset).toBeEnabled({ timeout: 100 });
});

test('without the list of question sets the form says so', async ({ page }) => {
  await login(page, seed());
  await page.route('**/rest/v1/rpc/list_question_exam_names', (route) =>
    route.fulfill({
      status: 500,
      json: { message: 'boom' },
      headers: { 'access-control-allow-origin': '*' },
    }),
  );
  await page.goto('/ai-commentary');
  await expect(page.getByRole('alert')).toContainText('nicht vollständig laden', {
    timeout: 15_000,
  });
});
