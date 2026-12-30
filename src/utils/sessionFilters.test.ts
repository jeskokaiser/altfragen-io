import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FormValues } from '@/components/training/types/FormValues';
import { toSessionFilters, toSessionOrder, yearBounds } from './sessionFilters';

const YEARS = ['2025', '2023/24', '2021', 'unbekannt'];
/** The form as it opens for `YEARS`. */
const form = (changes: Partial<FormValues> = {}): FormValues => ({
  subjects: [],
  difficulty: 'all',
  questionCount: 20,
  isRandomSelection: false,
  sortByAttempts: false,
  sortDirection: 'desc',
  wrongQuestionsOnly: false,
  newQuestionsOnly: false,
  excludeTodaysQuestions: false,
  questionsWithImagesOnly: false,
  yearRange: [2021, 2025],
  examYear: 'all',
  examSemester: 'all',
  ...changes,
});
/** Only what filters: the rest is undefined or false. */
const filters = (changes?: Partial<FormValues>, examNames?: string[]) =>
  Object.fromEntries(
    Object.entries(toSessionFilters(form(changes), YEARS, examNames)).filter(([, value]) => value),
  );

beforeEach(() => {
  // 1 January in Berlin, still 31 December in UTC.
  vi.useFakeTimers({ now: new Date('2026-12-31T23:30:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('yearBounds', () => {
  it('takes the first number of each year and skips what is none', () => {
    expect(yearBounds(YEARS)).toEqual([2021, 2025]);
  });

  it('runs from 2000 to today without any year', () => {
    expect(yearBounds(['unbekannt'])).toEqual([2000, new Date().getFullYear()]);
  });
});

describe('toSessionFilters', () => {
  it('filters nothing while the form is untouched', () => {
    expect(filters()).toEqual({});
  });

  it('passes each filter on', () => {
    expect(
      filters(
        {
          subjects: ['Anatomie', 'Chirurgie'],
          difficulty: '4',
          examSemester: 'WS',
          wrongQuestionsOnly: true,
          newQuestionsOnly: true,
          questionsWithImagesOnly: true,
          excludeTodaysQuestions: true,
        },
        ['B1'],
      ),
    ).toEqual({
      p_exam_names: ['B1'],
      p_subjects: ['Anatomie', 'Chirurgie'],
      p_difficulty: 4,
      p_semester: 'WS',
      p_only_wrong: true,
      p_only_new: true,
      p_with_image: true,
      p_not_answered_since: '2026-12-31T00:00:00.000Z',
    });
  });

  it.each([
    ['a shorter range', { yearRange: [2022, 2025] as [number, number] }, ['2025', '2023/24']],
    ['a single year', { examYear: '2021' }, ['2021']],
    [
      'a single year outside the range',
      { examYear: '2021', yearRange: [2022, 2025] as [number, number] },
      [],
    ],
  ])('sends the years of %s as a list, without questions that have none', (_, changes, years) => {
    expect(filters(changes)).toEqual({ p_years: years });
  });

  it('lets a random selection ignore subject, year, semester and wrong answers', () => {
    expect(
      filters({
        isRandomSelection: true,
        subjects: ['Anatomie'],
        examYear: '2021',
        examSemester: 'WS',
        wrongQuestionsOnly: true,
        difficulty: '2',
        questionsWithImagesOnly: true,
      }),
    ).toEqual({ p_difficulty: 2, p_with_image: true });
  });
});

describe('toSessionOrder', () => {
  it.each([
    [{}, 'new_first'],
    [{ sortByAttempts: true }, 'most_attempts'],
    [{ sortByAttempts: true, sortDirection: 'asc' as const }, 'fewest_attempts'],
    [{ sortByAttempts: true, isRandomSelection: true }, 'random'],
  ])('%o is %s', (changes, order) => {
    expect(toSessionOrder(form(changes))).toBe(order);
  });
});
