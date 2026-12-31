import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queriesFor, queueResponse, resetSupabaseDouble } from '@/test/supabaseDouble';

vi.mock('@/integrations/supabase/client', async () => ({
  supabase: (await import('@/test/supabaseDouble')).supabaseDouble,
}));

import {
  countExamQuestions,
  listQuestionExamNames,
  listQuestionSubjects,
  searchQuestions,
  suggestExamNames,
} from './QuestionSearchService';

beforeEach(resetSupabaseDouble);

describe('searchQuestions', () => {
  it('finds shared questions that have no owner, and leaves the own ones to the first query', async () => {
    await searchQuestions({ userId: 'user-1', universityId: 'uni-1' });

    const filters = queriesFor('questions').map(({ ops }) =>
      ops.filter(({ method }) => !['select', 'order', 'range'].includes(method)),
    );
    const notOwn = { method: 'or', args: ['user_id.is.null,user_id.neq.user-1'] };
    expect(filters).toEqual([
      [{ method: 'eq', args: ['user_id', 'user-1'] }],
      [
        { method: 'eq', args: ['university_id', 'uni-1'] },
        { method: 'eq', args: ['visibility', 'university'] },
        notOwn,
      ],
      [
        { method: 'eq', args: ['visibility', 'public'] },
        { method: 'is', args: ['university_id', null] },
        notOwn,
      ],
    ]);
  });

  it('brings both images of a question, for the dialog that edits it', async () => {
    const images = {
      image_key: 'frage.png',
      show_image_after_answer: false,
      solution_image_key: 'loesung.png',
    };
    queueResponse('questions', { data: [{ id: 'q1', ...images }], count: 1 });

    const { questions } = await searchQuestions({ userId: 'user-1', universityId: null });

    expect(questions).toEqual([expect.objectContaining({ id: 'q1', ...images })]);
    const [{ ops }] = queriesFor('questions');
    const columns = String(ops.find(({ method }) => method === 'select')?.args[0]);
    expect(columns.split(/[\s,]+/)).toEqual(expect.arrayContaining(Object.keys(images)));
  });
});

describe('listQuestionSubjects', () => {
  it('asks the database function, not the questions table', async () => {
    await listQuestionSubjects();

    expect(queriesFor('list_question_subjects')).toHaveLength(1);
    expect(queriesFor('questions')).toHaveLength(0);
  });

  it('sorts the subjects the German way', async () => {
    queueResponse('list_question_subjects', {
      data: ['Zahnmedizin', 'Ökologie', 'anatomie', 'Biochemie'],
    });

    // Umlauts sort with their base letter, and case does not split the list.
    expect(await listQuestionSubjects()).toEqual([
      'anatomie',
      'Biochemie',
      'Ökologie',
      'Zahnmedizin',
    ]);
  });

  it('keeps the empty subject, which the picker shows as unknown', async () => {
    queueResponse('list_question_subjects', { data: ['Anatomie', ''] });

    expect(await listQuestionSubjects()).toEqual(['', 'Anatomie']);
  });

  it('returns no subjects for a user who can read no questions', async () => {
    queueResponse('list_question_subjects', { data: [] });

    expect(await listQuestionSubjects()).toEqual([]);
  });

  it('throws on a failed call', async () => {
    queueResponse('list_question_subjects', { error: { message: 'boom' } });

    await expect(listQuestionSubjects()).rejects.toEqual({ message: 'boom' });
  });
});

describe('listQuestionExamNames', () => {
  it('asks the database function, not the questions table', async () => {
    await listQuestionExamNames();

    expect(queriesFor('list_question_exam_names')).toHaveLength(1);
    expect(queriesFor('questions')).toHaveLength(0);
  });

  it('sorts as the admin editor always did, by code unit', async () => {
    queueResponse('list_question_exam_names', { data: ['Physiologie', 'Anatomie', 'anatomie'] });

    expect(await listQuestionExamNames()).toEqual(['Anatomie', 'Physiologie', 'anatomie']);
  });

  it('leaves out an empty name, as the editor did', async () => {
    queueResponse('list_question_exam_names', { data: ['', 'Anatomie'] });

    expect(await listQuestionExamNames()).toEqual(['Anatomie']);
  });

  it('throws on a failed call', async () => {
    queueResponse('list_question_exam_names', { error: { message: 'boom' } });

    await expect(listQuestionExamNames()).rejects.toEqual({ message: 'boom' });
  });
});

describe('countExamQuestions', () => {
  it('counts without loading the questions, for one exam of one university', async () => {
    queueResponse('questions', { count: 200 });
    queueResponse('questions', { count: 30 });

    expect(await countExamQuestions('uni', 'A2')).toEqual({ total: 200, withoutSubject: 30 });

    const queries = queriesFor('questions');
    expect(queries).toHaveLength(2);
    queries.forEach(({ ops }) => {
      expect(ops).toContainEqual({
        method: 'select',
        args: ['id', { count: 'exact', head: true }],
      });
      expect(ops).toContainEqual({ method: 'eq', args: ['university_id', 'uni'] });
      expect(ops).toContainEqual({ method: 'eq', args: ['exam_name', 'A2'] });
    });
  });

  it('takes the empty subject for a missing one, the column has no null', async () => {
    queueResponse('questions', { count: 2 });
    queueResponse('questions', { count: 1 });
    await countExamQuestions('uni', 'A2');

    const onlyEmpty = { method: 'eq', args: ['subject', ''] };
    const [all, withoutSubject] = queriesFor('questions');
    expect(all.ops).not.toContainEqual(onlyEmpty);
    expect(withoutSubject.ops).toContainEqual(onlyEmpty);
  });

  it('throws on a failed count instead of reporting none', async () => {
    queueResponse('questions', { count: 5 });
    queueResponse('questions', { error: { message: 'boom' } });
    await expect(countExamQuestions('uni', 'A2')).rejects.toEqual({ message: 'boom' });

    queueResponse('questions', { count: null });
    await expect(countExamQuestions('uni', 'A2')).rejects.toThrow('No count');
  });
});

describe('suggestExamNames', () => {
  it('searches exam names containing the term, newest questions first, five rows', async () => {
    await suggestExamNames('anat');

    const { ops } = queriesFor('questions')[0];
    expect(ops).toContainEqual({ method: 'ilike', args: ['exam_name', '%anat%'] });
    expect(ops).toContainEqual({ method: 'order', args: ['created_at', { ascending: false }] });
    expect(ops).toContainEqual({ method: 'limit', args: [5] });
  });

  it('deduplicates the names and drops empty ones, keeping the order', async () => {
    queueResponse('questions', {
      data: [
        { exam_name: 'Anatomie II' },
        { exam_name: 'Anatomie I' },
        { exam_name: 'Anatomie II' },
        { exam_name: null },
        { exam_name: '' },
      ],
    });

    expect(await suggestExamNames('anat')).toEqual(['Anatomie II', 'Anatomie I']);
  });

  it('throws on a failed read', async () => {
    queueResponse('questions', { error: { message: 'boom' } });

    await expect(suggestExamNames('anat')).rejects.toEqual({ message: 'boom' });
  });
});
