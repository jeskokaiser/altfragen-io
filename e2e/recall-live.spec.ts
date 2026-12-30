import { expect, test, type Page } from '@playwright/test';
import { fakeRealtime, login, USER, type Tables } from './fakeSupabase';

// The live view of a room, against a stand-in for Realtime. Who is told what, and that
// the real one sends what is expected here, is in e2e/testproject/recall-rooms.spec.ts.

const HOUR_AGO = new Date(Date.now() - 3_600_000).toISOString();
const text = (id: string, card: string, kind: string, body: string | null, own: object = {}) => ({
  id,
  room_id: 'r1',
  card_id: card,
  kind,
  body,
  confirmed_by: 1,
  votes: 0,
  created_at: HOUR_AGO,
  updated_at: HOUR_AGO,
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
      opens_at: HOUR_AGO,
    },
  ],
  recall_cards: [{ id: 'c1', room_id: 'r1' }],
  recall_entries: [
    text('t1', 'c1', 'topic', 'Aortenstenose, Auskultation'),
    text('a1', 'c1', 'answer', 'Systolikum', { votes: 2, confirmed_by: 3 }),
    text('a2', 'c1', 'answer', 'Diastolikum', {
      recall_confirmations: [{ is_author: true, confirmed: true }],
    }),
  ],
});

const openRoom = async (page: Page, tables = seed(), path = '/recall/r1') => {
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto(path);
  await expect(page.getByRole('heading', { name: /Aortenstenose|E3, WS/ })).toBeVisible();
  await expect.poll(realtime.joined).toBe(1);
  return realtime;
};
/** Far below the ten seconds after which the page would ask by itself. */
const AT_ONCE = { timeout: 1_500 };
const link = (page: Page, name: RegExp) => page.getByRole('link', { name });
const item = (page: Page, body: string) => page.getByRole('listitem').filter({ hasText: body });
/** Reads of the texts, which can be held back. */
const reads = (url: URL) => url.pathname === '/rest/v1/recall_entries';

test('what others do shows at once, in the list and on a question', async ({ page }) => {
  const realtime = await openRoom(page);
  await expect(link(page, /Aortenstenose/)).toBeVisible();
  realtime.send('recall_entries', text('t2', 'c2', 'topic', 'Lungenembolie'));
  await expect(link(page, /Lungenembolie/)).toBeVisible(AT_ONCE);
  realtime.send('recall_entries', { ...text('t9', 'c9', 'topic', 'Fremd'), room_id: 'r2' });

  await link(page, /Aortenstenose/).click();
  await expect(item(page, 'Systolikum')).toContainText('2 von 2');
  realtime.send('recall_entries', text('q1', 'c1', 'question', 'Was hört man?'));
  await expect(item(page, 'Was hört man?')).toBeVisible(AT_ONCE);
  // Somebody confirms the user's own text. It stays the user's own.
  const own = item(page, 'Diastolikum');
  await expect(own).toContainText('Von dir eingetragen, noch nicht bestätigt');
  realtime.send('recall_entries', text('a2', 'c1', 'answer', 'Diastolikum', { confirmed_by: 2 }));
  await expect(own).toContainText('2 Personen erinnern sich so', AT_ONCE);
  await expect(own.getByRole('button', { name: 'Stand so da' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  // Taken back or hidden.
  realtime.send('recall_entries', text('a1', 'c1', 'answer', null));
  await expect(item(page, 'Systolikum')).toHaveCount(0, AT_ONCE);
  await expect(page.getByText('Lungenembolie')).toHaveCount(0);

  await link(page, /Alle Fragen/).click();
  await expect(link(page, /Lungenembolie/)).toBeVisible(AT_ONCE);
  await expect(link(page, /Fremd/)).toHaveCount(0);
  expect(realtime.joined()).toBe(1);

  await link(page, /Dashboard/)
    .first()
    .click();
  await expect(page).toHaveURL('/dashboard');
  await expect.poll(realtime.listening).toBe(0);
});

test('a slow read does not take back what has been sent since', async ({ page }) => {
  const realtime = await openRoom(page, seed(), '/recall/r1/c1');
  await expect(item(page, 'Systolikum')).toContainText('3 Personen');
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  await page.route(reads, async (route) => {
    held += 1;
    await released;
    return route.fallback();
  });
  // Again, because a read that is on its way already is taken as it is.
  await expect(async () => {
    await page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
    expect(held).toBe(1);
  }).toPass({ timeout: 5_000 });
  realtime.send(
    'recall_entries',
    text('a1', 'c1', 'answer', 'Systolikum', { votes: 2, confirmed_by: 4 }),
  );
  // The read brings the state of before, since the fake tables have not changed.
  release();
  await expect(item(page, 'Systolikum')).toContainText('4 Personen', AT_ONCE);
  await page.waitForTimeout(300);
  await expect(item(page, 'Systolikum')).toContainText('4 Personen');
});

test('the own click shows as the own one, not first as that of somebody else', async ({ page }) => {
  const tables = seed();
  const realtime = await openRoom(page, tables, '/recall/r1/c1');
  const answer = item(page, 'Systolikum');
  await expect(answer).toContainText('2 von 2 halten das für richtig');
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  let held = 0;
  await page.route(reads, async (route) => {
    held += 1;
    await released;
    return route.fallback();
  });
  const vote = answer.getByRole('button', { name: 'Halte ich für richtig' });
  await vote.click();
  const stored = tables.recall_entries.find(({ id }) => id === 'a1')!;
  await expect.poll(() => [stored.votes, held > 0]).toEqual([3, true]);
  realtime.send('recall_entries', stored);
  await page.waitForTimeout(300);
  await expect(answer).toContainText('2 von 2 halten das für richtig');
  await expect(vote).toHaveAttribute('aria-pressed', 'false');

  release();
  await expect(vote).toHaveAttribute('aria-pressed', 'true');
  await expect(answer).toContainText('3 von 3 halten das für richtig');
});

test('after the connection was lost the room is read again, and goes on live', async ({ page }) => {
  const tables = seed();
  const realtime = await openRoom(page, tables);
  await expect(link(page, /Aortenstenose/)).toBeVisible();
  // Written while the page is told nothing. Only a read after the second connection gets
  // it: one that followed the first may still be on its way, and would show it too early.
  await page.route(reads, (route) => {
    if (realtime.joined() === 2 && !tables.recall_entries.some(({ id }) => id === 't2')) {
      tables.recall_entries.push(text('t2', 'c2', 'topic', 'Lungenembolie'));
    }
    return route.fallback();
  });
  await realtime.disconnect();
  // The list alone would ask after 30 seconds.
  await expect(link(page, /Lungenembolie/)).toBeVisible({ timeout: 15_000 });
  expect(realtime.joined()).toBe(2);
  expect(realtime.listening()).toBe(1);

  realtime.send('recall_entries', text('t3', 'c3', 'topic', 'Herzinfarkt'));
  await expect(link(page, /Herzinfarkt/)).toBeVisible(AT_ONCE);
});

test('without the live view the page asks more often', async ({ page }) => {
  await page.clock.install();
  const tables = seed();
  let count = 0;
  page.on('request', (request) => {
    if (reads(new URL(request.url())) && request.method() === 'GET') count += 1;
  });
  /** How many reads the next seconds bring. */
  const readsWithin = async (seconds: number) => {
    await page.waitForTimeout(500);
    count = 0;
    await page.clock.runFor(seconds * 1000);
    await page.waitForTimeout(500);
    return count;
  };
  await login(page, tables);
  await page.goto('/recall/r1/c1');
  await expect(item(page, 'Systolikum')).toBeVisible();
  expect(await readsWithin(11)).toBe(1);

  const realtime = await fakeRealtime(page);
  await page.reload();
  await expect(item(page, 'Systolikum')).toBeVisible();
  await expect.poll(realtime.joined).toBe(1);
  expect(await readsWithin(50)).toBe(0);
  expect(await readsWithin(15)).toBe(1);
});

test('a long time without a connection ends in one join, not in one for every try', async ({
  page,
}) => {
  await page.clock.install();
  const realtime = await openRoom(page);
  await realtime.disconnect(false);
  for (let tries = 0; tries < 10; tries += 1) {
    await page.clock.runFor(10_000);
    await page.waitForTimeout(50);
  }
  expect(realtime.joined()).toBe(1);

  realtime.reconnect();
  await expect(async () => {
    await page.clock.runFor(2_000);
    expect(realtime.listening()).toBe(1);
  }).toPass({ timeout: 10_000 });
  await page.waitForTimeout(300);
  expect(realtime.joined()).toBe(2);
});

test('while somebody is about to type or to click, nothing moves away', async ({ page }) => {
  const tables = seed();
  tables.recall_entries[0].confirmed_by = 4;
  tables.recall_entries.push(
    text('t2', 'c1', 'topic', 'Herzklappen', { confirmed_by: 3 }),
    text('t3', 'c1', 'topic', 'Vitien', { confirmed_by: 2 }),
  );
  const realtime = await openRoom(page, tables, '/recall/r1/c1');
  const topics = page.getByRole('region', { name: 'Stichwort' }).getByRole('listitem');
  await expect(topics).toHaveText([/Aortenstenose/, /Herzklappen/, /Vitien/]);
  realtime.send('recall_entries', text('t3', 'c1', 'topic', 'Vitien', { confirmed_by: 9 }));
  realtime.send('recall_entries', text('t4', 'c1', 'topic', 'Neu', { confirmed_by: 5 }));
  await expect(topics).toHaveText([/Aortenstenose/, /Herzklappen/, /Vitien.*9 P/, /Neu/], AT_ONCE);

  const question = page.getByLabel('Wie lautete die Frage?');
  await question.focus();
  realtime.send('recall_entries', text('q1', 'c1', 'question', 'Was hört man?'));
  await expect(item(page, 'Was hört man?')).toBeVisible(AT_ONCE);
  await expect(question).toBeFocused();
  await page.keyboard.type('Welches Geräusch?');
  await expect(question).toHaveValue('Welches Geräusch?');
  await page.getByRole('button', { name: 'Fragetext eintragen' }).click();
  await expect(item(page, 'Welches Geräusch?')).toBeVisible();
  await expect(question).toHaveCount(0);
});

test('whoever writes too fast is told so, and keeps the text', async ({ page }) => {
  await openRoom(page, seed(), '/recall/r1/c1');
  await page.route(
    (url) => url.pathname === '/rest/v1/rpc/add_recall_entry',
    (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fallback()
        : route.fulfill({
            status: 429,
            json: { code: 'PT429', message: 'recall: too many changes of one person' },
            headers: { 'access-control-allow-origin': '*' },
          }),
  );
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Kontinuierlich');
  await answer.press('Enter');
  await expect(page.getByRole('alert')).toContainText('sehr viele Änderungen auf einmal', {
    timeout: 10_000,
  });
  await expect(answer).toHaveValue('Kontinuierlich');
});
