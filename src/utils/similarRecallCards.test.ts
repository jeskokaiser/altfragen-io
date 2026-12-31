import { describe, expect, it } from 'vitest';
import type { RecallEntry, RecallKind } from '@/types/RecallRoom';
import {
  cardsWithDouble,
  doublesOfCard,
  otherRecallCards,
  similarCardFinder,
} from './similarRecallCards';

const START = Date.parse('2027-02-15T12:00:00Z');
let made = 0;
/** One text after the other, a minute apart. Only with what the finder reads. */
const text = (cardId: string, kind: RecallKind, body: string, confirmedBy = 1) =>
  ({
    id: `e${(made += 1)}`,
    cardId,
    shownOn: cardId,
    kind,
    body,
    confirmedBy,
    createdAt: new Date(START + made * 60_000).toISOString(),
  }) as RecallEntry;

/** A room with one card for each of these keywords, in this order. */
const roomOf = (...topics: string[]) => topics.map((topic) => text(topic, 'topic', topic));
const suggested = (entries: RecallEntry[], typed: string) =>
  similarCardFinder(entries)(typed).map(({ title }) => title);

describe('similarCardFinder', () => {
  const room = roomOf(
    'Aortenstenose, Auskultation',
    'Mitralklappeninsuffizienz',
    'Pankreatitis, Lipase',
    'Pneumonie, Erreger',
    'Hepatitis B Serologie',
    'Hepatitis C Übertragung',
    'Kolonkarzinom',
    'Mammakarzinom',
    'Ösophagusvarizen',
    'Diabetes Typ 2, Therapie',
    'Asthma Therapie',
    'Morbus Crohn',
    'EKG bei Hyperkaliämie',
    'Masern',
    'Abszess',
    'Fieber',
    'ALS',
    'Hyperkalzämie',
    'Polyneuropathie',
    'Thrombozytopenie',
    'B-Symptomatik',
  );

  it.each([
    ['while it is still being typed', 'Aort', ['Aortenstenose, Auskultation']],
    ['with other words around it', 'Geräusch bei Aortenstenose', ['Aortenstenose, Auskultation']],
    ['all of a keyword in a long sentence', 'Kind im Urlaub mit Masern angesteckt', ['Masern']],
    ['the last part of a compound', 'Stenose', ['Aortenstenose, Auskultation']],
    ['a compound with a part more', 'Aortenklappenstenose', ['Aortenstenose, Auskultation']],
    ['two letters the wrong way round', 'Penumonie', ['Pneumonie, Erreger']],
    ['a letter missing', 'pankratitis', ['Pankreatitis, Lipase']],
    ['the Latin spelling', 'Coloncarcinom', ['Kolonkarzinom']],
    ['an abbreviation that is written like "als"', 'ALS, Verlauf', ['ALS']],
    ['the same alone and in small letters', 'als', ['ALS']],
    [
      'the very same keyword, though it could stand on any card',
      'B-Symptomatik',
      ['B-Symptomatik'],
    ],
    ['an umlaut in two letters', 'Oesophagus', ['Ösophagusvarizen']],
    ['an umlaut in two characters', 'O\u0308sophagus', ['Ösophagusvarizen']],
    [
      'the one that says more first',
      'Hepatitis C',
      ['Hepatitis C Übertragung', 'Hepatitis B Serologie'],
    ],
  ])('finds a question by its keyword: %s', (_, typed, expected) => {
    expect(suggested(room, typed)).toEqual(expected);
  });

  it.each([
    ['nothing typed', ''],
    ['a single letter', 'A'],
    ['another disease that ends the same', 'Mitralstenose'],
    ['another organ', 'Prostatakarzinom'],
    ['a word that could stand on any card', 'Therapie'],
    ['the same while it is still being typed', 'Therap'],
    ['another disease with the same word before it', 'Morbus Bechterew'],
    ['a short word that is only similar', 'EEG'],
    ['a letter that is the same', 'Vitamin B'],
    ['a short word with two letters changed', 'Leber'],
    ['the opposite', 'Hypokalzämie'],
    ['a long word that begins and ends the same', 'Polyurie'],
    ['another one of these', 'Thrombose'],
    ['a sentence with "als" in it', 'Was kommt als Nächstes'],
    ['a short word whose letters are at both ends of another', 'ASS'],
  ])('suggests nothing: %s', (_, typed) => {
    expect(suggested(room, typed)).toEqual([]);
  });

  it('finds it by a wording as well and shows that, after those with the keyword', () => {
    const entries = [
      text('heart', 'topic', 'Herzgeräusch'),
      text('heart', 'question', 'Welche Ursache hat eine Aortenstenose im Alter?'),
      text('heart', 'question', 'Was hört man bei einer Aortenstenose?', 3),
      ...roomOf('Aortenstenose'),
    ];
    expect(similarCardFinder(entries)('Aortenstenose')).toEqual([
      { id: 'Aortenstenose', title: 'Aortenstenose' },
      { id: 'heart', title: 'Herzgeräusch', question: 'Was hört man bei einer Aortenstenose?' },
    ]);
  });

  it('does not say the wording twice when it is the title already', () => {
    const [found] = similarCardFinder([text('c', 'question', 'Was ist Gicht?')])('Gicht');
    expect(found).toEqual({ id: 'c', title: 'Was ist Gicht?' });
  });

  it('does not look at the answers, most of which are about something else', () => {
    const entries = [...roomOf('Herzgeräusch'), text('Herzgeräusch', 'answer', 'Aortenstenose')];
    expect(suggested(entries, 'Aortenstenose')).toEqual([]);
  });

  it('says nothing when a word stands in the wording of many', () => {
    const entries = ['Gicht', 'Masern', 'Sepsis', 'Malaria'].flatMap((topic) => [
      ...roomOf(topic),
      text(topic, 'question', 'Ein Mann kommt mit Fieber. Was tun Sie?'),
    ]);
    expect(suggested(entries, 'Fieber')).toEqual([]);
    expect(suggested(entries.slice(2), 'Fieber')).toEqual(['Masern', 'Sepsis', 'Malaria']);
    expect(suggested([...entries, ...roomOf('Fieberkurve')], 'Fieber')).toEqual(['Fieberkurve']);
  });

  it('puts the very same keyword first, also when others are older', () => {
    const entries = roomOf('Gicht, Therapie', 'Gicht, Kristalle', 'Gicht, Harnsäure', 'Gicht');
    expect(suggested(entries, 'gicht')[0]).toBe('Gicht');
  });

  it('takes no word in capitals for an abbreviation because of them', () => {
    const entries = [
      ...roomOf('Heparin'),
      text('Heparin', 'question', 'Welche Aussage zu Heparin trifft NICHT zu?'),
    ];
    expect(suggested(entries, 'Gicht, was NICHT')).toEqual([]);
  });

  it('shows three at most, and a new one does not push the others down', () => {
    const entries = roomOf('Gicht 1', 'Gicht 2', 'Gicht 3', 'Gicht 4');
    expect(suggested(entries, 'Gicht')).toEqual(['Gicht 1', 'Gicht 2', 'Gicht 3']);
  });

  it('keeps up with typing in a full room', () => {
    // As the search looks again at every letter. Once every card weighed anew, 100 times this.
    const wording = Array.from({ length: 60 }, (_, n) => `Wort${n}lang`).join(' ');
    const entries = Array.from({ length: 120 }, (_, n) => [
      text(`c${n}`, 'topic', `Gicht${n} Anfall${n}`),
      text(`c${n}`, 'question', wording),
    ]).flat();
    const find = similarCardFinder(entries);
    const began = performance.now();
    find(wording.slice(0, 200));
    expect(performance.now() - began).toBeLessThan(500);
  });

  it('counts a word that many cards have less than one that few have', () => {
    const entries = roomOf('EKG, Kammerflimmern', 'EKG, Hypokaliämie', 'EKG, AV-Block', 'Herztod');
    expect(suggested(entries, 'EKG bei Kammerflimmern')).toEqual(['EKG, Kammerflimmern']);
  });
});

describe('questions that are maybe there twice', () => {
  /** Two cards by keyword and wording, and whether each is found to be the other one. */
  const areDouble = (a: [string, string?], b: [string, string?]) => {
    const card = (id: string, [topic, question]: [string, string?]) => [
      text(id, 'topic', topic),
      ...(question ? [text(id, 'question', question)] : []),
    ];
    const entries = [...card('a', a), ...card('b', b)];
    const isMarked = cardsWithDouble(entries).size === 2;
    // The list and each of the two say the same, or people would wonder.
    const found = ['a', 'b'].map((id) => doublesOfCard(entries, id).length === 1);
    expect(found).toEqual([isMarked, isMarked]);
    return isMarked;
  };

  it.each<[string, [string, string?], [string, string?]]>([
    ['the same keyword', ['Aortenstenose'], ['aortenstenose']],
    ['the same keyword, though it could stand on any card', ['Therapie'], ['Therapie']],
    ['one says more', ['Aortenstenose'], ['Aortenstenose, Auskultation']],
    ['another spelling', ['Colonkarzinom'], ['Kolonkarzinom, Staging']],
    ['only one has its wording', ['Pankreatitis'], ['Pankreatitis', 'Welcher Wert ist erhöht?']],
    [
      'the wordings agree roughly',
      ['Aortenstenose', 'Was hört man bei der Auskultation der Aortenstenose?'],
      ['Aortenstenose, Geräusch', 'Welcher Befund bei Auskultation passt zur Aortenstenose?'],
    ],
    [
      'other keywords, but nearly the same wording',
      ['Herzinfarkt', 'Welches Enzym steigt bei Thoraxschmerz zuerst an?'],
      ['Myokardinfarkt', 'Thoraxschmerz seit einer Stunde, welches Enzym steigt als erstes an?'],
    ],
  ])('says so: %s', (_, a, b) => {
    expect(areDouble(a, b)).toBe(true);
  });

  it.each<[string, [string, string?], [string, string?]]>([
    ['each says something else', ['Aortenstenose, Therapie'], ['Aortenstenose, Ursache']],
    ['one letter tells them apart', ['Hepatitis B'], ['Hepatitis C']],
    ['only a common word in common', ['Therapie'], ['Asthma Therapie']],
    ['opposites', ['Hyperkaliämie'], ['Hypokaliämie']],
    ['only look alike', ['Hyperkaliämie'], ['Hyperkalzämie']],
    ['only look alike, in two words', ['Nephritisches Syndrom'], ['Nephrotisches Syndrom']],
    ['one is in the other', ['Agonist'], ['Antagonist']],
    [
      'the same keyword, but another question',
      ['Diabetes', 'Welches Medikament senkt das Gewicht?'],
      ['Diabetes', 'Welche Antikörper findet man beim Typ 1?'],
    ],
    [
      'the wordings share only the frame of a question',
      ['Gicht', 'Ein 50-jähriger Patient kommt mit Schmerzen im Zeh in die Notaufnahme.'],
      ['Appendizitis', 'Eine 20-jährige Patientin kommt mit Schmerzen im Unterbauch.'],
    ],
    ['no keyword on either', ['', 'Was?'], ['', 'Wer?']],
  ])('does not say so: %s', (_, a, b) => {
    expect(areDouble(a, b)).toBe(false);
  });

  it('knows cards that are together already as one', () => {
    const entries = [
      text('a', 'topic', 'Aortenstenose'),
      { ...text('b', 'topic', 'Aortenstenose'), shownOn: 'a', sameAs: 'e' },
    ];
    expect(doublesOfCard(entries, 'a')).toEqual([]);
    expect(doublesOfCard(entries, 'b')).toEqual([]);
    expect(cardsWithDouble(entries).size).toBe(0);
  });
});

describe('otherRecallCards', () => {
  it('has all others with their texts, the most likely ones first', () => {
    const others = otherRecallCards(
      [
        text('a', 'topic', 'Aortenstenose, Therapie'),
        text('b', 'topic', 'Masern'),
        text('c', 'topic', 'Aortenstenose, Ursache'),
        text('d', 'topic', 'Aortenstenose'),
        text('d', 'question', 'Was tut man?'),
        text('d', 'answer', 'TAVI'),
        text('d', 'number', '12'),
        text('e', 'topic', 'Gicht'),
      ],
      'a',
    );
    expect(others.map(({ id, isMaybeDouble }) => [id, isMaybeDouble])).toEqual([
      ['d', true],
      ['c', false],
      ['e', false],
      ['b', false],
    ]);
    expect(others[0]).toMatchObject({
      title: 'Aortenstenose',
      question: 'Was tut man?',
      answers: ['TAVI'],
      number: '12',
      size: 1,
    });
  });
});
