import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queriesFor, queueResponse, resetSupabaseDouble } from '@/test/supabaseDouble';

vi.mock('@/integrations/supabase/client', async () => ({
  supabase: (await import('@/test/supabaseDouble')).supabaseDouble,
}));

import {
  countSessionQuestions,
  loadSessionChoices,
  pickSessionQuestions,
} from './sessionSelection';

const argsOf = (fn: string) => queriesFor(fn).map(({ ops }) => ops[0].args[0]);

beforeEach(resetSupabaseDouble);

describe('loadSessionChoices', () => {
  it('asks for the given question sets and renames the column', async () => {
    const choice = { questions: 2, subjects: ['Anatomie'], years: ['2025'] };
    queueResponse('load_session_choices', { data: [{ exam_name: 'B1', ...choice }] });

    expect(await loadSessionChoices(['B1', 'B2'])).toEqual([{ examName: 'B1', ...choice }]);
    expect(argsOf('load_session_choices')).toEqual([{ p_exam_names: ['B1', 'B2'] }]);
  });

  it('throws when the read fails', async () => {
    queueResponse('load_session_choices', { error: { message: 'boom' } });
    await expect(loadSessionChoices()).rejects.toEqual({ message: 'boom' });
  });
});

describe('counting and picking', () => {
  const filters = { p_subjects: ['Anatomie'] };

  it('counts without asking for questions', async () => {
    queueResponse('pick_session_questions', { data: [{ total: 7, question_ids: [] }] });

    expect(await countSessionQuestions(filters)).toBe(7);
    expect(argsOf('pick_session_questions')).toEqual([filters]);
  });

  it('picks with the same filters, in the order and number asked for', async () => {
    queueResponse('pick_session_questions', { data: [{ total: 7, question_ids: ['b', 'a'] }] });

    expect(await pickSessionQuestions({ filters, order: 'random', count: 2 })).toEqual(['b', 'a']);
    expect(argsOf('pick_session_questions')).toEqual([
      { ...filters, p_order: 'random', p_count: 2 },
    ]);
  });

  it('throws when the function refuses', async () => {
    queueResponse('pick_session_questions', { error: { code: '22023' } });
    await expect(countSessionQuestions({})).rejects.toEqual({ code: '22023' });
  });
});
