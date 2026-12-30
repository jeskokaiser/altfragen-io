import type { RecallEntry, RecallKind } from '@/types/RecallRoom';

/** An exam question here has five options, A to E. */
export const ANSWERS_PER_QUESTION = 5;

/** So long after its start a card with only a keyword counts as being written right now. */
const BEING_WRITTEN_MS = 3 * 60_000;

/** One question of the exam as the list of a room shows it. */
export interface RecallCard {
  id: string;
  title: string;
  number?: string;
  /** What is still missing, in words. Empty: complete. */
  gaps: string[];
  isBeingWritten: boolean;
  createdAt: string;
}

const byAge = (a: RecallEntry, b: RecallEntry) => Date.parse(a.createdAt) - Date.parse(b.createdAt);

/**
 * The texts as they are now, oldest first: what was read, brought up to date with what
 * was `sent` since. A read can be the newer one of the two, when it was asked for later.
 * `asOwn` says what this user has done with a text that no read has brought yet.
 */
export const currentTexts = <Entry extends RecallEntry>(
  read: Entry[],
  sent: ReadonlyMap<string, RecallEntry>,
  asOwn: (entry: RecallEntry) => Entry,
): Entry[] => {
  const readIds = new Set(read.map(({ id }) => id));
  return [
    ...read.map((entry) => {
      const now = sent.get(entry.id);
      const isNewer = now && Date.parse(now.updatedAt) > Date.parse(entry.updatedAt);
      return isNewer ? { ...entry, ...now } : entry;
    }),
    ...[...sent.values()].filter(({ id }) => !readIds.has(id)).map(asOwn),
  ]
    .filter(({ body }) => body !== '')
    .sort((a, b) => byAge(a, b) || (a.id < b.id ? -1 : 1));
};

/** The texts of a kind, the one most people confirm first, then the older one. */
export const mostConfirmed = <Entry extends RecallEntry>(
  entries: Entry[],
  kind: RecallKind,
): Entry[] =>
  entries
    .filter((entry) => entry.kind === kind)
    .sort((a, b) => b.confirmedBy - a.confirmedBy || byAge(a, b));

/** What to call a card. Its keyword can have been taken back. */
export const cardTitle = (entries: RecallEntry[]) =>
  (mostConfirmed(entries, 'topic')[0] ?? mostConfirmed(entries, 'question')[0])?.body ??
  'Ohne Stichwort';

const gapsOf = (entries: RecallEntry[]): string[] => {
  const [question] = mostConfirmed(entries, 'question');
  const answers = entries.filter((entry) => entry.kind === 'answer');
  return [
    !question && 'Fragetext fehlt',
    answers.length < ANSWERS_PER_QUESTION &&
      `${answers.length} von ${ANSWERS_PER_QUESTION} Antworten`,
    answers.length > 0 && !answers.some((answer) => answer.votes > 0) && 'Lösung offen',
    question && question.confirmedBy < 2 && 'Noch nicht bestätigt',
  ].filter((gap): gap is string => Boolean(gap));
};

/** The cards of a room from all its texts, the newest first. */
export const groupRecallCards = (entries: RecallEntry[], now: number): RecallCard[] => {
  const byCard = new Map<string, RecallEntry[]>();
  for (const entry of entries) {
    byCard.set(entry.cardId, [...(byCard.get(entry.cardId) ?? []), entry]);
  }
  return [...byCard]
    .map(([id, texts]) => {
      const [{ createdAt }] = [...texts].sort(byAge);
      return {
        id,
        title: cardTitle(texts),
        number: mostConfirmed(texts, 'number')[0]?.body,
        gaps: gapsOf(texts),
        isBeingWritten:
          texts.every((entry) => entry.kind === 'topic') &&
          now - Date.parse(createdAt) < BEING_WRITTEN_MS,
        createdAt,
      };
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
};
