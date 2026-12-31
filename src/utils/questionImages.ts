import type { Question } from '@/types/Question';

type QuestionImages = Pick<
  Question,
  'image_key' | 'show_image_after_answer' | 'solution_image_key'
>;

/**
 * What to store when images are taken off a question. An only image is always in
 * `image_key`: if the second one is left, it moves there and is still shown only after
 * the answer.
 */
export const withoutImages = (
  question: QuestionImages,
  removed: { image?: boolean; solutionImage?: boolean },
): Partial<QuestionImages> => {
  const hasSolutionImage = !!question.solution_image_key && !removed.solutionImage;
  if (removed.image && question.image_key) {
    return hasSolutionImage
      ? {
          image_key: question.solution_image_key,
          show_image_after_answer: true,
          solution_image_key: null,
        }
      : { image_key: null, ...(question.solution_image_key && { solution_image_key: null }) };
  }
  return removed.solutionImage && question.solution_image_key ? { solution_image_key: null } : {};
};
