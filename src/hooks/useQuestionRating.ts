import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DETAILS_LIFETIME_MS, ratingKey } from '@/lib/questionQueryKeys';
import {
  fetchUserQuestionProgress,
  setUserDifficulty,
  type UserQuestionProgress,
} from '@/services/UserProgressService';

/** The user's own difficulty for a question, and their attempts outside of sessions. */
export const useQuestionRating = (questionId: string, userId: string | undefined) => {
  const queryClient = useQueryClient();
  const queryKey = ratingKey(questionId, userId);

  const { data } = useQuery({
    queryKey,
    queryFn: () => fetchUserQuestionProgress(userId, questionId),
    enabled: !!userId,
    staleTime: DETAILS_LIFETIME_MS,
  });

  const rate = async (difficulty: number) => {
    await setUserDifficulty(userId, questionId, difficulty);
    // A read under way would put the older rating back.
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData<UserQuestionProgress | null>(queryKey, (before) => ({
      attemptsCount: before?.attemptsCount ?? 0,
      userDifficulty: difficulty,
    }));
  };

  return { rating: data, rate };
};
