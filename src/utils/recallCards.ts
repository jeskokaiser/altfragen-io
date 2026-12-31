import type {
  OwnRecallComment,
  OwnRecallEntry,
  RecallComment,
  RecallEntry,
  RecallImageKind,
  RecallKind,
  ShownRecallText,
  TakenOverRecallCard,
} from '@/types/RecallRoom';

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
  /** All cards that have been put together here, itself included. */
  cardIds: string[];
}

/** What Realtime has sent, and when: on the clock of `ReadRecallCard.askedAt`. */
export interface SentRecallEntry extends RecallEntry {
  receivedAt: number;
}

/** The same for a comment. */
export interface SentRecallComment extends RecallComment {
  receivedAt: number;
}

/** What a read of one card has brought. */
export interface ReadRecallCard {
  /** Before the read went out, so it knows everything that was sent before. */
  askedAt: number;
  /** The card that was asked for. */
  cardId: string;
  /** The card that shows the texts, see `loadRecallCard`. */
  shownOn: string;
  entries: OwnRecallEntry[];
}

/** The comments it has brought with it. */
export interface ReadRecallComments extends ReadRecallCard {
  comments: OwnRecallComment[];
}

export const RECALL_IMAGE_KINDS: RecallImageKind[] = ['question_image', 'solution_image'];

export const isRecallImage = (kind: string): kind is RecallImageKind =>
  RECALL_IMAGE_KINDS.some((imageKind) => imageKind === kind);

/** An entry or a comment. */
type RecallText = Pick<RecallEntry, 'id' | 'body' | 'createdAt' | 'updatedAt'>;

const byAge = (a: RecallText, b: RecallText) => Date.parse(a.createdAt) - Date.parse(b.createdAt);

const isNewer = (a: RecallText, b: RecallText) => Date.parse(a.updatedAt) > Date.parse(b.updatedAt);

/**
 * The texts as they are now, oldest first: what was read, brought up to date with what
 * was `sent` since. A read can be the newer one of the two, when it was asked for later.
 * `asOwn` says what this user has done with a text that no read has brought yet.
 */
export const currentTexts = <Own extends RecallText, Sent extends RecallText>(
  read: Own[],
  sent: ReadonlyMap<string, Sent>,
  asOwn: (text: Sent) => Own,
): Own[] => {
  const readIds = new Set(read.map(({ id }) => id));
  return [
    ...read.map((entry) => {
      const now = sent.get(entry.id);
      return now && isNewer(now, entry) ? { ...entry, ...now } : entry;
    }),
    ...[...sent.values()].filter(({ id }) => !readIds.has(id)).map(asOwn),
  ]
    .filter(({ body }) => body !== '')
    .sort((a, b) => byAge(a, b) || (a.id < b.id ? -1 : 1));
};

/**
 * Whether cards have been put together or taken apart since a card was read, so that it
 * has other texts by now. Who has done what is not sent, and nor are the texts of a card
 * that this one has been put to: only another read knows how the card looks.
 */
export const hasMoved = (
  { askedAt, cardId, shownOn, entries }: ReadRecallCard,
  sent: ReadonlyMap<string, SentRecallEntry>,
) => {
  const read = new Map(entries.map((entry) => [entry.id, entry]));
  return [...sent.values()].some((now) => {
    const before = read.get(now.id);
    if (now.receivedAt <= askedAt || (before && !isNewer(now, before))) return false;
    // Taken apart while the read was on its way from this card to the one that shows it.
    if (now.cardId === cardId && now.shownOn !== shownOn) return true;
    return before
      ? now.shownOn !== before.shownOn || now.sameAs !== before.sameAs
      : now.shownOn === shownOn && now.cardId !== shownOn;
  });
};

/**
 * All texts on the card that was read as they are now, also those that another one shows.
 * Not for a card that `hasMoved`.
 */
export const textsOnCard = (
  { askedAt, shownOn, entries }: ReadRecallCard,
  sent: ReadonlyMap<string, SentRecallEntry>,
): OwnRecallEntry[] => {
  const read = new Set(entries.map(({ id }) => id));
  const onCard = [...sent].filter(
    // One the read has not brought although it was sent before is on another card by now.
    ([id, now]) => read.has(id) || (now.shownOn === shownOn && now.receivedAt > askedAt),
  );
  const nothingOwn = { isAuthor: false, isConfirmed: false, isVotedFor: false };
  return currentTexts(entries, new Map(onCard), (entry) => ({ ...entry, ...nothingOwn }));
};

/**
 * The comments on the card that was read, and on all put together with it, as they are now.
 * Not for a card that `hasMoved`.
 */
export const commentsOnCard = (
  { askedAt, cardId, shownOn, entries, comments }: ReadRecallComments,
  sent: ReadonlyMap<string, SentRecallComment>,
): OwnRecallComment[] => {
  const read = new Set(comments.map(({ id }) => id));
  // Unlike a text, a comment does not say which card shows it. An empty text does not help:
  // it stays here when its card is taken off. What is said on a card with nothing else on
  // it comes with the next read.
  const texts = entries.filter(({ body }) => body !== '');
  const cards = new Set([cardId, shownOn, ...[...texts, ...comments].map((one) => one.cardId)]);
  const onCard = [...sent].filter(
    ([id, now]) => read.has(id) || (cards.has(now.cardId) && now.receivedAt > askedAt),
  );
  return currentTexts(comments, new Map(onCard), (comment) => ({ ...comment, isOwn: false }));
};

/**
 * Each text of a card once. What the user has done with it on any of the cards that have
 * been put together counts, as it does in the numbers.
 */
export const ownTexts = (entries: OwnRecallEntry[]): ShownRecallText[] =>
  entries
    .filter((entry) => !entry.sameAs)
    .map((entry) => {
      const all = [entry, ...entries.filter(({ sameAs }) => sameAs === entry.id)];
      return {
        ...entry,
        ids: all.map(({ id }) => id),
        isAuthor: all.some(({ isAuthor }) => isAuthor),
        isConfirmed: all.some(({ isConfirmed }) => isConfirmed),
        isVotedFor: all.some(({ isVotedFor }) => isVotedFor),
      };
    });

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

const groupBy = (entries: RecallEntry[], key: (entry: RecallEntry) => string) => {
  const groups = new Map<string, RecallEntry[]>();
  for (const entry of entries) {
    const group = groups.get(key(entry));
    if (group) group.push(entry);
    else groups.set(key(entry), [entry]);
  }
  return groups;
};

/** What each card of a room shows: every text once, on the card it is shown on. */
export const textsByCard = (entries: RecallEntry[]) =>
  groupBy(
    entries.filter(({ sameAs }) => !sameAs),
    ({ shownOn }) => shownOn,
  );

/** The cards that have been put to the one these texts are on, with what each is called. */
export const cardsPutHere = (entries: RecallEntry[]) => {
  const shown = new Set(entries.filter(({ sameAs }) => !sameAs).map(({ id }) => id));
  // An admin has hidden the text on another card, and with it this one.
  const isHidden = ({ sameAs }: RecallEntry) => sameAs !== null && !shown.has(sameAs);
  return [...groupBy(entries, ({ cardId }) => cardId)]
    .filter(([id, [{ shownOn }]]) => id !== shownOn)
    .map(([id, texts]) => ({ id, title: cardTitle(texts.filter((text) => !isHidden(text))) }));
};

/**
 * The questions made of these cards, which are shown as one. Undefined: none so far. Empty:
 * they have been deleted, and they do not come back. Two: the cards were put together only
 * after they had become questions.
 *
 * By the cards whose texts are shown, not by where the database has put them: that would be
 * read at another time, and the page would say it of the wrong card in between.
 */
export const questionsOf = (cardIds: string[], takenOver: TakenOverRecallCard[] = []) => {
  const here = takenOver.filter(({ id }) => cardIds.includes(id));
  if (here.length === 0) return undefined;
  const questions = new Set(here.map(({ questionId }) => questionId));
  return [...questions].filter((id): id is string => id !== null);
};

/** The cards of a room from all its texts, the newest first. */
export const groupRecallCards = (entries: RecallEntry[], now: number): RecallCard[] => {
  const all = groupBy(entries, ({ shownOn }) => shownOn);
  return [...textsByCard(entries)]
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
        cardIds: [...new Set([id, ...all.get(id)!.map(({ cardId }) => cardId)])],
      };
    })
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id));
};
