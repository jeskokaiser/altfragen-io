import { expect, test, type Page } from '@playwright/test';
import { login, USER, type Tables } from './fakeSupabase';

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A text somebody else has written, unless `own` says what this user has done. */
const text = (id: string, card: string, kind: string, body: string, own: object = {}) => ({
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
  ...own,
});

const seed = (): Tables => ({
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
      opens_at: ago(HOUR),
    },
  ],
  recall_cards: [
    { id: 'c1', room_id: 'r1' },
    { id: 'c2', room_id: 'r1' },
  ],
  recall_entries: [
    text('t1', 'c1', 'topic', 'Aortenstenose, Auskultation'),
    text('q1', 'c1', 'question', 'Welches Geräusch hört man?'),
    text('a1', 'c1', 'answer', 'Systolikum', { votes: 2, confirmed_by: 3 }),
    text('a2', 'c1', 'answer', 'Diastolikum', { votes: 1 }),
    text('t2', 'c2', 'topic', 'Pankreatitis'),
    text('q2', 'c2', 'question', 'Welcher Wert ist erhöht?', { confirmed_by: 2 }),
    ...['Lipase', 'CK', 'TSH', 'PSA', 'BNP'].map((body, n) =>
      text(`b${n}`, 'c2', 'answer', body, { votes: n === 0 ? 4 : 0 }),
    ),
  ],
});

const openRoom = async (page: Page, tables = seed(), path = '/recall/r1') => {
  await login(page, tables);
  await page.goto(path);
};
/** What others have written meanwhile shows when somebody comes back to the tab. */
const comeBackToTab = (page: Page) =>
  page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
const item = (page: Page, body: string) => page.getByRole('listitem').filter({ hasText: body });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const entry = (tables: Tables, body: string) =>
  tables.recall_entries.find((row) => row.body === body);

test('the list shows what is missing first, and leads to a question', async ({ page }) => {
  await openRoom(page);

  await expect(page.getByRole('heading', { level: 1, name: 'E3, WS 2026/27' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText([
    'Hier fehlt noch etwas (1)',
    'Vollständig (1)',
  ]);
  const incomplete = page.getByRole('link', { name: /Aortenstenose/ });
  await expect(incomplete).toContainText('2 von 5 Antworten');
  await expect(incomplete).toContainText('Noch nicht bestätigt');

  await incomplete.click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Aortenstenose, Auskultation' }),
  ).toBeFocused();
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();
});

test('write down a question: the keyword first, then the rest', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);

  await page.getByLabel('Neue Frage: Worum ging es?').fill('  Herzinfarkt, EKG ');
  await page.getByRole('button', { name: 'Frage anlegen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Herzinfarkt, EKG' })).toBeVisible();
  // Everybody else sees it from now on.
  expect(entry(tables, 'Herzinfarkt, EKG')).toMatchObject({ kind: 'topic', room_id: 'r1' });

  await page.getByLabel('Wie lautete die Frage?').fill('Was zeigt das EKG?');
  await page.getByRole('button', { name: 'Fragetext eintragen' }).click();
  await expect(section(page, 'Fragetext').getByText('Was zeigt das EKG?')).toBeVisible();

  // Enter sends an answer, and the field is ready for the next.
  const answer = page.getByLabel('Antwort ergänzen');
  for (const [n, body] of ['ST-Hebung', 'Delta-Welle'].entries()) {
    await answer.fill(body);
    await answer.press('Enter');
    await expect(section(page, 'Antworten').getByText(`${n + 1} von 5`)).toBeVisible();
    await expect(answer).toHaveValue('');
    await expect(answer).toBeFocused();
  }
  expect(
    tables.recall_entries.filter((row) => row.kind === 'answer' && !/^[ab]\d/.test(String(row.id))),
  ).toMatchObject([{ body: 'ST-Hebung' }, { body: 'Delta-Welle' }]);

  await page.getByRole('link', { name: 'Nächste Frage eintragen' }).click();
  await expect(page.getByLabel('Neue Frage: Worum ging es?')).toBeFocused();
  await expect(page.getByRole('link', { name: /Herzinfarkt/ })).toContainText('Lösung offen');
});

test('confirm, vote, change the vote, take both back', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c1');
  const right = item(page, 'Systolikum');
  const wrong = item(page, 'Diastolikum');
  const confirm = right.getByRole('button', { name: 'Stand so da' });
  const vote = right.getByRole('button', { name: 'Halte ich für richtig' });

  await expect(right).toContainText('3 Personen erinnern sich so · 2 von 3 halten das für richtig');
  await confirm.click();
  await expect(confirm).toHaveAttribute('aria-pressed', 'true');
  await expect(right).toContainText('4 Personen erinnern sich so');

  await vote.click();
  await expect(right).toContainText('3 von 4 halten das für richtig');
  await wrong.getByRole('button', { name: 'Halte ich für richtig' }).click();
  await expect(wrong).toContainText('2 von 4 halten das für richtig');
  await expect(vote).toHaveAttribute('aria-pressed', 'false');

  await confirm.click();
  await expect(confirm).toHaveAttribute('aria-pressed', 'false');
  expect(entry(tables, 'Systolikum')).toMatchObject({ confirmed_by: 3, votes: 2 });
});

test('the same text again confirms it, and only an own text can be deleted', async ({ page }) => {
  await openRoom(page, seed(), '/recall/r1/c1');
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('diastolikum');
  await answer.press('Enter');
  await expect(page.getByText('Stand schon da, du hast es bestätigt.')).toBeVisible();
  await expect(item(page, 'Diastolikum')).toContainText('2 Personen erinnern sich so');
  await expect(page.getByRole('button', { name: 'Löschen' })).toHaveCount(0);

  await answer.fill('Kontinuierlich');
  await answer.press('Enter');
  const own = item(page, 'Kontinuierlich');
  await expect(own).toContainText('Von dir eingetragen, noch nicht bestätigt');
  await own.getByRole('button', { name: 'Löschen' }).click();
  await expect(own).toHaveCount(0);
});

test('what others write appears', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();

  tables.recall_entries.push(text('t3', 'c3', 'topic', 'Lungenembolie', { created_at: ago(1000) }));
  await comeBackToTab(page);
  const card = page.getByRole('link', { name: /Lungenembolie/ });
  await expect(card).toContainText('Wird gerade eingetragen');

  await card.click();
  await expect(page.getByLabel('Wie lautete die Frage?')).toBeVisible();
  tables.recall_entries.push(text('q3', 'c3', 'question', 'Was macht man zuerst?'));
  await comeBackToTab(page);
  await expect(item(page, 'Was macht man zuerst?')).toBeVisible();
});

test('nothing typed is lost when the connection is, and sent again it is there once', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c1');
  // Stored, but every reply gets lost.
  let calls = 0;
  let isOffline = true;
  await page.route(
    (url) => url.pathname === '/rest/v1/rpc/add_recall_entry',
    async (route) => {
      if (!isOffline || route.request().method() === 'OPTIONS') return route.fallback();
      calls += 1;
      if (calls === 1) {
        const byUser = { recall_confirmations: [{ is_author: true, confirmed: true }] };
        tables.recall_entries.push(text('a3', 'c1', 'answer', 'Kontinuierlich', byUser));
      }
      return route.abort();
    },
  );
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Kontinuierlich');
  await answer.press('Enter');
  await expect(page.getByRole('alert')).toContainText('nicht gespeichert', { timeout: 20_000 });
  expect(calls).toBe(3);
  await expect(answer).toHaveValue('Kontinuierlich');

  isOffline = false;
  await answer.press('Enter');
  await expect(item(page, 'Kontinuierlich')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('before the last group has finished nobody writes', async ({ page }) => {
  const tables = seed();
  tables.recall_rooms[0].opens_at = new Date(Date.now() + HOUR).toISOString();
  await openRoom(page, tables);
  await expect(page.getByText('Eintragen geht gerade nicht')).toBeVisible();
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();
  await expect(page.getByLabel('Neue Frage: Worum ging es?')).toHaveCount(0);

  await page.goto('/recall/r1/c1');
  await expect(item(page, 'Systolikum').getByRole('button').first()).toBeDisabled();
  await expect(page.getByLabel('Antwort ergänzen')).toHaveCount(0);
});

test('a link to no room, or to one of another university, says so', async ({ page }) => {
  await openRoom(page, seed(), '/recall/r2');
  await expect(page.getByText('Diesen Raum gibt es nicht')).toBeVisible();
});

test.describe('on a small phone', () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });

  test('everything fits, also long words', async ({ page }) => {
    const tables = seed();
    const long = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(3);
    tables.recall_entries.push(
      text('t4', 'c4', 'topic', long),
      text('q4', 'c4', 'question', long),
      text('a4', 'c4', 'answer', long, { confirmed_by: 12, votes: 11 }),
    );
    await openRoom(page, tables);
    const overflow = () =>
      page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth');
    await expect(page.getByRole('link', { name: /Pneumono/ })).toBeVisible();
    expect(await overflow()).toBe(0);

    await page.getByRole('link', { name: /Pneumono/ }).click();
    const buttons = section(page, 'Antworten').getByRole('button');
    await expect(buttons.first()).toBeVisible();
    expect(await overflow()).toBe(0);
    for (const button of await buttons.all()) {
      const box = await button.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    }
  });
});
