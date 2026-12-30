import { describe, expect, it } from 'vitest';
import type { RecallEntry, RecallKind } from '@/types/RecallRoom';
import { cardTitle, currentTexts, groupRecallCards, mostConfirmed } from './recallCards';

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
