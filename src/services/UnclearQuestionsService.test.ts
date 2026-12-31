import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queriesFor, queueResponse, resetSupabaseDouble } from '@/test/supabaseDouble';

vi.mock('@/integrations/supabase/client', async () => ({
  supabase: (await import('@/test/supabaseDouble')).supabaseDouble,
}));

import { UnclearQuestionsService } from './UnclearQuestionsService';

beforeEach(resetSupabaseDouble);

describe('listUnclearWithQuestions', () => {
  it('brings both images of a question, for the dialog that edits it', async () => {
    const images = {
      image_key: 'frage.png',
      show_image_after_answer: false,
      solution_image_key: 'loesung.png',
    };
    queueResponse('user_ignored_questions', {
      data: [{ id: 'i1', question_id: 'q1', questions: { id: 'q1', ...images } }],
    });

    const questions = await UnclearQuestionsService.listUnclearWithQuestions('user-1');

    expect(questions).toEqual([expect.objectContaining({ id: 'q1', ...images })]);
    const [{ ops }] = queriesFor('user_ignored_questions');
    const columns = String(ops.find(({ method }) => method === 'select')?.args[0]);
    expect(columns.split(/[\s,()]+/)).toEqual(expect.arrayContaining(Object.keys(images)));
  });
});
