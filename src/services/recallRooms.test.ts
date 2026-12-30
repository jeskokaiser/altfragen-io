import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queriesFor, queueResponse, resetSupabaseDouble } from '@/test/supabaseDouble';

vi.mock('@/integrations/supabase/client', async () => ({
  supabase: (await import('@/test/supabaseDouble')).supabaseDouble,
}));

import {
  addRecallCard,
  addRecallEntry,
  confirmRecallEntry,
  hideRecallEntry,
  loadHiddenRecallTexts,
  loadRecallCard,
  loadRecallEntries,
  loadRecallRoom,
  loadRecallRooms,
  saveRecallRoom,
  voteRecallEntry,
} from './recallRooms';

const argsOf = (fn: string) => queriesFor(fn).map(({ ops }) => ops[0].args[0]);
const filtersOf = (table: string) =>
  queriesFor(table)[0]
    .ops.filter(({ method }) => ['eq', 'not'].includes(method))
    .map(({ args }) => args);

const row = {
  id: 'e1',
  card_id: 'c1',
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
    expect(await loadRecallCard('r1', 'c1', 'u1')).toEqual([
      { ...entry, isAuthor: false, isConfirmed: false, isVotedFor: false },
      { ...entry, isAuthor: true, isConfirmed: false, isVotedFor: true },
    ]);
    expect(filtersOf('recall_entries')).toEqual([
      ['room_id', 'r1'],
      ['card_id', 'c1'],
      ['recall_confirmations.user_id', 'u1'],
      ['recall_votes.user_id', 'u1'],
    ]);
  });

  it('finds nothing on a card with a mistyped link', async () => {
    queueResponse('recall_entries', { error: { code: '22P02' } });
    expect(await loadRecallCard('r1', 'kaputt', 'u1')).toEqual([]);
  });
});

describe('loadHiddenRecallTexts', () => {
  it('reads those of one room, with the question each belongs to', async () => {
    queueResponse('recall_hidden_texts', {
      data: [{ entry_id: 'e1', body: 'Unsinn', recall_entries: { card_id: 'c1', kind: 'answer' } }],
    });
    expect(await loadHiddenRecallTexts('r1')).toEqual([
      { entryId: 'e1', cardId: 'c1', kind: 'answer', body: 'Unsinn' },
    ]);
    expect(filtersOf('recall_hidden_texts')).toEqual([['recall_entries.room_id', 'r1']]);
    // Without `!inner` the filter would leave every text of the other rooms in.
    const [{ args }] = queriesFor('recall_hidden_texts')[0].ops;
    expect(args[0]).toContain('recall_entries!inner(');
  });

  it('throws when the read fails', async () => {
    queueResponse('recall_hidden_texts', { error: { message: 'boom' } });
    await expect(loadHiddenRecallTexts('r1')).rejects.toEqual({ message: 'boom' });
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

  it('does not take the reply of something else for a success', async () => {
    queueResponse('confirm_recall_entry', { data: '<html>', status: 200 });
    await expect(confirmRecallEntry('e1', true)).rejects.toThrow('not the reply');
    queueResponse('add_recall_entry', { data: null });
    await expect(addRecallEntry({ cardId: 'c1', kind: 'topic', body: 'x' })).rejects.toThrow(
      'not the reply',
    );
  });

  it('throws what the function refuses', async () => {
    queueResponse('vote_recall_entry', { error: { code: '42501' } });
    await expect(voteRecallEntry('e1', true)).rejects.toEqual({ code: '42501' });
  });
});
