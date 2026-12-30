import { useSyncExternalStore } from 'react';
import { useAuth } from '@/contexts/AuthContext';

/** What somebody has typed into one field of a room and nobody has stored yet. */
export interface RecallDraft {
  text: string;
  isSaving?: boolean;
  error?: string;
  /** For a new question: the card it was last sent as. */
  sentAs?: { id: string; topic: string };
}

/**
 * Kept outside the components, because a room changes under the hands of whoever is
 * typing: somebody else is faster, the room closes, another question is opened. In
 * memory only, so it ends when the page is loaded anew. Storing it in the browser would
 * have to be in the privacy policy first.
 */
const drafts = new Map<string, RecallDraft>();
const listeners = new Set<() => void>();
const NOTHING: RecallDraft = { text: '' };

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const put = (key: string, draft: RecallDraft | null) => {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  listeners.forEach((listener) => listener());
};

/** The draft at one place, `<room>/<card>/<kind>`, of the user who is logged in. */
export const useRecallDraft = (place: string) => {
  const key = `${useAuth().user?.id}/${place}`;
  const draft = useSyncExternalStore(subscribe, () => drafts.get(key) ?? NOTHING);
  return {
    draft,
    // Reads the map and not `draft`: a save ends long after the render that began it.
    change: (changes: Partial<RecallDraft>) =>
      put(key, { ...(drafts.get(key) ?? NOTHING), ...changes }),
    clear: () => put(key, null),
  };
};

/** Whether the user has typed anything at a place that begins like this. */
export const useHasRecallDraft = (place: string) => {
  const start = `${useAuth().user?.id}/${place}`;
  return useSyncExternalStore(subscribe, () =>
    [...drafts].some(([key, { text }]) => key.startsWith(start) && text !== ''),
  );
};
