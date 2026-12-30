import type { FormValues } from '@/components/training/types/FormValues';
import type { SessionFilters, SessionOrder } from '@/services/sessionSelection';

/** The ends of the slider for the exam years: "2023/24" counts as 2023. */
export const yearBounds = (years: string[]): [number, number] => {
  const numbers = years.map((year) => parseInt(year)).filter((year) => !isNaN(year));
  return numbers.length > 0
    ? [Math.min(...numbers), Math.max(...numbers)]
    : [2000, new Date().getFullYear()];
};

/**
 * The two filters for the year as one list out of `years`. With neither in use there
 * is no filter, so that questions without a year are part of the session as well.
 */
const chosenYears = ({ yearRange, examYear }: FormValues, years: string[]) => {
  const [from, to] = yearRange;
  const [first, last] = yearBounds(years);
  if (examYear === 'all' && from <= first && to >= last) return undefined;
  return years.filter(
    (year) =>
      parseInt(year) >= from && parseInt(year) <= to && (examYear === 'all' || year === examYear),
  );
};

const startOfToday = () => {
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  return today.toISOString();
};

/**
 * The dialog's form as `api.pick_session_questions` takes it. `years` are those the
 * form offers, `examNames` the question sets, all of them if left out.
 */
export const toSessionFilters = (
  values: FormValues,
  years: string[],
  examNames?: string[],
): SessionFilters => ({
  p_exam_names: examNames,
  p_difficulty: values.difficulty === 'all' ? undefined : parseInt(values.difficulty),
  p_with_image: values.questionsWithImagesOnly,
  p_only_new: values.newQuestionsOnly,
  p_not_answered_since: values.excludeTodaysQuestions ? startOfToday() : undefined,
  // The form greys these out for a random selection, whatever they are set to.
  ...(!values.isRandomSelection && {
    p_subjects: values.subjects.length > 0 ? values.subjects : undefined,
    p_years: chosenYears(values, years),
    p_semester: values.examSemester === 'all' ? undefined : values.examSemester,
    p_only_wrong: values.wrongQuestionsOnly,
  }),
});

export const toSessionOrder = (values: FormValues): SessionOrder => {
  if (values.isRandomSelection) return 'random';
  if (!values.sortByAttempts) return 'new_first';
  return values.sortDirection === 'desc' ? 'most_attempts' : 'fewest_attempts';
};
