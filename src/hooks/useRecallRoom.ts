import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { useIsMutating, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/contexts/AuthContext';
import { retryUnlessRefused } from '@/hooks/useTrainingSessions';
import { reportError } from '@/lib/errorReporting';
import {
  loadHiddenRecallComments,
  loadHiddenRecallTexts,
  loadRecallCard,
  loadRecallComments,
  loadRecallEntries,
  loadRecallRoom,
  loadRecallRooms,
  loadTakenOverCards,
  saveRecallRoom,
  watchRecallRoom,
} from '@/services/recallRooms';
import {
  loadRecallImage,
  removeLeftRecallImages,
  removeRecallImages,
} from '@/services/recallImages';
import {
  commentsOnCard,
  currentTexts,
  hasMoved,
  ownTexts,
  textsOnCard,
  type SentRecallComment,
  type SentRecallEntry,
} from '@/utils/recallCards';

/**
 * Others write at the same time. What they do is sent to the page (`useRecallLive`).
 * While that does not work it asks again: often for the one card somebody is looking at,
 * seldom for a whole room. While it works, too, in case something got lost.
 */
const CARD_EVERY_MS = 10_000;
const ROOM_EVERY_MS = 30_000;
const LIVE_EVERY_MS = 60_000;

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

/** What has been sent since the page is open: the newest state of each text, by its id. */
type Sent = ReadonlyMap<string, SentRecallEntry>;
type SentComments = ReadonlyMap<string, SentRecallComment>;

export interface RecallLive {
  /** Whether changes are being sent at the moment. */
  isLive: boolean;
  sent: Sent;
  /** The same for comments. */
  sentComments: SentComments;
}

/** What everybody in the room writes, says, confirms and votes for, as soon as it happens. */
export const useRecallLive = (roomId: string): RecallLive => {
  const userId = useAuth().user?.id;
  const queryClient = useQueryClient();
  const [isLive, setIsLive] = useState(false);
  const [sent, setSent] = useState<Sent>(new Map());
  const [sentComments, setSentComments] = useState<SentComments>(new Map());
  useEffect(() => {
    if (!userId) return;
    const stop = watchRecallRoom(roomId, {
      onEntry: (entry) => {
        const receivedAt = performance.now();
        setSent((before) => new Map(before).set(entry.id, { ...entry, receivedAt }));
      },
      onComment: (comment) => {
        const receivedAt = performance.now();
        setSentComments((before) => new Map(before).set(comment.id, { ...comment, receivedAt }));
      },
      onLive: (isLiveNow) => {
        setIsLive(isLiveNow);
        // Nobody has told what happened until now.
        if (isLiveNow) void queryClient.invalidateQueries({ queryKey: roomKey(userId, roomId) });
      },
    });
    return () => {
      stop();
      setIsLive(false);
      setSent(new Map());
      setSentComments(new Map());
    };
  }, [userId, roomId, queryClient]);
  return { isLive, sent, sentComments };
};

/**
 * The texts of a room, without those that have been taken back. A text that is on two
 * cards put together is in it twice, see `RecallEntry.sameAs`.
 *
 * With `reads` false it gives what another view has read, brought up to date, or nothing.
 * It is much to read, so a view that can do without it does not ask.
 */
export const useRecallEntries = (roomId: string, { isLive, sent }: RecallLive, reads = true) => {
  const { user } = useAuth();
  const { data, dataUpdatedAt, isError, refetch } = useQuery({
    queryKey: [...roomKey(user?.id, roomId), 'entries'],
    queryFn: () => loadRecallEntries(roomId),
    enabled: !!user && reads,
    ...live(isLive ? LIVE_EVERY_MS : ROOM_EVERY_MS),
  });
  const entries = useMemo(() => data && currentTexts(data, sent, (entry) => entry), [data, sent]);
  return { entries, dataUpdatedAt, isError, refetch };
};

/**
 * Which cards have become questions, for `questionsOf`. Nobody is told when that happens,
 * but it does only once an hour, so the page asks now and then.
 */
export const useTakenOverCards = (roomId: string, { isLive }: RecallLive) => {
  const { user } = useAuth();
  const {
    data: takenOver,
    isFetched,
    failureCount,
  } = useQuery({
    queryKey: [...roomKey(user?.id, roomId), 'taken-over'],
    queryFn: () => loadTakenOverCards(roomId),
    enabled: !!user,
    ...live(isLive ? LIVE_EVERY_MS : ROOM_EVERY_MS),
  });
  // Worth waiting for, or everything would move once it is there. But only for the very first
  // try: the rest of the page can do without it. The count begins anew with every read.
  return { takenOver, isWaiting: !isFetched && failureCount === 0 };
};

const writeKey = (cardId: string) => ['recall-write', cardId];

/**
 * What one card shows, with what this user has done. If the card has been put to another
 * one it is what that one shows.
 */
export const useRecallCard = (
  roomId: string,
  cardId: string,
  { isLive, sent, sentComments }: RecallLive,
) => {
  const { user } = useAuth();
  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: [...roomKey(user?.id, roomId), 'card', cardId],
    queryFn: async () => {
      const askedAt = performance.now();
      // In one read, so that nothing below the comments moves when they arrive.
      const [card, comments] = await Promise.all([
        loadRecallCard(roomId, cardId, user!.id),
        loadRecallComments(cardId),
      ]);
      return { askedAt, cardId, ...card, comments };
    },
    enabled: !!user,
    ...live(isLive ? LIVE_EVERY_MS : CARD_EVERY_MS),
  });
  // Nobody is told who has done something, so the own click arrives like that of somebody
  // else, and before the read that says it was the own one. Both shall show at once.
  const isWriting = useIsMutating({ mutationKey: writeKey(cardId) }) > 0;
  const [isWaiting, setIsWaiting] = useState(false);
  if (isWriting && !isWaiting) setIsWaiting(true);
  if (isWaiting && !isWriting && !isFetching) setIsWaiting(false);
  // Somebody has put cards together or taken them apart. Then it goes on showing what it
  // has read until it has read again, and asks for that once after every read.
  const mustRead = useMemo(() => !!data && hasMoved(data, sent), [data, sent]);
  const askedAt = data?.askedAt;
  useEffect(() => {
    // One that is on its way already is enough. If it was too early this comes again.
    if (mustRead) void refetch({ cancelRefetch: false });
  }, [mustRead, askedAt, refetch]);
  const [shown, setShown] = useState({ sent, sentComments });
  const isBehind = shown.sent !== sent || shown.sentComments !== sentComments;
  if (isBehind && !isWaiting && !isWriting && !mustRead) setShown({ sent, sentComments });
  return useMemo(() => {
    // Read before this view was opened, and nothing shown yet that it could go on showing.
    const isCurrent = data && !hasMoved(data, shown.sent);
    const texts = isCurrent ? textsOnCard(data, shown.sent) : undefined;
    return {
      /** Each text once, oldest first. */
      entries: texts && ownTexts(texts),
      /** The same, but every text of each of the cards that have been put together. */
      allEntries: texts,
      /** What people say about it, and about each of those cards, oldest first. */
      comments: isCurrent ? commentsOnCard(data, shown.sentComments) : undefined,
      shownOn: data?.shownOn ?? cardId,
      isError,
      refetch,
    };
  }, [data, shown, cardId, isError, refetch]);
};

/**
 * What is hidden in a room, the last one first. Only an admin gets anything, so ask for
 * nobody else.
 */
export const useHiddenRecallTexts = (roomId: string) => {
  const { user } = useAuth();
  return useQuery({
    queryKey: [...roomKey(user?.id, roomId), 'hidden'],
    queryFn: async () => {
      const hidden = await Promise.all([
        loadHiddenRecallTexts(roomId),
        loadHiddenRecallComments(roomId),
      ]);
      return hidden
        .flat()
        .sort((a, b) => Date.parse(b.hiddenAt) - Date.parse(a.hiddenAt) || (a.id < b.id ? -1 : 1));
    },
    enabled: !!user,
    ...live(ROOM_EVERY_MS),
  });
};

/**
 * The file of an image, by the `body` of its entry. It never changes, so unlike the rest
 * of a room it is read only once.
 */
export const useRecallImage = (name: string) => {
  const { user } = useAuth();
  return useQuery({
    queryKey: ['recall-image', user?.id, name],
    queryFn: () => loadRecallImage(name),
    enabled: !!user,
    staleTime: Infinity,
    networkMode: 'always',
  });
};

/** For an image the user has just taken back, whether or not others still confirm it. */
export const useRemoveRecallImage = () =>
  useMutation({
    mutationFn: (entryId: string) => removeRecallImages([entryId]),
    retry: 2,
    networkMode: 'always',
  });

/** Deletes at every visit what could not be deleted at an earlier one. */
export const useRemoveLeftRecallImages = () => {
  const userId = useAuth().user?.id;
  useEffect(() => {
    // Nothing to tell the user if it fails. The next visit tries again.
    if (!userId) return;
    removeLeftRecallImages(userId).catch((error) => reportError(error, 'remove-left-images'));
  }, [userId]);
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
    mutationKey: writeKey(cardId),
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
 * refused. `refused`: that this user may not do it. `hidden`: that it was there before.
 */
export const recallErrorText = (
  error: unknown,
  invalid: string,
  refused = 'Der Raum ist gerade geschlossen, oder du bist nicht mehr angemeldet.',
  hidden = 'Diesen Text hat ein Admin ausgeblendet.',
) => {
  switch ((error as { code?: string } | null)?.code) {
    case '42501':
      return refused;
    case '22023':
      return invalid;
    case '23505':
      return hidden;
    case 'PT429':
      // Seconds for whoever types, up to half an hour after taking many questions apart.
      return 'Das waren sehr viele Änderungen auf einmal. Warte kurz und versuche es noch einmal. Nach dem Trennen von Fragen kann es länger dauern.';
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
