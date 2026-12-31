import { useSyncExternalStore } from 'react';
import { useAuth } from '@/contexts/AuthContext';
import {
  hasDraft,
  readDraft,
  subscribeToDrafts,
  writeDraft,
  type RecallDraft,
} from '@/lib/recallDrafts';

/** The draft at one place, `<room>/<card>/<kind>`, of the user who is logged in. */
export const useRecallDraft = (place: string) => {
  const key = `${useAuth().user?.id}/${place}`;
  return {
    draft: useSyncExternalStore(subscribeToDrafts, () => readDraft(key)),
    // Reads it again: a save ends long after the render that began it.
    change: (changes: Partial<RecallDraft>) => writeDraft(key, { ...readDraft(key), ...changes }),
    clear: () => writeDraft(key, null),
  };
};

/**
 * The first of these cards for which the user has picked an image and not added it yet, or
 * else the first one. As with a text, maybe no link leads to that card any more.
 */
export const useCardWithImage = (roomId: string, cardIds: string[]) => {
  const userId = useAuth().user?.id;
  return useSyncExternalStore(
    subscribeToDrafts,
    () => cardIds.find((id) => readDraft(`${userId}/${roomId}/${id}/image`).image) ?? cardIds[0],
  );
};

/** What the user has typed at any of these places, by the place. */
export const useRecallDrafts = (places: string[]): Map<string, string> => {
  const userId = useAuth().user?.id;
  const textAt = (place: string) => readDraft(`${userId}/${place}`).text;
  // One string, because a new array each time would look like a change.
  const written = useSyncExternalStore(subscribeToDrafts, () =>
    places.filter((place) => textAt(place) !== '').join('\n'),
  );
  return new Map(
    written
      .split('\n')
      .filter(Boolean)
      .map((place) => [place, textAt(place)]),
  );
};

/** Whether the user has typed anything at a place that begins like this. */
export const useHasRecallDraft = (place: string) => {
  const start = `${useAuth().user?.id}/${place}`;
  return useSyncExternalStore(subscribeToDrafts, () => hasDraft(start));
};
