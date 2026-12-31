import { randomUUID } from 'node:crypto';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { expect, test } from '@playwright/test';
import { ACCOUNTS, SPECIAL, anonymous, as, login, range, type Login } from './project';

// Writing down an exam together: comments on a card. As in recall-rooms.spec.ts nobody may
// delete a room, so all runs share these, and the SQL in supabase/README.md removes them.
// Every comment counts five times as much for the pace of its author as a click, and Anna and
// Ben write nearly as much as they may in the other recall specs: so Dora writes here wherever
// it does not matter who it is, some tests share a comment, and see `pace` in project.ts. The
// brake and the limits are in supabase/check-recall-cards.sql.
const ROOM = '00000000-0000-4000-e000-000000000031';
const CLOSING = '00000000-0000-4000-e000-000000000032';
const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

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

const api = async (login: Login | null) => (login ? await as(login) : anonymous).schema('api');
const saveRoom = async (id: string, name: string, opensAt = inHours(-1)) =>
  ok(
    (await api('dora')).rpc('save_recall_room', {
      p_id: id,
      p_exam_name: `e2e-comments ${name}`,
      p_exam_semester: 'WS',
      p_exam_year: '2026',
      p_opens_at: opensAt,
    }),
  );
const newCard = async (login: Login, room = ROOM) => {
  const id = randomUUID();
  const card = { p_id: id, p_room_id: room, p_topic: 'Aortenstenose' };
  await ok((await api(login)).rpc('add_recall_card', card));
  return id;
};
const add = async (login: Login | null, card: string, body: string, id: string = randomUUID()) =>
  (await api(login)).rpc('add_recall_comment', { p_id: id, p_card_id: card, p_body: body });
const comment = async (login: Login, card: string, body: string) => {
  const id = randomUUID();
  await ok(add(login, card, body, id));
  return id;
};
const takeBack = async (login: Login | null, id: string) =>
  (await api(login)).rpc('take_back_recall_comment', { p_comment_id: id });
const hide = async (login: Login | null, id: string, yes = true) =>
  (await api(login)).rpc('hide_recall_comment', { p_comment_id: id, p_hide: yes });
/** The comments of a card as this account sees them: text, and whether it is their own. */
const read = async (login: Login, card: string) =>
  (await ok((await api(login)).rpc('load_recall_comments', { p_card_id: card }))).map(
    ({ body, is_own }) => [body, is_own],
  );
const hidden = async (login: Login, id: string) =>
  (
    await ok((await as(login)).from('recall_hidden_comments').select('body').eq('comment_id', id))
  ).map(({ body }) => body);

/** A comment of Ben for the tests that change nothing about it. */
let shared: { card: string; id: string };

test.beforeAll(async () => {
  await saveRoom(ROOM, 'offen');
  const card = await newCard('ben');
  shared = { card, id: await comment('ben', card, 'Von Ben') };
});

test('the same words of two people are two comments, the same call twice is one', async () => {
  const card = await newCard('anna');
  const id = randomUUID();
  // At the same moment, as when a reply gets lost.
  for (const { error } of await Promise.all(range(1, 4).map(() => add('anna', card, 'B?', id)))) {
    expect(error).toBeNull();
  }
  await comment('ben', card, 'B!');
  await comment('dora', card, 'B!');
  expect(await read('ben', card)).toEqual([
    ['B?', false],
    ['B!', true],
    ['B!', false],
  ]);
  // The id is good for this comment only.
  await refused('23505', add('anna', card, 'C', id));
  await refused('23505', add('ben', card, 'B?', id));
});

test('its author takes a comment back for good, nobody else does', async () => {
  const card = await newCard('ben');
  const id = await comment('ben', card, 'Nach dem Skript ist es A.');
  await refused('42501', takeBack('anna', id));
  await refused('42501', takeBack('dora', id));
  await ok(takeBack('ben', id));
  await ok(takeBack('ben', id));
  // Empty, not deleted: that is what a live view hears of.
  expect(await read('anna', card)).toEqual([[null, false]]);
  // Sent again by a slow connection it does not come back.
  await ok(add('ben', card, 'Nach dem Skript ist es A.', id));
  await ok(hide('dora', id));
  await ok(hide('dora', id, false));
  expect(await read('ben', card)).toEqual([[null, true]]);
});

test('hidden by an admin it is gone for everybody else, until it is shown again', async () => {
  const card = await newCard('ben');
  const id = await comment('ben', card, 'Etwas Beleidigendes');
  await refused('42501', hide('anna', id));
  await refused('42501', hide('ben', id));
  await refused('42501', hide('cleo', id));
  await ok(hide('dora', id));
  expect(await read('ben', card)).toEqual([[null, true]]);
  expect(await hidden('dora', id)).toEqual(['Etwas Beleidigendes']);
  for (const login of ['anna', 'ben', 'cleo'] as const) expect(await hidden(login, id)).toEqual([]);
  await ok(hide('dora', id, false));
  expect(await read('anna', card)).toEqual([['Etwas Beleidigendes', false]]);
  expect(await hidden('dora', id)).toEqual([]);
  // Its author can take back what is hidden, and then nobody has it any more.
  await ok(hide('dora', id));
  await ok(takeBack('ben', id));
  expect(await hidden('dora', id)).toEqual([]);
});

test('hiding and taking back at the same moment leave nothing behind', async () => {
  const card = await newCard('dora');
  for (const round of range(1, 2)) {
    const id = await comment('dora', card, `Runde ${round}`);
    await Promise.all([
      ok(hide('dora', id)),
      ok(takeBack('dora', id)),
      ok(hide('dora', id, false)),
    ]);
    await ok(hide('dora', id, false));
    expect(await hidden('dora', id)).toEqual([]);
  }
  expect((await read('anna', card)).map(([body]) => body)).toEqual(range(1, 2).map(() => null));
});

test('on cards put together everybody sees the comments of both, and taken apart as before', async () => {
  const [first, second] = [await newCard('dora'), await newCard('dora')];
  await comment('dora', first, 'Auf der ersten');
  await comment('dora', second, 'Auf der zweiten');
  const cards = await api('dora');
  await ok(cards.rpc('merge_recall_cards', { p_card_id: second, p_into_card_id: first }));
  await comment('dora', second, 'Auf beiden');
  const all = [
    ['Auf der ersten', false],
    ['Auf der zweiten', false],
    ['Auf beiden', false],
  ];
  expect(await read('ben', first)).toEqual(all);
  expect(await read('ben', second)).toEqual(all);
  await ok(cards.rpc('split_recall_card', { p_card_id: second }));
  expect(await read('ben', first)).toEqual(all.slice(0, 1));
  expect(await read('ben', second)).toEqual(all.slice(1));
});

test('nobody learns who wrote a comment', async () => {
  const { card, id } = shared;
  for (const login of ['anna', 'ben', 'dora'] as const) {
    const db = await as(login);
    const rows = [
      ...(await ok(db.from('recall_comments').select('*').eq('id', id))),
      ...(await ok(db.schema('api').rpc('load_recall_comments', { p_card_id: card }))),
    ];
    expect(rows).toHaveLength(2);
    for (const { id: person } of [ACCOUNTS.ben, SPECIAL.dora, ACCOUNTS.anna]) {
      expect(JSON.stringify(rows)).not.toContain(person);
    }
    const authors = await ok(
      db.from('recall_comment_authors').select('user_id').eq('comment_id', id),
    );
    expect(authors, login).toEqual(login === 'ben' ? [{ user_id: ACCOUNTS.ben.id }] : []);
  }
});

test('other universities, an unconfirmed address and no login: nothing to see, nothing to write', async () => {
  const { card, id } = shared;
  for (const login of ['cleo', 'emil', 'finn', null] as const) {
    const db = login ? await as(login) : anonymous;
    for (const rows of [
      db.from('recall_comments').select('id').limit(1),
      db.from('recall_comment_authors').select('comment_id').limit(1),
      db.from('recall_hidden_comments').select('comment_id').limit(1),
      db.schema('api').rpc('load_recall_comments', { p_card_id: card }),
    ]) {
      if (login) expect(await ok<unknown>(rows), login).toEqual([]);
      else await refused('42501', rows);
    }
    await refused('42501', add(login, card, 'Fremd'));
    await refused('42501', takeBack(login, id));
    await refused('42501', hide(login, id));
  }
  expect(await read('anna', card)).toEqual([['Von Ben', false]]);
});

test('nobody writes past the functions, not even an admin', async () => {
  const { card, id } = shared;
  const row = { id: randomUUID(), room_id: ROOM, card_id: card, body: 'Am Rand vorbei' };
  for (const login of ['ben', 'dora'] as const) {
    const db = await as(login);
    const own = { comment_id: id, user_id: ACCOUNTS.anna.id };
    await refused('42501', db.from('recall_comments').insert(row));
    await refused('42501', db.from('recall_comments').update({ body: 'Anders' }).eq('id', id));
    await refused('42501', db.from('recall_comments').delete().eq('id', id));
    await refused('42501', db.from('recall_comment_authors').insert(own));
    await refused('42501', db.from('recall_comment_authors').update(own).eq('comment_id', id));
    await refused('42501', db.from('recall_comment_authors').delete().eq('comment_id', id));
    const text = { comment_id: id, body: 'Am Rand vorbei' };
    await refused('42501', db.from('recall_hidden_comments').insert(text));
    await refused('42501', db.from('recall_hidden_comments').delete().eq('comment_id', id));
  }
});

test('in a closed room nobody writes, but taking back and hiding go on', async () => {
  await saveRoom(CLOSING, 'schließt');
  const card = await newCard('dora', CLOSING);
  const [first, second] = [
    await comment('dora', card, 'Eins'),
    await comment('dora', card, 'Zwei'),
  ];
  await saveRoom(CLOSING, 'schließt', inHours(1));
  await refused('42501', add('dora', card, 'Zu spät'));
  await ok(takeBack('dora', first));
  await ok(hide('dora', second));
  expect(await read('anna', card)).toEqual([
    [null, false],
    [null, false],
  ]);
});

test('comments without sense are refused', async () => {
  const card = await newCard('dora');
  for (const body of ['', ' \n ', '?!', '\u202e', 'x'.repeat(1001), null]) {
    await refused('22023', add('dora', card, body as string));
  }
  await refused('22023', add('dora', card, 'Text', null as unknown as string));
  await refused('42501', add('dora', randomUUID(), 'Text'));
  await ok(add('dora', card, `\u202e ${'ä'.repeat(1000)}\n`));
  expect(await read('dora', card)).toEqual([['ä'.repeat(1000), true]]);
});

// With the real Realtime. Until it has begun to send, nothing is told.
type Change = { type: string; new: Record<string, unknown>; old: Record<string, unknown> };
/** Everything this account is told about a table from now on, or null if it is refused. */
const listen = async (login: Login, table: string) => {
  const db = await as(login);
  const changes: Change[] = [];
  await db.realtime.setAuth();
  const channel: RealtimeChannel = db.channel(`e2e/${randomUUID()}`);
  const status = await new Promise((resolve) => {
    channel
      .on('postgres_changes', { event: '*', schema: 'public', table }, (change) =>
        changes.push({ type: change.eventType, new: change.new, old: change.old }),
      )
      .on('system', {}, (message) => resolve(message.status))
      .subscribe();
  });
  return status === 'ok' ? changes : null;
};

test('members are told of every change at once, nobody else, and never by whom', async () => {
  test.setTimeout(60_000);
  const [annas, cleos, emils] = await Promise.all([
    listen('anna', 'recall_comments'),
    listen('cleo', 'recall_comments'),
    listen('emil', 'recall_comments'),
  ]);
  const card = await newCard('ben');
  const id = await comment('ben', card, 'Es war A.');
  await ok(hide('dora', id));
  await ok(hide('dora', id, false));
  await ok(takeBack('ben', id));

  const heard = () => annas!.filter((change) => change.new.card_id === card);
  await expect.poll(() => heard().length, { timeout: 10_000 }).toBe(4);
  expect(heard().map((change) => [change.type, change.new.body, change.old])).toEqual([
    ['INSERT', 'Es war A.', {}],
    ['UPDATE', null, { id }],
    ['UPDATE', 'Es war A.', { id }],
    ['UPDATE', null, { id }],
  ]);
  expect(Object.keys(heard()[0].new).sort()).toEqual([
    'body',
    'card_id',
    'created_at',
    'id',
    'room_id',
    'updated_at',
  ]);
  expect([cleos, emils]).toEqual([[], []]);
});

test('nobody can listen to who wrote a comment, or to what is hidden', async () => {
  for (const table of ['recall_comment_authors', 'recall_hidden_comments']) {
    expect(await listen('dora', table), table).toBeNull();
  }
});

test('two people discuss on the page, live, and an admin hides a comment there', async ({
  page,
}) => {
  const card = await newCard('dora');
  await comment('ben', card, 'Ist es nicht eher das Diastolikum?');
  const problems = await login(page, 'dora');
  await page.goto(`/recall/${ROOM}/${card}`);
  const comments = page.getByRole('region', { name: 'Kommentare' }).getByRole('listitem');
  await expect(comments).toHaveCount(1);
  await page.getByLabel('Kommentar schreiben').fill('Laut Skript das Systolikum.\nSeite 112');
  await page.getByRole('button', { name: 'Kommentar senden' }).click();
  await expect(comments.last()).toContainText('Von dir');

  // Far below the minute after which the page would ask by itself, once Realtime sends.
  await expect(async () => {
    const id = await comment('ben', card, 'Stimmt, danke.');
    await expect(comments.filter({ hasText: 'Stimmt, danke.' })).toHaveCount(1, { timeout: 3_000 });
    await ok(takeBack('ben', id));
    await expect(comments).toHaveCount(2, { timeout: 3_000 });
  }).toPass({ timeout: 40_000 });

  await comments.first().getByRole('button', { name: 'Ausblenden' }).click();
  await expect(comments).toHaveCount(1);
  expect(await read('anna', card)).toContainEqual([null, false]);
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  const hiddenOne = page.getByRole('listitem').filter({ hasText: 'eher das Diastolikum?' });
  await hiddenOne.first().getByRole('button', { name: 'Wieder einblenden' }).click();
  await expect(page.getByText('Wieder eingeblendet.')).toBeVisible();

  await page.goto(`/recall/${ROOM}/${card}`);
  await expect(comments).toHaveCount(2);
  await comments.last().getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByText('Gelöscht.')).toBeVisible();
  await expect(comments).toHaveText(['Ist es nicht eher das Diastolikum?Ausblenden']);
  expect(problems).toEqual([]);
});
