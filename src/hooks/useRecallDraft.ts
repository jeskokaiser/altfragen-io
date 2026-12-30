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

/** Whether the user has typed anything at a place that begins like this. */
export const useHasRecallDraft = (place: string) => {
  const start = `${useAuth().user?.id}/${place}`;
  return useSyncExternalStore(subscribeToDrafts, () => hasDraft(start));
};
