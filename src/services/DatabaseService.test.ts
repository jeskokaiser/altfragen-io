import { beforeEach, describe, expect, it, vi } from 'vitest';
import { payloadOf, queriesFor, queueResponse, resetSupabaseDouble } from '@/test/supabaseDouble';

vi.mock('@/integrations/supabase/client', async () => ({
  supabase: (await import('@/test/supabaseDouble')).supabaseDouble,
}));

import {
  fetchQuestion,
  fetchQuestionsByFilename,
  fetchSubjectsAndImages,
  updateQuestion,
} from './DatabaseService';

beforeEach(resetSupabaseDouble);

describe('fetchQuestion', () => {
  it('returns one question as the app knows it', async () => {
    queueResponse('questions', { data: { id: 'q1', question: 'Wo?', exam_semester: 'WS' } });
    expect(await fetchQuestion('q1')).toMatchObject({ id: 'q1', question: 'Wo?', semester: 'WS' });
    expect(queriesFor('questions')[0].ops).toContainEqual({ method: 'eq', args: ['id', 'q1'] });
  });

  it('knows none for a link that is wrong or not for this user', async () => {
    queueResponse('questions', { data: null });
    expect(await fetchQuestion('q2')).toBeNull();
    queueResponse('questions', { error: { code: '22P02' } });
    expect(await fetchQuestion('kaputt')).toBeNull();
  });

  it('throws when the read fails, so that a question does not look deleted', async () => {
    queueResponse('questions', { error: { message: 'boom' } });
    await expect(fetchQuestion('q1')).rejects.toEqual({ message: 'boom' });
  });
});

describe('updateQuestion', () => {
  const updatedRow = {
    id: 'q1',
    question: 'Neu',
    option_a: 'A',
    subject: 'Anatomie',
    visibility: 'university',
    question_case: 4,
    case_text: 'Fall 4',
  };

  it('writes the given fields under their column names, and only those', async () => {
    queueResponse('questions', { data: updatedRow });

    await updateQuestion('q1', {
      question: 'Neu',
      optionA: 'A',
      correctAnswer: 'B',
      difficulty: 2,
      show_image_after_answer: true,
      image_key: null,
      solution_image_key: null,
    });

    const [query] = queriesFor('questions');
    expect(payloadOf(query, 'update')).toEqual({
      question: 'Neu',
      option_a: 'A',
      correct_answer: 'B',
      difficulty: 2,
      show_image_after_answer: true,
      image_key: null,
      solution_image_key: null,
    });
    expect(query.ops).toContainEqual({ method: 'eq', args: ['id', 'q1'] });
  });

  it("shares a question with the editor's university, university_id included", async () => {
    queueResponse('questions', { data: updatedRow });

    await updateQuestion('q1', { visibility: 'university' }, 'uni-1');

    expect(payloadOf(queriesFor('questions')[0], 'update')).toEqual({
      visibility: 'university',
      university_id: 'uni-1',
    });
  });

  it.each(['private', 'public'] as const)(
    'clears university_id when a question becomes %s',
    async (visibility) => {
      // A public question with a university_id is left out of every public list;
      // RLS does not stop it being stored.
      queueResponse('questions', { data: updatedRow });

      await updateQuestion('q1', { visibility }, 'uni-1');

      expect(payloadOf(queriesFor('questions')[0], 'update')).toEqual({
        visibility,
        university_id: null,
      });
    },
  );

  it('refuses to share with a university without one, before writing anything', async () => {
    // The question this left behind is shared with no one: one exists.
    await expect(updateQuestion('q1', { visibility: 'university' }, null)).rejects.toThrow(
      'university',
    );
    expect(queriesFor('questions')).toHaveLength(0);
  });

  it('leaves university_id alone when the visibility is not part of the change', async () => {
    // An admin editing another university's question must not move it.
    queueResponse('questions', { data: updatedRow });

    await updateQuestion('q1', { question: 'Neu' }, 'uni-admin');

    expect(payloadOf(queriesFor('questions')[0], 'update')).toEqual({ question: 'Neu' });
  });

  it('writes semester, year and exam name to their exam_ columns', async () => {
    // What the upload review saves for every question.
    queueResponse('questions', { data: updatedRow });

    await updateQuestion('q1', { semester: 'WS', year: '2025', exam_name: 'Anatomie' });

    expect(payloadOf(queriesFor('questions')[0], 'update')).toEqual({
      exam_semester: 'WS',
      exam_year: '2025',
      exam_name: 'Anatomie',
    });
  });

  it('writes a cleared semester as null rather than leaving it out', async () => {
    queueResponse('questions', { data: updatedRow });

    await updateQuestion('q1', { semester: null, year: null });

    expect(payloadOf(queriesFor('questions')[0], 'update')).toEqual({
      exam_semester: null,
      exam_year: null,
    });
  });

  it('returns the stored row through the shared mapper, case text included', async () => {
    // The question editor used to map the row by hand and dropped the case.
    queueResponse('questions', { data: updatedRow });

    const question = await updateQuestion('q1', { question: 'Neu' });

    expect(question).toMatchObject({
      id: 'q1',
      question: 'Neu',
      optionA: 'A',
      visibility: 'university',
      question_case: 4,
      case_text: 'Fall 4',
    });
  });

  it('throws on a failed write', async () => {
    queueResponse('questions', { error: { message: 'boom' } });

    await expect(updateQuestion('q1', { question: 'Neu' })).rejects.toEqual({ message: 'boom' });
  });
});

describe('fetchQuestionsByFilename', () => {
  it("reads the user's questions from one file, in upload order, mapped", async () => {
    queueResponse('questions', {
      data: [{ id: 'q1', question: 'Frage', exam_semester: 'SS', exam_year: '2024' }],
    });

    const [question] = await fetchQuestionsByFilename('Anatomie.pdf', 'user-1');

    const { ops } = queriesFor('questions')[0];
    expect(ops).toContainEqual({ method: 'eq', args: ['user_id', 'user-1'] });
    expect(ops).toContainEqual({ method: 'eq', args: ['filename', 'Anatomie.pdf'] });
    expect(ops).toContainEqual({ method: 'order', args: ['created_at', { ascending: true }] });
    expect(question).toMatchObject({ id: 'q1', semester: 'SS', year: '2024' });
  });

  it('throws on a failed read', async () => {
    queueResponse('questions', { error: { message: 'boom' } });

    await expect(fetchQuestionsByFilename('Anatomie.pdf', 'user-1')).rejects.toEqual({
      message: 'boom',
    });
  });
});

describe('fetchSubjectsAndImages', () => {
  it('reads them by id, at most 100 at a time', async () => {
    const ids = Array.from({ length: 150 }, (_, i) => `q${i}`);
    queueResponse('questions', {
      data: [
        { id: 'q0', subject: 'Anatomie', image_key: 'x.png' },
        { id: 'q1', subject: '', image_key: null },
      ],
    });
    queueResponse('questions', { data: [{ id: 'q149', subject: 'Physiologie', image_key: null }] });

    const stored = await fetchSubjectsAndImages(ids);

    expect([...stored]).toEqual([
      ['q0', { subject: 'Anatomie', image_key: 'x.png' }],
      ['q1', { subject: '', image_key: null }],
      ['q149', { subject: 'Physiologie', image_key: null }],
    ]);
    expect(queriesFor('questions').map(({ ops }) => ops.find((op) => op.method === 'in'))).toEqual([
      { method: 'in', args: ['id', ids.slice(0, 100)] },
      { method: 'in', args: ['id', ids.slice(100)] },
    ]);
  });

  it('fails when a part cannot be read', async () => {
    queueResponse('questions', { error: new Error('offline') });

    await expect(fetchSubjectsAndImages(['q0'])).rejects.toThrow('offline');
  });
});
