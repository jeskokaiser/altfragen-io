import { useEffect, useState } from 'react';
import { useQueries, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { aiCommentaryKey, commentsKey, ignoredKey, ratingKey } from '@/lib/questionQueryKeys';
import {
  loadSessionQuestions,
  nextPosition,
  type SessionQuestion,
} from '@/services/sessionQuestions';
import type { Question } from '@/types/Question';

const PACKAGE_SIZE = 5;
/**
 * How long what came with a package counts as fresh. Longer than it takes to work
 * through one, or the screen would read it again question by question.
 */
const DETAILS_LIFETIME_MS = 30 * 60 * 1000;

/** Hands the details to the queries of the training screen, which keep them up to date from here on. */
const shareDetails = (queryClient: QueryClient, userId: string, loaded: SessionQuestion[]) => {
  const share = (queryKey: string[], data: unknown) => {
    queryClient.setQueryDefaults([queryKey[0]], {
      staleTime: DETAILS_LIFETIME_MS,
      gcTime: DETAILS_LIFETIME_MS,
    });
    queryClient.setQueryData(queryKey, data);
  };
  loaded.forEach(({ question, aiCommentary, comments, userProgress, isIgnored }) => {
    if (!question) return;
    share(aiCommentaryKey(question.id), aiCommentary);
    share(commentsKey(question.id, userId), comments);
    share(ratingKey(question.id, userId), userProgress);
    share(ignoredKey(question.id, userId), isIgnored);
  });
};

/** Where the user wants to be, and which way to go on when there is no question. */
export interface Target {
  index: number;
  step: 1 | -1;
}

/**
 * The questions of a session around `target`, loaded in packages: the one with
 * the current question and the one after it, so that 5 to 9 questions are ready
 * when the connection drops. A package is loaded once per visit.
 */
export const useSessionQuestions = (
  sessionId: string | undefined,
  userId: string | undefined,
  total: number,
  target: Target,
) => {
  const queryClient = useQueryClient();
  // Every package of this visit. They stay in use, so none of them is dropped or read again.
  const [wanted, setWanted] = useState<number[]>([]);

  const packages = useQueries({
    queries: wanted.map((number) => ({
      queryKey: ['session-package', sessionId, userId, number],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const loaded = await loadSessionQuestions(sessionId, number * PACKAGE_SIZE, PACKAGE_SIZE);
        // The user has left, and a newer visit may know better already.
        if (signal.aborted) throw signal.reason;
        shareDetails(queryClient, userId, loaded);
        return loaded;
      },
      staleTime: Infinity,
      gcTime: 0, // The next visit reads the answers again.
      // Only for a package that has failed: the others never go stale.
      refetchOnReconnect: true,
      refetchOnWindowFocus: true,
    })),
  });

  const packageOf = (position: number) =>
    packages[wanted.indexOf(Math.floor(position / PACKAGE_SIZE))];
  const entryAt = (position: number) =>
    packageOf(position)?.data?.find((entry) => entry.position === position);
  const isGone = (position: number) => !!packageOf(position)?.data && !entryAt(position)?.question;
  const seek = (from: number, step: 1 | -1) => nextPosition(from, step, total, isGone);

  const start = Math.min(target.index, total - 1);
  const position = seek(start, target.step) ?? seek(start, target.step === 1 ? -1 : 1);

  const current = position === null ? null : Math.floor(position / PACKAGE_SIZE);
  const needed =
    current === null
      ? []
      : [current, current + 1].filter((number) => number * PACKAGE_SIZE < total);
  const missing = needed.filter((number) => !wanted.includes(number));
  if (sessionId && userId && missing.length > 0) setWanted([...wanted, ...missing]);

  // A package that has failed gets another chance with every step.
  useEffect(() => {
    needed.forEach((number) => {
      const loading = packages[wanted.indexOf(number)];
      if (loading?.isError && !loading.isFetching) void loading.refetch();
    });
  }, [position]);

  const currentPackage = position === null ? undefined : packageOf(position);

  return {
    /** Null when the session has no question left to show. */
    position,
    /** Undefined while it is loading. */
    entry: position === null ? undefined : entryAt(position),
    hasFailed: !!currentPackage?.isError && !currentPackage.isFetching,
    retry: () => void currentPackage?.refetch(),
    /** The next position with a question in this direction, null at the end. */
    seek,
    /** Nothing loads an edited question again, so the packages take the new version. */
    updateQuestion: (updated: Question) => {
      queryClient.setQueriesData<SessionQuestion[]>(
        { queryKey: ['session-package', sessionId, userId] },
        (loaded) =>
          loaded?.map((entry) =>
            entry.question?.id === updated.id
              ? // Merged, because the saved version comes without the answer statistics.
                { ...entry, question: { ...entry.question, ...updated } }
              : entry,
          ),
      );
    },
  };
};
