/** `WS` or `SS`, and the year it starts in: the winter term 2026/27 is WS and 2026. */
export interface Semester {
  examSemester: string;
  examYear: string;
}

/** One exam that the members of a university write down together. */
export interface RecallRoom extends Semester {
  id: string;
  examName: string;
  /** Nobody writes before, and an admin closes the room by moving it. */
  opensAt: string;
}

/** What a text on a card is: a keyword, the wording, one option, or the place in the exam. */
export type RecallTextKind = 'topic' | 'question' | 'answer' | 'number';

/** An image belongs to the question, or explains the right answer and is for after it. */
export type RecallImageKind = 'question_image' | 'solution_image';

export type RecallKind = RecallTextKind | RecallImageKind;

/** One text somebody remembers, or an image: then `body` is the name of its file. */
export interface RecallEntry {
  id: string;
  /** The card it was written on. */
  cardId: string;
  /** The card that shows it: another one while its own has been put to that. */
  shownOn: string;
  /** The entry that shows this text already, when cards put together both have it. */
  sameAs: string | null;
  kind: RecallKind;
  /** Empty once it has been taken back or hidden. */
  body: string;
  /** How many people say it was there, the one who typed it included. */
  confirmedBy: number;
  /** How many people take this answer for the right one. */
  votes: number;
  createdAt: string;
  /** Of two states of an entry the one with the later time is the newer. */
  updatedAt: string;
}

/** A text or an image an admin has hidden. Nobody else can see it. */
export interface HiddenRecallText {
  entryId: string;
  /** The card it would be shown on. */
  cardId: string;
  kind: RecallKind;
  body: string;
}

/** A card that has become a question of the university. That happens once, by itself. */
export interface TakenOverRecallCard {
  id: string;
  /** That question, or null if it has been deleted since. */
  questionId: string | null;
}

/** An entry with what the user has done. Of others nobody learns that. */
export interface OwnRecallEntry extends RecallEntry {
  isAuthor: boolean;
  isConfirmed: boolean;
  isVotedFor: boolean;
}

/** A text as a card shows it: once, also when several cards put together have it. */
export interface ShownRecallText extends OwnRecallEntry {
  /** Of all entries with this text. Which of them is shown changes with the cards. */
  ids: string[];
}
