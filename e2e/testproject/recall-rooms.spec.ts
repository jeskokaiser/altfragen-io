import { randomUUID } from 'node:crypto';
import type { RealtimeChannel } from '@supabase/supabase-js';
import { expect, test, type Page } from '@playwright/test';
import {
  ACCOUNTS,
  anonymous,
  as,
  login as logIn,
  pace,
  range,
  SPECIAL,
  UNI_A,
  type Login,
} from './project';

// Writing down an exam together: the functions in `api` and the rules of the tables
// behind them, over the same HTTP interface the app will use. The accounts are
// members of University A except Cleo; Dora is its admin.
//
// Nobody may delete a room, so all runs share the same few, and every test adds
// cards of its own. Remove them with the SQL in supabase/README.md: nobody may write
// more than 2,000 texts in a room, and Anna would get there after a dozen runs.
const ROOM = '00000000-0000-4000-e000-000000000001';
const CLOSED = '00000000-0000-4000-e000-000000000002';
const HOUR = 3_600_000;
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString();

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
const room = (id: string, name: string, args: Record<string, unknown> = {}) => ({
  p_id: id,
  p_exam_name: `e2e-recall ${name}`,
  p_exam_semester: 'WS',
  p_exam_year: '2026',
  p_opens_at: inHours(-1),
  ...args,
});
const addCard = async (login: Login | null, args: Record<string, unknown> = {}) =>
  (await api(login)).rpc('add_recall_card', {
    p_id: randomUUID(),
    p_room_id: ROOM,
    p_topic: 'Aortenstenose, Auskultation',
    ...args,
  });
const newCard = async (login: Login) => {
  const id = randomUUID();
  await ok(addCard(login, { p_id: id }));
  return id;
};
type Kind = 'topic' | 'question' | 'answer' | 'number';
const add = async (login: Login | null, card: string, kind: Kind, body: string) =>
  (await api(login)).rpc('add_recall_entry', { p_card_id: card, p_kind: kind, p_body: body });
const confirm = async (login: Login | null, entry: string, yes: boolean | null = true) =>
  (await api(login)).rpc('confirm_recall_entry', { p_entry_id: entry, p_confirm: yes as boolean });
const vote = async (login: Login | null, entry: string, yes: boolean | null = true) =>
  (await api(login)).rpc('vote_recall_entry', { p_entry_id: entry, p_vote: yes as boolean });
const hide = async (login: Login | null, entry: string, yes: boolean | null = true) =>
  (await api(login)).rpc('hide_recall_entry', { p_entry_id: entry, p_hide: yes as boolean });
/** The hidden texts of a card, as this account sees them. */
const hidden = async (login: Login, card: string) =>
  (
    await ok(
      (await as(login))
        .from('recall_hidden_texts')
        .select('body, recall_entries!inner(card_id)')
        .eq('recall_entries.card_id', card),
    )
  ).map(({ body }) => body);

/** What is on a card, as this account sees it: text, how many confirm it, how many vote for it. */
const read = async (login: Login, card: string) =>
  (
    await ok(
      (await as(login))
        .from('recall_entries')
        .select('kind, body, confirmed_by, votes')
        .eq('card_id', card)
        .order('created_at'),
    )
  ).map(({ kind, body, confirmed_by, votes }) => [kind, body, confirmed_by, votes]);
const answers = async (card: string) =>
  (await read('anna', card)).filter(([kind]) => kind === 'answer').map(([, ...rest]) => rest);

test.beforeAll(async () => {
  const dora = await api('dora');
  await ok(dora.rpc('save_recall_room', room(ROOM, 'offen')));
  await ok(dora.rpc('save_recall_room', room(CLOSED, 'zu', { p_opens_at: inHours(1) })));
});

test('two people write the same at the same moment: one text, two people', async () => {
  for (const round of range(1, 10)) {
    const card = await newCard('anna');
    const [annas, bens] = await Promise.all([
      ok(add('anna', card, 'answer', `Rechter Vorhof ${round}`)),
      ok(add('ben', card, 'answer', `rechter vorhof ${round}.`)),
    ]);
    expect(annas).toBe(bens);
    const [[text, confirmedBy, votes], ...others] = await answers(card);
    expect(String(text).toLowerCase()).toContain(`rechter vorhof ${round}`);
    expect([confirmedBy, votes, others]).toEqual([2, 0, []]);
  }
});

test('many clicks at the same moment are all counted', async () => {
  for (let round = 0; round < 8; round += 1) {
    const card = await newCard('anna');
    const [first, second] = await Promise.all([
      ok(add('anna', card, 'answer', 'Erste')),
      ok(add('anna', card, 'answer', 'Zweite')),
    ]);
    // Each click once: sent again, it would repair a count that has missed one.
    await Promise.all([
      ok(confirm('ben', first)),
      ok(confirm('dora', first)),
      ok(vote('anna', first)),
      ok(vote('ben', first)),
      ok(vote('dora', second)),
    ]);
    expect((await answers(card)).sort()).toEqual([
      ['Erste', 3, 2],
      ['Zweite', 1, 1],
    ]);
    // Everybody changes their mind at once, in opposite directions.
    await Promise.all([ok(vote('anna', second)), ok(vote('ben', second)), ok(vote('dora', first))]);
    expect((await answers(card)).sort()).toEqual([
      ['Erste', 3, 1],
      ['Zweite', 1, 2],
    ]);
  }
});

test('the same click several times counts once', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  await Promise.all(range(1, 4).flatMap(() => [ok(confirm('ben', entry)), ok(vote('ben', entry))]));
  expect(await answers(card)).toEqual([['Von Anna', 2, 1]]);
  await Promise.all(range(1, 4).map(() => ok(vote('ben', entry, false))));
  expect(await answers(card)).toEqual([['Von Anna', 2, 0]]);
  const votes = (await as('ben')).from('recall_votes').select('id').eq('card_id', card);
  expect(await ok(votes)).toEqual([]);
  // Neither yes nor no is a mistake, not a no.
  await refused('22023', confirm('ben', entry, null));
  await refused('22023', vote('ben', entry, null));
  expect(await answers(card)).toEqual([['Von Anna', 2, 0]]);
});

test('two people start the same question at the same moment: both cards stay', async () => {
  const [annas, bens] = await Promise.all([newCard('anna'), newCard('ben')]);
  expect(await read('ben', annas)).toEqual([['topic', 'Aortenstenose, Auskultation', 1, 0]]);
  expect(await read('anna', bens)).toEqual([['topic', 'Aortenstenose, Auskultation', 1, 0]]);
});

test('sent again, also at the same moment, everything counts once', async () => {
  const card = { p_id: randomUUID() };
  await Promise.all(range(1, 5).map(() => ok(addCard('anna', card))));
  await Promise.all(range(1, 5).map(() => ok(add('anna', card.p_id, 'question', 'Was hört man?'))));
  expect(await read('anna', card.p_id)).toEqual([
    ['topic', 'Aortenstenose, Auskultation', 1, 0],
    ['question', 'Was hört man?', 1, 0],
  ]);
  await refused('23505', addCard('anna', { ...card, p_room_id: await otherRoom() }));
});
/** Open as well, so that only the id of the card can be the reason. */
const otherRoom = async () => {
  const id = '00000000-0000-4000-e000-000000000003';
  await ok((await api('dora')).rpc('save_recall_room', room(id, 'zweiter')));
  return id;
};

test('one knows answers 1 and 3, the other 2 and 4', async () => {
  const card = await newCard('anna');
  await Promise.all([
    ok(add('anna', card, 'answer', 'Eins')),
    ok(add('ben', card, 'answer', 'Zwei')),
    ok(add('anna', card, 'answer', 'Drei')),
    ok(add('ben', card, 'answer', 'Vier')),
  ]);
  expect((await answers(card)).sort()).toEqual([
    ['Drei', 1, 0],
    ['Eins', 1, 0],
    ['Vier', 1, 0],
    ['Zwei', 1, 0],
  ]);
});

test('what is the same text, and what is not', async () => {
  // In turns, because nobody may write that much in such a short time.
  const writers = ['anna', 'ben', 'dora'] as const;
  let turn = 0;
  const count = async (...texts: string[]) => {
    const writer = writers[(turn += 1) % writers.length];
    const card = await newCard(writer);
    for (const text of texts) await ok(add(writer, card, 'answer', text));
    return (await answers(card)).length;
  };
  const same = [
    ['Beta-Blocker', 'beta blocker', ' Betablocker.'],
    ['Faktor V (Leiden)', '„Faktor V Leiden“!'],
    ['5 µg', '5\u00a0μg', '5μg'],
    ['−5 °C', '-5 °C', '–5°C'],
    ['ÖDEM', 'O\u0308dem'],
    ['Typ 1, Typ 2', 'Typ 1 Typ 2'],
    ['Grad I-II', 'Grad I – II'],
    ['T1a-T1c', 'T1a – T1c'],
    ['HbA1c-Wert', 'HbA1c Wert'],
    ['CD45RO-T-Zelle', 'CD45RO T-Zelle'],
    ['5’-Ende', "5'-Ende"],
    ['Aortenstenose', 'Aorten\u00adstenose', 'Aorten\u200bstenose'],
  ];
  const different = [
    ['> 5 mmol/l', '< 5 mmol/l', '5 mmol/l'],
    ['1,5 mg', '15 mg', '1 5 mg', '5 mg', ',5 mg'],
    ['Na+ hoch', 'Na- hoch', 'Na hoch'],
    ['-5', '5'],
    ['1:10', '110', '1/10'],
    ['3 , 4', '34', '3,4'],
    ['2(3)', '23'],
    // Two short ones run together make a third.
    ['Stadium I-II', 'Stadium I, II', 'Stadium I II', 'Stadium III'],
    ['Segment II-IV', 'Segment II, IV', 'Segment III, V'],
    // A range is not a list.
    ['T1a-T1c', 'T1a, T1c'],
    ['Grad 2a-c', 'Grad 2a, c'],
    ['Blutgruppe A, B', 'Blutgruppe AB'],
    ['Vitamin B, 12 mg', 'Vitamin B12 mg'],
    ["5'-Ende", '5"-Ende'],
    ['10⁵', '105'],
  ];
  const counts = (groups: string[][]) => Promise.all(groups.map((texts) => count(...texts)));
  expect(await counts(same)).toEqual(same.map(() => 1));
  expect(await counts(different)).toEqual(different.map((texts) => texts.length));
});

test('the same words are different things as topic, question and answer', async () => {
  const card = await newCard('anna');
  await ok(add('anna', card, 'question', 'Aortenstenose, Auskultation'));
  await ok(add('anna', card, 'answer', 'Aortenstenose, Auskultation'));
  await ok(add('anna', card, 'number', '17'));
  await ok(add('ben', card, 'number', '18'));
  expect((await read('ben', card)).map(([kind, , confirmedBy]) => [kind, confirmedBy])).toEqual([
    ['topic', 1],
    ['question', 1],
    ['answer', 1],
    ['number', 1],
    ['number', 1],
  ]);
});

test('taken back, a text is gone, unless somebody else stands behind it', async () => {
  const card = await newCard('anna');
  const alone = await ok(add('anna', card, 'answer', 'Nur Anna'));
  await ok(vote('anna', alone));
  await ok(confirm('anna', alone, false));
  // Empty, not deleted: that is what the live view will hear of.
  expect(await answers(card)).toEqual([[null, 0, 0]]);
  await ok(confirm('anna', alone, false));
  await refused('22023', confirm('ben', alone));
  await refused('22023', vote('ben', alone));

  const confirmed = await ok(add('anna', card, 'answer', 'Auch Ben'));
  await ok(confirm('ben', confirmed));
  await ok(confirm('anna', confirmed, false));
  const voted = await ok(add('anna', card, 'answer', 'Ben stimmt dafür'));
  await ok(vote('ben', voted));
  await ok(confirm('anna', voted, false));
  expect(await answers(card)).toEqual([
    [null, 0, 0],
    ['Auch Ben', 1, 0],
    ['Ben stimmt dafür', 0, 1],
  ]);
  // Ben changes his mind, and nobody is left.
  await ok(vote('ben', confirmed));
  expect((await answers(card))[2]).toEqual([null, 0, 0]);

  // The same text later is a new one.
  expect(await ok(add('ben', card, 'answer', 'Nur Anna'))).not.toBe(alone);
});

test('who has written a text stays its author after taking it back and confirming it again', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  await ok(confirm('ben', entry));
  await ok(confirm('anna', entry, false));
  await ok(confirm('anna', entry));
  expect(await answers(card)).toEqual([['Von Anna', 2, 0]]);
  const db = await as('anna');
  const own = db.from('recall_confirmations').select('is_author, confirmed').eq('entry_id', entry);
  expect(await ok(own)).toEqual([{ is_author: true, confirmed: true }]);
});

test('nobody takes back or votes for somebody else', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  await ok(vote('anna', entry));
  await ok(confirm('ben', entry, false));
  await ok(vote('ben', entry, false));
  await ok(confirm('dora', entry, false));
  expect(await answers(card)).toEqual([['Von Anna', 1, 1]]);
});

test('hidden by an admin, a text is gone for everybody else, until it is shown again', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  await ok(confirm('ben', entry));
  await ok(vote('ben', entry));
  // Sent several times at once, it counts once.
  await Promise.all(range(1, 5).map(() => ok(hide('dora', entry))));
  for (const login of ['anna', 'ben', 'dora'] as const) {
    expect((await read(login, card))[1]).toEqual(['answer', null, 2, 1]);
  }
  expect(await hidden('dora', card)).toEqual(['Von Anna']);
  for (const login of ['anna', 'ben', 'cleo', 'emil', 'finn'] as const) {
    expect(await hidden(login, card), login).toEqual([]);
  }
  await refused('42501', anonymous.from('recall_hidden_texts').select('body').limit(1));

  // Nobody gets it back by typing, confirming or voting.
  for (const login of ['anna', 'ben', 'dora'] as const) {
    await refused('23505', add(login, card, 'answer', 'von anna!'));
    await refused('22023', confirm(login, entry));
    await refused('22023', vote(login, entry));
  }
  // It is hidden as this kind of text, on this card.
  await ok(add('anna', card, 'question', 'Von Anna'));
  await ok(add('anna', await newCard('anna'), 'answer', 'Von Anna'));

  // Somebody votes for another answer meanwhile, somebody takes theirs back.
  await ok(vote('ben', await ok(add('ben', card, 'answer', 'Andere'))));
  await ok(confirm('anna', entry, false));
  await Promise.all(range(1, 5).map(() => ok(hide('dora', entry, false))));
  expect(await answers(card)).toEqual([
    ['Von Anna', 1, 0],
    ['Andere', 1, 1],
  ]);
  expect(await hidden('dora', card)).toEqual([]);
  expect(await ok(add('anna', card, 'answer', 'von anna!'))).toBe(entry);
  expect((await answers(card))[0]).toEqual(['Von Anna', 2, 0]);
});

test('a hidden text that everybody takes back is gone for good', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  await ok(vote('ben', entry));
  await ok(hide('dora', entry));
  await ok(confirm('anna', entry, false));
  expect(await hidden('dora', card)).toEqual(['Von Anna']);
  await ok(vote('ben', entry, false));
  expect(await hidden('dora', card)).toEqual([]);
  // There is nothing left to show or to hide.
  await ok(hide('dora', entry, false));
  await ok(hide('dora', entry));
  expect(await answers(card)).toEqual([[null, 0, 0]]);
  expect(await hidden('dora', card)).toEqual([]);
});

test('hiding and typing the same at the same moment never leaves two of them', async () => {
  for (const round of range(1, 10)) {
    const card = await newCard('anna');
    const entry = await ok(add('anna', card, 'answer', `Text ${round}`));
    await Promise.all([ok(hide('dora', entry)), add('ben', card, 'answer', `text ${round}`)]);
    expect((await answers(card)).map(([body]) => body)).toEqual([null]);
    await Promise.all([
      ok(hide('dora', entry, false)),
      add('ben', card, 'answer', `text ${round}`),
    ]);
    expect((await answers(card)).map(([body]) => body)).toEqual([`Text ${round}`]);
  }
});

test('only an admin of the university hides, also in a closed room', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  for (const login of ['anna', 'ben', 'cleo', 'emil', 'finn', null] as const) {
    await refused('42501', hide(login, entry));
    await refused('42501', hide(login, entry, false));
  }
  await refused('42501', hide('dora', randomUUID()));
  await refused('22023', hide('dora', entry, null));
  expect(await answers(card)).toEqual([['Von Anna', 1, 0]]);

  const id = '00000000-0000-4000-e000-000000000006';
  const dora = await api('dora');
  await ok(dora.rpc('save_recall_room', room(id, 'zum Ausblenden')));
  const inClosed = randomUUID();
  await ok(addCard('ben', { p_id: inClosed, p_room_id: id, p_topic: 'Unsinn' }));
  const db = (await as('dora')).from('recall_entries').select('id').eq('card_id', inClosed);
  const [topic] = await ok(db);
  await ok(dora.rpc('save_recall_room', room(id, 'zum Ausblenden', { p_opens_at: inHours(1) })));
  await ok(hide('dora', topic.id));
  expect(await read('ben', inClosed)).toEqual([['topic', null, 1, 0]]);
  await ok(hide('dora', topic.id, false));
  expect(await read('ben', inClosed)).toEqual([['topic', 'Unsinn', 1, 0]]);
});

test('only an answer can be the right one', async () => {
  const card = await newCard('anna');
  const question = await ok(add('anna', card, 'question', 'Was hört man?'));
  await refused('22023', vote('anna', question));
});

test('nobody learns who wrote, confirmed or voted', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  await ok(vote('anna', entry));
  await ok(confirm('dora', entry));

  for (const login of ['anna', 'ben', 'dora'] as const) {
    const db = await as(login);
    const rows = [
      ...(await ok(db.from('recall_rooms').select('*').eq('id', ROOM))),
      ...(await ok(db.from('recall_cards').select('*').eq('id', card))),
      ...(await ok(db.from('recall_entries').select('*').eq('card_id', card))),
    ];
    expect(rows).toHaveLength(4);
    const people = [ACCOUNTS.anna.id, ACCOUNTS.ben.id, SPECIAL.dora.id];
    for (const person of people) expect(JSON.stringify(rows)).not.toContain(person);
  }
  const own = async (login: Login) => {
    const db = await as(login);
    const confirmations = db.from('recall_confirmations').select('is_author').eq('entry_id', entry);
    const votes = db.from('recall_votes').select('entry_id').eq('card_id', card);
    return [await ok(confirmations), (await ok(votes)).length];
  };
  expect(await own('anna')).toEqual([[{ is_author: true }], 1]);
  expect(await own('ben')).toEqual([[], 0]);
  expect(await own('dora')).toEqual([[{ is_author: false }], 0]);
});

test('other universities, an unconfirmed address and no login: nothing to see, nothing to write', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  for (const login of ['cleo', 'emil', 'finn', null] as const) {
    const db = login ? await as(login) : anonymous;
    for (const table of [
      'recall_rooms',
      'recall_cards',
      'recall_entries',
      'recall_confirmations',
      'recall_votes',
    ] as const) {
      const rows = db.from(table).select('id').limit(1);
      if (login) expect(await ok(rows), `${login}, ${table}`).toEqual([]);
      else await refused('42501', rows);
    }
    await refused('42501', addCard(login));
    await refused('42501', add(login, card, 'answer', 'Fremd'));
    await refused('42501', confirm(login, entry));
    await refused('42501', vote(login, entry));
    // There is nothing of theirs to take back.
    if (login) {
      await ok(confirm(login, entry, false));
      await ok(vote(login, entry, false));
    } else {
      await refused('42501', confirm(login, entry, false));
      await refused('42501', vote(login, entry, false));
    }
    await refused('42501', (await api(login)).rpc('save_recall_room', room(randomUUID(), 'fremd')));
  }
  expect(await answers(card)).toEqual([['Von Anna', 1, 0]]);
});

test('nobody writes past the functions, not even an admin', async () => {
  const card = await newCard('anna');
  const entry = await ok(add('anna', card, 'answer', 'Von Anna'));
  const rows = {
    recall_rooms: { id: randomUUID(), university_id: UNI_A, exam_name: 'x' },
    recall_cards: { id: randomUUID(), room_id: ROOM },
    recall_entries: { room_id: ROOM, card_id: card, kind: 'answer', body: 'x' },
    recall_confirmations: { entry_id: entry, user_id: ACCOUNTS.ben.id, is_author: false },
    recall_votes: { card_id: card, entry_id: entry, user_id: ACCOUNTS.ben.id },
  };
  for (const login of ['anna', 'dora'] as const) {
    const db = await as(login);
    for (const [name, row] of Object.entries(rows)) {
      const table = () => db.from(name as keyof typeof rows);
      await refused('42501', table().insert(row as never));
      await refused(
        '42501',
        table()
          .update({ id: randomUUID() } as never)
          .eq('id', entry),
      );
      await refused('42501', table().delete().eq('id', entry));
    }
    // The only one without an id of its own.
    const texts = () => db.from('recall_hidden_texts');
    await refused('42501', texts().insert({ entry_id: entry, body: 'x' }));
    await refused('42501', texts().update({ body: 'x' }).eq('entry_id', entry));
    await refused('42501', texts().delete().eq('entry_id', entry));
  }
});

test('before it opens, a room is there to see and closed for writing', async () => {
  const seen = (await as('ben')).from('recall_rooms').select('exam_name').eq('id', CLOSED);
  expect(await ok(seen)).toEqual([{ exam_name: 'e2e-recall zu' }]);
  await refused('42501', addCard('ben', { p_room_id: CLOSED }));
  await refused('42501', addCard('dora', { p_room_id: CLOSED }));

  // An admin can close it again by moving the time.
  const dora = await api('dora');
  const id = '00000000-0000-4000-e000-000000000004';
  await ok(dora.rpc('save_recall_room', room(id, 'erst offen')));
  const card = randomUUID();
  await ok(addCard('ben', { p_id: card, p_room_id: id }));
  const entry = await ok(add('ben', card, 'answer', 'Rechtzeitig'));
  await ok(vote('ben', entry));
  await ok(dora.rpc('save_recall_room', room(id, 'erst offen', { p_opens_at: inHours(1) })));
  await refused('42501', add('ben', card, 'answer', 'Zu spät'));
  await refused('42501', confirm('anna', entry));
  // What is there can still be taken back.
  await ok(vote('ben', entry, false));
  expect((await answers(card))[0]).toEqual(['Rechtzeitig', 1, 0]);
  await ok(confirm('ben', entry, false));
  expect(await read('anna', card)).toEqual([
    ['topic', 'Aortenstenose, Auskultation', 1, 0],
    ['answer', null, 0, 0],
  ]);
});

test('only an admin creates a room, one per exam', async () => {
  for (const login of ['anna', 'ben'] as const) {
    await refused('42501', (await api(login)).rpc('save_recall_room', room(ROOM, 'gekapert')));
  }
  const dora = await api('dora');
  const save = (args: ReturnType<typeof room>) => dora.rpc('save_recall_room', args);
  await refused('23505', save(room(randomUUID(), 'offen')));
  await refused('23505', save(room(randomUUID(), 'OFFEN')));
  // Sent twice at the same moment, it is one room.
  const again = room('00000000-0000-4000-e000-000000000005', 'doppelt');
  await Promise.all(range(1, 5).map(() => ok(save(again))));
  for (const wrong of [
    { p_exam_name: '  ' },
    { p_exam_semester: 'WiSe' },
    { p_exam_year: '26/27' },
  ]) {
    await refused('23514', save(room(randomUUID(), 'falsch', wrong)));
  }
  await refused('23502', save(room(randomUUID(), 'falsch', { p_opens_at: null })));
});

test('no text keeps characters that turn the direction of writing', async () => {
  const card = randomUUID();
  // Shown as "Mitralstenose, Aorta", stored as something else.
  await ok(addCard('anna', { p_id: card, p_topic: 'Mitralstenose, \u202eatroA\u202c' }));
  const marks = '\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069';
  const entry = await ok(add('anna', card, 'answer', `${marks} Aorta${marks} und Vene ${marks}`));
  expect(await ok(add('ben', card, 'answer', 'Aorta und Vene'))).toBe(entry);
  expect(await read('ben', card)).toEqual([
    ['topic', 'Mitralstenose, atroA', 1, 0],
    ['answer', 'Aorta und Vene', 2, 0],
  ]);
  await refused('22023', add('anna', card, 'answer', marks));
});

test('who may not write is turned away before the text is compared', async () => {
  // A text that says nothing: only the comparison finds that out.
  const card = await newCard('anna');
  await refused('22023', add('anna', card, 'answer', '?!'));
  await refused('42501', add('cleo', card, 'answer', '?!'));
  await refused('42501', add('anna', randomUUID(), 'answer', '?!'));
});

test('texts without sense are refused', async () => {
  const card = await newCard('anna');
  for (const [kind, body] of [
    ['answer', '  '],
    ['answer', '?!'],
    ['answer', null],
    [null, 'Text'],
    ['solution', 'Text'],
    ['topic', 'x'.repeat(201)],
    ['question', 'x'.repeat(2001)],
    ['answer', 'x'.repeat(2001)],
    ['number', '0'],
    ['number', '17a'],
    ['number', '1000'],
  ] as const) {
    await refused('22023', add('anna', card, kind as Kind, body as string));
  }
  // Comparing a text takes quadratic time with letters like these, so a long one must
  // not get that far: it would keep the database busy for a minute.
  const started = Date.now();
  await refused('22023', add('anna', card, 'answer', '\u0308\u0323'.repeat(50_000)));
  expect(Date.now() - started).toBeLessThan(5_000);
  // Refused with its topic, the card is not there either.
  const id = randomUUID();
  await refused('22023', addCard('anna', { p_id: id, p_topic: ' ' }));
  const cards = (await as('anna')).from('recall_cards').select('id').eq('id', id);
  expect(await ok(cards)).toEqual([]);
  // The longest question takes part in the comparison as well.
  await ok(add('anna', card, 'question', 'ä'.repeat(2000)));
  await ok(add('ben', card, 'question', 'Ä'.repeat(2000)));
  expect((await read('ben', card))[1].slice(2)).toEqual([2, 0]);
});

test('in the app: one starts a question, another one confirms, adds and votes', async ({
  page: annas,
  browser,
}) => {
  // Two logins.
  test.setTimeout(60_000);
  const bens = await (await browser.newContext()).newPage();
  const problems = [await logIn(annas, 'anna'), await logIn(bens, 'ben')];
  const topic = `Thema ${randomUUID()}`;
  const answer = (body: string) => annas.getByRole('listitem').filter({ hasText: body });

  await annas.goto(`/recall/${ROOM}`);
  await annas.getByLabel('Neue Frage: Worum ging es?').fill(topic);
  await annas.getByRole('button', { name: 'Frage anlegen' }).click();
  await expect(annas.getByRole('heading', { level: 1, name: topic })).toBeVisible();
  await annas.getByLabel('Antwort ergänzen').fill('Rechter Vorhof');
  await annas.keyboard.press('Enter');
  await expect(answer('Rechter Vorhof')).toContainText('noch nicht bestätigt');

  await bens.goto(`/recall/${ROOM}`);
  await bens.getByRole('link', { name: topic }).click();
  await bens.getByRole('button', { name: 'Halte ich für richtig' }).click();
  await expect(bens.getByText('1 von 1 halten das für richtig')).toBeVisible();
  // The same as Anna's, so it confirms hers.
  await bens.getByLabel('Antwort ergänzen').fill('rechter vorhof.');
  await bens.keyboard.press('Enter');
  await expect(bens.getByText('Stand schon da, du hast es bestätigt.')).toBeVisible();
  await expect(bens.getByRole('button', { name: 'Löschen' })).toHaveCount(0);

  // Anna sees it without doing anything, and what Ben has done is not shown as hers.
  await expect(answer('Rechter Vorhof')).toContainText('2 Personen erinnern sich so', {
    timeout: 15_000,
  });
  const vote = answer('Rechter Vorhof').getByRole('button', { name: 'Halte ich für richtig' });
  await expect(vote).toHaveAttribute('aria-pressed', 'false');
  await vote.click();
  await expect(answer('Rechter Vorhof')).toContainText('2 von 2 halten das für richtig');

  await annas.goto(`/recall/${CLOSED}`);
  await expect(annas.getByText('Eintragen geht gerade nicht')).toBeVisible();
  await expect(annas.getByLabel('Neue Frage: Worum ging es?')).toHaveCount(0);
  expect(problems.flat()).toEqual([]);
});

test('in the app: an admin hides a text and shows it again', async ({ page }) => {
  const card = await newCard('anna');
  await ok(add('anna', card, 'answer', 'Unsinn von Anna'));
  await ok(add('ben', card, 'answer', 'Unsinn von Anna'));
  const problems = await logIn(page, 'dora');
  const text = page.getByRole('listitem').filter({ hasText: 'Unsinn von Anna' });

  await page.goto(`/recall/${ROOM}/${card}`);
  await text.getByRole('button', { name: 'Ausblenden' }).click();
  await expect(page.getByText('Ausgeblendet. Unter')).toBeVisible();
  expect(await answers(card)).toEqual([[null, 2, 0]]);

  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(text).toContainText('Antwort zu „Aortenstenose, Auskultation“');
  await text.getByRole('button', { name: 'Wieder einblenden' }).click();
  await expect(page.getByText('Wieder eingeblendet.')).toBeVisible();
  expect(await answers(card)).toEqual([['Unsinn von Anna', 2, 0]]);
  expect(problems.flat()).toEqual([]);
});

test('in the app: a member of another university finds no room', async ({ page }) => {
  await logIn(page, 'cleo');
  await page.goto(`/recall/${ROOM}`);
  await expect(page.getByText('Diesen Raum gibt es nicht')).toBeVisible();
});

// The live view, with the real Realtime. Until it has begun to send, nothing is told.

type Change = { type: string; new: Record<string, unknown>; old: Record<string, unknown> };
/** Everything this account is told about a table from now on, or null if it is refused. */
const listen = async (login: Login | null, table: string, filter?: string) => {
  const db = login ? await as(login) : anonymous;
  const changes: Change[] = [];
  await db.realtime.setAuth();
  const channel: RealtimeChannel = db.channel(`e2e/${randomUUID()}`);
  const status = await new Promise((resolve) => {
    channel
      .on('postgres_changes', { event: '*', schema: 'public', table, filter }, (change) =>
        changes.push({ type: change.eventType, new: change.new, old: change.old }),
      )
      .on('system', {}, (message) => resolve(message.status))
      .subscribe();
  });
  return status === 'ok' ? changes : null;
};

test('members of the university are told of every change, nobody else, and never by whom', async () => {
  test.setTimeout(60_000);
  const heard = Object.fromEntries(
    await Promise.all(
      (['anna', 'cleo', 'emil', 'finn'] as const).map(async (login) => [
        login,
        await listen(login, 'recall_entries'),
      ]),
    ),
  ) as Record<Login, Change[]>;
  const withoutLogin = await listen(null, 'recall_entries');
  const card = await newCard('ben');
  const entry = await ok(add('ben', card, 'answer', 'Rechter Vorhof'));
  await ok(confirm('anna', entry));
  await ok(hide('dora', entry));

  const annas = () => heard.anna.filter((change) => change.new.card_id === card);
  await expect.poll(() => annas().length, { timeout: 10_000 }).toBe(4);
  expect(
    annas().map(({ type, new: { body, confirmed_by } }) => [type, body, confirmed_by]),
  ).toEqual([
    ['INSERT', 'Aortenstenose, Auskultation', 1],
    ['INSERT', 'Rechter Vorhof', 1],
    ['UPDATE', 'Rechter Vorhof', 2],
    ['UPDATE', null, 2],
  ]);
  // Not the text that has just been hidden either.
  expect(annas().map((change) => change.old)).toEqual([{}, {}, { id: entry }, { id: entry }]);
  expect(Object.keys(annas()[0].new).sort()).toEqual([
    'body',
    'card_id',
    'confirmed_by',
    'created_at',
    'id',
    'kind',
    'room_id',
    'same_as',
    'shown_on',
    'text_key',
    'updated_at',
    'votes',
  ]);
  expect([heard.cleo, heard.emil, heard.finn]).toEqual([[], [], []]);
  // No text without a login either.
  for (const change of withoutLogin ?? []) expect([change.new, change.old]).toEqual([{}, {}]);
});

test('nobody can listen to who has done something, or to what is hidden', async () => {
  const tables = ['recall_confirmations', 'recall_votes', 'recall_hidden_texts', 'profiles'];
  for (const table of tables) expect(await listen('dora', table), table).toBeNull();
});

test('in the app: what one writes the other one sees at once', async ({ page: annas, browser }) => {
  test.setTimeout(60_000);
  const bens = await (await browser.newContext()).newPage();
  const problems = [await logIn(annas, 'anna'), await logIn(bens, 'ben')];
  // Joined, and told by the database that it will send something from now on.
  const live = (page: Page) =>
    page.waitForEvent('websocket').then((socket) =>
      socket.waitForEvent('framereceived', {
        predicate: ({ payload }) => String(payload).includes('Subscribed to PostgreSQL'),
        timeout: 20_000,
      }),
    );
  const areLive = Promise.all([live(annas), live(bens)]);
  await Promise.all([annas.goto(`/recall/${ROOM}`), bens.goto(`/recall/${ROOM}`)]);
  await areLive;

  const atOnce = { timeout: 3_000 };
  const topic = `Thema ${randomUUID()}`;
  await annas.getByLabel('Neue Frage: Worum ging es?').fill(topic);
  await annas.getByRole('button', { name: 'Frage anlegen' }).click();
  await expect(bens.getByRole('link', { name: topic })).toBeVisible(atOnce);
  await bens.getByRole('link', { name: topic }).click();
  await expect(bens.getByRole('heading', { level: 1, name: topic })).toBeVisible();

  await annas.getByLabel('Antwort ergänzen').fill('Rechter Vorhof');
  await annas.keyboard.press('Enter');
  const text = (page: Page) => page.getByRole('listitem').filter({ hasText: 'Rechter Vorhof' });
  await expect(text(bens)).toBeVisible(atOnce);
  await text(bens).getByRole('button', { name: 'Stand so da' }).click();
  await expect(text(annas)).toContainText('2 Personen erinnern sich so', atOnce);
  await expect(text(annas).getByRole('button', { name: 'Löschen' })).toHaveCount(0);
  expect(problems.flat()).toEqual([]);
});

test.afterAll(() => {
  // The next test is the last one here, but another file can follow in the same process.
  pace.isWaitedFor = true;
});

// The last one, because Dora has to wait after it. See supabase/README.md.
test('whoever writes too fast has to wait, but takes back at any time, and nobody else waits', async () => {
  test.setTimeout(90_000);
  const card = await newCard('ben');
  const entry = await ok(add('ben', card, 'answer', 'Rechter Vorhof'));
  pace.isWaitedFor = false;
  let code: string | undefined;
  let confirmed = 0;
  const start = Date.now();
  while (!code && confirmed < 300) {
    const { error } = await confirm('dora', entry);
    if (error) code = error.code;
    else {
      confirmed += 1;
      await ok(confirm('dora', entry, false));
    }
  }
  expect(code).toBe('PT429');
  // 120 at once and one more every two seconds, less what she has done before, here and in
  // recall-merge.spec.ts and recall-comments.spec.ts. How much of that is left depends on how fast the tests are.
  expect(confirmed).toBeGreaterThan(40);
  expect(confirmed).toBeLessThanOrEqual(120 + Math.ceil((Date.now() - start) / 2_000));

  // Refused, it has changed nothing, and it stops neither her taking back nor Ben.
  expect((await answers(card))[0]).toEqual(['Rechter Vorhof', 1, 0]);
  await ok(confirm('dora', entry, false));
  await ok(vote('ben', entry));
  // It does not count either, so soon she may go on.
  const again = async () => (await confirm('dora', entry)).error;
  await expect.poll(again, { timeout: 10_000 }).toBeNull();
  expect((await answers(card))[0]).toEqual(['Rechter Vorhof', 2, 1]);
});
