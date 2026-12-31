import type { RealtimeChannel } from '@supabase/supabase-js';
import { supabase } from '@/integrations/supabase/client';
import { fetchAllRows } from '@/services/fetchAllRows';
import type {
  HiddenRecallText,
  OwnRecallComment,
  OwnRecallEntry,
  RecallComment,
  RecallEntry,
  RecallKind,
  RecallRoom,
  RecallTextKind,
  TakenOverRecallCard,
} from '@/types/RecallRoom';

/**
 * Writing down an exam together. Reading asks the tables, whose rules show a member
 * the rooms of the own university and who did what only of the member itself. Writing
 * goes through functions, and each may be called again: the same call twice counts once.
 * The rules are in docs/modernisation.md, "Writing down an exam together".
 */

/** As for answers: a phone between two networks can leave a request open for minutes. */
const TIMEOUT_MS = 15_000;
const timeout = () => AbortSignal.timeout(TIMEOUT_MS);

/** What Postgres says to a mistyped link. */
const NOT_A_UUID = '22P02';

const ENTRY =
  'id, card_id, shown_on, same_as, kind, body, confirmed_by, votes, created_at, updated_at';

interface EntryRow {
  id: string;
  card_id: string;
  shown_on: string;
  same_as: string | null;
  kind: string;
  body: string | null;
  confirmed_by: number;
  votes: number;
  created_at: string;
  updated_at: string;
}

const toEntry = (row: EntryRow): RecallEntry => ({
  id: row.id,
  cardId: row.card_id,
  shownOn: row.shown_on,
  sameAs: row.same_as,
  kind: row.kind as RecallKind,
  body: row.body ?? '',
  confirmedBy: row.confirmed_by,
  votes: row.votes,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

interface CommentRow {
  id: string;
  card_id: string;
  body: string | null;
  created_at: string;
  updated_at: string;
}

const toComment = (row: CommentRow): RecallComment => ({
  id: row.id,
  cardId: row.card_id,
  body: row.body ?? '',
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const ROOM = 'id, exam_name, exam_semester, exam_year, opens_at';

interface RoomRow {
  id: string;
  exam_name: string;
  exam_semester: string;
  exam_year: string;
  opens_at: string;
}

const toRoom = (row: RoomRow): RecallRoom => ({
  id: row.id,
  examName: row.exam_name,
  examSemester: row.exam_semester,
  examYear: row.exam_year,
  opensAt: row.opens_at,
});

/** The room, or null if there is none the user may see. */
export const loadRecallRoom = async (roomId: string): Promise<RecallRoom | null> => {
  const { data, error } = await supabase
    .from('recall_rooms')
    .select(ROOM)
    .eq('id', roomId)
    .abortSignal(timeout())
    .maybeSingle();
  if (error?.code === NOT_A_UUID) return null;
  if (error) throw error;

  return data && toRoom(data);
};

/** Every room of the user's university, the one that opens last first. */
export const loadRecallRooms = async (): Promise<RecallRoom[]> => {
  const { data, error } = await supabase
    .from('recall_rooms')
    .select(ROOM)
    .order('opens_at', { ascending: false })
    .order('id')
    .abortSignal(timeout());
  if (error) throw error;

  return data.map(toRoom);
};

/** Every text in the room, also the empty ones that have been taken back. */
export const loadRecallEntries = async (roomId: string): Promise<RecallEntry[]> => {
  const rows = await fetchAllRows((from, to) =>
    supabase
      .from('recall_entries')
      .select(ENTRY, { count: 'exact' })
      .eq('room_id', roomId)
      .order('id')
      .range(from, to)
      .abortSignal(timeout()),
  );
  return rows.map(toEntry);
};

/** The texts a card shows, the empty ones as well, with what this user has done. */
const loadCardTexts = async (
  roomId: string,
  cardId: string,
  userId: string,
): Promise<OwnRecallEntry[]> => {
  const { data, error } = await supabase
    .from('recall_entries')
    .select(`${ENTRY}, recall_confirmations(is_author, confirmed), recall_votes(id)`)
    .eq('room_id', roomId)
    .eq('shown_on', cardId)
    // The rules of these two show nobody else's rows anyway.
    .eq('recall_confirmations.user_id', userId)
    .eq('recall_votes.user_id', userId)
    .abortSignal(timeout());
  if (error?.code === NOT_A_UUID) return [];
  if (error) throw error;

  return data.map(({ recall_confirmations: [own], recall_votes: votes, ...row }) => ({
    ...toEntry(row),
    isAuthor: own?.is_author ?? false,
    isConfirmed: own?.confirmed ?? false,
    isVotedFor: votes.length > 0,
  }));
};

/** The card this one has been put to, or null if it stands for itself. */
const loadMergedInto = async (roomId: string, cardId: string): Promise<string | null> => {
  const { data, error } = await supabase
    .from('recall_cards')
    .select('merged_into')
    .eq('room_id', roomId)
    .eq('id', cardId)
    .abortSignal(timeout())
    .maybeSingle();
  if (error?.code === NOT_A_UUID) return null;
  if (error) throw error;
  return data?.merged_into ?? null;
};

/**
 * What a card shows. If it has been put to another one that is what the other one shows,
 * so its link goes on working. `shownOn` says which one it is.
 */
export const loadRecallCard = async (
  roomId: string,
  cardId: string,
  userId: string,
): Promise<{ shownOn: string; entries: OwnRecallEntry[] }> => {
  const entries = await loadCardTexts(roomId, cardId, userId);
  if (entries.some(({ body }) => body !== '')) return { shownOn: cardId, entries };
  // Not by its own texts: they can all have been taken back since.
  const other = await loadMergedInto(roomId, cardId);
  return other ? loadRecallCard(roomId, other, userId) : { shownOn: cardId, entries };
};

/**
 * What people say about a card and all that are put together with it, the oldest first, also
 * the empty ones that have been taken back.
 */
export const loadRecallComments = async (cardId: string): Promise<OwnRecallComment[]> => {
  const { data, error } = await supabase
    .schema('api')
    .rpc('load_recall_comments', { p_card_id: cardId })
    .abortSignal(timeout());
  if (error?.code === NOT_A_UUID) return [];
  if (error) throw error;

  return data.map((row) => ({ ...toComment(row), isOwn: row.is_own }));
};

/** The cards of a room that have become questions, the oldest question first. */
export const loadTakenOverCards = async (roomId: string): Promise<TakenOverRecallCard[]> => {
  const { data, error } = await supabase
    .from('recall_cards')
    .select('id, question_id')
    .eq('room_id', roomId)
    .not('taken_over_at', 'is', null)
    .order('taken_over_at')
    .order('id')
    .abortSignal(timeout());
  if (error) throw error;

  return data.map((row) => ({ id: row.id, questionId: row.question_id }));
};

/**
 * How long to wait at least after the connection is lost before the next try, and at most
 * twice as long: everybody in the room loses it at the same moment.
 */
const RECONNECT_MS = 5_000;

/**
 * Tells of every change to a text or a comment of the room, whoever makes it, until the
 * returned function is called. `onLive` says whether it can at the moment. Nothing is sent
 * again: what has happened before `onLive(true)` only a read finds out.
 */
export const watchRecallRoom = (
  roomId: string,
  {
    onEntry,
    onComment,
    onLive,
  }: {
    onEntry: (entry: RecallEntry) => void;
    onComment: (comment: RecallComment) => void;
    onLive: (isLive: boolean) => void;
  },
): (() => void) => {
  const changesOf = (table: string) =>
    ({ event: '*', schema: 'public', table, filter: `room_id=eq.${roomId}` }) as const;
  let current: RealtimeChannel | null = null;
  let reconnecting: ReturnType<typeof setTimeout> | undefined;
  let hasStopped = false;

  // Not `removeChannel`: in the version we use it forgets all other channels, too.
  const leave = async (channel: RealtimeChannel) => {
    await channel.unsubscribe();
    if (supabase.getChannels().length > 0) return;
    supabase.realtime.disconnect();
    // It keeps both. A long time without a connection would end in one join for every try,
    // and an unanswered sign of life would close the next connection.
    supabase.realtime.sendBuffer = [];
    supabase.realtime.pendingHeartbeatRef = null;
  };

  const connect = async () => {
    // With the login from the start. The library would send it only after joining.
    await supabase.realtime.setAuth();
    if (hasStopped) return;
    // A name of its own, because one with the same name may still be closing.
    const channel = supabase.channel(`recall/${roomId}/${crypto.randomUUID()}`);
    current = channel;
    channel
      // Without a text in it: a row deleted by hand, or one too large to send.
      .on<EntryRow>('postgres_changes', changesOf('recall_entries'), ({ new: row }) => {
        if (channel === current && 'body' in row) onEntry(toEntry(row));
      })
      .on<CommentRow>('postgres_changes', changesOf('recall_comments'), ({ new: row }) => {
        if (channel === current && 'body' in row) onComment(toComment(row));
      })
      // "SUBSCRIBED" comes seconds before the database really sends anything.
      .on('system', {}, ({ extension, status }) => {
        if (channel === current && extension === 'postgres_changes') onLive(status === 'ok');
      })
      .subscribe((status) => {
        if (status === 'SUBSCRIBED' || channel !== current) return;
        // The library connects again, but does not always join the channel again.
        current = null;
        onLive(false);
        void leave(channel);
        reconnecting = setTimeout(() => void connect(), RECONNECT_MS * (1 + Math.random()));
      });
  };
  void connect();

  return () => {
    hasStopped = true;
    clearTimeout(reconnecting);
    const channel = current;
    current = null;
    if (channel) void leave(channel);
  };
};

/** The texts an admin has hidden in this room. For everybody else nothing. */
export const loadHiddenRecallTexts = async (roomId: string): Promise<HiddenRecallText[]> => {
  const { data, error } = await supabase
    .from('recall_hidden_texts')
    .select('entry_id, body, hidden_at, recall_entries!inner(shown_on, kind)')
    .eq('recall_entries.room_id', roomId)
    // Hidden on several cards that have been put together it is still one text.
    .is('recall_entries.same_as', null)
    .abortSignal(timeout());
  if (error) throw error;

  return data.map(({ entry_id, body, hidden_at, recall_entries: entry }) => ({
    id: entry_id,
    cardId: entry.shown_on,
    kind: entry.kind as RecallKind,
    body,
    hiddenAt: hidden_at,
  }));
};

/** The same for comments. */
export const loadHiddenRecallComments = async (roomId: string): Promise<HiddenRecallText[]> => {
  const { data, error } = await supabase
    .from('recall_hidden_comments')
    .select('comment_id, body, hidden_at, recall_comments!inner(card_id)')
    .eq('recall_comments.room_id', roomId)
    .abortSignal(timeout());
  if (error) throw error;

  return data.map(({ comment_id, body, hidden_at, recall_comments: comment }) => ({
    id: comment_id,
    cardId: comment.card_id,
    kind: 'comment',
    body,
    hiddenAt: hidden_at,
  }));
};

/**
 * The functions that return nothing answer with "204 No Content". Any other success
 * comes from something in between, a login page of a Wi-Fi say.
 */
const expectNothing = ({ error, status }: { error: unknown; status: number }) => {
  if (error) throw error;
  if (status !== 204) throw new Error('recall: not the reply of the function');
};

/** Creates a room, or changes the one with this id. Only for an admin, who makes the id. */
export const saveRecallRoom = async (room: RecallRoom) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('save_recall_room', {
        p_id: room.id,
        p_exam_name: room.examName,
        p_exam_semester: room.examSemester,
        p_exam_year: room.examYear,
        p_opens_at: room.opensAt,
      })
      .abortSignal(timeout()),
  );

/** A new question, to begin with only what it was about. The caller makes the id. */
export const addRecallCard = async (card: { id: string; roomId: string; topic: string }) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('add_recall_card', { p_id: card.id, p_room_id: card.roomId, p_topic: card.topic })
      .abortSignal(timeout()),
  );

/** Adds a text and returns its id. If it is there already, that confirms it. */
export const addRecallEntry = async (entry: {
  cardId: string;
  kind: RecallTextKind;
  body: string;
}): Promise<string> => {
  const { data, error } = await supabase
    .schema('api')
    .rpc('add_recall_entry', { p_card_id: entry.cardId, p_kind: entry.kind, p_body: entry.body })
    .abortSignal(timeout());
  if (error) throw error;
  if (typeof data !== 'string') throw new Error('recall: not the reply of the function');
  return data;
};

/** Says that a text was there, or takes it back. The author's only one goes with it. */
export const confirmRecallEntry = async (entryId: string, confirm: boolean) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('confirm_recall_entry', { p_entry_id: entryId, p_confirm: confirm })
      .abortSignal(timeout()),
  );

/** Takes an answer for the right one, or takes that back. One vote per card. */
export const voteRecallEntry = async (entryId: string, vote: boolean) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('vote_recall_entry', { p_entry_id: entryId, p_vote: vote })
      .abortSignal(timeout()),
  );

/** Hides a text from everybody but the admins, or shows it again. Only for an admin. */
export const hideRecallEntry = async (entryId: string, hide: boolean) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('hide_recall_entry', { p_entry_id: entryId, p_hide: hide })
      .abortSignal(timeout()),
  );

/** Says something about a card. The caller makes the id. */
export const addRecallComment = async (comment: { id: string; cardId: string; body: string }) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('add_recall_comment', {
        p_id: comment.id,
        p_card_id: comment.cardId,
        p_body: comment.body,
      })
      .abortSignal(timeout()),
  );

/** Deletes an own comment for good. */
export const takeBackRecallComment = async (commentId: string) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('take_back_recall_comment', { p_comment_id: commentId })
      .abortSignal(timeout()),
  );

/** Hides a comment from everybody but the admins, or shows it again. Only for an admin. */
export const hideRecallComment = async (commentId: string, hide: boolean) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('hide_recall_comment', { p_comment_id: commentId, p_hide: hide })
      .abortSignal(timeout()),
  );

/** Puts a card to another one about the same question. Together already: nothing happens. */
export const mergeRecallCards = async (cards: { cardId: string; intoCardId: string }) => {
  const { data, error } = await supabase
    .schema('api')
    .rpc('merge_recall_cards', { p_card_id: cards.cardId, p_into_card_id: cards.intoCardId })
    .abortSignal(timeout());
  if (error) throw error;
  // The card to take off again, or null if they were together already.
  if (typeof data !== 'string' && data !== null) {
    throw new Error('recall: not the reply of the function');
  }
};

/** Takes a card off the one it has been put to, with all that was written on it. */
export const splitRecallCard = async (cardId: string) =>
  expectNothing(
    await supabase
      .schema('api')
      .rpc('split_recall_card', { p_card_id: cardId })
      .abortSignal(timeout()),
  );
