import type { RecallImageKind } from '@/types/RecallRoom';

/** An image somebody is about to add to a card. */
export interface PickedRecallImage {
  /** Good for this image as one of this kind. Another kind is another image. */
  id: string;
  kind: RecallImageKind;
  /** As it will be sent, see `drawAnew`. */
  file: Blob;
}

/** What somebody has typed into one field of an exam room and nobody has stored yet. */
export interface RecallDraft {
  text: string;
  /** Instead of a text. Only in memory, so it is gone when the page is loaded anew. */
  image?: PickedRecallImage;
  isSaving?: boolean;
  error?: string;
  /** For a new question or a comment: what was last sent, and the id it was sent with. */
  sentAs?: { id: string; text: string };
  /** For a new question: the card opened instead, by "Meinst du diese?". */
  openedFor?: { id: string; topic: string };
}

/**
 * Kept outside the components, because a room changes under the hands of whoever is
 * typing: somebody else is faster, the room closes, another question is opened. Also in
 * sessionStorage, because a phone loads a tab anew that has been in the background. How
 * long it stays there is in the privacy policy, section 8: change both together.
 */
const KEY_PREFIX = 'recall_draft_';
export const NO_DRAFT: RecallDraft = { text: '' };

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

export const subscribeToDrafts = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** A key is `<user>/<room>/<card>/<kind>`. */
export const readDraft = (key: string): RecallDraft => drafts.get(key) ?? NO_DRAFT;

export const hasDraft = (keyStart: string) =>
  [...drafts].some(([key, { text, image }]) => key.startsWith(keyStart) && (text !== '' || image));

export const writeDraft = (key: string, draft: RecallDraft | null) => {
  if (draft) drafts.set(key, draft);
  else drafts.delete(key);
  store(key, draft ?? NO_DRAFT);
  listeners.forEach((listener) => listener());
};

/** For logging out: the next one at this computer must not find them. */
export const forgetDrafts = () => [...drafts.keys()].forEach((key) => writeDraft(key, null));
