import type { RecallEntry } from '@/types/RecallRoom';
import { cardTitle, mostConfirmed } from '@/utils/recallCards';

/** A question of the room that could be the one somebody is about to enter. */
export interface SimilarRecallCard {
  id: string;
  title: string;
  /** How the question went, unless that is the title already. */
  question?: string;
}

const MOST_SHOWN = 3;
/** One of two words the same is enough, one of three is not. */
const LEAST_LIKENESS = 0.35;

/**
 * Two spellings of a word become one: Ödem and Oedem, Karzinom and Carcinom, Kolon and
 * Colon. That c, k and z are one letter then does no harm, both sides are written so.
 */
const fold = (text: string) =>
  text
    .normalize('NFC')
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[cz]/g, 'k');

const rawWords = (text: string) => text.normalize('NFC').match(/[\p{L}\p{N}]+/gu) ?? [];
const split = (text: string) => rawWords(text).map(fold);

/** They say nothing about what a question is about. */
const IGNORED = new Set(
  split(`
    der die das den dem des ein eine einer eines einem einen und oder aber auch als am an auf
    aus bei beim bis durch für gegen im in ins mit nach nicht noch nur ohne über um unter vom
    von vor zu zum zur zwischen ist sind war waren wird werden wurde wurden hat haben hatte
    kann können muss soll sollte darf man sie er es ihr ihre ihren ihm ihn sich so wie wo was
    wer wann warum welche welcher welches welchen welchem dass wenn folgende folgenden
    folgender dieser diese dieses diesem diesen am ehesten frage fragen antwort aussage
    aussagen richtig falsch trifft treffen jahr jahre jahren jährige jähriger jährigen alt
    irgendwas etwas
  `),
);

/** They could stand on any card. The same one on both decides between two that fit. */
const COMMON = new Set(
  split(`
    patient patientin patienten therapie therapien behandlung diagnose diagnosen diagnostik
    symptom symptome symptomatik ursache ursachen befund befunde untersuchung erkrankung
    krankheit syndrom morbus karzinom tumor medikament medikamente nebenwirkung
    nebenwirkungen komplikation komplikationen risikofaktor risikofaktoren labor bild akut
    akute akuter akutes chronisch chronische chronischer chronisches definition mittel wahl
    erste erster nächster schritt
  `),
);

/** In capitals these are none of the ignored words "als" and "alt". */
const ABBREVIATIONS = new Set(['ALS', 'ALT']);

/** What a text is about. */
const wordsOf = (text: string) => [
  ...new Set(
    rawWords(text)
      .filter((word) => !IGNORED.has(fold(word)) || ABBREVIATIONS.has(word))
      .map(fold),
  ),
];

/** The same for two texts that differ in no word. */
const keyOf = (text: string) => split(text).join(' ');

/** Also a single letter or digit: "Hepatitis B" is not about everything with a B. */
const isCommon = (word: string) => COMMON.has(word) || word.length === 1;

/** Hypokaliämie is no typing error for Hyperkaliämie. */
const areOpposites = (a: string, b: string) =>
  (a.startsWith('hypo') && b.startsWith('hyper')) ||
  (a.startsWith('hyper') && b.startsWith('hypo'));

/** From 0, another word, to 1, the same. */
const likeness = (a: string, b: string): number => {
  if (a === b) return 1;
  if (isCommon(a) || isCommon(b)) return 0;
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  // Somebody is still typing it, or it is the first part of a compound.
  if (short.length >= 3 && long.startsWith(short)) return 0.9;
  if (short.length < 5) return 0;

  // What both begin and end with. It is all of the shorter one when that is the last part
  // of a compound (Stenose, Aortenstenose) or the other has a part in between
  // (Aortenklappenstenose).
  let start = 0;
  while (start < short.length && short[start] === long[start]) start += 1;
  let end = 0;
  while (end < short.length - start && short.at(-1 - end) === long.at(-1 - end)) end += 1;
  if (start + end === short.length) return 0.8;
  // In a long word up to two letters next to each other may be wrong.
  const isTypingError = short.length >= 8 && long.length - start - end <= 2;
  return isTypingError && !areOpposites(a, b) ? 0.8 : 0;
};

const bestLikeness = (word: string, others: string[]) =>
  others.reduce((best, other) => Math.max(best, likeness(word, other)), 0);

/** A keyword says what a question is about, its wording says much else. */
const IN_WORDING = 0.75;

/**
 * Looks for questions that are there already, by their keywords and their wording. Not by
 * their answers: the wrong ones are about something else. Reads all texts once, and then
 * says for whatever is typed which cards are most like it.
 */
export const similarCardFinder = (entries: RecallEntry[]) => {
  const byCard = new Map<string, RecallEntry[]>();
  for (const entry of entries) {
    byCard.set(entry.cardId, [...(byCard.get(entry.cardId) ?? []), entry]);
  }
  const cards = [...byCard].map(([id, texts]) => {
    const title = cardTitle(texts);
    const question = mostConfirmed(texts, 'question')[0]?.body;
    const topics = mostConfirmed(texts, 'topic').map(({ body }) => wordsOf(body));
    const keywords = topics.flat();
    return {
      shown: { id, title, question: question === title ? undefined : question },
      keys: texts.filter(({ kind }) => kind === 'topic').map(({ body }) => keyOf(body)),
      topics,
      keywords,
      words: [...keywords, ...wordsOf(question ?? '')],
      since: Math.min(...texts.map(({ createdAt }) => Date.parse(createdAt))),
    };
  });

  const weights = new Map<string, number>();
  /** A word that many cards have tells little about which one is meant. */
  const weigh = (word: string) => {
    const having = () => cards.filter(({ words }) => bestLikeness(word, words) > 0).length;
    // Kept, because this looks at every card.
    const weight = weights.get(word) ?? (isCommon(word) ? 0.1 : 1) / Math.max(1, having());
    weights.set(word, weight);
    return weight;
  };

  /** How much of what `words` say the others say, too: from 0 to 1. */
  const share = (words: string[], others: string[]) => {
    const rates = words.map((word) => bestLikeness(word, others));
    // Most cards have nothing in common with what is typed.
    if (!words.some((word, n) => rates[n] > 0 && !isCommon(word))) return 0;
    const sum = (numbers: number[]) => numbers.reduce((total, number) => total + number, 0);
    return sum(words.map((word, n) => weigh(word) * rates[n])) / sum(words.map(weigh));
  };

  return (text: string): SimilarRecallCard[] => {
    const typed = wordsOf(text);
    const key = keyOf(text);
    const found = cards
      .map(({ shown, keys, topics, keywords, words, since }) => {
        // Either way around: one of the two can say more than the other. The very same
        // keyword comes first, whatever its words are: "B-Symptomatik" has only common ones.
        const byKeyword = Math.max(
          key && keys.includes(key) ? 2 : 0,
          share(typed, keywords),
          ...topics.map((topic) => share(topic, typed)),
        );
        const likeness = Math.max(byKeyword, IN_WORDING * share(typed, words));
        return { shown, since, likeness, isKeyword: byKeyword >= LEAST_LIKENESS };
      })
      .filter(({ likeness }) => likeness >= LEAST_LIKENESS);
    // What stands in the wording of many, "Fieber" say, does not tell them apart.
    const isChance = found.filter(({ isKeyword }) => !isKeyword).length > MOST_SHOWN;

    return (
      found
        .filter(({ isKeyword }) => isKeyword || !isChance)
        // The older one of two equals, so that a new card does not push the others down.
        .sort((a, b) => b.likeness - a.likeness || a.since - b.since)
        .slice(0, MOST_SHOWN)
        .map(({ shown }) => shown)
    );
  };
};
