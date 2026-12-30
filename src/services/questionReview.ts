import { Question } from '@/types/Question';
import { fetchSubjectsAndImages, updateQuestion } from './DatabaseService';

/**
 * What the review after an upload lets people change, next to the image. Not the
 * visibility: the upload has set it, and the review also lists questions of earlier
 * uploads of the same file, which may be shared.
 */
const REVIEWED_FIELDS = [
  'question',
  'optionA',
  'optionB',
  'optionC',
  'optionD',
  'optionE',
  'correctAnswer',
  'subject',
  'difficulty',
  'comment',
  'semester',
  'year',
] as const;

const changedFields = (before: Question, after: Question): Partial<Question> =>
  Object.fromEntries(
    REVIEWED_FIELDS.filter((field) => after[field] !== before[field]).map((field) => [
      field,
      after[field],
    ]),
  );

type ImageKey = string | null;

const imagesById = (questions: Question[]) =>
  new Map<string, ImageKey>(questions.map((q) => [q.id, q.image_key ?? null]));

/** Who can see a question, to compare it with another one of the same person. */
const audience = (question: Question) =>
  question.visibility === 'private'
    ? 'private'
    : `${question.visibility} ${question.university_id ?? ''}`;

/**
 * The steps that bring the images from where they are to where they should be. Both
 * lists hold the same questions.
 *
 * The database lets a question take an image only while a question its editor can read
 * still has it (trigger `guard_question_image_key`). So an image reaches its new question
 * before the old one lets go of it; the other way round nobody could read it any more.
 * What cannot be done like this is left out.
 */
export const planImageSteps = (before: Question[], after: Question[]) => {
  const now = imagesById(before);
  const wanted = imagesById(after);
  const audiences = new Map(before.map((q) => [q.id, audience(q)]));
  const steps: { id: string; image_key: ImageKey }[] = [];
  const store = (id: string, image_key: ImageKey) => {
    steps.push({ id, image_key });
    now.set(id, image_key);
  };
  const openSteps = () => [...wanted].filter(([id, image]) => now.get(id) !== image);

  for (let open = openSteps(); open.length > 0; open = openSteps()) {
    // Whether another question still waits for the image that only this one has.
    const isNeeded = (id: string) => {
      const image = now.get(id);
      return (
        !!image &&
        open.some(([, waitsFor]) => waitsFor === image) &&
        ![...now].some(([other, has]) => other !== id && has === image)
      );
    };
    let next = open.find(([id]) => !isNeeded(id));
    if (!next) {
      // Two questions trade images, and each waits for the other. One without an image
      // keeps the first image meanwhile, but none that shows it to more people.
      const free = [...now.keys()].filter((id) => !now.get(id));
      const spareFor = (from: string) =>
        free.find((id) => audiences.get(id) === 'private') ??
        free.find((id) => audiences.get(id) === audiences.get(from));
      next = open.find(([id]) => spareFor(id));
      const spare = next && spareFor(next[0]);
      if (!next || !spare) break;
      store(spare, now.get(next[0]) ?? null);
    }
    store(...next);
  }
  return steps;
};

/** Requests at the same time. A file can bring several hundred questions. */
const PARALLEL_UPDATES = 20;

/**
 * Stores what was changed in the review, and only that: `before` is what the database
 * had when it was last read, and anything else may have changed there since, like a
 * subject the AI has assigned. Both lists hold the same questions.
 *
 * Returns the changes that were stored, by question id, how many questions could not be
 * stored completely, and the first error. No error if two images could not trade places
 * for want of a question that keeps one meanwhile.
 */
export const saveReviewedQuestions = async (before: Question[], reviewed: Question[]) => {
  const beforeById = new Map(before.map((q) => [q.id, q]));
  const saved = new Map<string, Partial<Question>>();
  let error: unknown;
  const store = async (id: string, changes: Partial<Question>) => {
    try {
      await updateQuestion(id, changes);
      saved.set(id, { ...saved.get(id), ...changes });
      return true;
    } catch (reason) {
      error ??= reason;
      return false;
    }
  };
  const stored = (q: Question): Question => ({
    ...q,
    ...beforeById.get(q.id),
    ...saved.get(q.id),
  });
  const openFields = (q: Question) => changedFields(stored(q), q);
  const hasOpenFields = (q: Question) => Object.keys(openFields(q)).length > 0;
  const hasOpenImage = (q: Question) => (stored(q).image_key ?? null) !== (q.image_key ?? null);

  const edited = reviewed.filter(hasOpenFields);
  for (let i = 0; i < edited.length; i += PARALLEL_UPDATES) {
    await Promise.all(edited.slice(i, i + PARALLEL_UPDATES).map((q) => store(q.id, openFields(q))));
  }
  if (reviewed.some(hasOpenImage)) {
    try {
      // Where the images really are. In an earlier attempt a step may have been stored
      // and only its answer lost, and planned without it the steps could lose an image.
      const now = await fetchSubjectsAndImages(before.map((q) => q.id));
      now.forEach(({ image_key }, id) => saved.set(id, { ...saved.get(id), image_key }));
      for (const { id, image_key } of planImageSteps(before.map(stored), reviewed)) {
        // The steps build on each other.
        if (!(await store(id, { image_key }))) break;
      }
    } catch (reason) {
      error ??= reason;
    }
  }

  const failed = reviewed.filter((q) => hasOpenFields(q) || hasOpenImage(q)).length;
  return { saved, failed, error };
};
