import { expect, test, type Page } from '@playwright/test';
import { fakeRealtime, login, USER, type Tables } from './fakeSupabase';

// Two cards about the same question, as the page shows them. What the database does with
// them is in e2e/testproject/recall-merge.spec.ts.

const HOUR_AGO = new Date(Date.now() - 3_600_000).toISOString();
const text = (id: string, card: string, kind: string, body: string, own: object = {}) => ({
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
const BY_ME = { recall_confirmations: [{ is_author: true, confirmed: true }] };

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
  recall_cards: ['c1', 'c2', 'c3', 'c4'].map((id) => ({ id, room_id: 'r1' })),
  recall_entries: [
    text('t1', 'c1', 'topic', 'Aortenstenose, Auskultation'),
    text('q1', 'c1', 'question', 'Welches Geräusch hört man?'),
    text('a1', 'c1', 'answer', 'Systolikum', { confirmed_by: 2, votes: 1 }),
    text('t2', 'c2', 'topic', 'Aortenstenose'),
    text('a2', 'c2', 'answer', 'systolikum', BY_ME),
    text('b2', 'c2', 'answer', 'Diastolikum'),
    text('t3', 'c3', 'topic', 'Pankreatitis'),
    text('t4', 'c4', 'topic', 'Herzinfarkt'),
  ],
});

const link = (page: Page, name: RegExp) => page.getByRole('link', { name });
const item = (page: Page, body: string) => page.getByRole('listitem').filter({ hasText: body });
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const together = (page: Page) => page.getByRole('region', { name: 'Doppelte Fragen' });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Welche Frage ist dieselbe?' });
const title = (page: Page, name: string) => page.getByRole('heading', { level: 1, name });
const MARK = 'Vielleicht doppelt';
/** Reads of all texts of a room, not of one card. */
const isOfRoom = (url: string) =>
  url.includes('/rest/v1/recall_entries') && !url.includes('shown_on=eq');

const openRoom = async (page: Page, path = '/recall/r1', tables = seed()) => {
  await login(page, tables);
  await page.goto(path);
  return tables;
};
const pick = async (page: Page, name: RegExp) => {
  await dialog(page).getByRole('radio', { name }).click();
  await dialog(page).getByRole('button', { name: 'Zusammenlegen' }).click();
};

/** As the database does it when somebody puts c2 to c1. */
const putC2ToC1 = (tables: Tables, send: (row: Tables[string][0]) => void = () => {}) => {
  tables.recall_cards[1].merged_into = 'c1';
  for (const row of tables.recall_entries.filter((one) => one.card_id === 'c2')) {
    row.shown_on = 'c1';
    row.updated_at = new Date().toISOString();
    if (row.id === 'a2') row.same_as = 'a1';
    send(row);
  }
};

test('from the mark in the list to one question, and back to two', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await openRoom(page);
  await expect(link(page, /Auskultation/)).toContainText(MARK);
  await expect(link(page, /^Aortenstenose[^,]/)).toContainText(MARK);
  await expect(page.getByText(MARK)).toHaveCount(2);

  await link(page, /Auskultation/).click();
  await expect(page.getByText('„Aortenstenose“ könnte dieselbe Frage sein.')).toBeVisible();
  await button(page, 'Vergleichen').click();
  const others = dialog(page).getByRole('radio');
  await expect(others).toHaveCount(3);
  await expect(others.first()).toHaveAccessibleName(/^Aortenstenose.*systolikum · Diastolikum/);
  await expect(dialog(page).getByText(MARK)).toHaveCount(1);
  await expect(dialog(page).getByRole('button', { name: 'Zusammenlegen' })).toBeDisabled();
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBe(320);
  await pick(page, /^Aortenstenose/);

  await expect(dialog(page)).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: 'Zusammengelegt.' })).toBeVisible();
  await expect(title(page, 'Aortenstenose, Auskultation')).toBeFocused();
  await expect(page.getByText(MARK)).toHaveCount(0);
  // What stood there stays, with the texts of the other one. The same answer stands there
  // once, and everybody counts once.
  await expect(together(page).getByRole('listitem')).toHaveText(['AortenstenoseTrennen']);
  await expect(item(page, 'ystolikum')).toHaveCount(1);
  await expect(item(page, 'ystolikum')).toContainText('3 Personen erinnern sich so');
  await expect(item(page, 'Diastolikum')).toBeVisible();

  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(page.getByRole('link', { name: /Aortenstenose/ })).toHaveCount(1);
  await expect(page.getByText(MARK)).toHaveCount(0);
  await link(page, /Aortenstenose/).click();

  await together(page).getByRole('button', { name: 'Trennen' }).click();
  await expect(together(page).getByText('Getrennt.')).toBeVisible();
  await expect(together(page).getByRole('heading')).toBeFocused();
  await expect(together(page).getByRole('button', { name: 'Trennen' })).toHaveCount(0);
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(page.getByRole('link', { name: /Aortenstenose/ })).toHaveCount(2);
});

test('whoever comes by a link finds the other question by searching', async ({ page }) => {
  const tables = seed();
  tables.recall_cards.push(...['c5', 'c6', 'c7'].map((id) => ({ id, room_id: 'r1' })));
  tables.recall_entries.push(
    ...['Gicht', 'Masern', 'Asthma'].map((body, n) =>
      text(`t${n + 5}`, `c${n + 5}`, 'topic', body),
    ),
    text('q5', 'c4', 'question', 'Welches Enzym steigt zuerst?'),
  );
  const read: string[] = [];
  page.on('request', (request) => read.push(request.url()));
  await openRoom(page, '/recall/r1/c1', tables);
  await expect(item(page, 'Systolikum')).toBeVisible();
  // All texts of the room are much to read, so not before they are needed.
  await expect(page.getByText(MARK)).toHaveCount(0);
  expect(read.filter(isOfRoom)).toEqual([]);

  const open = button(page, 'Mit einer anderen Frage zusammenlegen');
  await open.click();
  await expect(dialog(page).getByRole('radio')).toHaveCount(6);
  // The keyboard of a phone would cover the questions.
  await expect(dialog(page).getByLabel('Frage suchen')).not.toBeFocused();
  await dialog(page).getByRole('radio', { name: /Gicht/ }).click();
  await dialog(page).getByLabel('Frage suchen').fill('ENZYM');
  await expect(dialog(page).getByRole('radio')).toHaveCount(1);
  // Chosen before, but not on the screen any more.
  await expect(dialog(page).getByRole('button', { name: 'Zusammenlegen' })).toBeDisabled();
  await dialog(page).getByRole('button', { name: 'Abbrechen' }).click();
  await expect(open).toBeFocused();

  await open.click();
  await expect(dialog(page).getByLabel('Frage suchen')).toHaveValue('');
  await pick(page, /Herzinfarkt/);
  await expect(item(page, 'Welches Enzym steigt zuerst?')).toBeVisible();
  // The link of either goes on working.
  await page.goto('/recall/r1/c4');
  await expect(item(page, 'Systolikum')).toBeVisible();
  await expect(item(page, 'Welches Enzym steigt zuerst?')).toBeVisible();
});

test('what the user has done on the other card counts, and is taken back on both', async ({
  page,
}) => {
  const tables = await openRoom(page, '/recall/r1/c1');
  const answer = item(page, 'Systolikum');
  const confirm = answer.getByRole('button', { name: 'Stand so da' });
  await expect(confirm).toHaveAttribute('aria-pressed', 'false');
  await button(page, 'Mit einer anderen Frage zusammenlegen').click();
  await pick(page, /^Aortenstenose/);
  await expect(confirm).toHaveAttribute('aria-pressed', 'true');
  await expect(answer).toContainText('3 Personen erinnern sich so');
  await confirm.click();
  await expect(confirm).toHaveAttribute('aria-pressed', 'false');
  await expect(answer).toContainText('2 Personen erinnern sich so');
  expect(tables.recall_entries.find(({ id }) => id === 'a2')).toMatchObject({ body: null });
});

test('the question with others put to it keeps its place, so that each comes off alone', async ({
  page,
}) => {
  const tables = seed();
  tables.recall_cards[1].merged_into = 'c1';
  for (const row of tables.recall_entries.filter((one) => one.card_id === 'c2'))
    row.shown_on = 'c1';
  await openRoom(page, '/recall/r1/c3', tables);
  await button(page, 'Mit einer anderen Frage zusammenlegen').click();
  await pick(page, /Auskultation/);
  await expect(together(page).getByRole('listitem')).toHaveText([
    'AortenstenoseTrennen',
    'PankreatitisTrennen',
  ]);
  await together(page)
    .getByRole('listitem')
    .filter({ hasText: 'Pankreatitis' })
    .getByRole('button', { name: 'Trennen' })
    .click();
  // The page stays with the question it was opened for, and the others stay together.
  await expect(together(page).getByRole('listitem')).toHaveCount(0);
  await expect(title(page, 'Pankreatitis')).toBeVisible();
  await page.goto('/recall/r1/c1');
  await expect(together(page).getByRole('listitem')).toHaveText(['AortenstenoseTrennen']);
});

test('somebody else puts them together while one is typing', async ({ page }) => {
  const tables = seed();
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto('/recall/r1/c2');
  await expect(title(page, 'Aortenstenose')).toBeVisible();
  await expect.poll(realtime.joined).toBe(1);
  const question = page.getByLabel('Wie lautete die Frage?');
  await question.fill('Was hört man?');

  let reads = 0;
  page.on('request', (request) => {
    if (request.url().includes('/rest/v1/recall_entries') && request.method() === 'GET') reads += 1;
  });
  // Everybody is told of each text that has another place, and of no other.
  putC2ToC1(tables, (row) => realtime.send('recall_entries', row));
  // Far below the minute after which the page would ask by itself.
  const AT_ONCE = { timeout: 3_000 };
  await expect(item(page, 'Welches Geräusch hört man?')).toBeVisible(AT_ONCE);
  await expect(item(page, 'ystolikum')).toHaveCount(1);
  await expect(item(page, 'Diastolikum')).toBeVisible();
  await expect(together(page).getByRole('listitem')).toHaveText(['AortenstenoseTrennen']);
  await expect(question).toHaveValue('Was hört man?');
  await page.waitForTimeout(500);
  // Three for a card that has been put to another one, and maybe once more.
  expect(reads).toBeLessThanOrEqual(6);

  await button(page, 'Fragetext eintragen').click();
  await expect(item(page, 'Was hört man?')).toBeVisible();
  // It was meant for this card, so it goes with it when they are taken apart.
  expect(tables.recall_entries.at(-1)).toMatchObject({ card_id: 'c2', shown_on: 'c1' });
});

test('in the list two become one at once', async ({ page }) => {
  const tables = seed();
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto('/recall/r1');
  await expect.poll(realtime.joined).toBe(1);
  await expect(link(page, /Aortenstenose/)).toHaveCount(2);
  for (const row of tables.recall_entries.filter((one) => one.card_id === 'c2')) {
    realtime.send('recall_entries', { ...row, shown_on: 'c1' });
  }
  await expect(link(page, /Aortenstenose/)).toHaveCount(1, { timeout: 1_500 });
});

test('refused, it says why, and the choice stays', async ({ page }) => {
  await openRoom(page, '/recall/r1/c1');
  await page.route('**/rest/v1/rpc/merge_recall_cards', (route) =>
    route.fulfill({
      status: 400,
      headers: { 'access-control-allow-origin': '*' },
      json: { code: '22023', message: 'merge_recall_cards: no more than 10 cards' },
    }),
  );
  await button(page, 'Mit einer anderen Frage zusammenlegen').click();
  await pick(page, /Pankreatitis/);
  await expect(dialog(page).getByRole('alert')).toContainText('lassen sich nicht zusammenlegen');
  await expect(dialog(page).getByRole('radio', { name: /Pankreatitis/ })).toBeChecked();
  await expect(dialog(page).getByRole('button', { name: 'Zusammenlegen' })).toBeEnabled();
});

test('in a closed room nothing can be put together or taken apart', async ({ page }) => {
  const tables = seed();
  tables.recall_rooms[0].opens_at = new Date(Date.now() + 3_600_000).toISOString();
  await openRoom(page, '/recall/r1', tables);
  await expect(link(page, /Auskultation/)).toBeVisible();
  await expect(page.getByText(MARK)).toHaveCount(0);
  await link(page, /Auskultation/).click();
  await expect(item(page, 'Systolikum')).toBeVisible();
  await expect(together(page)).toHaveCount(0);
  await expect(page.getByText(MARK)).toHaveCount(0);
});

test('what an admin hides on two cards put together is hidden once', async ({ page }) => {
  const tables = seed();
  tables.profiles[0].is_admin = true;
  await openRoom(page, '/recall/r1/c1', tables);
  await button(page, 'Mit einer anderen Frage zusammenlegen').click();
  await pick(page, /^Aortenstenose/);
  await expect(dialog(page)).toHaveCount(0);
  // As the database does it: the text goes on every card it is on.
  tables.recall_hidden_texts = ['a1', 'a2'].map((id) => {
    const entry = tables.recall_entries.find((row) => row.id === id)!;
    return { entry_id: id, body: entry.body, recall_entries: entry };
  });
  tables.recall_hidden_texts.forEach(
    (row) => ((row.recall_entries as Tables[string][0]).body = null),
  );
  await page.goto('/recall/r1');
  await expect(page.getByRole('heading', { name: /^Ausgeblendet/ })).toHaveText('Ausgeblendet (1)');
  await expect(page.getByText('Antwort zu „Aortenstenose')).toBeVisible();
});

test('what one has typed for a question is there when it has been put to another', async ({
  page,
}) => {
  const tables = await openRoom(page, '/recall/r1/c2');
  const question = page.getByLabel('Wie lautete die Frage?');
  await question.fill('Was hört man?');
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  putC2ToC1(tables);
  await page.reload();
  // The list leads to one of the two only.
  await expect(link(page, /Aortenstenose/)).toHaveCount(1);
  await link(page, /Aortenstenose/).click();
  await expect(page.getByText('Von dir angefangen: Was hört man?')).toBeVisible();
  await button(page, 'Weiterschreiben').click();
  await expect(question).toBeFocused();
  await expect(question).toHaveValue('Was hört man?');
  await expect(page.getByText('Von dir angefangen')).toHaveCount(0);
  await button(page, 'Fragetext eintragen').click();
  await expect(item(page, 'Was hört man?')).toBeVisible();
  expect(tables.recall_entries.at(-1)).toMatchObject({ card_id: 'c2', shown_on: 'c1' });
  await expect(question).toHaveCount(0);
});

test('a field never gets another text by itself, whoever puts together or takes apart', async ({
  page,
}) => {
  const tables = seed();
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  const send = (row: Tables[string][0]) => realtime.send('recall_entries', row);
  await page.goto('/recall/r1/c2');
  await expect.poll(realtime.joined).toBe(1);
  const answer = page.getByLabel('Antwort ergänzen');
  await page.getByLabel('Wie lautete die Frage?').fill('Was hört man?');
  await answer.fill('Knarren');
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await link(page, /Auskultation/).click();

  await answer.pressSequentially('Kop');
  putC2ToC1(tables, send);
  await expect(page.getByText('Von dir angefangen: Knarren')).toBeVisible();
  await expect(page.getByText('Von dir angefangen: Was hört man?')).toBeVisible();
  await expect(answer).toBeFocused();
  await page.keyboard.type('lik');
  await expect(answer).toHaveValue('Koplik');
  // Emptied, and stored: it is still the field of this question.
  for (let n = 0; n < 9; n += 1) await page.keyboard.press('Backspace');
  await expect(answer).toHaveValue('');
  await page.keyboard.type('Galopp');
  await page.keyboard.press('Enter');
  await expect(item(page, 'Galopp')).toBeVisible();
  await expect(answer).toHaveValue('');
  expect(tables.recall_entries.at(-1)).toMatchObject({ card_id: 'c1' });

  await page
    .getByRole('region', { name: 'Antworten' })
    .getByRole('button', { name: 'Weiterschreiben' })
    .click();
  await expect(answer).toBeFocused();
  await expect(answer).toHaveValue('Knarren');
  await together(page).getByRole('button', { name: 'Trennen' }).click();
  await expect(together(page).getByText('Getrennt.')).toBeVisible();
  await expect(answer).toHaveValue('Knarren');
  await answer.press('Enter');
  await expect(page.getByText('Eingetragen bei der Frage, für die')).toBeVisible();
  await expect(answer).toHaveValue('');
  expect(tables.recall_entries.at(-1)).toMatchObject({ card_id: 'c2', body: 'Knarren' });
  await expect(answer).toBeFocused();
  await answer.fill('Hier');
  await answer.press('Enter');
  await expect(item(page, 'Hier')).toBeVisible();
  expect(tables.recall_entries.at(-1)).toMatchObject({ card_id: 'c1', body: 'Hier' });
});

test('two texts begun for one field are never mixed, also when it is emptied', async ({ page }) => {
  const tables = seed();
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto('/recall/r1/c2');
  await expect.poll(realtime.joined).toBe(1);
  const answer = page.getByLabel('Antwort ergänzen');
  const begun = page.getByText('Von dir angefangen: Koplik');
  await answer.fill('Knarren');
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await link(page, /Auskultation/).click();
  await answer.fill('Koplik');
  putC2ToC1(tables, (row) => realtime.send('recall_entries', row));
  await button(page, 'Weiterschreiben').click();
  await expect(answer).toHaveValue('Knarren');
  await expect(begun).toBeVisible();

  tables.recall_cards[1].merged_into = null;
  for (const row of tables.recall_entries.filter((one) => one.card_id === 'c2')) {
    Object.assign(row, { shown_on: 'c2', same_as: null, updated_at: new Date().toISOString() });
    realtime.send('recall_entries', row);
  }
  await expect(item(page, 'Diastolikum')).toHaveCount(0);
  for (let n = 0; n < 12; n += 1) await page.keyboard.press('Backspace');
  await expect(answer).toHaveValue('');
  await expect(begun).toBeVisible();
  await page.keyboard.type('Knarren');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Eingetragen bei der Frage, für die')).toBeVisible();
  // Whoever goes on typing the next answer does not type into the one that was begun.
  await expect(page.getByRole('heading', { name: 'Antworten' })).toBeFocused();
  await page.keyboard.type('Galopp');
  await expect(answer).toHaveValue('Koplik');
  await answer.press('Enter');
  await expect(item(page, 'Koplik')).toBeVisible();
  expect(tables.recall_entries.slice(-2)).toMatchObject([
    { card_id: 'c2', body: 'Knarren' },
    { card_id: 'c1', body: 'Koplik' },
  ]);
});

test('a question that was put to another is found although all its texts are gone', async ({
  page,
}) => {
  const tables = seed();
  tables.recall_entries = tables.recall_entries.filter(
    (row) => !['a2', 'b2'].includes(`${row.id}`),
  );
  Object.assign(
    tables.recall_entries.find(({ id }) => id === 't2')!,
    BY_ME,
  );
  tables.recall_cards[1].merged_into = 'c1';
  tables.recall_entries.find(({ id }) => id === 't2')!.shown_on = 'c1';
  await openRoom(page, '/recall/r1/c2', tables);
  await expect(item(page, 'Systolikum')).toBeVisible();
  await page.getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByText('Gelöscht.')).toBeVisible();
  await expect(item(page, 'Systolikum')).toBeVisible();
  await page.reload();
  await expect(item(page, 'Systolikum')).toBeVisible();
});

test('nothing moves away from under the finger when somebody else puts two together', async ({
  page,
}) => {
  const tables = seed();
  // Older than what stands here, and one the same as the first.
  const older = { created_at: new Date(Date.now() - 7_200_000).toISOString() };
  Object.assign(
    tables.recall_entries.find(({ id }) => id === 'b2')!,
    older,
  );
  tables.recall_entries.push(text('d1', 'c1', 'answer', 'Galopp'));
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto('/recall/r1');
  await expect.poll(realtime.joined).toBe(1);
  await link(page, /Auskultation/).click();
  const answers = page.getByRole('region', { name: 'Antworten' }).getByRole('listitem');
  await expect(answers).toHaveText([/Systolikum/, /Galopp/]);
  const compare = page.getByText('könnte dieselbe Frage sein');
  await expect(compare).toBeVisible();
  const top = async () => (await answers.first().boundingBox())!.y;
  const before = await top();

  putC2ToC1(tables, (row) => realtime.send('recall_entries', row));
  await expect(answers).toHaveText([/Systolikum/, /Galopp/, /Diastolikum/]);
  await expect(compare).toBeHidden();
  expect(await top()).toBe(before);
});

test('a text keeps its place and the focus when that of the other question stands for it', async ({
  page,
}) => {
  const tables = seed();
  tables.recall_entries.push(text('d1', 'c1', 'answer', 'Galopp'));
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto('/recall/r1/c2');
  await expect.poll(realtime.joined).toBe(1);
  const answers = page.getByRole('region', { name: 'Antworten' }).getByRole('listitem');
  await expect(answers).toHaveText([/systolikum/, /Diastolikum/]);
  const vote = answers.first().getByRole('button', { name: 'Halte ich für richtig' });
  await vote.focus();
  putC2ToC1(tables, (row) => realtime.send('recall_entries', row));
  await expect(answers).toHaveText([/Systolikum/, /Diastolikum/, /Galopp/]);
  await expect(vote).toBeFocused();
});

test('in the dialog nothing moves either, and it does not come back by itself', async ({
  page,
}) => {
  await page.clock.install();
  const tables = seed();
  await login(page, tables);
  const realtime = await fakeRealtime(page);
  await page.goto('/recall/r1/c3');
  await expect.poll(realtime.joined).toBe(1);
  await button(page, 'Mit einer anderen Frage zusammenlegen').click();
  const others = dialog(page).getByRole('radio');
  await expect(others).toHaveCount(3);
  const names = async () =>
    Promise.all((await others.all()).map((one) => one.getAttribute('value')));
  const before = await names();
  realtime.send('recall_entries', {
    ...text('t9', 'c9', 'topic', 'Pankreatitis, Lipase'),
    created_at: new Date().toISOString(),
  });
  await expect(others).toHaveCount(4);
  expect(await names()).toEqual([...before, 'c9']);

  const move = async (minutes: number) => {
    const now = await page.evaluate<number>('Date.now()');
    tables.recall_rooms[0].opens_at = new Date(now + minutes * 60_000).toISOString();
    await page.clock.runFor(31_000);
  };
  await move(30);
  await expect(page.getByText('Eintragen geht gerade nicht')).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
  await move(-30);
  await expect(together(page)).toBeVisible();
  await expect(dialog(page)).toHaveCount(0);
});
