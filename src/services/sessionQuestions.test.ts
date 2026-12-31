import { beforeEach, describe, expect, it, vi } from 'vitest';
import { queriesFor, queueResponse, resetSupabaseDouble } from '@/test/supabaseDouble';

vi.mock('@/integrations/supabase/client', async () => ({
  supabase: (await import('@/test/supabaseDouble')).supabaseDouble,
}));
vi.mock('@/services/answerOutbox', () => ({ waitingAnswers: vi.fn(() => []) }));

import { waitingAnswers, type WaitingAnswer } from './answerOutbox';
import { loadSessionQuestions, nextPosition, withAnswer } from './sessionQuestions';

const row = (position: number, more: object = {}) => ({
  position,
  question_id: `q${position}`,
  question: { id: `q${position}`, question: 'Text', correct_answer: 'A', exam_year: '2026' },
  ai_comments: null,
  session_answer: null,
  user_progress: null,
  is_ignored: false,
  comments: [],
  ...more,
});
const load = async (...questions: object[]) => {
  queueResponse('load_session_questions', { data: { questions } });
  return loadSessionQuestions('s1', 5, 5);
};
const waits = (questionId: string, answer: string) => ({ questionId, answer }) as WaitingAnswer;

beforeEach(() => {
  resetSupabaseDouble();
  vi.mocked(waitingAnswers).mockReturnValue([]);
});

describe('loadSessionQuestions', () => {
  it('asks for the package and maps the question', async () => {
    const [entry] = await load(row(5));
    expect(queriesFor('load_session_questions')[0].ops[0].args).toEqual([
      { p_session_id: 's1', p_from: 5, p_count: 5 },
    ]);
    expect(entry).toMatchObject({
      position: 5,
      question: { id: 'q5', correctAnswer: 'A', year: '2026' },
      aiCommentary: null,
      comments: [],
      userProgress: null,
      isIgnored: false,
    });
    expect(entry.answer).toBeUndefined();
  });

  it('maps the second image of a question, which most do not have', async () => {
    const question = {
      id: 'q5',
      question: 'Text',
      image_key: 'a.png',
      solution_image_key: 'b.png',
    };
    const [both, one] = await load(row(5, { question }), row(6));
    expect(both.question).toMatchObject({ image_key: 'a.png', solution_image_key: 'b.png' });
    expect(one.question?.solution_image_key).toBeNull();
  });

  it('keeps the place of a question that is gone', async () => {
    const [gone] = await load({ position: 5, question_id: 'q5', question: null });
    expect(gone).toMatchObject({ position: 5, question: null, comments: [], isIgnored: false });
  });

  it('restores the first and the last answer', async () => {
    const [entry] = await load(
      row(5, {
        session_answer: {
          initial_answer: 'B',
          last_answer: 'A',
          attempts_count: 2,
          viewed_solution: false,
        },
      }),
    );
    expect(entry.answer).toEqual({
      value: 'A',
      originalAnswer: 'B',
      attempts: ['B', 'A'],
      isFirstAttempt: false,
      viewedSolution: false,
    });
  });

  it('adds answers of this session that are still on their way, each to its question', async () => {
    vi.mocked(waitingAnswers).mockReturnValue([waits('q6', 'C'), waits('q5', 'B')]);
    const [first, second] = await load(row(5), row(6));
    expect(waitingAnswers).toHaveBeenCalledWith('s1');
    expect(first.answer).toMatchObject({ value: 'B', isFirstAttempt: true });
    expect(second.answer).toMatchObject({ value: 'C', isFirstAttempt: true });
  });

  it('maps comments, rating and AI comments as the single queries do', async () => {
    const comment = (id: string, parent_id: string | null) => ({ id, parent_id, user_name: null });
    const [entry] = await load(
      row(5, {
        ai_comments: {
          chatgpt_general_comment: 'Allgemein',
          mistral_general_comment: 'Fehler: 500',
        },
        user_progress: { attempts_count: null, user_difficulty: 4 },
        comments: [comment('k1', null), comment('k2', 'k1')],
      }),
    );
    expect(Object.keys(entry.aiCommentary.models)).toEqual(['chatgpt']);
    expect(entry.userProgress).toEqual({ attemptsCount: 0, userDifficulty: 4 });
    expect(entry.comments).toMatchObject([{ id: 'k1', replies: [{ id: 'k2' }] }]);
    expect(entry.comments[0].user_name).toBeUndefined();
  });

  it('passes the error on', async () => {
    queueResponse('load_session_questions', { error: { code: '42501' } });
    await expect(loadSessionQuestions('s1', 0, 5)).rejects.toMatchObject({ code: '42501' });
  });
});

describe('withAnswer', () => {
  it('keeps the first answer, and the solution counts as viewed', () => {
    const first = withAnswer(undefined, 'B');
    expect(first).toMatchObject({ value: 'B', isFirstAttempt: true });
    expect(withAnswer(withAnswer(first, 'C'), 'solution_viewed')).toEqual({
      value: 'solution_viewed',
      originalAnswer: 'B',
      attempts: ['B', 'solution_viewed'],
      isFirstAttempt: false,
      viewedSolution: true,
    });
  });
});

describe('nextPosition', () => {
  const isGone = (position: number) => [0, 2, 3, 5].includes(position);

  it('skips what is gone in both directions and ends at the edge of the list', () => {
    expect(nextPosition(1, 1, 6, isGone)).toBe(1);
    expect(nextPosition(2, 1, 6, isGone)).toBe(4);
    expect(nextPosition(3, -1, 6, isGone)).toBe(1);
    expect(nextPosition(5, 1, 6, isGone)).toBeNull();
    expect(nextPosition(0, -1, 6, isGone)).toBeNull();
    expect(nextPosition(-1, 1, 0, isGone)).toBeNull();
  });
});
