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
  const visibility = new Map(before.map((q) => [q.id, q.visibility]));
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
      next = open[0];
      const from = next[0];
      const free = [...now.keys()].filter((id) => !now.get(id));
      const spare =
        free.find((id) => visibility.get(id) === 'private') ??
        free.find((id) => visibility.get(id) === visibility.get(from));
      if (!spare) break;
      store(spare, now.get(from) ?? null);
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
 * stored completely, and the first error.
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
  const leftToStore = (question: Question) => {
    const stored = { ...question, ...beforeById.get(question.id), ...saved.get(question.id) };
    const fields = changedFields(stored, question);
    return {
      fields,
      isDone:
        Object.keys(fields).length === 0 &&
        (stored.image_key ?? null) === (question.image_key ?? null),
    };
  };

  const edited = reviewed
    .map((q) => ({ id: q.id, fields: leftToStore(q).fields }))
    .filter(({ fields }) => Object.keys(fields).length > 0);
  for (let i = 0; i < edited.length; i += PARALLEL_UPDATES) {
    await Promise.all(
      edited.slice(i, i + PARALLEL_UPDATES).map(({ id, fields }) => store(id, fields)),
    );
  }
  for (const { id, image_key } of planImageSteps(before, reviewed)) {
    // The steps build on each other.
    if (!(await store(id, { image_key }))) break;
  }

  return { saved, failed: reviewed.filter((q) => !leftToStore(q).isDone).length, error };
};
