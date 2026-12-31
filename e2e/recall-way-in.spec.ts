import { expect, test, type Page } from '@playwright/test';
import { login, USER, type Tables } from './fakeSupabase';

// The way into a room: an admin creates it, and who has the exam on the dashboard finds it.

const now = new Date();
/** The semester of today, as the database names it and as the page writes it. */
const [term, year] =
  now.getMonth() >= 3 && now.getMonth() <= 8
    ? ['SS', now.getFullYear()]
    : ['WS', now.getFullYear() - (now.getMonth() < 3 ? 1 : 0)];
const semester = { exam_semester: term, exam_year: String(year) };
const LABEL = term === 'SS' ? `SS ${year}` : `WS ${year}/${String(Number(year) + 1).slice(-2)}`;
const HOUR = 3_600_000;
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
/** Later today, whenever the test runs. */
const tonight = () => new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);
/** As the field for a time takes it: local, without a time zone. */
const forField = (time: Date) =>
  new Date(time.getTime() - time.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);

const room = (id: string, exam_name: string, changes: object = {}) => ({
  id,
  exam_name,
  ...semester,
  opens_at: ago(HOUR),
  ...changes,
});
const exam = (id: string, title: string, exam_name: string | null, due_date = ago(0)) => ({
  id,
  title,
  exam_name,
  due_date,
  created_by: USER.id,
  created_at: ago(HOUR),
});
const seed = (changes: Tables = {}): Tables => ({
  profiles: [{ id: USER.id, university_id: 'u1', is_email_verified: true, is_admin: true }],
  universities: [{ id: 'u1', name: 'Testuni' }],
  subscribers: [],
  questions: [
    ...['E3', 'F3'].map((exam_name) => ({
      id: exam_name,
      exam_name,
      visibility: 'university',
      university_id: 'u1',
    })),
    { id: 'own', exam_name: 'Meine Sammlung', visibility: 'private', user_id: USER.id },
  ],
  recall_rooms: [],
  recall_entries: [],
  ...changes,
});

const link = (page: Page) => page.getByRole('link', { name: 'Fragen sammeln' });
const heading = (page: Page, name: string) =>
  page.getByText(`Gedächtnisprotokoll ${name}, ${LABEL}`);

test('an exam on the dashboard leads to its room', async ({ page }) => {
  await login(
    page,
    seed({
      recall_rooms: [room('r1', 'E3'), room('r2', 'F3')],
      upcoming_exams: [
        exam('e1', 'Meine Prüfung', 'E3, E3 alt'),
        exam('e2', 'Ohne Raum', 'D2'),
        exam('e3', 'Ohne Fragensatz', null),
        // The same question set, but the exam of another year.
        exam('e4', 'Lange her', 'F3', '2020-02-01T00:00:00Z'),
      ],
    }),
  );
  await expect(page.getByText('Lange her')).toBeVisible();
  await expect(heading(page, 'E3')).toBeVisible();
  await expect(heading(page, 'F3')).toHaveCount(0);

  await expect(link(page)).toHaveCount(1);
  await link(page).click();
  await expect(page).toHaveURL('/recall/r1');
  await expect(page.getByLabel('Neue Frage: Worum ging es?')).toBeVisible();
});

test('before the last group has finished, the exam only says when it opens', async ({ page }) => {
  const tables = seed({
    recall_rooms: [
      room('r1', 'E3', { opens_at: tonight().toISOString() }),
      room('r2', 'F3', { opens_at: new Date(now.getTime() + 48 * HOUR).toISOString() }),
    ],
    upcoming_exams: [exam('e1', 'Heute', 'E3'), exam('e2', 'Übermorgen', 'F3')],
  });
  await login(page, tables);

  await expect(heading(page, 'E3')).toBeVisible();
  await expect(page.getByText('Ab 23:59 Uhr, wenn alle Durchgänge vorbei sind')).toBeVisible();
  await expect(page.getByText('Übermorgen')).toBeVisible();
  await expect(heading(page, 'F3')).toHaveCount(0);
  await expect(link(page)).toHaveCount(0);
});

test('without a room, or when they do not load, the dashboard stays as it was', async ({
  page,
}) => {
  const exams = [exam('e1', 'Meine Prüfung', 'E3')];
  await login(page, seed({ upcoming_exams: exams }));
  await expect(page.getByRole('button', { name: 'Neue Session erstellen' })).toBeVisible();
  await expect(page.getByText('Gedächtnisprotokoll')).toHaveCount(0);

  let tries = 0;
  await page.route('**/rest/v1/recall_rooms*', (route) => {
    tries += 1;
    return route.abort();
  });
  await page.reload();
  // The last one of them.
  await expect.poll(() => tries, { timeout: 10_000 }).toBe(3);
  await expect(page.getByRole('button', { name: 'Neue Session erstellen' })).toBeVisible();
  await expect(page.getByText('Gedächtnisprotokoll')).toHaveCount(0);
});

const openPanel = async (page: Page, tables: Tables) => {
  await login(page, tables);
  await page.goto('/ai-commentary');
  await page.getByRole('tab', { name: 'Protokolle' }).click();
};
const choose = async (page: Page, field: string, option: string) => {
  await page.getByLabel(field, { exact: true }).click();
  await page.getByRole('option', { name: option, exact: true }).click();
};
const opensAt = (page: Page) => page.getByLabel('Ende des letzten Durchgangs');

test('an admin creates a room, copies its link and closes it again', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const tables = seed();
  await openPanel(page, tables);
  await expect(page.getByText('Noch kein Raum')).toBeVisible();
  const create = page.getByRole('button', { name: 'Raum anlegen' });
  await expect(create).toBeDisabled();

  // Only what the university has: everybody in it will read the name of the room.
  await page.getByLabel('Fragensatz', { exact: true }).click();
  await expect(page.getByRole('option')).toHaveText(['E3', 'F3']);
  await page.keyboard.press('Escape');
  await choose(page, 'Fragensatz', 'E3');
  await expect(create).toBeDisabled();
  await opensAt(page).fill('2026-06-01T16:30');
  await create.click();

  const title = `E3, ${LABEL}`;
  const row = page.getByRole('listitem').filter({ hasText: title });
  await expect(row).toContainText('Offen seit 1. Juni 2026, 16:30 Uhr');
  expect(tables.recall_rooms).toHaveLength(1);
  const [{ id }] = tables.recall_rooms;
  expect(tables.recall_rooms[0]).toMatchObject({
    exam_name: 'E3',
    ...semester,
    opens_at: new Date(2026, 5, 1, 16, 30).toISOString(),
  });
  // The form is ready for the next one.
  await expect(opensAt(page)).toHaveValue('');

  await page.getByRole('button', { name: `Link kopieren: ${title}` }).click();
  await expect(page.getByText('Link kopiert', { exact: true })).toBeVisible();
  expect(await page.evaluate('navigator.clipboard.readText()')).toBe(
    `http://localhost:4173/recall/${id}`,
  );

  await page.getByRole('button', { name: `Ändern: ${title}` }).click();
  await expect(page.getByText('Raum ändern', { exact: true })).toBeFocused();
  await expect(page.getByLabel('Fragensatz', { exact: true })).toHaveText('E3');
  await expect(opensAt(page)).toHaveValue('2026-06-01T16:30');
  const later = new Date(now.getTime() + 48 * HOUR);
  await opensAt(page).fill(forField(later));
  await page.getByRole('button', { name: 'Änderung speichern' }).click();
  await expect(row).toContainText('Geschlossen');
  // The same room, moved.
  expect(tables.recall_rooms).toMatchObject([{ id, exam_name: 'E3' }]);
  expect(Date.parse(String(tables.recall_rooms[0].opens_at))).toBeGreaterThan(Date.now());
});

test('a room can be closed although its question set is gone', async ({ page }) => {
  const tables = seed({ recall_rooms: [room('r1', 'Umbenannt')] });
  // The question sets come late, so somebody can be faster.
  await login(page, tables);
  let answer = () => {};
  const asked = new Promise<void>((resolve) => (answer = resolve));
  await page.route('**/rest/v1/questions*', async (route) => {
    await asked;
    return route.fallback();
  });
  await page.goto('/ai-commentary');
  await page.getByRole('tab', { name: 'Protokolle' }).click();
  await page.getByRole('button', { name: /^Ändern: Umbenannt/ }).click();
  const name = page.getByLabel('Fragensatz', { exact: true });
  await expect(name).toHaveText('Umbenannt');
  answer();
  await name.click();
  await expect(page.getByRole('option')).toHaveText(['E3', 'F3', 'Umbenannt']);
  await page.keyboard.press('Escape');
  await expect(name).toHaveText('Umbenannt');

  await opensAt(page).fill(forField(new Date(now.getTime() + 48 * HOUR)));
  await page.getByRole('button', { name: 'Änderung speichern' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Umbenannt' })).toContainText(
    'Geschlossen',
  );
  expect(tables.recall_rooms).toMatchObject([{ id: 'r1', exam_name: 'Umbenannt' }]);
});

test('a time in another semester than the chosen one is pointed out', async ({ page }) => {
  await openPanel(page, seed());
  const hint = page.getByText('Der Raum erscheint nur bei Prüfungen mit einem Datum im');
  await opensAt(page).fill(forField(now));
  await expect(hint).toHaveCount(0);
  await opensAt(page).fill(`${now.getFullYear() + 2}-02-15T16:30`);
  await expect(hint).toBeVisible();
});

test('a room there is already is refused, and what was typed stays', async ({ page }) => {
  const time = forField(now);
  await openPanel(page, seed({ recall_rooms: [room('r1', 'F3')] }));
  await page.route('**/rpc/save_recall_room', (route) =>
    route.fulfill({
      status: 409,
      json: { code: '23505', message: 'duplicate key value' },
      headers: { 'access-control-allow-origin': '*' },
    }),
  );
  await choose(page, 'Fragensatz', 'F3');
  await opensAt(page).fill(time);
  await page.getByRole('button', { name: 'Raum anlegen' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'Für diesen Fragensatz gibt es in diesem Semester schon einen Raum.',
  );
  await expect(opensAt(page)).toHaveValue(time);
});

test('sent again after a lost reply, it is still one room', async ({ page }) => {
  const tables = seed();
  await openPanel(page, tables);
  const ids: string[] = [];
  await page.route('**/rpc/save_recall_room', async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    ids.push(route.request().postDataJSON().p_id);
    if (ids.length > 1) return route.fallback();
    // The database has it, and only the reply gets lost.
    const call = route.request().postDataJSON();
    tables.recall_rooms.push(room(call.p_id, call.p_exam_name));
    return route.abort();
  });
  await choose(page, 'Fragensatz', 'E3');
  await opensAt(page).fill('2026-06-01T16:30');
  await page.getByRole('button', { name: 'Raum anlegen' }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'E3' })).toBeVisible();
  expect(ids).toHaveLength(2);
  expect(new Set(ids).size).toBe(1);
  expect(tables.recall_rooms).toHaveLength(1);
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 320, height: 640 } });

  test('nothing sticks out of the admin page or the exam', async ({ page }) => {
    const fits = async () =>
      expect(
        await page.evaluate('document.documentElement.scrollWidth - window.innerWidth'),
      ).toBeLessThanOrEqual(0);
    await login(
      page,
      seed({
        recall_rooms: [room('r1', 'E3')],
        upcoming_exams: [exam('e1', 'Meine Prüfung', 'E3')],
      }),
    );
    await expect(link(page)).toBeVisible();
    const box = (await link(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(320);

    await page.goto('/ai-commentary');
    await page.getByRole('tab', { name: 'Protokolle' }).click();
    await expect(page.getByRole('button', { name: /^Ändern/ })).toBeVisible();
    await fits();
  });
});

test('an admin who closes an open room learns that no questions come from it meanwhile', async ({
  page,
}) => {
  const open = room('r1', 'E3');
  await login(page, seed({ recall_rooms: [open, room('r2', 'F3', { opens_at: ago(-HOUR) })] }));
  await page.goto('/ai-commentary');
  await page.getByRole('tab', { name: 'Protokolle' }).click();
  const hint = page.getByText('es kommt nichts daraus in den Fragensatz');
  const opensAt = page.getByLabel('Ende des letzten Durchgangs');

  await page.getByRole('button', { name: /^Ändern: E3/ }).click();
  await expect(hint).toHaveCount(0);
  await opensAt.fill(forField(new Date(now.getTime() + 48 * HOUR)));
  await expect(hint).toBeVisible();
  await opensAt.fill(forField(new Date(now.getTime() - 2 * HOUR)));
  await expect(hint).toHaveCount(0);

  // This one is closed already.
  await page.getByRole('button', { name: /^Ändern: F3/ }).click();
  await opensAt.fill(forField(new Date(now.getTime() + 48 * HOUR)));
  await expect(hint).toHaveCount(0);
});
