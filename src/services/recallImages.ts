import { supabase } from '@/integrations/supabase/client';
import type { RecallImageKind } from '@/types/RecallRoom';

/**
 * The images on a card of an exam written down together. Each is an entry like any text,
 * see recallRooms.ts, and its file is in the storage. The rules are in
 * docs/modernisation.md, "Writing down an exam together: images".
 */

const files = () => supabase.storage.from('exam-images');
/** The database asks for this name, and it becomes the `body` of the entry. */
const fileName = (entryId: string) => `recall-${entryId}`;

/**
 * Announces an image, and once its file is there shows it to everybody. Returns whether it
 * is shown: if not, the file is to be sent now. May be called again at any time.
 */
export const showRecallImage = async (image: {
  id: string;
  cardId: string;
  kind: RecallImageKind;
}): Promise<boolean> => {
  const { data, error } = await supabase
    .schema('api')
    .rpc('add_recall_image', { p_id: image.id, p_card_id: image.cardId, p_kind: image.kind })
    .abortSignal(AbortSignal.timeout(15_000));
  if (error) throw error;
  if (typeof data !== 'boolean') throw new Error('recall: not the reply of the function');
  return data;
};

/** Enough for a few hundred kilobytes on a bad connection. */
const SENDING_MS = 60_000;

/**
 * Sends the file of an image that has been announced, and returns whether it has an answer.
 * If not, it may still arrive. Never send it again under this id then: the one that arrives
 * last would take the place of the other.
 */
export const sendRecallImage = async (entryId: string, file: Blob): Promise<boolean> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const answer = await Promise.race([
    files().upload(fileName(entryId), file, {
      contentType: file.type,
      // Or a browser would go on showing it for an hour after an admin has hidden it.
      cacheControl: '0',
    }),
    new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), SENDING_MS);
    }),
  ]).finally(() => clearTimeout(timer));
  if (!answer) return false;
  const { error } = answer;
  // There already: only the reply got lost.
  if (error && (error as { statusCode?: string }).statusCode !== '409') throw error;
  return true;
};

/** The file of an image, by the `body` of its entry. With the login: nobody gets a link to it. */
export const loadRecallImage = async (name: string): Promise<Blob> => {
  const { data, error } = await files().download(name);
  if (error) throw error;
  return data;
};

/**
 * Deletes the files of images nobody stands behind any more. SQL cannot, so whoever takes
 * one back does it. The storage leaves those that somebody still confirms.
 */
export const removeRecallImages = async (entryIds: string[]) => {
  const { error } = await files().remove(entryIds.map(fileName));
  if (error) throw error;
};

/** Longer than sending one takes. */
const NOT_SHOWN_AFTER_MS = 3_600_000;

/**
 * Deletes what is left in the storage of images this user has taken back, or sent and never
 * shown, because the page was closed or the connection lost at that moment. In all rooms.
 */
export const removeLeftRecallImages = async (userId: string) => {
  const { data, error } = await supabase
    .from('recall_confirmations')
    .select('entry_id, recall_entries!inner(created_at, updated_at)')
    .eq('user_id', userId)
    .eq('confirmed', false)
    .in('recall_entries.kind', ['question_image', 'solution_image'])
    .eq('recall_entries.confirmed_by', 0)
    .abortSignal(AbortSignal.timeout(15_000));
  if (error) throw error;

  const left = data.filter(
    ({ recall_entries: { created_at: announcedAt, updated_at: changedAt } }) =>
      changedAt !== announcedAt || Date.parse(announcedAt) < Date.now() - NOT_SHOWN_AFTER_MS,
  );
  if (left.length > 0) await removeRecallImages(left.map(({ entry_id }) => entry_id));
};
