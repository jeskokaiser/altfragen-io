import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { ACCOUNTS, SPECIAL, anonymous, as, login as logIn, range, type Login } from './project';

// Writing down an exam together: two cards about the same question are put together, and
// taken apart again. As in recall-rooms.spec.ts nobody may delete a room, so all runs
// share these, and the SQL in supabase/README.md removes them. Every text that comes to
// another card, or goes back, counts for the pace at which somebody may write.
// recall-rooms.spec.ts has Anna write nearly as much as she may, at the same time, so here
// she does little, and Ben and Dora share the rest: Ben writes much there, too. It uses up
// what Dora may write only at its very end, long after this file.
const ROOM = '00000000-0000-4000-e000-000000000011';
const OTHER_ROOM = '00000000-0000-4000-e000-000000000012';
const CLOSING = '00000000-0000-4000-e000-000000000013';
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
      p_exam_name: `e2e-merge ${name}`,
      p_exam_semester: 'WS',
      p_exam_year: '2026',
      p_opens_at: opensAt,
    }),
  );
type Kind = 'topic' | 'question' | 'answer' | 'number';
const newCard = async (login: Login, topic: string, room = ROOM) => {
  const id = randomUUID();
  const card = { p_id: id, p_room_id: room, p_topic: topic };
  await ok((await api(login)).rpc('add_recall_card', card));
  return id;
};
const add = async (login: Login, card: string, kind: Kind, body: string) =>
  (await api(login)).rpc('add_recall_entry', { p_card_id: card, p_kind: kind, p_body: body });
const confirm = async (login: Login, entry: string, yes = true) =>
  (await api(login)).rpc('confirm_recall_entry', { p_entry_id: entry, p_confirm: yes });
const vote = async (login: Login, entry: string, yes = true) =>
  (await api(login)).rpc('vote_recall_entry', { p_entry_id: entry, p_vote: yes });
const hide = async (login: Login, entry: string, yes = true) =>
  (await api(login)).rpc('hide_recall_entry', { p_entry_id: entry, p_hide: yes });
const merge = async (login: Login | null, card: string, into: string) =>
  (await api(login)).rpc('merge_recall_cards', { p_card_id: card, p_into_card_id: into });
const split = async (login: Login | null, card: string) =>
  (await api(login)).rpc('split_recall_card', { p_card_id: card });

/** What a page shows on a card: text, how many confirm it, how many vote for it. */
const shown = async (card: string) =>
  (
    await ok(
      (await as('anna'))
        .from('recall_entries')
        .select('body, confirmed_by, votes')
        .eq('shown_on', card)
        .is('same_as', null)
        .not('body', 'is', null)
        .order('created_at'),
    )
  ).map(({ body, confirmed_by, votes }) => [body, confirmed_by, votes]);

test.beforeAll(async () => {
  await saveRoom(ROOM, 'offen');
  await saveRoom(OTHER_ROOM, 'zweiter');
});

test('put together, two cards are one, and taken apart they are as before', async () => {
  const [doras, bens] = [await newCard('dora', 'Aorta'), await newCard('ben', 'Stenose')];
  // Dora and Ben stand behind the same answer on both cards.
  const first = await ok(add('dora', doras, 'answer', 'Rechter Vorhof'));
  await ok(confirm('ben', first));
  const second = await ok(add('ben', bens, 'answer', 'rechter vorhof!'));
  await ok(confirm('dora', second));
  await ok(confirm('anna', second));
  await ok(vote('ben', second));
  await ok(add('ben', bens, 'answer', 'Linker Vorhof'));
  const before = [await shown(doras), await shown(bens)];
  expect(before).toEqual([
    [
      ['Aorta', 1, 0],
      ['Rechter Vorhof', 2, 0],
    ],
    [
      ['Stenose', 1, 0],
      ['rechter vorhof!', 3, 1],
      ['Linker Vorhof', 1, 0],
    ],
  ]);

  expect(await ok(merge('dora', bens, doras))).toBe(bens);
  expect([await shown(doras), await shown(bens)]).toEqual([
    [
      ['Aorta', 1, 0],
      ['Stenose', 1, 0],
      ['Rechter Vorhof', 3, 1],
      ['Linker Vorhof', 1, 0],
    ],
    [],
  ]);

  await ok(split('dora', bens));
  expect([await shown(doras), await shown(bens)]).toEqual(before);
});

test('sent again, or the other way round at the same moment, it counts once', async () => {
  for (const round of range(1, 3)) {
    const [one, two] = [await newCard('ben', 'Eins'), await newCard('dora', `Zwei ${round}`)];
    const results = await Promise.all([
      ok(merge('dora', one, two)),
      ok(merge('ben', two, one)),
      ok(merge('dora', one, two)),
    ]);
    // One of them did it, for the others there was nothing left to do.
    const [moved, ...others] = results.filter((result) => result !== null);
    expect([one, two]).toContain(moved);
    expect(others).toEqual([]);
    const together = moved === one ? two : one;
    expect(await shown(together)).toHaveLength(2);
    await Promise.all(range(1, 3).map(() => ok(split('dora', moved))));
    expect([await shown(one), await shown(two)]).toEqual([
      [['Eins', 1, 0]],
      [[`Zwei ${round}`, 1, 0]],
    ]);
  }
});

test('on cards put together everybody writes, confirms and votes as on one', async () => {
  const [doras, bens] = [await newCard('dora', 'Aorta'), await newCard('ben', 'Aorta')];
  const first = await ok(add('dora', doras, 'answer', 'Vorhof'));
  const second = await ok(add('ben', bens, 'answer', 'Vorhof'));
  const other = await ok(add('ben', bens, 'answer', 'Kammer'));
  await ok(vote('dora', first));
  await ok(vote('dora', other));
  await ok(merge('ben', bens, doras));
  // Who had voted on both counts for both, until the next vote.
  expect(await shown(doras)).toEqual([
    ['Aorta', 2, 0],
    ['Vorhof', 2, 1],
    ['Kammer', 1, 1],
  ]);
  await ok(vote('dora', other));
  expect((await shown(doras)).slice(1)).toEqual([
    ['Vorhof', 2, 0],
    ['Kammer', 1, 1],
  ]);

  // The same text is found on either card, also by a page that does not know yet.
  expect(await ok(add('anna', bens, 'answer', 'vorhof'))).toBe(first);
  expect(await ok(add('dora', doras, 'answer', 'kammer'))).toBe(other);
  await ok(confirm('dora', second));
  expect((await shown(doras))[1]).toEqual(['Vorhof', 3, 0]);
  // Taken back, it is taken back on both.
  await ok(confirm('dora', first, false));
  await ok(confirm('ben', first, false));
  expect((await shown(doras))[1]).toEqual(['Vorhof', 1, 0]);

  // Something new on the other card is shown here as well, and goes with it later.
  await ok(add('dora', bens, 'answer', 'Septum'));
  expect(await shown(doras)).toHaveLength(4);
  await ok(split('ben', bens));
  expect(await shown(bens)).toEqual([
    ['Aorta', 1, 0],
    ['Kammer', 2, 1],
    ['Septum', 1, 0],
  ]);
  expect(await shown(doras)).toEqual([
    ['Aorta', 1, 0],
    ['Vorhof', 1, 0],
  ]);
});

test('a third card comes to it, and each can be taken off again', async () => {
  const topics = ['Eins', 'Zwei', 'Drei'];
  const [one, two, three] = [
    await newCard('ben', topics[0]),
    await newCard('ben', topics[1]),
    await newCard('dora', topics[2]),
  ];
  const all = async () => {
    const cards = await Promise.all([one, two, three].map(shown));
    return cards.map((texts) => texts.map(([body]) => body));
  };
  await ok(merge('ben', three, two));
  await ok(merge('dora', two, one));
  expect(await all()).toEqual([topics, [], []]);
  // Naming a card that has been put to another means the one it is shown on.
  expect(await ok(merge('ben', three, one))).toBeNull();
  // What had been put together before stays together.
  await ok(split('ben', two));
  expect(await all()).toEqual([['Eins'], ['Zwei', 'Drei'], []]);
  await ok(merge('ben', two, one));
  // Also by somebody who has written on none of them.
  await ok(split('anna', three));
  expect(await all()).toEqual([['Eins', 'Zwei'], [], ['Drei']]);
});

test('what an admin hides is hidden on all cards put together, and stays hidden', async () => {
  const [doras, bens] = [await newCard('dora', 'Aorta'), await newCard('ben', 'Stenose')];
  const first = await ok(add('dora', doras, 'answer', 'Unsinn'));
  await ok(add('ben', bens, 'answer', 'Unsinn'));
  await ok(merge('ben', bens, doras));
  await ok(hide('dora', first));
  expect(await shown(doras)).toEqual([
    ['Aorta', 1, 0],
    ['Stenose', 1, 0],
  ]);
  const bodies = (await as('ben')).from('recall_entries').select('body').eq('kind', 'answer');
  expect(await ok(bodies.in('card_id', [doras, bens]))).toEqual([{ body: null }, { body: null }]);
  await refused('23505', add('ben', bens, 'answer', 'unsinn'));
  await ok(split('ben', bens));
  expect([await shown(doras), await shown(bens)]).toEqual([[['Aorta', 1, 0]], [['Stenose', 1, 0]]]);

  // Nobody brings it back by putting a card to it that has the same text.
  const third = await newCard('ben', 'Drei');
  await ok(add('ben', third, 'answer', 'Unsinn'));
  await ok(merge('ben', doras, third));
  expect(await shown(third)).toEqual([
    ['Aorta', 1, 0],
    ['Drei', 1, 0],
  ]);
  await ok(hide('dora', first, false));
  expect(await shown(third)).toEqual([
    ['Aorta', 1, 0],
    ['Unsinn', 2, 0],
    ['Drei', 1, 0],
  ]);

  // Hidden again, and nobody is left behind it on one of the cards: it comes back all the same.
  await ok(hide('dora', first));
  await ok(confirm('dora', first, false));
  await ok(hide('dora', first, false));
  expect((await shown(third)).map(([body, by]) => [body, by])).toContainEqual(['Unsinn', 1]);
});

test('only members, only in an open room, only within one room', async () => {
  const [one, two] = [await newCard('dora', 'Eins'), await newCard('ben', 'Zwei')];
  for (const login of ['cleo', 'emil', 'finn', null] as const) {
    await refused('42501', merge(login, one, two));
    await refused('42501', split(login, one));
  }
  await refused('42501', merge('ben', randomUUID(), one));
  await refused('22023', merge('ben', one, randomUUID()));
  await refused('22023', merge('ben', one, await newCard('ben', 'Woanders', OTHER_ROOM)));
  // With itself there is nothing to do.
  expect(await ok(merge('ben', one, one))).toBeNull();
  await ok(split('ben', one));
  expect([await shown(one), await shown(two)]).toEqual([[['Eins', 1, 0]], [['Zwei', 1, 0]]]);

  await saveRoom(CLOSING, 'zu');
  const [three, four] = [
    await newCard('dora', 'Drei', CLOSING),
    await newCard('ben', 'Vier', CLOSING),
  ];
  await ok(merge('ben', four, three));
  await saveRoom(CLOSING, 'zu', inHours(1));
  await refused('42501', split('ben', four));
  await refused('42501', merge('dora', three, four));
});

test('a card with far too much on it stays by itself, and nobody is turned away', async () => {
  const [large, other] = [await newCard('dora', 'Voll'), await newCard('dora', 'Andere')];
  for (const n of range(1, 10)) {
    await ok(add('dora', large, 'question', `${n} ${'Lang '.repeat(395)}`));
  }
  await ok(merge('dora', other, large));
  // What would be too much to move later stays with the card that shows it all.
  await ok(add('dora', other, 'question', 'Noch '.repeat(100)));
  await ok(add('dora', other, 'answer', 'Zu viel'));
  await ok(split('dora', other));
  expect(await shown(other)).toEqual([
    ['Andere', 1, 0],
    ['Noch '.repeat(100).trim(), 1, 0],
  ]);
  expect(await shown(large)).toHaveLength(12);
  await refused('22023', merge('dora', other, large));
  await refused('22023', merge('dora', large, other));
});

test('nobody learns who has put cards together, and nobody does it past the function', async () => {
  const [one, two] = [await newCard('ben', 'Eins'), await newCard('dora', 'Zwei')];
  await ok(merge('ben', one, two));
  const db = await as('anna');
  const rows = [
    ...(await ok(db.from('recall_cards').select('*').in('id', [one, two]))),
    ...(await ok(db.from('recall_entries').select('*').eq('shown_on', two))),
  ];
  expect(rows).toHaveLength(4);
  for (const { id } of [ACCOUNTS.anna, ACCOUNTS.ben, SPECIAL.dora]) {
    expect(JSON.stringify(rows)).not.toContain(id);
  }
  for (const login of ['ben', 'dora'] as const) {
    const cards = (await as(login)).from('recall_cards');
    await refused('42501', cards.update({ merged_into: null }).eq('id', one));
    const entries = (await as(login)).from('recall_entries');
    await refused('42501', entries.update({ shown_on: one }).eq('card_id', one));
  }
});

test('in the app: one puts two questions together, and another one takes them apart', async ({
  page: doras,
  browser,
}) => {
  // Two logins.
  test.setTimeout(60_000);
  const topic = `Thema ${randomUUID()}`;
  const [one, two] = [await newCard('dora', topic), await newCard('ben', `${topic}, Therapie`)];
  await ok(add('dora', one, 'answer', 'Rechter Vorhof'));
  await ok(add('ben', two, 'answer', 'rechter vorhof!'));
  const bens = await (await browser.newContext()).newPage();
  const problems = [await logIn(doras, 'dora'), await logIn(bens, 'ben')];
  const text = (page: Page, body: string) =>
    page.getByRole('region', { name: 'Antworten' }).getByRole('listitem').filter({ hasText: body });
  const put = (page: Page) =>
    page.getByRole('region', { name: 'Doppelte Fragen' }).getByRole('listitem');

  // Joined, and told by the database that it will send something from now on.
  const isLive = bens.waitForEvent('websocket').then((socket) =>
    socket.waitForEvent('framereceived', {
      predicate: ({ payload }) => String(payload).includes('Subscribed to PostgreSQL'),
      timeout: 20_000,
    }),
  );
  await bens.goto(`/recall/${ROOM}/${two}`);
  await expect(text(bens, 'rechter vorhof!')).toContainText('noch nicht bestätigt');
  await bens.getByLabel('Antwort ergänzen').fill('Linker Vorhof');
  await isLive;

  await doras.goto(`/recall/${ROOM}`);
  const marked = doras.getByRole('link', { name: topic });
  await expect(marked).toHaveCount(2);
  for (const link of await marked.all()) await expect(link).toContainText('Vielleicht doppelt');
  await marked.filter({ hasNotText: 'Therapie' }).click();
  await doras.getByRole('button', { name: 'Vergleichen' }).click();
  await doras.getByRole('radio', { name: topic }).first().click();
  await doras.getByRole('button', { name: 'Zusammenlegen', exact: true }).click();
  await expect(doras.getByText('Zusammengelegt.')).toBeVisible();
  await expect(text(doras, 'orhof')).toHaveCount(1);
  await expect(text(doras, 'Rechter Vorhof')).toContainText('2 Personen erinnern sich so');
  await expect(put(doras)).toContainText([`${topic}, Therapie`]);

  // Ben is told at once. He stays where he is, and what he has said counts as his.
  const his = text(bens, 'Rechter Vorhof');
  await expect(his).toContainText('2 Personen erinnern sich so', { timeout: 5_000 });
  await expect(his.getByRole('button', { name: 'Stand so da' })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(bens.getByLabel('Antwort ergänzen')).toHaveValue('Linker Vorhof');
  await bens.getByLabel('Antwort ergänzen').press('Enter');
  await expect(text(bens, 'Linker Vorhof')).toBeVisible();
  await expect(text(doras, 'Linker Vorhof')).toBeVisible({ timeout: 5_000 });

  // Taken apart, what he has written goes with the question he was at.
  await put(bens).getByRole('button', { name: 'Trennen' }).click();
  await expect(bens.getByText('Getrennt.')).toBeVisible();
  await expect(text(bens, 'orhof')).toHaveCount(2);
  await expect(text(bens, 'rechter vorhof!')).toContainText('noch nicht bestätigt');
  await expect(put(doras)).toHaveCount(0, { timeout: 5_000 });
  await expect(text(doras, 'orhof')).toHaveCount(1);
  expect(problems.flat()).toEqual([]);
});
