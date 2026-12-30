import { Question } from '@/types/Question';
import { updateQuestion } from './DatabaseService';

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

/**
 * The steps that bring the images from where they are to where they should be.
 *
 * The database lets a question take an image only while a question its editor can read
 * still has it (trigger `guard_question_image_key`). So an image reaches its new question
 * before the old one lets go of it; the other way round nobody could read it any more.
 */
export const planImageSteps = (before: Question[], after: Question[]) => {
  const now = imagesById(before);
  const wanted = imagesById(after);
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
        open.some(([, waitsFor]) => waitsFor !== null && waitsFor === image) &&
        ![...now].some(([other, has]) => other !== id && has === image)
      );
    };
    let next = open.find(([id]) => !isNeeded(id));
    if (!next) {
      // Two questions trade images, and each waits for the other. One without an image
      // keeps the first image meanwhile.
      next = open[0];
      const spare = [...now].find(([, image]) => !image)?.[0];
      if (spare) {
        wanted.set(spare, now.get(spare) ?? null);
        store(spare, now.get(next[0]) ?? null);
      }
    }
    store(...next);
  }
  return steps;
};

/** Requests at the same time. A file can bring several hundred questions. */
const PARALLEL_UPDATES = 20;

/**
 * Stores what was changed in the review, and only that: `before` is what the database
 * had when the review was opened, and anything else may have changed there since, like a
 * subject the AI has assigned.
 *
 * Returns what the database holds now, how many questions could not be stored
 * completely, and the first error.
 */
export const saveReviewedQuestions = async (before: Question[], reviewed: Question[]) => {
  const stored = new Map(before.map((q) => [q.id, q]));
  let error: unknown;
  const store = async (id: string, changes: Partial<Question>) => {
    try {
      await updateQuestion(id, changes);
      const question = stored.get(id);
      if (question) stored.set(id, { ...question, ...changes });
      return true;
    } catch (reason) {
      error ??= reason;
      return false;
    }
  };
  const changesTo = (question: Question) =>
    changedFields(stored.get(question.id) ?? question, question);

  const edited = reviewed.filter((q) => Object.keys(changesTo(q)).length > 0);
  for (let i = 0; i < edited.length; i += PARALLEL_UPDATES) {
    await Promise.all(edited.slice(i, i + PARALLEL_UPDATES).map((q) => store(q.id, changesTo(q))));
  }
  for (const { id, image_key } of planImageSteps(before, reviewed)) {
    // The steps build on each other.
    if (!(await store(id, { image_key }))) break;
  }

  const failed = reviewed.filter(
    (q) =>
      Object.keys(changesTo(q)).length > 0 ||
      (stored.get(q.id)?.image_key ?? null) !== (q.image_key ?? null),
  ).length;
  return { stored: [...stored.values()], failed, error };
};
