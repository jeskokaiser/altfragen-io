import { expect, test, type Page } from '@playwright/test';
import { fakeRealtime, login, USER, type Tables } from './fakeSupabase';

// Comments on a card of an exam written down together. Who may read, take back and hide one
// is in e2e/testproject/recall-comments.spec.ts, against the real functions.

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const text = (id: string, card: string, kind: string, body: string, own: object = {}) => ({
  id,
  room_id: 'r1',
  card_id: card,
  kind,
  body,
  confirmed_by: 2,
  votes: 0,
  created_at: minutesAgo(60),
  updated_at: minutesAgo(60),
  recall_confirmations: [],
  recall_votes: [],
  ...own,
});
const comment = (
  id: string,
  card: string,
  body: string | null,
  minutes: number,
  isOwn = false,
) => ({
  id,
  room_id: 'r1',
  card_id: card,
  body,
  created_at: minutesAgo(minutes),
  updated_at: minutesAgo(minutes),
  is_own: isOwn,
});

const seed = ({ isAdmin = false, opensAt = minutesAgo(90) } = {}): Tables => ({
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
      opens_at: opensAt,
    },
  ],
  recall_cards: [
    { id: 'c1', room_id: 'r1' },
    { id: 'c2', room_id: 'r1' },
  ],
  recall_entries: [
    text('t1', 'c1', 'topic', 'Aortenstenose'),
    text('a1', 'c1', 'answer', 'Systolikum'),
    text('t2', 'c2', 'topic', 'Herzklappen'),
  ],
  recall_comments: [
    comment('k1', 'c1', 'Ist es nicht eher das Diastolikum?', 30),
    comment('k2', 'c1', 'Laut Skript das Systolikum.', 20, true),
    comment('k3', 'c1', null, 10),
    comment('k4', 'c2', 'Das war bei mir Frage 12.', 5),
  ],
});

const CARD = '/recall/r1/c1';
const openRoom = async (page: Page, tables: Tables, path = CARD) => {
  await login(page, tables);
  await page.goto(path);
};
const section = (page: Page) => page.getByRole('region', { name: 'Kommentare' });
const comments = (page: Page) => section(page).getByRole('listitem');
const field = (page: Page) => page.getByLabel('Kommentar schreiben');
const send = (page: Page) => page.getByRole('button', { name: 'Kommentar senden' });
/** Far below the ten seconds after which the page would ask by itself. */
const AT_ONCE = { timeout: 1_500 };

test('people discuss which answer is right, and see only which comments are their own', async ({
  page,
}) => {
  const tables = seed();
  await openRoom(page, tables);
  await expect(comments(page)).toHaveText([
    'Ist es nicht eher das Diastolikum?',
    /^Laut Skript das Systolikum\.Von dir/,
  ]);
  // The letters are drawn only when the card becomes a question.
  await expect(section(page)).toContainText('in Worten statt „B“');

  await expect(send(page)).toBeDisabled();
  await field(page).fill('  Im Atlas steht es genauso.\nSeite 12  ');
  await send(page).click();
  await expect(comments(page)).toHaveCount(3);
  await expect(comments(page).last()).toHaveText(/^Im Atlas steht es genauso\.\nSeite 12Von dir/);
  await expect(section(page).getByRole('status')).toHaveText('Kommentar gesendet.');
  // Ready for the next one.
  await expect(field(page)).toHaveValue('');
  await expect(field(page)).toBeFocused();
  expect(tables.recall_comments.at(-1)).toMatchObject({
    card_id: 'c1',
    body: 'Im Atlas steht es genauso.\nSeite 12',
  });
});

test('one deletes an own comment, and nobody finds a way to delete another one', async ({
  page,
}) => {
  const tables = seed();
  await openRoom(page, tables);
  await expect(section(page).getByRole('button', { name: 'Löschen' })).toHaveCount(1);
  await expect(section(page).getByRole('button', { name: 'Ausblenden' })).toHaveCount(0);

  await comments(page).last().getByRole('button', { name: 'Löschen' }).click();
  await expect(section(page).getByRole('status')).toHaveText('Gelöscht.');
  await expect(comments(page)).toHaveText(['Ist es nicht eher das Diastolikum?']);
  await expect(page.getByRole('heading', { name: 'Kommentare' })).toBeFocused();
  expect(tables.recall_comments[1].body).toBeNull();
});

test('an admin hides a comment, also of a card put to another one, and shows it again', async ({
  page,
}) => {
  const tables = seed({ isAdmin: true });
  tables.recall_cards[1].merged_into = 'c1';
  tables.recall_entries[2].shown_on = 'c1';
  await openRoom(page, tables);
  // An own one can be deleted instead.
  await expect(section(page).getByRole('button', { name: 'Ausblenden' })).toHaveCount(2);
  const other = comments(page).filter({ hasText: 'Frage 12' });
  await other.getByRole('button', { name: 'Ausblenden' }).click();
  await expect(section(page).getByRole('status')).toContainText(
    'Ausgeblendet. Unter „Alle Fragen“ ganz unten',
  );
  await expect(other).toHaveCount(0);

  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  const hidden = page.getByRole('listitem').filter({ hasText: 'Frage 12' });
  await expect(hidden).toContainText('Kommentar zu „Aortenstenose“');
  await hidden.getByRole('button', { name: 'Wieder einblenden' }).click();
  await expect(page.getByText('Wieder eingeblendet.')).toBeVisible();
  await page.getByRole('link', { name: /Aortenstenose/ }).click();
  await expect(other).toBeVisible();
});

test('a comment whose reply got lost is there once, and keeps its text until then', async ({
  page,
}) => {
  const tables = seed();
  await openRoom(page, tables);
  const sent: string[] = [];
  let isLost = true;
  await page.route('**/rest/v1/rpc/add_recall_comment', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fallback();
    const { p_id, p_card_id, p_body } = route.request().postDataJSON();
    sent.push(p_id);
    if (!isLost) return route.fallback();
    // Stored, but nobody hears of it.
    if (!tables.recall_comments.some(({ id }) => id === p_id)) {
      tables.recall_comments.push(comment(p_id, p_card_id, p_body, 0, true));
    }
    return route.abort();
  });
  await field(page).fill('Doppelt?');
  await send(page).click();
  await expect(section(page).getByRole('alert')).toContainText('Prüfe deine Verbindung', {
    timeout: 15_000,
  });
  await expect(field(page)).toHaveValue('Doppelt?');

  // Also after the page has been loaded anew.
  await page.reload();
  await expect(field(page)).toHaveValue('Doppelt?');
  isLost = false;
  await send(page).click();
  await expect(field(page)).toHaveValue('');
  await expect(comments(page).filter({ hasText: 'Doppelt?' })).toHaveCount(1);
  expect(new Set(sent).size).toBe(1);

  // The same words again are another comment.
  await field(page).fill('Doppelt?');
  await send(page).click();
  await expect(comments(page).filter({ hasText: 'Doppelt?' })).toHaveCount(2);
});

test('what the database refuses is explained, and the comment stays in its field', async ({
  page,
}) => {
  await openRoom(page, seed());
  await page.route('**/rest/v1/rpc/add_recall_comment', (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({
          status: 400,
          headers: { 'access-control-allow-origin': '*' },
          json: { code: '22023', message: 'add_recall_comment: needs an id, and a text' },
        }),
  );
  await field(page).fill('?!');
  await send(page).click();
  await expect(section(page).getByRole('alert')).toContainText('mindestens ein Wort');
  await expect(field(page)).toHaveValue('?!');

  await field(page).fill('x'.repeat(1001));
  await send(page).click();
  await expect(section(page).getByRole('alert')).toHaveText(
    'Höchstens 1000 Zeichen, das hier sind 1001.',
  );
});

test('what others say shows at once, and what they take back goes', async ({ page }) => {
  const tables = seed();
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto(CARD);
  await expect(comments(page)).toHaveCount(2);
  await expect.poll(realtime.joined).toBe(1);

  await field(page).fill('Ich glaube');
  realtime.send('recall_comments', comment('k5', 'c1', 'Im Atlas auch.', 0));
  await expect(comments(page)).toHaveCount(3, AT_ONCE);
  await expect(comments(page).last()).toHaveText('Im Atlas auch.');
  // Nobody who is typing is disturbed, and no other card gets it.
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue('Ich glaube');
  realtime.send('recall_comments', comment('k6', 'c2', 'Zu einer anderen Frage', 0));
  realtime.send('recall_comments', { ...comment('k7', 'c1', 'Fremd', 0), room_id: 'r2' });
  realtime.send('recall_comments', comment('k1', 'c1', null, 30));
  await expect(comments(page)).toHaveText([/^Laut Skript/, 'Im Atlas auch.'], AT_ONCE);
});

test('the own comment shows as the own one, not first as that of somebody else', async ({
  page,
}) => {
  const tables = seed();
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto(CARD);
  await expect(comments(page)).toHaveCount(2);
  await expect.poll(realtime.joined).toBe(1);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rest/v1/rpc/load_recall_comments', async (route) => {
    await released;
    return route.fallback();
  });
  await field(page).fill('Von mir');
  await send(page).click();
  await expect.poll(() => tables.recall_comments.length).toBe(5);
  realtime.send('recall_comments', tables.recall_comments[4]);
  await page.waitForTimeout(300);
  await expect(comments(page)).toHaveCount(2);
  release();
  await expect(comments(page).last()).toHaveText(/^Von mirVon dir/);
});

test('in a closed room one can still take back a comment, but not write', async ({ page }) => {
  const tables = seed({ opensAt: new Date(Date.now() + 3_600_000).toISOString() });
  await openRoom(page, tables);
  await expect(comments(page)).toHaveCount(2);
  await expect(field(page)).toHaveCount(0);
  await comments(page).last().getByRole('button', { name: 'Löschen' }).click();
  await expect(comments(page)).toHaveCount(1);
  // Nothing to read and nothing to do.
  tables.recall_comments = [];
  await page.goto('/recall/r1/c2');
  await expect(page.getByRole('heading', { level: 1, name: 'Herzklappen' })).toBeVisible();
  await expect(section(page)).toHaveCount(0);
});

test('a comment on a question that is gone can still be taken back', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  await field(page).fill('Begonnen');
  for (const row of tables.recall_entries) row.body = null;
  // Opened by the old link of a card that was put to it. No field for what was begun there.
  tables.recall_cards[1].merged_into = 'c1';
  await page.goto('/recall/r1/c2');
  await expect(
    page.getByRole('heading', { level: 1, name: 'Diese Frage gibt es nicht mehr' }),
  ).toBeVisible();
  await expect(field(page)).toHaveCount(0);
  await expect(comments(page)).toHaveCount(3);
  await comments(page).nth(1).getByRole('button', { name: 'Löschen' }).click();
  await expect(comments(page)).toHaveCount(2);
});

test('a comment begun on a card that was put to another one goes on there', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c2');
  await field(page).fill('Angefangen');
  tables.recall_cards[1].merged_into = 'c1';
  tables.recall_entries[2].shown_on = 'c1';
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await page.getByRole('link', { name: /Aortenstenose/ }).click();
  await expect(field(page)).toHaveValue('Angefangen');
  await field(page).fill('Angefangen und fertig');
  await send(page).click();
  await expect(comments(page).filter({ hasText: 'Angefangen und fertig' })).toBeVisible();
  // With the card it was begun on, so it goes with that one when they are taken apart.
  expect(tables.recall_comments.at(-1)).toMatchObject({ card_id: 'c2' });
  await expect(section(page).getByRole('status')).toHaveText('Kommentar gesendet.');
  // The field is another one now, so the focus cannot stay in it.
  await expect(page.getByRole('heading', { name: 'Kommentare' })).toBeFocused();
  await field(page).fill('Der nächste');
  await send(page).click();
  await expect.poll(() => tables.recall_comments.at(-1)).toMatchObject({ card_id: 'c1' });
});

test('sent after its card was taken off again, the page says where a comment has gone', async ({
  page,
}) => {
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c2');
  await field(page).fill('Zu den Klappen');
  tables.recall_cards[1].merged_into = 'c1';
  tables.recall_entries[2].shown_on = 'c1';
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await page.getByRole('link', { name: /Aortenstenose/ }).click();
  await expect(field(page)).toHaveValue('Zu den Klappen');
  tables.recall_cards[1].merged_into = null;
  tables.recall_entries[2].shown_on = 'c2';
  // Coming back to the tab reads everything again, as the next poll would.
  await expect(async () => {
    await page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
    await expect(comments(page)).toHaveCount(2, { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await expect(field(page)).toHaveValue('Zu den Klappen');
  await send(page).click();
  await expect(section(page).getByRole('status')).toHaveText(
    'Gesendet bei der Frage, für die du den Kommentar begonnen hattest.',
  );
  expect(tables.recall_comments.at(-1)).toMatchObject({ card_id: 'c2' });
  await expect(comments(page)).toHaveCount(2);
});

test('deleted and sent again from the field, a comment is there again', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  let isLost = true;
  await page.route('**/rest/v1/rpc/add_recall_comment', (route) => {
    if (!isLost || route.request().method() === 'OPTIONS') return route.fallback();
    const { p_id, p_card_id, p_body } = route.request().postDataJSON();
    if (!tables.recall_comments.some(({ id }) => id === p_id)) {
      tables.recall_comments.push(comment(p_id, p_card_id, p_body, 0, true));
    }
    return route.abort();
  });
  await field(page).fill('Noch einmal');
  await send(page).click();
  const own = comments(page).filter({ hasText: 'Noch einmal' });
  await expect(own).toHaveCount(1, { timeout: 15_000 });
  await expect(section(page).getByRole('alert')).toBeVisible();
  isLost = false;
  await own.getByRole('button', { name: 'Löschen' }).click();
  await expect(own).toHaveCount(0);
  await expect(field(page)).toHaveValue('Noch einmal');
  await send(page).click();
  await expect(own).toHaveCount(1);
});

test('what an admin has hidden last stands first, a text or a comment', async ({ page }) => {
  const tables = seed({ isAdmin: true });
  const [, answer] = tables.recall_entries;
  const [said] = tables.recall_comments;
  tables.recall_hidden_texts = [
    { entry_id: 'a1', body: 'Text', hidden_at: minutesAgo(5), recall_entries: answer },
  ];
  tables.recall_hidden_comments = [
    { comment_id: 'k1', body: 'Neuer', hidden_at: minutesAgo(1), recall_comments: said },
    { comment_id: 'k3', body: 'Älterer', hidden_at: minutesAgo(9), recall_comments: said },
  ];
  await openRoom(page, tables, '/recall/r1');
  await expect(page.getByRole('listitem').filter({ hasText: 'Wieder einblenden' })).toHaveText([
    /Neuer/,
    /Text/,
    /Älterer/,
  ]);
});
