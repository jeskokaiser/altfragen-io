import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { retryUnlessRefused } from '@/hooks/useTrainingSessions';
import { loadRecallCard, loadRecallEntries, loadRecallRoom } from '@/services/recallRooms';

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

/**
 * One write into a room. It may go out again, because the same call twice counts once.
 * Done means that the page shows it: the numbers come from the database, never from here.
 */
export const useRecallWrite = <Input, Result>(
  roomId: string,
  write: (input: Input) => Promise<Result>,
) => {
  const { user } = useAuth();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: roomKey(user?.id, roomId) });

  return useMutation({
    mutationFn: write,
    retry: retryUnlessRefused,
    networkMode: 'always',
    onSuccess: refresh,
    // Refused is often what somebody else has changed meanwhile. The message need not wait.
    onError: () => void refresh(),
  });
};

/** Why a write failed, for the user. `invalid`: what it means that the text itself was refused. */
export const recallErrorText = (error: unknown, invalid: string) => {
  switch ((error as { code?: string } | null)?.code) {
    case '42501':
      return 'Der Raum ist gerade geschlossen, oder du bist nicht mehr angemeldet.';
    case '22023':
      return invalid;
    default:
      return 'Das wurde nicht gespeichert. Prüfe deine Verbindung und versuche es noch einmal.';
  }
};

/** Whether this time has come, also when it does while the page stays open. */
export const useHasCome = (time: string) => {
  const [now, setNow] = useState(() => Date.now());
  const wait = Date.parse(time) - now;
  useEffect(() => {
    if (wait <= 0) return;
    // More than 24 days would overflow and fire at once.
    const timer = setTimeout(() => setNow(Date.now()), Math.min(wait, 2 ** 31 - 1));
    return () => clearTimeout(timer);
  }, [wait]);
  return wait <= 0;
};
