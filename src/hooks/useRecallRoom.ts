import { useCallback, useEffect, useReducer } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { retryUnlessRefused } from '@/hooks/useTrainingSessions';
import {
  loadHiddenRecallTexts,
  loadRecallCard,
  loadRecallEntries,
  loadRecallRoom,
  loadRecallRooms,
  saveRecallRoom,
} from '@/services/recallRooms';

/**
 * Others write at the same time. Until there is a live view the page asks again: often
 * for the one card somebody is looking at, seldom for a whole room.
 */
const CARD_EVERY_MS = 10_000;
const ROOM_EVERY_MS = 30_000;

/** Everything read from one room, by account: what one may see another may not. */
const roomKey = (userId: string | undefined, roomId: string) => ['recall', userId, roomId];

const live = (everyMs: number) => ({
  staleTime: 0,
  refetchInterval: everyMs,
  refetchOnWindowFocus: true,
  // Without a connection it fails after its tries. By default it would wait in silence.
  networkMode: 'always' as const,
});

export const useRecallRoom = (roomId: string) => {
  const { user } = useAuth();
  return useQuery({
    queryKey: [...roomKey(user?.id, roomId), 'room'],
    queryFn: () => loadRecallRoom(roomId),
    enabled: !!user,
    ...live(ROOM_EVERY_MS),
  });
};

/** The rooms of the own university. */
export const useRecallRooms = (enabled = true) => {
  const { user } = useAuth();
  return useQuery({
    queryKey: roomKey(user?.id, 'rooms'),
    queryFn: loadRecallRooms,
    enabled: !!user && enabled,
    // Whoever comes back from the exam finds its room without loading the page anew.
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });
};

export const useSaveRecallRoom = () => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: saveRecallRoom,
    // The room has its id already, so a call whose reply got lost can go out again.
    retry: retryUnlessRefused,
    networkMode: 'always',
    // After a failure as well: it may be stored although every reply got lost.
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ['recall', user?.id] }),
  });
};

export const useRecallEntries = (roomId: string) => {
  const { user } = useAuth();
  return useQuery({
    queryKey: [...roomKey(user?.id, roomId), 'entries'],
    queryFn: () => loadRecallEntries(roomId),
    enabled: !!user,
    ...live(ROOM_EVERY_MS),
  });
};

export const useRecallCard = (roomId: string, cardId: string) => {
  const { user } = useAuth();
  return useQuery({
    queryKey: [...roomKey(user?.id, roomId), 'card', cardId],
    queryFn: () => loadRecallCard(roomId, cardId, user!.id),
    enabled: !!user,
    ...live(CARD_EVERY_MS),
  });
};

/** What is hidden in a room. Only an admin gets anything, so ask for nobody else. */
export const useHiddenRecallTexts = (roomId: string) => {
  const { user } = useAuth();
  return useQuery({
    queryKey: [...roomKey(user?.id, roomId), 'hidden'],
    queryFn: () => loadHiddenRecallTexts(roomId),
    enabled: !!user,
    ...live(ROOM_EVERY_MS),
  });
};

/** How long a button waits for the page to show what it has done. */
const LONGEST_WAIT_MS = 3_000;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * One write into a room. It may go out again, because the same call twice counts once.
 * The numbers come from the database, never from here, so the page reads them again.
 *
 * Writes to the same card go out one after the other. Otherwise a vote that is tried
 * again would arrive after the next one and undo it.
 */
export const useRecallWrite = <Input, Result>(
  { roomId, cardId, untilShown }: { roomId: string; cardId: string; untilShown?: boolean },
  write: (input: Input) => Promise<Result>,
) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: roomKey(user?.id, roomId) });

  return useMutation({
    mutationFn: write,
    scope: { id: `recall/${cardId}` },
    retry: retryUnlessRefused,
    networkMode: 'always',
    onSuccess: async () => {
      const refreshed = refresh();
      if (untilShown) await Promise.race([refreshed, pause(LONGEST_WAIT_MS)]);
    },
    // Refused is often what somebody else has changed meanwhile.
    onError: () => void refresh(),
  });
};

/** Why hiding is refused. It works in a closed room, too. */
export const ONLY_ADMINS = 'Das können nur Admins. Vielleicht bist du nicht mehr angemeldet.';

/**
 * Why a write failed, for the user. `invalid`: what it means that the text itself was
 * refused. `refused`: that this user may not do it.
 */
export const recallErrorText = (
  error: unknown,
  invalid: string,
  refused = 'Der Raum ist gerade geschlossen, oder du bist nicht mehr angemeldet.',
) => {
  switch ((error as { code?: string } | null)?.code) {
    case '42501':
      return refused;
    case '22023':
      return invalid;
    case '23505':
      return 'Diesen Text hat ein Admin ausgeblendet.';
    default:
      // It may be stored all the same, when only the reply got lost.
      return 'Das hat nicht geklappt. Prüfe deine Verbindung und versuche es noch einmal.';
  }
};

/** Whether this time has come, also when it comes or is moved while the page is open. */
export const useHasCome = (time: string) => {
  const [, lookAgain] = useReducer((count: number) => count + 1, 0);
  // After every render, so it always counts from the present.
  useEffect(() => {
    const wait = Date.parse(time) - Date.now();
    if (wait <= 0) return;
    // More than 24 days would overflow and fire at once.
    const timer = setTimeout(lookAgain, Math.min(wait, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  });
  return Date.parse(time) <= Date.now();
};

/**
 * For the title of a view that takes the place of another one. For the browser it is
 * the same page, so it neither scrolls up nor reads the title by itself.
 */
export const useArrival = () => {
  const isFirstPage = useLocation().key === 'default';
  const cameBack = useNavigationType() === 'POP';
  return useCallback(
    (title: HTMLHeadingElement | null) => {
      if (!title || isFirstPage) return;
      title.focus({ preventScroll: true });
      if (!cameBack) window.scrollTo(0, 0);
    },
    [isFirstPage, cameBack],
  );
};
