import { expect, test, type Page } from '@playwright/test';
import { login, USER, type Tables } from './fakeSupabase';

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

const text = (id: string, card: string, kind: string, body: string) => ({
  id,
  room_id: 'r1',
  card_id: card,
  kind,
  body,
  confirmed_by: 1,
  votes: 0,
  created_at: ago(HOUR),
  recall_confirmations: [],
  recall_votes: [],
});

const seed = (opensAt = ago(HOUR)): Tables => ({
  profiles: [{ id: USER.id, university_id: 'u1', is_email_verified: true }],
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
      opens_at: opensAt,
    },
  ],
  recall_cards: [
    { id: 'c1', room_id: 'r1' },
    { id: 'c2', room_id: 'r1' },
  ],
  recall_entries: [
    text('t1', 'c1', 'topic', 'Aortenstenose, Auskultation'),
    text('q1', 'c1', 'question', 'Welches Geräusch hört man?'),
    text('t2', 'c2', 'topic', 'Pankreatitis'),
  ],
});

const openRoom = async (page: Page, tables: Tables) => {
  await login(page, tables);
  await page.goto('/recall/r1');
  // The questions are read, so from now on a missing suggestion is none.
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();
};
const field = (page: Page) => page.getByLabel('Neue Frage: Worum ging es?');
const similar = (page: Page) => page.getByRole('list', { name: 'Ähnliche Fragen' });

test('whoever types a question that is there already is led to it', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const tables = seed();
  await openRoom(page, tables);
  await expect(page.getByText('Meinst du diese?')).toHaveCount(0);

  await field(page).pressSequentially('Aort');
  await expect(similar(page)).toBeVisible();
  await field(page).fill('Aortenklappenstenose');
  await expect(page.getByRole('status').filter({ hasText: 'Meinst du diese?' })).toBeVisible();
  await expect(similar(page).getByRole('listitem')).toHaveText([
    'Aortenstenose, AuskultationWelches Geräusch hört man?',
  ]);
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBe(320);
  // Next after the field, on the screen and with the Tab key: the keyboard of a phone
  // covers what is further down.
  await field(page).press('Tab');
  await expect(similar(page).getByRole('link')).toBeFocused();

  await similar(page).getByRole('link').click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Aortenstenose, Auskultation' }),
  ).toBeFocused();
  expect(tables.recall_cards).toHaveLength(2);
  // What is typed is kept in one place only, from where logging out removes it.
  expect(await page.evaluate<string>('JSON.stringify(history.state)')).not.toContain('klappen');
  // The next question begins with an empty field.
  await page.getByRole('link', { name: 'Nächste Frage eintragen' }).click();
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('');
});

test('what somebody has typed stays when the suggestion was not the one', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  await field(page).fill('Aortenklappenstenose');

  // Taken back meanwhile, which this page does not know yet.
  const texts = tables.recall_entries;
  tables.recall_entries = texts.filter((row) => row.card_id !== 'c1');
  await similar(page).getByRole('link').click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Diese Frage gibt es nicht mehr' }),
  ).toBeVisible();
  tables.recall_entries = texts;
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(field(page)).toHaveValue('Aortenklappenstenose');

  // Another question than they thought.
  await similar(page).getByRole('link').click();
  await expect(page.getByLabel('Antwort ergänzen')).toBeVisible();
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(field(page)).toHaveValue('Aortenklappenstenose');

  // And when somebody only looks at another question in between.
  await page.getByRole('link', { name: /Pankreatitis/ }).click();
  await page.getByRole('link', { name: 'Nächste Frage eintragen' }).click();
  await expect(field(page)).toHaveValue('Aortenklappenstenose');
});

test('whoever means another one creates it all the same', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  await field(page).fill('Lungenembolie');
  await expect(similar(page)).toHaveCount(0);
  await field(page).fill('Aortenstenose, Therapie');
  await expect(similar(page)).toBeVisible();

  // The question is there before its reply: it must not be offered as another one.
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === '/rest/v1/rpc/add_recall_card',
    async (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      const { p_id: id, p_topic: topic } = route.request().postDataJSON();
      tables.recall_cards.push({ id, room_id: 'r1' });
      tables.recall_entries.push(text('t3', id, 'topic', topic));
      await released;
      return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    },
  );
  await field(page).press('Enter');
  await expect(async () => {
    await page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
    await expect(page.getByRole('link', { name: 'Aortenstenose, Therapie' })).toBeVisible({
      timeout: 1_000,
    });
  }).toPass({ timeout: 5_000 });
  await expect(similar(page)).toHaveCount(0);
  release();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Aortenstenose, Therapie' }),
  ).toBeVisible();
});

test('a question that somebody else begins meanwhile appears', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  await field(page).fill('Lungenembolie');
  tables.recall_entries.push(text('t3', 'c3', 'topic', 'Lungenembolie, Wells-Score'));
  await expect(async () => {
    await page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
    await expect(similar(page)).toContainText('Lungenembolie, Wells-Score', { timeout: 1_000 });
  }).toPass({ timeout: 5_000 });
  await expect(field(page)).toHaveValue('Lungenembolie');
});

test('in a closed room the text stays, and nothing leads away from it', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  await field(page).fill('Aortenstenose');
  await expect(similar(page)).toBeVisible();
  tables.recall_rooms[0].opens_at = new Date(Date.now() + HOUR).toISOString();
  await page.reload();
  await expect(page.getByText('Der Raum ist geschlossen. Dein Text bleibt')).toBeVisible();
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();
  await expect(field(page)).toHaveValue('Aortenstenose');
  await expect(similar(page)).toHaveCount(0);
});
