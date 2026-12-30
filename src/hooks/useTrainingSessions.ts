import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { saveSessionState, waitingState, type SessionState } from '@/services/answerOutbox';
import { TrainingSessionService } from '@/services/TrainingSessionService';
import type { CreateTrainingSessionInput, TrainingSession } from '@/types/TrainingSession';

/** Malformed, refused, or an id that is taken: the same call would fail again. */
const isRefusal = (error: unknown) =>
  /^(22|23|42)...$/.test((error as { code?: string } | null)?.code ?? '');

/** Three tries in all, for a call that can go out again without harm. */
export const retryUnlessRefused = (failures: number, error: unknown) =>
  failures < 2 && !isRefusal(error);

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
    // The input has its own id, so a call whose reply got lost can go out again.
    retry: retryUnlessRefused,
    // Without a connection it fails after these tries. By default it would wait,
    // and open the session whenever the connection is back.
    networkMode: 'always',
    // After a failure as well: it may be stored although every reply got lost.
    onSettled: () => {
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

/** The session with the place in it, and how it ended if it has. */
const withState = (
  session: TrainingSession | null | undefined,
  state: Pick<SessionState, 'index' | 'status'> | undefined,
) =>
  session && state
    ? { ...session, current_index: state.index, status: state.status ?? session.status }
    : session;

export const useTrainingSession = (sessionId: string | undefined, userId: string | undefined) => {
  const queryClient = useQueryClient();

  const sessionQuery = useQuery({
    queryKey: ['training-session', sessionId, userId],
    queryFn: async () => {
      if (!sessionId || !userId) return null;
      // Taken before reading, or a state stored in between would be in neither.
      const onItsWay = waitingState(sessionId);
      return withState(await TrainingSessionService.getById(sessionId, userId), onItsWay);
    },
    enabled: !!sessionId && !!userId,
  });

  /**
   * Stores where the user stands, and with a status that the session has ended.
   * The cached session takes it over at once: reading it back would fetch its
   * whole question list on every step.
   */
  const saveState = (index: number, status?: SessionState['status']) => {
    if (!sessionId || !userId) return;
    saveSessionState({ userId, sessionId, index, status });
    const queryKey = ['training-session', sessionId, userId];
    // A read under way would put the older index back.
    void queryClient
      .cancelQueries({ queryKey })
      .then(() =>
        queryClient.setQueryData<TrainingSession | null>(queryKey, (session) =>
          withState(session, { index, status }),
        ),
      );
  };

  return {
    session: sessionQuery.data,
    isLoading: sessionQuery.isLoading,
    error: sessionQuery.error,
    refresh: () =>
      queryClient.invalidateQueries({ queryKey: ['training-session', sessionId, userId] }),
    saveState,
  };
};
