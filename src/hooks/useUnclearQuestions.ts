import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { DETAILS_LIFETIME_MS, ignoredKey } from '@/lib/questionQueryKeys';
import { UnclearQuestionsService } from '@/services/UnclearQuestionsService';
import { toast } from 'sonner';

export const useUnclearQuestions = (questionId?: string) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const [isLoading, setIsLoading] = useState(false);
  const queryKey = ignoredKey(questionId, user?.id);

  // Keyed by question: with the previous one's status, toggling would remove instead of add.
  const { data: isUnclear = false } = useQuery({
    queryKey,
    queryFn: () => UnclearQuestionsService.isQuestionUnclearForUser(questionId),
    enabled: !!questionId && !!user?.id,
    staleTime: DETAILS_LIFETIME_MS,
  });
  const setIsUnclear = async (unclear: boolean) => {
    // A read under way would put the older status back.
    await queryClient.cancelQueries({ queryKey });
    queryClient.setQueryData(queryKey, unclear);
  };

  const toggleUnclear = async () => {
    if (!questionId) return;

    setIsLoading(true);
    try {
      if (isUnclear) {
        const { error } = await UnclearQuestionsService.unmarkQuestionUnclear(questionId);
        if (error) throw error;

        await setIsUnclear(false);
        toast.success('Frage wurde aus unklaren Fragen entfernt');
      } else {
        const { error } = await UnclearQuestionsService.markQuestionUnclear(questionId);
        if (error) throw error;

        await setIsUnclear(true);
        toast.info('Frage als unklar markiert');
      }
    } catch (error) {
      console.error('Error toggling unclear status:', error);
      toast.error('Fehler beim Ändern des Status');
    } finally {
      setIsLoading(false);
    }
  };

  return {
    isUnclear,
    isLoading,
    toggleUnclear,
  };
};
