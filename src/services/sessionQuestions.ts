import { supabase } from '@/integrations/supabase/client';
import {
  toCommentaryData,
  withoutErrorText,
  type AIAnswerCommentsRow,
} from '@/services/AIAnswerCommentaryService';
import { waitingAnswers } from '@/services/answerOutbox';
import { buildThreadedComments } from '@/services/CommentService';
import { mapQuestionRowWithStats, type QuestionRow } from '@/services/questionRowMapper';
import type { UserQuestionProgress } from '@/services/UserProgressService';
import type { AICommentaryData } from '@/types/AIAnswerComments';
import type { AnswerState } from '@/types/Answer';
import type { CommentWithReplies, CommentWithUser } from '@/types/Comment';
import type { Question } from '@/types/Question';

/**
 * Loads a training session a few questions at a time through
 * `api.load_session_questions`, each with everything the training screen shows.
 * The rules of the function are in docs/modernisation.md, "Answers move to one table".
 */
export interface SessionQuestion {
  /** The place in the session's list, counted from 0. */
  position: number;
  /** Null when the question is gone or no longer readable. It keeps its place. */
  question: Question | null;
  /** What the user has answered in this session so far. */
  answer?: AnswerState;
  aiCommentary: AICommentaryData | null;
  comments: CommentWithReplies[];
  /** Answers outside of sessions, and the user's own rating. */
  userProgress: UserQuestionProgress | null;
  isIgnored: boolean;
}

/** One entry as the function returns it, under the names of the columns. */
interface SessionQuestionRow {
  position: number;
  question: QuestionRow | null;
  ai_comments?: Partial<AIAnswerCommentsRow> | null;
  session_answer?: {
    initial_answer: string | null;
    last_answer: string | null;
    attempts_count: number | null;
    viewed_solution: boolean | null;
  } | null;
  user_progress?: { attempts_count: number | null; user_difficulty: number | null } | null;
  is_ignored?: boolean;
  comments?: CommentWithUser[];
}

/** As for answers: a phone between two networks can leave a request open for minutes. */
const TIMEOUT_MS = 15_000;

/** The first and the last answer to a question, as the question display restores them. */
const answerState = (
  first: string | null | undefined,
  last: string,
  viewedSolution: boolean,
  isFirstAttempt: boolean,
): AnswerState => ({
  value: last,
  isFirstAttempt,
  viewedSolution,
  attempts: first && first !== last ? [first, last] : [last],
  originalAnswer: first || undefined,
});

/** The state after one more answer. */
export const withAnswer = (before: AnswerState | undefined, answer: string): AnswerState =>
  answerState(
    before ? (before.originalAnswer ?? before.value) : answer,
    answer,
    answer === 'solution_viewed',
    !before,
  );

const storedAnswer = (row: SessionQuestionRow['session_answer']): AnswerState | undefined => {
  const last = row?.last_answer || row?.initial_answer;
  return last
    ? answerState(row.initial_answer, last, row.viewed_solution ?? false, row.attempts_count === 1)
    : undefined;
};

export const loadSessionQuestions = async (
  sessionId: string,
  from: number,
  count: number,
): Promise<SessionQuestion[]> => {
  // Taken before reading, or an answer stored in between would be in neither.
  const onTheirWay = waitingAnswers(sessionId);

  const { data, error } = await supabase
    .schema('api')
    .rpc('load_session_questions', { p_session_id: sessionId, p_from: from, p_count: count })
    .abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  if (error) throw error;

  const { questions } = data as unknown as { questions: SessionQuestionRow[] };
  return questions.map((row) => ({
    position: row.position,
    question: row.question && mapQuestionRowWithStats(row.question),
    // An earlier visit may have left answers that are still on their way.
    answer: onTheirWay
      .filter(({ questionId }) => questionId === row.question?.id)
      .reduce((state, { answer }) => withAnswer(state, answer), storedAnswer(row.session_answer)),
    aiCommentary: row.ai_comments
      ? toCommentaryData(withoutErrorText(row.ai_comments), null)
      : null,
    comments: buildThreadedComments(
      (row.comments ?? []).map((comment) => ({
        ...comment,
        user_name: comment.user_name || undefined,
      })),
    ),
    userProgress: row.user_progress
      ? {
          attemptsCount: row.user_progress.attempts_count || 0,
          userDifficulty: row.user_progress.user_difficulty,
        }
      : null,
    isIgnored: row.is_ignored ?? false,
  }));
};

/**
 * The next position from `from` on, in the direction of `step`, that has a
 * question or has not been loaded yet. Null when there is none.
 */
export const nextPosition = (
  from: number,
  step: 1 | -1,
  total: number,
  isGone: (position: number) => boolean,
): number | null => {
  for (let position = from; position >= 0 && position < total; position += step) {
    if (!isGone(position)) return position;
  }
  return null;
};
