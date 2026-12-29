/**
 * What the training screen reads for one question. A session fills these from
 * its packages (`useSessionQuestions`), so both sides need the same keys.
 */
/**
 * How long the training takes what came with a package for fresh. Longer than it
 * takes to work through one, or the screen would read it again question by question.
 */
export const DETAILS_LIFETIME_MS = 30 * 60 * 1000;

export const aiCommentaryKey = (questionId: string) => ['ai-commentary', questionId];
export const commentsKey = (questionId: string, userId: string | undefined) => [
  'question-comments',
  questionId,
  userId,
];
/** Attempts outside of sessions, and the user's own difficulty. */
export const ratingKey = (questionId: string, userId: string | undefined) => [
  'question-rating',
  questionId,
  userId,
];
export const ignoredKey = (questionId: string | undefined, userId: string | undefined) => [
  'question-ignored',
  questionId,
  userId,
];
