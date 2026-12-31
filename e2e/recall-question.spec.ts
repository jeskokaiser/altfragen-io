import { expect, test, type Page } from '@playwright/test';
import { fakeRealtime, login, USER, type Tables } from './fakeSupabase';

// Cards that have become questions of the university, as the page shows them. What the
// database makes of a card is in supabase/check-recall-cards.sql.

const HOUR_AGO = new Date(Date.now() - 3_600_000).toISOString();
const text = (id: string, card: string, kind: string, body: string, own: object = {}) => ({
  id,
  room_id: 'r1',
  card_id: card,
  kind,
  body,
  confirmed_by: 2,
  votes: 0,
  created_at: HOUR_AGO,
  updated_at: HOUR_AGO,
  recall_confirmations: [],
  recall_votes: [],
  ...own,
});
const card = (id: string, changes: object = {}) => ({ id, room_id: 'r1', ...changes });
const takenOver = (question_id: string | null) => ({ taken_over_at: HOUR_AGO, question_id });

const seed = (isAdmin = false): Tables => ({
  profiles: [{ id: USER.id, university_id: 'u1', is_email_verified: true, is_admin: isAdmin }],
  universities: [{ id: 'u1', name: 'Testuni' }],
  subscribers: [],
  questions: [
    {
      id: 'q1',
      question: 'Welches Geräusch hört man?',
      option_a: 'Systolikum',
      option_b: 'Diastolikum',
      option_c: '',
      option_d: '',
      option_e: '',
      correct_answer: 'A',
      subject: '',
      comment: '',
      exam_name: 'E3',
      exam_semester: 'WS',
      exam_year: '2026',
      visibility: 'university',
      university_id: 'u1',
      // People have written it down together, so nobody owns it.
      user_id: null,
    },
  ],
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
  recall_cards: [card('c1', takenOver('q1')), card('c2'), card('c3', takenOver(null))],
  recall_entries: [
    text('t1', 'c1', 'topic', 'Aortenstenose'),
    text('a1', 'c1', 'answer', 'Systolikum'),
    text('a2', 'c1', 'answer', 'Prof. Muster ist doof'),
    text('t2', 'c2', 'topic', 'Pankreatitis'),
    text('t3', 'c3', 'topic', 'Gicht'),
  ],
});

/** On the card, and above those in the list. */
const MARK = 'Schon im Fragensatz';
const LISTED = 'Schon übernommen';
const DELETED = 'Die Frage dazu wurde gelöscht';
const openRoom = async (page: Page, tables: Tables, path = '/recall/r1') => {
  await login(page, tables);
  await page.goto(path);
};
const link = (page: Page, name: string | RegExp) => page.getByRole('link', { name });
const item = (page: Page, body: string) => page.getByRole('listitem').filter({ hasText: body });
/** The part of the list under a heading. */
const part = (page: Page, title: string) =>
  page.locator('section').filter({ has: page.getByRole('heading', { name: title }) });

test('the list says which cards are questions already, and one of them leads there', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openRoom(page, seed());

  await expect(part(page, LISTED).getByRole('link')).toHaveText(['Aortenstenose', /^Gicht/]);
  await expect(part(page, LISTED)).toContainText('kommt dort nicht mehr an');
  // Nobody is to fill gaps where that changes nothing any more.
  await expect(part(page, LISTED)).not.toContainText('Antworten');
  await expect(link(page, /Gicht/)).toContainText('Frage gelöscht');
  const open = part(page, 'Hier fehlt noch etwas').getByRole('link');
  await expect(open).toHaveText([/^Pankreatitis.*0 von 5 Antworten/]);

  await link(page, /Aortenstenose/).click();
  await expect(page.getByText(MARK)).toBeVisible();
  await expect(page.getByText('oder ausblendet')).toHaveCount(0);
  await link(page, 'Frage ansehen').click();

  await expect(page).toHaveURL('/question/q1');
  await expect(page.getByText('E3, WS 2026/27')).toBeVisible();
  await expect(page.getByText('Welches Geräusch hört man?')).toBeVisible();
  // Only the answers there are, and with their letters: the card has none.
  await expect(page.locator('main').getByRole('listitem')).toHaveText([
    'ASystolikum',
    'BDiastolikum',
  ]);
  await expect(page.getByText('Richtige Antwort: A')).toBeVisible();
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBe(320);

  await link(page, 'Zurück zum Gedächtnisprotokoll').click();
  await expect(page).toHaveURL('/recall/r1/c1');
});

test('whoever finds a mistake in the question corrects it there', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables, '/question/q1');
  // Nobody came from a room.
  await expect(link(page, 'Zurück zum Gedächtnisprotokoll')).toHaveCount(0);
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await page.getByLabel('Richtige Antwort').fill('B');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Richtige Antwort: B')).toBeVisible();
  expect(tables.questions[0]).toMatchObject({ correct_answer: 'B' });
});

test('the dialog begins with what the question says by now', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables, '/question/q1');
  await expect(page.getByText('Welches Geräusch hört man?')).toBeVisible();
  // Somebody else corrects it meanwhile. Saving must not bring the old text back.
  tables.questions[0].question = 'Welches Geräusch ist typisch?';
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await page.getByLabel('Richtige Antwort').fill('B');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Richtige Antwort: B')).toBeVisible();
  expect(tables.questions[0]).toMatchObject({ question: 'Welches Geräusch ist typisch?' });
});

test('the images of a question are there, before and after its answers', async ({ page }) => {
  const tables = seed();
  Object.assign(tables.questions[0], { image_key: 'vor.jpg', solution_image_key: 'nach.jpg' });
  await login(page, tables);
  const headers = { 'access-control-allow-origin': '*' };
  await page.route('**/storage/v1/object/**', (route) => {
    const request = route.request();
    if (request.method() === 'OPTIONS') return route.fallback();
    const path = new URL(request.url()).pathname;
    if (path.includes('/list/')) {
      return route.fulfill({ json: [{ name: request.postDataJSON().search }], headers });
    }
    if (request.method() !== 'POST') {
      return route.fulfill({
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>',
        contentType: 'image/svg+xml',
        headers,
      });
    }
    return route.fulfill({ json: { signedURL: path.replace('/storage/v1', '') }, headers });
  });
  await page.goto('/question/q1');
  await expect(page.getByAltText('Bild zur Frage')).toHaveAttribute('src', /vor\.jpg/);
  await expect(page.getByAltText('Bild zur Lösung')).toHaveAttribute('src', /nach\.jpg/);
});

test('a question that cannot be loaded says so, also without a connection', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c1');
  await expect(link(page, 'Frage ansehen')).toBeVisible();
  const questions = '**/rest/v1/questions*';
  await page.route(questions, (route) => route.abort());
  await page.context().setOffline(true);
  await link(page, 'Frage ansehen').click();
  await expect(page.getByText('Das hat nicht geklappt.')).toBeVisible({ timeout: 10_000 });
  await page.context().setOffline(false);
  await page.unroute(questions);
  await page.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(page.getByText('Richtige Antwort: A')).toBeVisible();
});

test('on the first visit the introduction does not come between the card and its question', async ({
  page,
}) => {
  await openRoom(page, seed(), '/recall/r1/c1');
  await expect(link(page, 'Frage ansehen')).toBeVisible();
  // `login` says that this user has seen it.
  await page.evaluate((id) => localStorage.removeItem(`hasSeenTutorial_${id}`), USER.id);
  await link(page, 'Frage ansehen').click();
  await expect(page.getByText('Richtige Antwort: A')).toBeVisible();
  await link(page, 'Suchen').click();
  await expect(page).toHaveURL('/tutorial');
});

test('somebody of another university can only look at a public question', async ({ page }) => {
  const tables = seed();
  Object.assign(tables.questions[0], { visibility: 'public', university_id: null });
  await openRoom(page, tables, '/question/q1');
  await expect(page.getByText('Welches Geräusch hört man?')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bearbeiten' })).toHaveCount(0);
});

test('a question without a solution says so, and one that is gone as well', async ({ page }) => {
  const tables = seed();
  Object.assign(tables.questions[0], { correct_answer: '' });
  await openRoom(page, tables, '/question/q1');
  await expect(page.getByText('Richtige Antwort: noch offen')).toBeVisible();
  await page.goto('/question/q2');
  await expect(page.getByText('Diese Frage gibt es nicht')).toBeVisible();
});

test('a card says that its question has been deleted, and one that is still open nothing', async ({
  page,
}) => {
  await openRoom(page, seed(), '/recall/r1/c3');
  await expect(page.getByText(DELETED)).toBeVisible();
  await expect(link(page, /ansehen/)).toHaveCount(0);

  await link(page, 'Alle Fragen').click();
  await link(page, /Pankreatitis/).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Pankreatitis' })).toBeVisible();
  await expect(page.getByText(MARK)).toHaveCount(0);
  await expect(page.getByText(DELETED)).toHaveCount(0);
});

test('cards that became questions before they were put together lead to both', async ({ page }) => {
  const tables = seed();
  tables.recall_cards.push(card('c4', { ...takenOver('q4'), merged_into: 'c2' }));
  tables.recall_cards[1] = card('c2', takenOver('q2'));
  tables.recall_entries.push(text('t4', 'c4', 'topic', 'Akute Pankreatitis', { shown_on: 'c2' }));
  await openRoom(page, tables, '/recall/r1/c4');
  await expect(link(page, 'Frage 1 ansehen')).toHaveAttribute('href', '/question/q2');
  await expect(link(page, 'Frage 2 ansehen')).toHaveAttribute('href', '/question/q4');
});

/** As the database does it when somebody puts c1 to c2, or takes it off again. */
const moveC1 = (tables: Tables, to: string, send: (row: Tables[string][0]) => void) => {
  tables.recall_cards[0].merged_into = to === 'c1' ? null : to;
  for (const row of tables.recall_entries.filter((one) => one.card_id === 'c1')) {
    Object.assign(row, { shown_on: to, updated_at: new Date().toISOString() });
    send(row);
  }
};

for (const where of ['list', 'card']) {
  test(`in the ${where} the question goes along when others put cards together and apart`, async ({
    page,
  }) => {
    const tables = seed();
    await login(page, tables);
    const realtime = await fakeRealtime(page);
    await page.goto(where === 'list' ? '/recall/r1' : '/recall/r1/c2');
    await expect.poll(realtime.joined).toBe(1);
    await expect(page.getByText('Pankreatitis').first()).toBeVisible();

    const isQuestion =
      where === 'list'
        ? part(page, LISTED).getByRole('link', { name: /Pankreatitis|Aortenstenose/ })
        : link(page, 'Frage ansehen');
    const isOpen = part(page, 'Hier fehlt noch etwas').getByRole('link', { name: /Pankreatitis/ });
    await expect(isQuestion).toHaveCount(where === 'list' ? 1 : 0);
    // From now on it learns nothing new about the cards themselves: the texts say it at once.
    await page.route('**/rest/v1/recall_cards*', () => {});

    moveC1(tables, 'c2', (row) => realtime.send('recall_entries', row));
    await expect(isQuestion).toHaveCount(1);
    await expect(isOpen).toHaveCount(0);

    moveC1(tables, 'c1', (row) => realtime.send('recall_entries', row));
    if (where === 'list') {
      await expect(isOpen).toHaveCount(1);
      await expect(isQuestion).toHaveText(/^Aortenstenose/);
    } else {
      await expect(isQuestion).toHaveCount(0);
    }
  });
}

test('an admin who hides something learns that the question keeps it', async ({ page }) => {
  await openRoom(page, seed(true), '/recall/r1/c1');
  await expect(page.getByText('Was ihr hier noch ändert oder ausblendet')).toBeVisible();
  const hide = (body: string) =>
    item(page, body).getByRole('button', { name: 'Ausblenden' }).click();
  const hint = page.getByText(
    'In einer Frage, die daraus schon geworden ist, kann er noch stehen.',
  );
  await hide('Prof. Muster');
  await expect(hint).toBeVisible();

  // Also when nothing is left of the card.
  await hide('Systolikum');
  await hide('Aortenstenose');
  await expect(page.getByText('Diese Frage gibt es nicht mehr')).toBeVisible();
  await expect(link(page, 'Frage ansehen')).toBeVisible();

  await link(page, 'Alle Fragen').click();
  await link(page, /Pankreatitis/).click();
  await hide('Pankreatitis');
  await expect(page.getByText('Diese Frage gibt es nicht mehr')).toBeVisible();
  await expect(page.getByText(MARK)).toHaveCount(0);
  await expect(hint).toHaveCount(0);
});

test('a card that becomes a question while it is open says so, at the latest in a minute', async ({
  page,
}) => {
  const tables = seed();
  await page.clock.install();
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto('/recall/r1/c2');
  await expect.poll(() => realtime.listening()).toBe(1);
  await expect(page.getByRole('heading', { level: 1, name: 'Pankreatitis' })).toBeVisible();
  await expect(page.getByText(MARK)).toHaveCount(0);

  Object.assign(tables.recall_cards[1], takenOver('q1'));
  await page.clock.runFor(61_000);
  await expect(page.getByText(MARK)).toBeVisible();
});

test('without that answer the room still works', async ({ page }) => {
  await login(page, seed());
  await page.route('**/rest/v1/recall_cards*', (route) => route.abort());
  await page.goto('/recall/r1');
  await expect(link(page, /Aortenstenose/)).toBeVisible();
  await expect(part(page, LISTED)).toHaveCount(0);
  await link(page, /Aortenstenose/).click();
  await expect(item(page, 'Systolikum')).toBeVisible();
});

test('nor does it blink whenever the page asks for it again', async ({ page }) => {
  await login(page, seed());
  let asked = 0;
  // Three times without success, which ends the first try. Then no answer at all.
  await page.route('**/rest/v1/recall_cards*', (route) => {
    asked += 1;
    return asked <= 3 ? route.abort() : undefined;
  });
  await page.goto('/recall/r1');
  await expect.poll(() => asked, { timeout: 15_000 }).toBe(3);
  await page.getByLabel('Neue Frage: Worum ging es?').fill('Angefangen');
  await expect(async () => {
    await page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
    expect(asked).toBeGreaterThan(3);
  }).toPass({ timeout: 5_000 });
  await page.waitForTimeout(300);
  expect(await link(page, /Aortenstenose/).isVisible()).toBe(true);
});

test('nothing is shown before it is clear which cards are questions', async ({ page }) => {
  await login(page, seed());
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rest/v1/recall_cards*', async (route) => {
    await held;
    return route.fallback();
  });
  const entries = page.waitForResponse((response) => response.url().includes('recall_entries'));
  await page.goto('/recall/r1');
  await entries;
  await expect(page.getByText('Wird geladen …')).toBeVisible();
  await expect(link(page, /Aortenstenose/)).toHaveCount(0);
  release();
  await expect(part(page, LISTED).getByRole('link')).toHaveCount(2);
});
