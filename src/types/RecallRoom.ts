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
export type RecallKind = 'topic' | 'question' | 'answer' | 'number';

/** One text somebody remembers. */
export interface RecallEntry {
  id: string;
  cardId: string;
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

/** A text an admin has hidden. Nobody else can read it. */
export interface HiddenRecallText {
  entryId: string;
  cardId: string;
  kind: RecallKind;
  body: string;
}

/** An entry with what the user has done. Of others nobody learns that. */
export interface OwnRecallEntry extends RecallEntry {
  isAuthor: boolean;
  isConfirmed: boolean;
  isVotedFor: boolean;
}
