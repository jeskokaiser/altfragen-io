import { describe, expect, it } from 'vitest';
import type { OwnRecallComment, OwnRecallEntry, RecallEntry, RecallKind } from '@/types/RecallRoom';
import {
  cardsPutHere,
  cardTitle,
  commentsOnCard,
  currentTexts,
  groupRecallCards,
  hasMoved,
  mostConfirmed,
  ownTexts,
  questionsOf,
  textsOnCard,
  type SentRecallEntry,
} from './recallCards';

const START = Date.parse('2027-02-15T12:00:00Z');
let made = 0;
/** One text after the other, a minute apart. */
const text = (
  cardId: string,
  kind: RecallKind,
  body: string,
  numbers: Partial<RecallEntry> = {},
): RecallEntry => ({
  id: `e${(made += 1)}`,
  cardId,
  shownOn: cardId,
  sameAs: null,
  kind,
  body,
  confirmedBy: 1,
  votes: 0,
  createdAt: new Date(START + made * 60_000).toISOString(),
  updatedAt: new Date(START + made * 60_000).toISOString(),
  ...numbers,
});
const later = START + 24 * 3_600_000;

describe('currentTexts', () => {
  const read = { ...text('c', 'answer', 'Alpha'), isMine: true };
  const change = (seconds: number, changes: Partial<RecallEntry>): RecallEntry => {
    const { isMine: _, ...entry } = read;
    const updatedAt = new Date(Date.parse(read.updatedAt) + seconds * 1000).toISOString();
    return { ...entry, updatedAt, ...changes };
  };
  const current = (texts: (typeof read)[], ...sent: RecallEntry[]) =>
    currentTexts(texts, new Map(sent.map((entry) => [entry.id, entry])), (entry) => ({
      ...entry,
      isMine: false,
    }));

  it('takes the newer state of a text, and keeps what only the read knows', () => {
    const newer = change(1, { votes: 4 });
    expect(current([read], newer)).toEqual([{ ...newer, isMine: true }]);
    expect(current([read], change(-1, { votes: 4 }))).toEqual([read]);
  });

  it('leaves out what has been taken back, whoever says so', () => {
    expect(current([read], change(1, { body: '' }))).toEqual([]);
    // Sent when it was there, and read after it was gone.
    expect(current([{ ...read, body: '' }], change(-1, {}))).toEqual([]);
    // An admin shows it again.
    expect(current([{ ...read, body: '' }], change(1, {}))).toHaveLength(1);
  });

  it('adds a text that no read has brought yet, in the order of writing', () => {
    const [before, after] = [-60, 60].map((seconds) =>
      change(seconds, {
        id: `e${seconds}`,
        createdAt: new Date(Date.parse(read.createdAt) + seconds * 1000).toISOString(),
      }),
    );
    expect(current([read], after, before)).toEqual([
      { ...before, isMine: false },
      read,
      { ...after, isMine: false },
    ]);
  });
});

describe('a card that is put to another one', () => {
  const own = (entry: RecallEntry, did: Partial<OwnRecallEntry> = {}): OwnRecallEntry => ({
    ...entry,
    isAuthor: false,
    isConfirmed: false,
    isVotedFor: false,
    ...did,
  });
  const ASKED = 100;
  const read = (shownOn: string, ...entries: OwnRecallEntry[]) => ({
    askedAt: ASKED,
    cardId: 'a',
    shownOn,
    entries,
  });
  /** What Realtime sends a second after the text was as `entry` says. */
  const sent = (entry: RecallEntry, changes: Partial<RecallEntry>, receivedAt = ASKED + 1) => {
    const { id, cardId, shownOn, sameAs, kind, body, confirmedBy, votes, createdAt } = entry;
    const updatedAt = new Date(Date.parse(entry.updatedAt) + 1000).toISOString();
    const plain = { id, cardId, shownOn, sameAs, kind, body, confirmedBy, votes, createdAt };
    return { ...plain, updatedAt, receivedAt, ...changes };
  };
  const all = (...entries: SentRecallEntry[]) => new Map(entries.map((entry) => [entry.id, entry]));

  const here = own(text('a', 'topic', 'Herztöne'), { isVotedFor: true });
  const there = own(text('b', 'topic', 'Aorta'));

  it('has to be read again when a text comes, goes or stands for another one', () => {
    const card = read('a', here);
    expect(hasMoved(card, all(sent(there, { shownOn: 'a' })))).toBe(true);
    expect(hasMoved(card, all(sent(here, { shownOn: 'b' })))).toBe(true);
    expect(hasMoved(card, all(sent(here, { sameAs: there.id })))).toBe(true);
  });

  it('has to be read again when it was taken off while the read followed it', () => {
    const card = read('b', there);
    expect(hasMoved(card, all(sent(here, {})))).toBe(true);
    expect(hasMoved(card, all(sent(here, { shownOn: 'b' }, ASKED)))).toBe(false);
  });

  it('has not to be read again for anything else', () => {
    const card = read('a', here);
    expect(hasMoved(card, all())).toBe(false);
    expect(hasMoved(card, all(sent(here, { votes: 3 }), sent(there, {})))).toBe(false);
    expect(hasMoved(card, all(sent(text('a', 'answer', 'Neu'), {})))).toBe(false);
    // Older than what was read: two messages about the same text can cross a read.
    const old = { shownOn: 'b', updatedAt: here.createdAt };
    expect(hasMoved(card, all(sent(here, old)))).toBe(false);
  });

  it('believes a read more than what was sent before it, or it would read for ever', () => {
    const before = all(
      sent(here, { shownOn: 'b' }, ASKED),
      sent(there, { shownOn: 'a' }, ASKED - 1),
    );
    expect(hasMoved(read('a', here), before)).toBe(false);
    // Taken off again, which nobody has told this page.
    expect(textsOnCard(read('a', here), all(sent(there, { shownOn: 'a' }, ASKED)))).toEqual([here]);
  });

  it('shows what was sent for this card, and keeps what only the read knows', () => {
    const answer = text('a', 'answer', 'Neu');
    const texts = textsOnCard(
      read('a', here),
      all(sent(here, { votes: 3 }), sent(answer, {}), sent(there, {})),
    );
    expect(texts).toMatchObject([
      { id: here.id, votes: 3, isVotedFor: true },
      { id: answer.id, isVotedFor: false, isAuthor: false },
    ]);
  });

  it('shows a text of two cards once, with what the user has done on either', () => {
    const shown = own(text('a', 'answer', 'Alpha', { confirmedBy: 3 }), { isVotedFor: true });
    const same = own(text('b', 'answer', 'alpha', { shownOn: 'a', sameAs: shown.id }), {
      isAuthor: true,
      isConfirmed: true,
    });
    const other = own(text('b', 'answer', 'Beta', { shownOn: 'a' }));
    expect(ownTexts([shown, same, other])).toEqual([
      { ...shown, ids: [shown.id, same.id], isAuthor: true, isConfirmed: true },
      { ...other, ids: [other.id] },
    ]);
  });

  describe('its comments', () => {
    const comment = (cardId: string, body: string, isOwn = false): OwnRecallComment => {
      const { id, createdAt, updatedAt } = text(cardId, 'answer', body);
      return { id, cardId, body, createdAt, updatedAt, isOwn };
    };
    const sentComment = (
      { isOwn: _, ...said }: OwnRecallComment,
      body = said.body,
      receivedAt = ASKED + 1,
    ) => {
      const updatedAt = new Date(Date.parse(said.updatedAt) + 1000).toISOString();
      return { ...said, body, updatedAt, receivedAt };
    };
    // The one that is open has been put to `a`, and so has `b`.
    const card = (...comments: OwnRecallComment[]) => ({
      ...read('a', here, own(text('b', 'answer', 'Alpha', { shownOn: 'a' }))),
      cardId: 'c',
      comments,
    });
    const bodies = (comments: OwnRecallComment[], ...sentOnes: ReturnType<typeof sentComment>[]) =>
      commentsOnCard(card(...comments), new Map(sentOnes.map((one) => [one.id, one]))).map(
        ({ body, isOwn }) => [body, isOwn],
      );

    it('are those of all cards that are together, in the order of writing', () => {
      const [first, second, third, elsewhere] = [
        comment('b', 'B?'),
        comment('a', 'Eher die Aorta', true),
        comment('c', 'Laut Skript nicht'),
        comment('x', 'Fremd'),
      ];
      expect(
        bodies([second], sentComment(third), sentComment(first), sentComment(elsewhere)),
      ).toEqual([
        ['B?', false],
        ['Eher die Aorta', true],
        ['Laut Skript nicht', false],
      ]);
    });

    it('are not those of a card that was taken off and has left an empty text here', () => {
      const left = own(text('d', 'answer', '', { shownOn: 'a' }));
      const read = { ...card(), entries: [here, left] };
      const elsewhere = sentComment(comment('d', 'Zu einer anderen Frage'));
      expect(commentsOnCard(read, new Map([[elsewhere.id, elsewhere]]))).toEqual([]);
    });

    it('go away when they are taken back, and come again when an admin shows them', () => {
      const said = comment('a', 'Unsinn', true);
      expect(bodies([said], sentComment(said, ''))).toEqual([]);
      expect(bodies([{ ...said, body: '' }], sentComment(said))).toEqual([['Unsinn', true]]);
      expect(bodies([{ ...said, body: '' }])).toEqual([]);
    });

    it('do not stay after their card was taken off, which a later read knows', () => {
      const left = comment('b', 'Zu einer anderen Frage');
      expect(bodies([], sentComment(left, left.body, ASKED))).toEqual([]);
      expect(bodies([], sentComment(left))).toHaveLength(1);
    });
  });

  it('is named by what was written on it, also if the other one has all of that', () => {
    const topic = text('a', 'topic', 'Herztöne');
    const moved = [
      text('b', 'topic', 'herztöne', { shownOn: 'a', sameAs: topic.id }),
      text('c', 'question', 'Was hört man?', { shownOn: 'a' }),
    ];
    expect(cardsPutHere([topic, ...moved])).toEqual([
      { id: 'b', title: 'herztöne' },
      { id: 'c', title: 'Was hört man?' },
    ]);
    expect(cardsPutHere([topic])).toEqual([]);
    // Opened by its old link the other one is the one that stays.
    expect(cardsPutHere([text('b', 'topic', 'x', { shownOn: 'a' }), topic])).toEqual([
      { id: 'b', title: 'x' },
    ]);
  });

  it('is not named by a text that an admin has hidden on the other card', () => {
    // The hidden one itself is empty, so it is not among the texts.
    const hidden = text('b', 'topic', 'Unsinn', { shownOn: 'a', sameAs: 'hidden' });
    const answer = text('b', 'answer', 'Alpha', { shownOn: 'a' });
    expect(cardsPutHere([text('a', 'question', 'Was?'), hidden, answer])).toEqual([
      { id: 'b', title: 'Ohne Stichwort' },
    ]);
  });

  it('is one question in the list, and each text counts once', () => {
    const topic = text('a', 'topic', 'Herztöne');
    const alpha = text('a', 'answer', 'Alpha');
    const cards = groupRecallCards(
      [
        topic,
        alpha,
        text('b', 'topic', 'herztöne', { shownOn: 'a', sameAs: topic.id }),
        text('b', 'answer', 'Alpha', { shownOn: 'a', sameAs: alpha.id }),
        text('b', 'answer', 'Beta', { shownOn: 'a' }),
        text('c', 'topic', 'Andere'),
      ],
      later,
    );
    expect(cards).toMatchObject([
      { id: 'c', cardIds: ['c'] },
      { id: 'a', cardIds: ['a', 'b'], title: 'Herztöne' },
    ]);
    expect(cards[1].gaps).toContain('2 von 5 Antworten');
  });
});

describe('questionsOf', () => {
  const takenOver = [
    { id: 'c1', questionId: 'q1' },
    { id: 'c2', questionId: 'q1' },
    { id: 'c3', questionId: 'q3' },
    { id: 'c4', questionId: null },
  ];

  it('knows none of a card that can still become one, and while it is not known', () => {
    expect(questionsOf(['c5'], takenOver)).toBeUndefined();
    expect(questionsOf(['c1'])).toBeUndefined();
  });

  it('says that the question has been deleted', () => {
    expect(questionsOf(['c4'], takenOver)).toEqual([]);
  });

  it('finds that of any card shown there, one question once and two apart', () => {
    expect(questionsOf(['c5', 'c1'], takenOver)).toEqual(['q1']);
    expect(questionsOf(['c1', 'c2', 'c3', 'c4'], takenOver)).toEqual(['q1', 'q3']);
  });
});

describe('mostConfirmed', () => {
  it('puts the text of the most people first, and the older one of two equals', () => {
    const [older, newer, favourite] = [
      text('c', 'question', 'Älter'),
      text('c', 'question', 'Neuer'),
      text('c', 'question', 'Von dreien', { confirmedBy: 3 }),
    ];
    const answer = text('c', 'answer', 'Antwort', { confirmedBy: 9 });
    expect(mostConfirmed([newer, answer, favourite, older], 'question')).toEqual([
      favourite,
      older,
      newer,
    ]);
  });
});

describe('cardTitle', () => {
  it('falls back to the question, and then says that there is no keyword', () => {
    const topic = text('c', 'topic', 'Herztöne');
    const question = text('c', 'question', 'Was hört man?');
    expect(cardTitle([question, topic])).toBe('Herztöne');
    expect(cardTitle([question])).toBe('Was hört man?');
    expect(cardTitle([text('c', 'answer', 'Alpha')])).toBe('Ohne Stichwort');
  });
});

describe('groupRecallCards', () => {
  const answers = (cardId: string, count: number, numbers?: Partial<RecallEntry>) =>
    Array.from({ length: count }, (_, n) => text(cardId, 'answer', `Antwort ${n}`, numbers));

  it('makes one card of the texts that belong together, the newest card first', () => {
    const entries = [
      text('a', 'topic', 'Erste'),
      text('b', 'topic', 'Zweite'),
      text('a', 'number', '12'),
    ];
    const cards = groupRecallCards(entries, later);
    expect(cards.map(({ id, title, number }) => [id, title, number])).toEqual([
      ['b', 'Zweite', undefined],
      ['a', 'Erste', '12'],
    ]);
  });

  it('says what is missing', () => {
    const gaps = (entries: RecallEntry[]) => groupRecallCards(entries, later)[0].gaps;
    const topic = text('a', 'topic', 'Thema');
    const question = text('a', 'question', 'Frage?', { confirmedBy: 2 });

    expect(gaps([topic])).toEqual(['Fragetext fehlt', '0 von 5 Antworten']);
    expect(gaps([topic, question, ...answers('a', 4)])).toEqual([
      '4 von 5 Antworten',
      'Lösung offen',
    ]);
    expect(gaps([topic, question, ...answers('a', 5, { votes: 1 })])).toEqual([]);
    expect(gaps([topic, question, ...answers('a', 6, { votes: 1 })])).toEqual([]);
    expect(
      gaps([topic, { ...question, confirmedBy: 1 }, ...answers('a', 5, { votes: 1 })]),
    ).toEqual(['Noch nicht bestätigt']);
  });

  it('says of a new card with only a keyword that somebody is writing', () => {
    const topic = text('a', 'topic', 'Thema');
    const at = (minutes: number) => Date.parse(topic.createdAt) + minutes * 60_000;
    const isBeingWritten = (entries: RecallEntry[], now: number) =>
      groupRecallCards(entries, now)[0].isBeingWritten;

    expect(isBeingWritten([topic], at(2))).toBe(true);
    expect(isBeingWritten([topic], at(4))).toBe(false);
    expect(isBeingWritten([topic, text('a', 'answer', 'Alpha')], at(2))).toBe(false);
  });
});
