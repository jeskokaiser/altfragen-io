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
 * typing: somebody else is faster, the room closes, another question is opened. Also in
 * sessionStorage, because a phone loads a tab anew that has been in the background. That
 * ends with the tab, as the privacy policy says in section 8.
 */
const KEY_PREFIX = 'recall_draft_';

/** What this tab still has from before the page was loaded anew. */
const readStored = (): [string, RecallDraft][] => {
  const read = (name: string): [string, RecallDraft][] => {
    try {
      const { text, sentAs } = JSON.parse(sessionStorage.getItem(name) ?? '');
      return typeof text === 'string' ? [[name.slice(KEY_PREFIX.length), { text, sentAs }]] : [];
    } catch {
      return []; // An unreadable one must not hide the others.
    }
  };
  try {
    return Object.keys(sessionStorage)
      .filter((name) => name.startsWith(KEY_PREFIX))
      .flatMap(read);
  } catch {
    return []; // Switched off.
  }
};

/** Not whether it is being saved: after loading the page nobody waits for that reply. */
const store = (key: string, { text, sentAs }: RecallDraft) => {
  try {
    if (text) sessionStorage.setItem(KEY_PREFIX + key, JSON.stringify({ text, sentAs }));
    else sessionStorage.removeItem(KEY_PREFIX + key);
  } catch {
    // Full or switched off: the draft is still in memory.
  }
};

const drafts = new Map(readStored());
const listeners = new Set<() => void>();
const NOTHING: RecallDraft = { text: '' };

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const put = (key: string, draft: RecallDraft | null) => {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  store(key, draft ?? NOTHING);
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
