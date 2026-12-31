import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queriesFor, queueResponse, resetSupabaseDouble } from '@/test/supabaseDouble';

vi.mock('@/integrations/supabase/client', async () => ({
  supabase: (await import('@/test/supabaseDouble')).supabaseDouble,
}));

import {
  addRecallCard,
  addRecallComment,
  addRecallEntry,
  confirmRecallEntry,
  hideRecallComment,
  hideRecallEntry,
  loadHiddenRecallComments,
  loadHiddenRecallTexts,
  loadRecallCard,
  loadRecallComments,
  loadRecallEntries,
  loadRecallRoom,
  loadRecallRooms,
  loadTakenOverCards,
  mergeRecallCards,
  saveRecallRoom,
  splitRecallCard,
  takeBackRecallComment,
  voteRecallEntry,
} from './recallRooms';

const argsOf = (fn: string) => queriesFor(fn).map(({ ops }) => ops[0].args[0]);
const filtersOf = (table: string, n = 0) => {
  const { ops } = queriesFor(table)[n];
  return ops.filter(({ method }) => ['eq', 'is', 'not'].includes(method)).map(({ args }) => args);
};

const AT = '2027-02-15T13:00:00Z';
const row = {
  id: 'e1',
  card_id: 'c1',
  shown_on: 'c1',
  same_as: null,
  kind: 'answer',
  body: 'Aortenstenose',
  confirmed_by: 2,
  votes: 1,
  created_at: '2027-02-15T12:00:00Z',
  updated_at: '2027-02-15T12:05:00Z',
};
const entry = {
  id: 'e1',
  cardId: 'c1',
  shownOn: 'c1',
  sameAs: null,
  kind: 'answer',
  body: 'Aortenstenose',
  confirmedBy: 2,
  votes: 1,
  createdAt: '2027-02-15T12:00:00Z',
  updatedAt: '2027-02-15T12:05:00Z',
};

beforeEach(resetSupabaseDouble);

describe('loadRecallRoom', () => {
  it('returns the room', async () => {
    queueResponse('recall_rooms', {
      data: {
        id: 'r1',
        exam_name: 'E3',
        exam_semester: 'WS',
        exam_year: '2026',
        opens_at: '2027-02-15T12:00:00Z',
      },
    });
    expect(await loadRecallRoom('r1')).toEqual({
      id: 'r1',
      examName: 'E3',
      examSemester: 'WS',
      examYear: '2026',
      opensAt: '2027-02-15T12:00:00Z',
    });
  });

  it('knows no room for a link that is wrong or not for this user', async () => {
    queueResponse('recall_rooms', { data: null });
    expect(await loadRecallRoom('r2')).toBeNull();
    queueResponse('recall_rooms', { error: { code: '22P02' } });
    expect(await loadRecallRoom('kaputt')).toBeNull();
  });

  it('throws when the read fails, so that a room does not look missing', async () => {
    queueResponse('recall_rooms', { error: { message: 'boom' } });
    await expect(loadRecallRoom('r1')).rejects.toEqual({ message: 'boom' });
  });
});

describe('loadRecallRooms', () => {
  it('returns every room the user may see', async () => {
    const row = { exam_semester: 'WS', exam_year: '2026', opens_at: '2027-02-15T12:00:00Z' };
    queueResponse('recall_rooms', {
      data: [
        { id: 'r1', exam_name: 'E3', ...row },
        { id: 'r2', exam_name: 'F3', ...row },
      ],
    });
    const room = { examSemester: 'WS', examYear: '2026', opensAt: '2027-02-15T12:00:00Z' };
    expect(await loadRecallRooms()).toEqual([
      { id: 'r1', examName: 'E3', ...room },
      { id: 'r2', examName: 'F3', ...room },
    ]);
  });

  it('throws when the read fails', async () => {
    queueResponse('recall_rooms', { error: { message: 'boom' } });
    await expect(loadRecallRooms()).rejects.toEqual({ message: 'boom' });
  });
});

describe('reading texts', () => {
  it('reads those of a room, and tells which have been taken back', async () => {
    queueResponse('recall_entries', { data: [row, { ...row, body: null }], count: 2 });
    expect(await loadRecallEntries('r1')).toEqual([entry, { ...entry, body: '' }]);
    expect(filtersOf('recall_entries')).toEqual([['room_id', 'r1']]);
  });

  it('reads those of a card with what this user has done, and of nobody else', async () => {
    queueResponse('recall_entries', {
      data: [
        { ...row, recall_confirmations: [], recall_votes: [] },
        {
          ...row,
          recall_confirmations: [{ is_author: true, confirmed: false }],
          recall_votes: [{ id: 'v1' }],
        },
      ],
    });
    expect(await loadRecallCard('r1', 'c1', 'u1')).toEqual({
      shownOn: 'c1',
      entries: [
        { ...entry, isAuthor: false, isConfirmed: false, isVotedFor: false },
        { ...entry, isAuthor: true, isConfirmed: false, isVotedFor: true },
      ],
    });
    expect(queriesFor('recall_entries')).toHaveLength(1);
    expect(filtersOf('recall_entries')).toEqual([
      ['room_id', 'r1'],
      ['shown_on', 'c1'],
      ['recall_confirmations.user_id', 'u1'],
      ['recall_votes.user_id', 'u1'],
    ]);
  });

  it('finds nothing on a card with a mistyped link', async () => {
    queueResponse('recall_entries', { error: { code: '22P02' } });
    queueResponse('recall_cards', { error: { code: '22P02' } });
    expect(await loadRecallCard('r1', 'kaputt', 'u1')).toEqual({ shownOn: 'kaputt', entries: [] });
  });

  const read = (changes: object) => ({
    ...row,
    recall_confirmations: [],
    recall_votes: [],
    ...changes,
  });
  const empty = read({ body: null, confirmed_by: 0, votes: 0 });

  it('follows a card that has been put to another one, also if none of its texts is left', async () => {
    queueResponse('recall_entries', { data: [empty] });
    queueResponse('recall_cards', { data: { merged_into: 'c2' } });
    queueResponse('recall_entries', { data: [] });
    queueResponse('recall_cards', { data: { merged_into: 'c3' } });
    queueResponse('recall_entries', { data: [read({ card_id: 'c3', shown_on: 'c3' })] });
    const { shownOn, entries } = await loadRecallCard('r1', 'c1', 'u1');
    expect([shownOn, entries.map(({ cardId }) => cardId)]).toEqual(['c3', ['c3']]);
    expect([0, 1, 2].map((n) => filtersOf('recall_entries', n)[1])).toEqual([
      ['shown_on', 'c1'],
      ['shown_on', 'c2'],
      ['shown_on', 'c3'],
    ]);
  });

  it('stays with a card that has only empty texts, which later changes may fill', async () => {
    queueResponse('recall_entries', { data: [empty] });
    queueResponse('recall_cards', { data: { merged_into: null } });
    const { shownOn, entries } = await loadRecallCard('r1', 'c1', 'u1');
    expect([shownOn, entries.map(({ id }) => id)]).toEqual(['c1', ['e1']]);
  });

  it('throws when it cannot find out, so that the question does not look gone', async () => {
    queueResponse('recall_entries', { data: [] });
    queueResponse('recall_cards', { error: { message: 'boom' } });
    await expect(loadRecallCard('r1', 'c1', 'u1')).rejects.toEqual({ message: 'boom' });
  });
});

describe('loadTakenOverCards', () => {
  it('reads only the cards of a room that have become questions', async () => {
    queueResponse('recall_cards', {
      data: [
        { id: 'c1', question_id: 'q1' },
        { id: 'c2', question_id: null },
      ],
    });
    expect(await loadTakenOverCards('r1')).toEqual([
      { id: 'c1', questionId: 'q1' },
      { id: 'c2', questionId: null },
    ]);
    expect(filtersOf('recall_cards')).toEqual([
      ['room_id', 'r1'],
      ['taken_over_at', 'is', null],
    ]);
  });

  it('throws when the read fails, so that no card looks as if it were still open', async () => {
    queueResponse('recall_cards', { error: { message: 'boom' } });
    await expect(loadTakenOverCards('r1')).rejects.toEqual({ message: 'boom' });
  });
});

describe('loadHiddenRecallTexts', () => {
  it('reads those of one room, with the question each belongs to', async () => {
    queueResponse('recall_hidden_texts', {
      data: [
        {
          entry_id: 'e1',
          body: 'Unsinn',
          hidden_at: AT,
          recall_entries: { shown_on: 'c1', kind: 'answer' },
        },
      ],
    });
    expect(await loadHiddenRecallTexts('r1')).toEqual([
      { id: 'e1', cardId: 'c1', kind: 'answer', body: 'Unsinn', hiddenAt: AT },
    ]);
    expect(filtersOf('recall_hidden_texts')).toEqual([
      ['recall_entries.room_id', 'r1'],
      // One that is hidden on two cards put together is listed once.
      ['recall_entries.same_as', null],
    ]);
    // Without `!inner` the filter would leave every text of the other rooms in.
    const [{ args }] = queriesFor('recall_hidden_texts')[0].ops;
    expect(args[0]).toContain('recall_entries!inner(');
  });

  it('throws when the read fails', async () => {
    queueResponse('recall_hidden_texts', { error: { message: 'boom' } });
    await expect(loadHiddenRecallTexts('r1')).rejects.toEqual({ message: 'boom' });
  });
});

describe('comments', () => {
  const comment = {
    id: 'k1',
    card_id: 'c2',
    body: 'Laut Skript nicht.',
    created_at: '2027-02-15T12:00:00Z',
    updated_at: '2027-02-15T12:05:00Z',
  };

  it('reads those of a card, and tells the own ones and which have been taken back', async () => {
    const back = { ...comment, id: 'k2', body: null, is_own: true };
    queueResponse('load_recall_comments', { data: [{ ...comment, is_own: false }, back] });
    const read = {
      id: 'k1',
      cardId: 'c2',
      body: 'Laut Skript nicht.',
      createdAt: '2027-02-15T12:00:00Z',
      updatedAt: '2027-02-15T12:05:00Z',
      isOwn: false,
    };
    expect(await loadRecallComments('c1')).toEqual([
      read,
      { ...read, id: 'k2', body: '', isOwn: true },
    ]);
    expect(argsOf('load_recall_comments')).toEqual([{ p_card_id: 'c1' }]);
  });

  it('finds none with a mistyped link, and throws when the read fails', async () => {
    queueResponse('load_recall_comments', { error: { code: '22P02' } });
    expect(await loadRecallComments('kaputt')).toEqual([]);
    queueResponse('load_recall_comments', { error: { message: 'boom' } });
    await expect(loadRecallComments('c1')).rejects.toEqual({ message: 'boom' });
  });

  it('reads the hidden ones of one room, with the card each was written on', async () => {
    queueResponse('recall_hidden_comments', {
      data: [
        { comment_id: 'k1', body: 'Unsinn', hidden_at: AT, recall_comments: { card_id: 'c2' } },
      ],
    });
    expect(await loadHiddenRecallComments('r1')).toEqual([
      { id: 'k1', cardId: 'c2', kind: 'comment', body: 'Unsinn', hiddenAt: AT },
    ]);
    expect(filtersOf('recall_hidden_comments')).toEqual([['recall_comments.room_id', 'r1']]);
    const [{ args }] = queriesFor('recall_hidden_comments')[0].ops;
    expect(args[0]).toContain('recall_comments!inner(');
    queueResponse('recall_hidden_comments', { error: { message: 'boom' } });
    await expect(loadHiddenRecallComments('r1')).rejects.toEqual({ message: 'boom' });
  });

  it('passes on what is said, taken back and hidden', async () => {
    queueResponse('add_recall_comment', { status: 204 });
    queueResponse('take_back_recall_comment', { status: 204 });
    queueResponse('hide_recall_comment', { status: 204 });
    await addRecallComment({ id: 'k1', cardId: 'c1', body: 'Eher die Aorta' });
    await takeBackRecallComment('k1');
    await hideRecallComment('k1', true);
    expect(argsOf('add_recall_comment')).toEqual([
      { p_id: 'k1', p_card_id: 'c1', p_body: 'Eher die Aorta' },
    ]);
    expect(argsOf('take_back_recall_comment')).toEqual([{ p_comment_id: 'k1' }]);
    expect(argsOf('hide_recall_comment')).toEqual([{ p_comment_id: 'k1', p_hide: true }]);
  });
});

describe('writing', () => {
  it('passes on what was written', async () => {
    queueResponse('add_recall_card', { status: 204 });
    queueResponse('add_recall_entry', { data: 'e1' });
    queueResponse('confirm_recall_entry', { status: 204 });
    queueResponse('vote_recall_entry', { status: 204 });
    queueResponse('hide_recall_entry', { status: 204 });

    await addRecallCard({ id: 'c1', roomId: 'r1', topic: 'Herztöne' });
    expect(await addRecallEntry({ cardId: 'c1', kind: 'answer', body: 'Alpha' })).toBe('e1');
    await confirmRecallEntry('e1', false);
    await voteRecallEntry('e1', true);
    await hideRecallEntry('e1', false);

    expect(argsOf('add_recall_card')).toEqual([
      { p_id: 'c1', p_room_id: 'r1', p_topic: 'Herztöne' },
    ]);
    expect(argsOf('add_recall_entry')).toEqual([
      { p_card_id: 'c1', p_kind: 'answer', p_body: 'Alpha' },
    ]);
    expect(argsOf('confirm_recall_entry')).toEqual([{ p_entry_id: 'e1', p_confirm: false }]);
    expect(argsOf('vote_recall_entry')).toEqual([{ p_entry_id: 'e1', p_vote: true }]);
    expect(argsOf('hide_recall_entry')).toEqual([{ p_entry_id: 'e1', p_hide: false }]);
  });

  it('creates a room with everything about it', async () => {
    queueResponse('save_recall_room', { status: 204 });
    await saveRecallRoom({
      id: 'r1',
      examName: 'E3',
      examSemester: 'WS',
      examYear: '2026',
      opensAt: '2027-02-15T12:00:00Z',
    });
    expect(argsOf('save_recall_room')).toEqual([
      {
        p_id: 'r1',
        p_exam_name: 'E3',
        p_exam_semester: 'WS',
        p_exam_year: '2026',
        p_opens_at: '2027-02-15T12:00:00Z',
      },
    ]);
  });

  it('puts cards together and takes them apart', async () => {
    queueResponse('merge_recall_cards', { data: 'c1' });
    queueResponse('merge_recall_cards', { data: null }); // together already
    queueResponse('split_recall_card', { status: 204 });
    await mergeRecallCards({ cardId: 'c1', intoCardId: 'c2' });
    await mergeRecallCards({ cardId: 'c1', intoCardId: 'c2' });
    await splitRecallCard('c1');
    expect(argsOf('merge_recall_cards')[0]).toEqual({ p_card_id: 'c1', p_into_card_id: 'c2' });
    expect(argsOf('split_recall_card')).toEqual([{ p_card_id: 'c1' }]);
  });

  it('does not take the reply of something else for a success', async () => {
    queueResponse('confirm_recall_entry', { data: '<html>', status: 200 });
    await expect(confirmRecallEntry('e1', true)).rejects.toThrow('not the reply');
    queueResponse('add_recall_entry', { data: null });
    await expect(addRecallEntry({ cardId: 'c1', kind: 'topic', body: 'x' })).rejects.toThrow(
      'not the reply',
    );
    queueResponse('merge_recall_cards', { data: { login: true } });
    await expect(mergeRecallCards({ cardId: 'c1', intoCardId: 'c2' })).rejects.toThrow(
      'not the reply',
    );
  });

  it('throws what the function refuses', async () => {
    queueResponse('vote_recall_entry', { error: { code: '42501' } });
    await expect(voteRecallEntry('e1', true)).rejects.toEqual({ code: '42501' });
  });
});
