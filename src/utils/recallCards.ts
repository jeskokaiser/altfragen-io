import type { RecallEntry, RecallKind, RecallRoom } from '@/types/RecallRoom';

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

/** The winter term goes over two years: "WS 2026/27", but "SS 2026". */
export const semesterLabel = ({ examSemester, examYear }: RecallRoom) =>
  examSemester === 'WS'
    ? `WS ${examYear}/${String((Number(examYear) + 1) % 100).padStart(2, '0')}`
    : `${examSemester} ${examYear}`;

const byAge = (a: RecallEntry, b: RecallEntry) => Date.parse(a.createdAt) - Date.parse(b.createdAt);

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
