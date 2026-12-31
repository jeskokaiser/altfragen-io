import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import {
  anonymous,
  as,
  login,
  questionId,
  SUPABASE_KEY,
  SUPABASE_URL,
  type Login,
} from './project';

// Writing down an exam together: images on a card, with the real storage. As in
// recall-rooms.spec.ts nobody may delete a room, so all runs share this one. Its files are
// deleted here, as far as those who sent them may. Ben and Dora write in recall-merge.spec.ts
// as well, maybe at the same moment, and share what a person may do at once.
const ROOM = '00000000-0000-4000-e000-000000000021';
const BUCKET = 'exam-images';

type Result<T> = { data: T; error: unknown };
const ok = async <T>(query: PromiseLike<Result<T>>) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as NonNullable<T>;
};
const refused = async (code: string, query: PromiseLike<Result<unknown>>) => {
  const { data, error } = await query;
  expect((error as { code?: string } | null)?.code, `returned ${JSON.stringify(data)}`).toBe(code);
};

const client = async (login: Login | null) => (login ? await as(login) : anonymous);
const api = async (login: Login | null) => (await client(login)).schema('api');
const files = async (login: Login | null) => (await client(login)).storage.from(BUCKET);
const nameOf = (image: string) => `recall-${image}`;
const picture = (content: string) => new Blob([content], { type: 'image/png' });

const newCard = async (login: Login, topic: string) => {
  const id = randomUUID();
  await ok(
    (await api(login)).rpc('add_recall_card', { p_id: id, p_room_id: ROOM, p_topic: topic }),
  );
  return id;
};
const add = async (
  login: Login | null,
  image: string,
  card: string,
  kind: 'question_image' | 'solution_image' = 'question_image',
) => (await api(login)).rpc('add_recall_image', { p_id: image, p_card_id: card, p_kind: kind });
const send = async (login: Login | null, image: string, content = 'künstlich', upsert = false) => {
  const { error } = await (
    await files(login)
  ).upload(nameOf(image), picture(content), { contentType: 'image/png', upsert });
  return (error as { statusCode?: string } | null)?.statusCode ?? 'sent';
};
const confirm = async (login: Login, image: string, yes: boolean) =>
  ok((await api(login)).rpc('confirm_recall_entry', { p_entry_id: image, p_confirm: yes }));
const hide = async (image: string, yes: boolean) =>
  ok((await api('dora')).rpc('hide_recall_entry', { p_entry_id: image, p_hide: yes }));
const remove = async (login: Login, image: string) =>
  (await ok((await files(login)).remove([nameOf(image)]))).length;

/**
 * What this account gets when it asks for the file. With an address of its own each time:
 * the network in front of the storage keeps what somebody has loaded for that login, for an
 * hour, whatever happens to the image meanwhile.
 */
const seenBy = async (login: Login | null, image: string) => {
  const { data } = await (await client(login)).auth.getSession();
  const response = await fetch(
    `${SUPABASE_URL}/storage/v1/object/${BUCKET}/${nameOf(image)}?asked=${randomUUID()}`,
    {
      headers: {
        apikey: SUPABASE_KEY,
        ...(data.session && { Authorization: `Bearer ${data.session.access_token}` }),
      },
    },
  );
  if (response.ok) return response.text();
  // Not that something else has gone wrong.
  expect(await response.json()).toMatchObject({ error: 'not_found' });
  return null;
};
/** An image that everybody in the room sees. */
const newImage = async (login: Login, card: string, content = 'künstlich') => {
  const image = randomUUID();
  expect(await ok(add(login, image, card))).toBe(false);
  expect(await send(login, image, content)).toBe('sent');
  expect(await ok(add(login, image, card))).toBe(true);
  return image;
};

test.beforeAll(async () => {
  await ok(
    (await api('dora')).rpc('save_recall_room', {
      p_id: ROOM,
      p_exam_name: 'e2e-images offen',
      p_exam_semester: 'WS',
      p_exam_year: '2026',
      p_opens_at: new Date(Date.now() - 3_600_000).toISOString(),
    }),
  );
});

test('an image is announced, sent and shown, and each step may be sent again', async () => {
  const [card, image] = [await newCard('ben', 'Röntgenbild'), randomUUID()];
  expect(await send('ben', image)).toBe('403');
  expect(await ok(add('ben', image, card, 'solution_image'))).toBe(false);
  expect(await ok(add('ben', image, card, 'solution_image'))).toBe(false);
  for (const login of [null, 'anna', 'cleo'] as const) {
    expect(await send(login, image), `${login}`).toBe('403');
  }
  expect(await send('ben', image, 'Bild')).toBe('sent');
  // Only announced, nobody sees it. Whoever has sent it gets no link that would work later.
  expect([await seenBy('ben', image), await seenBy('anna', image)]).toEqual([null, null]);
  expect((await (await files('ben')).createSignedUrl(nameOf(image), 60)).data).toBeNull();

  expect(await ok(add('ben', image, card, 'solution_image'))).toBe(true);
  expect(await ok(add('ben', image, card, 'solution_image'))).toBe(true);
  for (const login of ['ben', 'anna', 'dora'] as const) {
    expect(await seenBy(login, image), login).toBe('Bild');
  }
  for (const login of [null, 'cleo', 'emil', 'finn'] as const) {
    expect(await seenBy(login, image), `${login}`).toBeNull();
  }
  const entry = (await as('anna')).from('recall_entries').select('*').eq('id', image).single();
  expect(await ok(entry)).toMatchObject({
    kind: 'solution_image',
    shown_on: card,
    confirmed_by: 1,
    body: nameOf(image),
  });
});

test('what everybody sees nobody replaces, deletes or puts on a question', async () => {
  const image = await newImage('ben', await newCard('ben', 'EKG'), 'Bild');
  for (const login of ['ben', 'anna', 'dora'] as const) {
    expect(await send(login, image, 'anderes', true), login).toBe('403');
    expect(await remove(login, image), login).toBe(0);
  }
  await refused('23505', add('anna', image, await newCard('anna', 'EKG'), 'question_image'));
  const own = (await as('anna')).from('questions');
  await refused(
    '42501',
    own
      .update({ image_key: nameOf(image) })
      .eq('id', questionId(201))
      .select('id'),
  );
  expect(await seenBy('dora', image)).toBe('Bild');
});

test('taken back it is gone, and the last one behind it deletes the file', async () => {
  const card = await newCard('ben', 'Histologie');
  const image = await newImage('ben', card, 'Bild');
  await confirm('dora', image, true);
  await confirm('ben', image, false);
  // Somebody else still stands behind it.
  expect([await seenBy('anna', image), await remove('ben', image)]).toEqual(['Bild', 0]);

  await confirm('dora', image, false);
  for (const login of ['ben', 'anna', 'dora'] as const) {
    expect(await seenBy(login, image), login).toBeNull();
  }
  expect([await remove('anna', image), await remove('dora', image)]).toEqual([0, 1]);
  // Its id is used up. Somebody could still look at the old image and confirm a new one.
  await refused('23505', add('ben', image, card));
  expect(await send('ben', image)).toBe('403');
});

test('an image that was never shown can be sent anew', async () => {
  const [card, image] = [await newCard('ben', 'Szintigraphie'), randomUUID()];
  await ok(add('ben', image, card));
  expect(await send('ben', image, 'verwackelt')).toBe('sent');
  expect([await remove('anna', image), await remove('ben', image)]).toEqual([0, 1]);
  expect(await ok(add('ben', image, card))).toBe(false);
  expect(await send('ben', image, 'scharf')).toBe('sent');
  expect(await ok(add('ben', image, card))).toBe(true);
  expect(await seenBy('anna', image)).toBe('scharf');
});

test('what an admin hides only admins see, until it is shown again', async () => {
  const card = await newCard('ben', 'MRT');
  const image = await newImage('ben', card, 'Bild');
  await hide(image, true);
  expect([await seenBy('ben', image), await seenBy('anna', image)]).toEqual([null, null]);
  expect(await seenBy('dora', image)).toBe('Bild');
  // Its author does not get around that.
  await refused('23505', add('ben', image, card));
  expect([await send('ben', image, 'anderes'), await remove('ben', image)]).toEqual(['403', 0]);

  await hide(image, false);
  expect(await seenBy('anna', image)).toBe('Bild');
});

test('nobody gets a link that works without a login, or after the image is hidden', async () => {
  const image = await newImage('ben', await newCard('ben', 'Angiographie'));
  for (const login of ['ben', 'anna', 'dora'] as const) {
    const { data, error } = await (await files(login)).createSignedUrl(nameOf(image), 60);
    expect([data, error], login).toEqual([null, expect.anything()]);
    expect(await ok((await files(login)).list('', { search: nameOf(image) })), login).toEqual([]);
  }
});

test('no other file takes the place of one that is shown', async () => {
  const [card, image] = [await newCard('ben', 'CT'), randomUUID()];
  await ok(add('ben', image, card));
  const own = await files('ben');
  // A link to upload is good for two hours. One that may replace a file nobody gets.
  const link = await ok(own.createSignedUploadUrl(nameOf(image)));
  expect((await own.createSignedUploadUrl(nameOf(image), { upsert: true })).data).toBeNull();
  expect(await send('ben', image, 'Bild')).toBe('sent');
  expect(await ok(add('ben', image, card))).toBe(true);

  const late = await own.uploadToSignedUrl(nameOf(image), link.token, picture('anderes'));
  expect(late.error).not.toBeNull();
  for (const login of ['ben', 'anna', 'dora'] as const) {
    expect(await seenBy(login, image), login).toBe('Bild');
  }
  // What happens if one is replaced all the same is in supabase/check-recall-cards.sql.
});

test('an image goes along when cards are put together, and back', async () => {
  const [one, two] = [await newCard('ben', 'Sono'), await newCard('dora', 'Ultraschall')];
  const image = await newImage('ben', one, 'Bild');
  const shownOn = async () =>
    (
      await ok(
        (await as('anna')).from('recall_entries').select('shown_on').eq('id', image).single(),
      )
    ).shown_on;

  await ok((await api('dora')).rpc('merge_recall_cards', { p_card_id: one, p_into_card_id: two }));
  expect([await shownOn(), await seenBy('anna', image)]).toEqual([two, 'Bild']);
  await ok((await api('dora')).rpc('split_recall_card', { p_card_id: one }));
  expect([await shownOn(), await seenBy('anna', image)]).toEqual([one, 'Bild']);
});

test('only for members, in an open room, and only as one of the two kinds', async () => {
  const card = await newCard('dora', 'Labor');
  for (const login of [null, 'cleo', 'emil', 'finn'] as const) {
    await refused('42501', add(login, randomUUID(), card));
  }
  await refused('42501', add('ben', randomUUID(), randomUUID()));
  await refused('22023', add('ben', randomUUID(), card, 'answer' as 'question_image'));
  // And not past the function.
  const text = { p_card_id: card, p_kind: 'question_image', p_body: nameOf(randomUUID()) };
  await refused('22023', (await api('ben')).rpc('add_recall_entry', text));
});

/** One dot, which a browser can open. */
const DOT =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

test('the page adds an image, and at the next visit deletes a file that was left', async ({
  page,
}) => {
  const card = await newCard('ben', 'Seite');
  const problems = await login(page, 'ben');
  await page.goto(`/recall/${ROOM}/${card}`);
  await page
    .getByLabel('Bild auswählen')
    .setInputFiles({ name: 'EKG.png', mimeType: 'image/png', buffer: Buffer.from(DOT, 'base64') });
  await page.getByRole('radio', { name: 'Erst nach der Antwort' }).click();
  await page.getByRole('button', { name: 'Bild hinzufügen' }).click();
  await expect(page.getByAltText('Bild zur Lösung')).toBeVisible();

  const onCard = (await as('anna')).from('recall_entries').select('id, kind').eq('card_id', card);
  const [image] = (await ok(onCard)).filter(({ kind }) => kind === 'solution_image');
  // Everybody gets a JPEG, whatever was picked.
  expect(await seenBy('anna', image.id)).toContain('JFIF');

  // Others confirm it, so taking it back does not take it away from them.
  await confirm('dora', image.id, true);
  const item = page.getByRole('listitem').filter({ hasText: 'Zur Lösung' });
  await expect(item).toContainText('2 Personen finden das passend');
  await item.getByRole('button', { name: 'Passt dazu' }).click();
  await expect(item).toContainText('1 Person findet das passend');
  expect(await seenBy('anna', image.id)).toContain('JFIF');

  // The last one is gone before the file is deleted. Ben had confirmed it as well.
  await page.goto('/dashboard');
  await confirm('dora', image.id, false);
  const deleted = page.waitForResponse(
    (response) =>
      response.request().method() === 'DELETE' && response.url().endsWith(`/object/${BUCKET}`),
  );
  await page.goto(`/recall/${ROOM}`);
  const names = ((await (await deleted).json()) as { name: string }[]).map(({ name }) => name);
  expect(names).toContain(nameOf(image.id));
  expect(problems).toEqual([]);
});

test('the page deletes the file with the image', async ({ page }) => {
  const card = await newCard('dora', 'Seite, zurückgenommen');
  const image = await newImage('dora', card);
  const problems = await login(page, 'dora');
  await page.goto(`/recall/${ROOM}/${card}`);
  const deleted = page.waitForResponse(
    (response) =>
      response.request().method() === 'DELETE' &&
      (response.request().postData() ?? '').includes(nameOf(image)),
  );
  await page
    .getByRole('listitem')
    .filter({ hasText: 'Zur Frage' })
    .getByRole('button', { name: 'Löschen' })
    .click();
  expect(await (await deleted).json()).toMatchObject([{ name: nameOf(image) }]);
  await expect(page.getByText('Gelöscht.')).toBeVisible();
  expect(problems).toEqual([]);
});
