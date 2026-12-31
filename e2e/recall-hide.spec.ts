import { expect, test, type Page } from '@playwright/test';
import { login, USER, type Tables } from './fakeSupabase';

const LONG_AGO = '2026-12-01T12:00:00Z';

const text = (id: string, card: string, kind: string, body: string, own: object = {}) => ({
  id,
  room_id: 'r1',
  card_id: card,
  kind,
  body,
  confirmed_by: 2,
  votes: 0,
  created_at: LONG_AGO,
  recall_confirmations: [],
  recall_votes: [],
  ...own,
});

const seed = (isAdmin: boolean): Tables => ({
  profiles: [{ id: USER.id, university_id: 'u1', is_email_verified: true, is_admin: isAdmin }],
  universities: [{ id: 'u1', name: 'Testuni' }],
  subscribers: [],
  questions: [],
  recall_rooms: [
    {
      id: 'r1',
      university_id: 'u1',
      exam_name: 'E3',
      exam_semester: 'WS',
      exam_year: '2026',
      opens_at: LONG_AGO,
    },
  ],
  recall_cards: [
    { id: 'c1', room_id: 'r1' },
    { id: 'c2', room_id: 'r1' },
  ],
  recall_entries: [
    text('t1', 'c1', 'topic', 'Aortenstenose'),
    text('a1', 'c1', 'answer', 'Systolikum'),
    text('a2', 'c1', 'answer', 'Prof. Muster ist doof'),
    text('t2', 'c2', 'topic', 'Unsinn'),
  ],
});

const openRoom = async (page: Page, tables: Tables, path = '/recall/r1') => {
  await login(page, tables);
  await page.goto(path);
};
const item = (page: Page, body: string) => page.getByRole('listitem').filter({ hasText: body });
const hide = (page: Page, body: string) =>
  item(page, body).getByRole('button', { name: 'Ausblenden' });
const hiddenOnes = (page: Page) => page.getByRole('heading', { name: /^Ausgeblendet/ });

test('an admin hides a text and shows it again', async ({ page }) => {
  const tables = seed(true);
  await openRoom(page, tables, '/recall/r1/c1');

  await hide(page, 'Prof. Muster').click();
  await expect(page.getByText('Ausgeblendet. Unter „Alle Fragen“')).toBeVisible();
  await expect(item(page, 'Prof. Muster')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Antworten' })).toBeFocused();
  // Empty for everybody who reads the entries.
  expect(tables.recall_entries.find((row) => row.id === 'a2')).toMatchObject({ body: null });

  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(hiddenOnes(page)).toHaveText('Ausgeblendet (1)');
  const hidden = item(page, 'Prof. Muster');
  await expect(hidden).toContainText('Antwort zu „Aortenstenose“');
  await hidden.getByRole('button', { name: 'Wieder einblenden' }).click();
  await expect(page.getByText('Wieder eingeblendet.')).toBeVisible();
  await expect(hiddenOnes(page)).toHaveText('Ausgeblendet (0)');
  await expect(hiddenOnes(page)).toBeFocused();

  await page.getByRole('link', { name: /Aortenstenose/ }).click();
  await expect(item(page, 'Prof. Muster')).toContainText('2 Personen erinnern sich so');
});

test('a question whose only text is hidden is gone, and an admin gets it back', async ({
  page,
}) => {
  await openRoom(page, seed(true));
  await page.getByRole('link', { name: /Unsinn/ }).click();
  await hide(page, 'Unsinn').click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Diese Frage gibt es nicht mehr' }),
  ).toBeFocused();

  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(page.getByRole('link', { name: /Unsinn/ })).toHaveCount(0);
  await item(page, 'Unsinn').getByRole('button', { name: 'Wieder einblenden' }).click();
  await expect(page.getByRole('link', { name: /Unsinn/ })).toBeVisible();
});

test('in a closed room an admin hides as well, also the only text of its kind', async ({
  page,
}) => {
  const tables = seed(true);
  tables.recall_rooms[0].opens_at = new Date(Date.now() + 3_600_000).toISOString();
  await openRoom(page, tables, '/recall/r1/c1');
  await expect(page.getByText('Eintragen geht gerade nicht')).toBeVisible();
  await hide(page, 'Aortenstenose').click();
  await expect(page.getByText('Ausgeblendet. Unter „Alle Fragen“')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Stichwort', exact: true })).toBeFocused();
  await expect(item(page, 'Aortenstenose')).toHaveCount(0);
});

test('opened by its link, a question that goes away says so where the focus was', async ({
  page,
}) => {
  await openRoom(page, seed(true), '/recall/r1/c2');
  await hide(page, 'Unsinn').click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Diese Frage gibt es nicht mehr' }),
  ).toBeFocused();
});

test('what another admin hides later does not take the focus away', async ({ page }) => {
  const tables = seed(true);
  await openRoom(page, tables, '/recall/r1/c1');
  await hide(page, 'Prof. Muster').click();
  await expect(page.getByText('Ausgeblendet. Unter „Alle Fragen“')).toBeVisible();
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await item(page, 'Prof. Muster').getByRole('button', { name: 'Wieder einblenden' }).click();
  await expect(hiddenOnes(page)).toBeFocused();

  await page.evaluate('document.activeElement.blur()');
  const other = tables.recall_entries.find((row) => row.id === 'a1')!;
  const { body } = other;
  tables.recall_hidden_texts.push({
    entry_id: 'a1',
    body,
    hidden_at: LONG_AGO,
    recall_entries: other,
  });
  other.body = null;
  // Coming back to the tab reads everything again, as the next poll would.
  await expect(async () => {
    await page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
    await expect(item(page, 'Systolikum')).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 5_000 });
  await expect(hiddenOnes(page)).not.toBeFocused();
});

test('an admin deletes an own text that nobody has confirmed, instead of hiding it', async ({
  page,
}) => {
  const tables = seed(true);
  const own = { confirmed_by: 1, recall_confirmations: [{ is_author: true, confirmed: true }] };
  tables.recall_entries.push(text('a3', 'c1', 'answer', 'Von mir', own));
  await openRoom(page, tables, '/recall/r1/c1');
  await expect(hide(page, 'Systolikum')).toBeVisible();
  await expect(item(page, 'Von mir').getByRole('button', { name: 'Löschen' })).toBeVisible();
  await expect(hide(page, 'Von mir')).toHaveCount(0);
});

test('when the hidden texts do not load, the page says so', async ({ page }) => {
  await login(page, seed(true));
  await page.route('**/rest/v1/recall_hidden_texts*', (route) => route.abort());
  await page.goto('/recall/r1');
  await expect(page.getByText('Lassen sich gerade nicht laden.')).toBeVisible({ timeout: 10_000 });
  await expect(page.getByRole('link', { name: /Aortenstenose/ })).toBeVisible();
});

test('nobody else finds a way to hide, or what is hidden', async ({ page }) => {
  await login(page, seed(false));
  const asked: string[] = [];
  page.on('requestfinished', (request) => asked.push(request.url()));
  await page.goto('/recall/r1/c1');
  await expect(item(page, 'Prof. Muster')).toBeVisible();
  // One for the navigation, one for the room: both know the role now.
  const roles = () => asked.filter((url) => url.includes('select=is_admin')).length;
  await expect.poll(roles).toBeGreaterThanOrEqual(2);
  await expect(page.getByRole('button', { name: 'Ausblenden' })).toHaveCount(0);

  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(page.getByRole('link', { name: /Unsinn/ })).toBeVisible();
  await expect(hiddenOnes(page)).toHaveCount(0);
  expect(asked.filter((url) => url.includes('recall_hidden_texts'))).toEqual([]);
});

test('a hidden text that is typed again is refused, and stays in its field', async ({ page }) => {
  await openRoom(page, seed(false), '/recall/r1/c1');
  let tries = 0;
  await page.route('**/rest/v1/rpc/add_recall_entry', (route) => {
    tries += 1;
    return route.fulfill({
      status: 409,
      headers: { 'access-control-allow-origin': '*' },
      json: { code: '23505', message: 'add_recall_entry: an admin has hidden this text' },
    });
  });
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Verstecktes');
  await answer.press('Enter');
  await expect(page.getByRole('alert')).toHaveText('Diesen Text hat ein Admin ausgeblendet.');
  await expect(answer).toHaveValue('Verstecktes');
  expect(tries).toBe(1);
});
