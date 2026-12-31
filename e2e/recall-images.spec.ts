import { expect, test, type Page } from '@playwright/test';
import { login, recallFiles, USER, type Tables } from './fakeSupabase';

const LONG_AGO = '2026-12-01T12:00:00Z';

/** A text or an image somebody else has added, unless `own` says what this user has done. */
const entry = (id: string, kind: string, body: string, own: object = {}) => ({
  id,
  room_id: 'r1',
  card_id: 'c1',
  kind,
  body,
  confirmed_by: 1,
  votes: 0,
  created_at: LONG_AGO,
  recall_confirmations: [],
  recall_votes: [],
  ...own,
});
const OWN = { recall_confirmations: [{ is_author: true, confirmed: true }] };

const seed = (isAdmin = false): Tables => ({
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
  recall_cards: [{ id: 'c1', room_id: 'r1' }],
  recall_entries: [
    entry('t1', 'topic', 'Vorhofflimmern'),
    entry('q1', 'question', 'Was zeigt das EKG?', { confirmed_by: 2 }),
    ...['Flimmern', 'Flattern', 'AVNRT', 'WPW', 'Normal'].map((body, n) =>
      entry(`a${n}`, 'answer', body, { votes: n === 0 ? 4 : 0 }),
    ),
  ],
});

/** A JPEG of this size as a phone writes it: lying on its side, and saying which phone it was. */
const photo = async (page: Page, width: number, height: number) => {
  const drawn = await page.evaluate<string>(`(() => {
    const canvas = document.createElement('canvas');
    canvas.width = ${width};
    canvas.height = ${height};
    canvas.getContext('2d').fillRect(0, 0, ${width / 2}, ${height});
    return canvas.toDataURL('image/jpeg').split(',')[1];
  })()`);
  const model = Buffer.from('Geheimhandy\0');
  const tiff = Buffer.alloc(38);
  tiff.write('II*\0', 0, 'latin1');
  tiff.writeUInt32LE(8, 4);
  tiff.writeUInt16LE(2, 8);
  // The model, a text behind these two entries.
  [0x0110, 2].forEach((value, n) => tiff.writeUInt16LE(value, 10 + 2 * n));
  [model.length, 38].forEach((value, n) => tiff.writeUInt32LE(value, 14 + 4 * n));
  // The orientation: a quarter turn.
  [0x0112, 3, 1, 0, 6].forEach((value, n) => tiff.writeUInt16LE(value, 22 + 2 * n));
  const exif = Buffer.concat([Buffer.from('Exif\0\0'), tiff, model]);
  const head = Buffer.from([0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(exif.length + 2, 2);
  const jpeg = Buffer.from(drawn, 'base64');
  return {
    name: 'IMG_0815.jpg',
    mimeType: 'image/jpeg',
    buffer: Buffer.concat([jpeg.subarray(0, 2), head, exif, jpeg.subarray(2)]),
  };
};
/** From the segment of a JPEG that begins the picture. */
const sizeOf = (jpeg: Buffer) => {
  let at = 2;
  while (![0xc0, 0xc2].includes(jpeg[at + 1])) at += 2 + jpeg.readUInt16BE(at + 2);
  return { width: jpeg.readUInt16BE(at + 7), height: jpeg.readUInt16BE(at + 5) };
};

const openCard = async (page: Page, tables: Tables) => {
  await login(page, tables);
  await page.goto('/recall/r1/c1');
  await expect(page.getByRole('heading', { level: 1, name: 'Vorhofflimmern' })).toBeVisible();
};
const images = (page: Page) => page.getByRole('region', { name: 'Bilder' });
const item = (page: Page, label: string) =>
  images(page).getByRole('listitem').filter({ hasText: label });
const pick = async (page: Page, width = 300, height = 200) => {
  await page.getByLabel('Bild auswählen').setInputFiles(await photo(page, width, height));
  await expect(images(page).getByAltText('Dein ausgewähltes Bild')).toBeVisible();
};
const add = (page: Page) => images(page).getByRole('button', { name: 'Bild hinzufügen' });
const imagesOf = (tables: Tables) =>
  tables.recall_entries.filter(({ kind }) => String(kind).endsWith('_image'));
/** With its file, as if somebody had added it. */
const withImage = (tables: Tables, id: string, own: object = {}, kind = 'question_image') => {
  tables.recall_entries.push(entry(id, kind, `recall-${id}`, own));
  const content = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
  recallFiles(tables).push({ name: `recall-${id}`, content });
  return tables;
};
const fileNames = (tables: Tables) => recallFiles(tables).map(({ name }) => name);

test('a photo is sent smaller, the right way up and without what the phone wrote into it', async ({
  page,
}) => {
  const tables = seed();
  await openCard(page, tables);
  await pick(page, 2400, 1200);
  await expect(page.getByRole('radio', { name: 'Mit der Frage' })).toBeFocused();
  await add(page).click();

  await expect(page.getByText('Bild hinzugefügt.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Bilder' })).toBeFocused();
  const added = item(page, 'Zur Frage');
  await expect(added.getByAltText('Bild zur Frage')).toBeVisible();
  await expect(added).toContainText('Von dir hinzugefügt, noch nicht bestätigt');

  const [file] = recallFiles(tables);
  const content = file.content as Buffer;
  expect(sizeOf(content)).toEqual({ width: 800, height: 1600 });
  for (const trace of ['Exif', 'Geheimhandy']) expect(content.includes(trace), trace).toBe(false);
  expect(imagesOf(tables)).toMatchObject([{ kind: 'question_image', body: file.name }]);
});

test('an image that explains the answer is added as one', async ({ page }) => {
  const tables = seed();
  await openCard(page, tables);
  await pick(page);
  await page.getByRole('radio', { name: 'Erst nach der Antwort' }).click();
  await add(page).click();
  await expect(item(page, 'erst nach der Antwort').getByAltText('Bild zur Lösung')).toBeVisible();
  expect(imagesOf(tables)).toMatchObject([{ kind: 'solution_image' }]);
});

test('everything fits on a narrow phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 });
  const tables = withImage(seed(true), 'i1', { confirmed_by: 2 }, 'solution_image');
  await openCard(page, tables);
  await pick(page, 3000, 400);
  await expect(item(page, 'Zur Lösung').getByRole('img')).toBeVisible();
  expect(await page.evaluate<number>('document.documentElement.scrollWidth')).toBe(320);
});

test('somebody else confirms an image, and only the last one behind it deletes the file', async ({
  page,
}) => {
  const tables = withImage(withImage(seed(), 'i1'), 'i2', OWN, 'solution_image');
  await openCard(page, tables);
  const confirm = item(page, 'Zur Frage').getByRole('button', { name: 'Passt dazu' });
  await confirm.click();
  await expect(item(page, 'Zur Frage')).toContainText('2 Personen finden das passend');
  await confirm.click();
  await expect(item(page, 'Zur Frage')).toContainText('1 Person findet das passend');

  await item(page, 'Zur Lösung').getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByText('Gelöscht.')).toBeVisible();
  await expect(item(page, 'Zur Lösung')).toHaveCount(0);
  await expect.poll(() => fileNames(tables)).toEqual(['recall-i1']);
});

test('when only the reply gets lost, the image is there once', async ({ page }) => {
  const tables = seed();
  await openCard(page, tables);
  let sent = 0;
  await page.route(/\/storage\/v1\/object\/exam-images\/recall-/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    sent += 1;
    const name = new URL(route.request().url()).pathname.split('/').at(-1);
    recallFiles(tables).push({ name, content: Buffer.from([0xff, 0xd8, 0xff]) });
    await route.abort();
  });
  await pick(page);
  await add(page).click();
  await expect(page.getByText('Bild hinzugefügt.')).toBeVisible();
  expect([sent, imagesOf(tables).length]).toEqual([1, 1]);
});

test('an image that does not get through stays, also on the way to the list and back', async ({
  page,
}) => {
  const tables = seed();
  await openCard(page, tables);
  const upload = /\/storage\/v1\/object\/exam-images\/recall-/;
  await page.route(upload, (route) => route.abort());
  await pick(page);
  await page.getByRole('radio', { name: 'Erst nach der Antwort' }).click();
  await add(page).click();
  // A slow file holds up nothing else on the card.
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Flattern' })
    .getByRole('button', { name: 'Stand so da' })
    .click();
  await expect(page.getByText('2 Personen erinnern sich so')).toHaveCount(2);
  await expect(images(page).getByRole('alert')).toContainText('Prüfe deine Verbindung', {
    timeout: 15_000,
  });

  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await page.getByRole('link', { name: /Vorhofflimmern/ }).click();
  await expect(page.getByRole('radio', { name: 'Erst nach der Antwort' })).toBeChecked();
  await page.unroute(upload);
  await add(page).click();
  await expect(page.getByText('Bild hinzugefügt.')).toBeVisible();
  expect(imagesOf(tables)).toMatchObject([{ kind: 'solution_image' }]);
});

test('without an answer it gives up, and the next try is another image', async ({ page }) => {
  const tables = seed();
  await openCard(page, tables);
  const names: string[] = [];
  await page.route(/\/storage\/v1\/object\/exam-images\/recall-/, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback();
    names.push(new URL(route.request().url()).pathname.split('/').at(-1)!);
    // The first one gets no answer.
    if (names.length > 1) await route.fallback();
  });
  await page.clock.install();
  await pick(page);
  await add(page).click();
  await expect.poll(() => names.length).toBe(1);
  await page.clock.fastForward(61_000);
  await expect(images(page).getByRole('alert')).toContainText('Prüfe deine Verbindung');

  await add(page).click();
  await expect(page.getByText('Bild hinzugefügt.')).toBeVisible();
  expect(new Set(names).size).toBe(2);
  expect(imagesOf(tables).filter(({ body }) => body)).toMatchObject([{ body: names[1] }]);
});

test('an image picked for a question that has been put to another one is offered there', async ({
  page,
}) => {
  const tables = seed();
  tables.recall_cards.push({ id: 'c2', room_id: 'r1' });
  tables.recall_entries.push(entry('t2', 'topic', 'EKG', { card_id: 'c2' }));
  await login(page, tables);
  await page.goto('/recall/r1/c2');
  await pick(page);
  await page.getByRole('link', { name: 'Alle Fragen' }).click();

  // Meanwhile somebody else puts the two together.
  tables.recall_cards[1].merged_into = 'c1';
  tables.recall_entries.at(-1)!.shown_on = 'c1';
  // Until it shows, as `seeAfterReturning` in recall-room.spec.ts: the list may still be waiting
  // for an answer from before.
  await expect(async () => {
    await page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
    await expect(page.getByRole('link', { name: /Vorhofflimmern/ })).toBeVisible({
      timeout: 1_000,
    });
    await expect(page.getByRole('link', { name: /^EKG/ })).toHaveCount(0, { timeout: 1_000 });
  }).toPass({ timeout: 10_000 });
  await page.getByRole('link', { name: /Vorhofflimmern/ }).click();
  await expect(images(page).getByAltText('Dein ausgewähltes Bild')).toBeVisible();
  await add(page).click();
  await expect(item(page, 'Zur Frage').getByRole('img')).toBeVisible();
  expect(imagesOf(tables)).toMatchObject([{ card_id: 'c2', shown_on: 'c1' }]);
});

test('whoever types while the image is prepared stays in the field', async ({ page }) => {
  await openCard(page, seed());
  const field = page.getByLabel('Antwort ergänzen');
  await field.fill('Vorhof');
  await pick(page);
  await expect(field).toBeFocused();
});

test('says what is wrong with an image, and lets go of one', async ({ page }) => {
  const tables = seed();
  await openCard(page, tables);
  await page
    .getByLabel('Bild auswählen')
    .setInputFiles({ name: 'a.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('kein Bild') });
  await expect(images(page).getByRole('alert')).toContainText('lässt sich hier nicht öffnen');

  await page.route(/\/rpc\/add_recall_image$/, (route) =>
    route.request().method() === 'OPTIONS'
      ? route.fallback()
      : route.fulfill({
          status: 400,
          json: { code: '22023', message: 'no more than 10 images on a card' },
          headers: { 'access-control-allow-origin': '*' },
        }),
  );
  await pick(page);
  await add(page).click();
  await expect(images(page).getByRole('alert')).toContainText('höchstens 10 je Frage');

  await images(page).getByRole('button', { name: 'Verwerfen' }).click();
  await expect(page.getByAltText('Dein ausgewähltes Bild')).toHaveCount(0);
  await expect(add(page)).toBeFocused();
  expect(imagesOf(tables)).toEqual([]);
});

test('in a closed room nobody adds an image, but takes back an own one', async ({ page }) => {
  const tables = withImage(seed(), 'i1', OWN);
  tables.recall_rooms[0].opens_at = new Date(Date.now() + 3_600_000).toISOString();
  await openCard(page, tables);
  await expect(add(page)).toHaveCount(0);
  await item(page, 'Zur Frage').getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByText('Gelöscht.')).toBeVisible();
  await expect.poll(() => fileNames(tables)).toEqual([]);
});

test('an admin hides an image, still sees it and shows it again', async ({ page }) => {
  const tables = withImage(seed(true), 'i1', { confirmed_by: 2 });
  await openCard(page, tables);
  await item(page, 'Zur Frage').getByRole('button', { name: 'Ausblenden' }).click();
  await expect(page.getByText('lässt sich das Bild wieder einblenden')).toBeVisible();
  await expect(item(page, 'Zur Frage')).toHaveCount(0);

  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  const hidden = page.getByRole('listitem').filter({ hasText: 'Bild zu „Vorhofflimmern“' });
  await expect(hidden.getByAltText('Bild zur Frage')).toBeVisible();
  await hidden.getByRole('button', { name: 'Wieder einblenden' }).click();
  await expect(page.getByText('Wieder eingeblendet.')).toBeVisible();
  expect(fileNames(tables)).toEqual(['recall-i1']);
});

test('an admin who hides an image learns that the question can still have it', async ({ page }) => {
  const tables = withImage(seed(true), 'i1', { confirmed_by: 2 });
  Object.assign(tables.recall_cards[0], { taken_over_at: LONG_AGO, question_id: 'q1' });
  await openCard(page, tables);
  await item(page, 'Zur Frage').getByRole('button', { name: 'Ausblenden' }).click();
  await expect(
    page.getByText('An einer Frage, die daraus schon geworden ist, kann es noch hängen.'),
  ).toBeVisible();
});

test('an image that cannot be loaded says so and can be taken back', async ({ page }) => {
  const tables = withImage(seed(), 'i1', OWN);
  tables.recall_files = [];
  await openCard(page, tables);
  // After the tries the page makes by itself.
  const failed = item(page, 'lässt sich gerade nicht laden');
  await expect(failed).toBeVisible({ timeout: 15_000 });
  await failed.getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByText('Gelöscht.')).toBeVisible();
});

test('a visit deletes the files that were left behind at an earlier one', async ({ page }) => {
  const tables = seed();
  const now = Date.now();
  const at = (ago: number) => new Date(now - ago).toISOString();
  const gone = (id: string, created_at: string, updated_at: string) => {
    withImage(tables, id, { body: null, confirmed_by: 0 });
    return {
      entry_id: id,
      user_id: USER.id,
      confirmed: false,
      recall_entries: { created_at, updated_at },
    };
  };
  tables.recall_confirmations = [
    gone('taken-back', at(60_000), at(30_000)),
    gone('never-shown', at(7_200_000), at(7_200_000)),
    // Maybe on its way at this moment, from another tab.
    gone('just-announced', at(60_000), at(60_000)),
  ];
  await login(page, tables);
  await page.goto('/recall/r1');
  await expect.poll(() => fileNames(tables)).toEqual(['recall-just-announced']);
});
