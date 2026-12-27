import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TrainingSessionService } from '@/services/TrainingSessionService';
import type { CreateTrainingSessionInput, TrainingSession } from '@/types/TrainingSession';

export const useTrainingSessions = (userId: string | undefined) => {
  const queryClient = useQueryClient();

  const listQuery = useQuery({
    queryKey: ['training-sessions', userId],
    queryFn: () =>
      userId ? TrainingSessionService.list(userId) : Promise.resolve([] as TrainingSession[]),
    enabled: !!userId,
  });

  const createMutation = useMutation({
    mutationFn: async (input: CreateTrainingSessionInput) => {
      if (!userId) throw new Error('Missing userId');
      return TrainingSessionService.create(userId, input);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['training-sessions', userId] });
    },
  });

  const removeMutation = useMutation({
    mutationFn: async (sessionId: string) => TrainingSessionService.remove(sessionId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['training-sessions', userId] });
    },
  });

  return {
    sessions: listQuery.data,
    isLoading: listQuery.isLoading,
    error: listQuery.error,
    createSession: createMutation.mutateAsync,
    deleteSession: removeMutation.mutateAsync,
    refetch: listQuery.refetch,
  };
};

export const useTrainingSession = (sessionId: string | undefined, userId: string | undefined) => {
  const queryClient = useQueryClient();

  const sessionQuery = useQuery({
    queryKey: ['training-session', sessionId, userId],
    queryFn: () =>
      sessionId && userId
        ? TrainingSessionService.getById(sessionId, userId)
        : Promise.resolve(null),
    enabled: !!sessionId && !!userId,
  });

  // The session travels with the mutation: a pending one gets the hook's newest
  // options, which may belong to another session by then.
  const updateIndex = useMutation({
    mutationFn: ({ id, index }: { id: string; index: number }) =>
      TrainingSessionService.updateIndex(id, index),
    // The index is the only change, so the cached session takes it over. Reading
    // the session back would fetch its whole question list on every step. Done
    // before the request, because responses can overtake each other.
    onMutate: async ({ id, index }) => {
      const queryKey = ['training-session', id, userId];
      // A read under way would put the older index back.
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueryData<TrainingSession | null>(
        queryKey,
        (session) => session && { ...session, current_index: index },
      );
    },
    onError: (_error, { id }) => {
      queryClient.invalidateQueries({ queryKey: ['training-session', id, userId] });
    },
    onSuccess: (_data, { id }) => {
      // Another read may have fetched the older index while this was being stored,
      // so the next visit checks. `none`: nothing is read during the session.
      queryClient.invalidateQueries({
        queryKey: ['training-session', id, userId],
        refetchType: 'none',
      });
      // Also invalidate the list to update progress indicators
      queryClient.invalidateQueries({ queryKey: ['training-sessions', userId] });
    },
  });

  const updateStatus = useMutation({
    mutationFn: (status: 'active' | 'paused' | 'completed') =>
      TrainingSessionService.updateStatus(sessionId!, status),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['training-session', sessionId, userId] });
      // Also invalidate the list to update status badges and progress
      queryClient.invalidateQueries({ queryKey: ['training-sessions', userId] });
    },
  });

  return {
    session: sessionQuery.data,
    isLoading: sessionQuery.isLoading,
    error: sessionQuery.error,
    refresh: () =>
      queryClient.invalidateQueries({ queryKey: ['training-session', sessionId, userId] }),
    setIndex: (index: number) => updateIndex.mutateAsync({ id: sessionId!, index }),
    setStatus: updateStatus.mutateAsync,
  };
};
