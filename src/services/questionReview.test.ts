import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Question } from '@/types/Question';

const updateQuestion = vi.hoisted(() => vi.fn());
vi.mock('./DatabaseService', () => ({ updateQuestion }));

import { planImageSteps, saveReviewedQuestions } from './questionReview';

const question = (id: string, changes: Partial<Question> = {}): Question => ({
  id,
  question: `Frage ${id}`,
  optionA: 'A',
  optionB: 'B',
  optionC: 'C',
  optionD: 'D',
  optionE: 'E',
  subject: 'Anatomie',
  correctAnswer: 'A',
  comment: '',
  filename: 'a.pdf',
  difficulty: 3,
  visibility: 'private',
  semester: 'WS',
  year: '2026',
  image_key: null,
  ...changes,
});

beforeEach(() => {
  updateQuestion.mockReset();
  updateQuestion.mockResolvedValue(undefined);
});

describe('planImageSteps', () => {
  /** Carries out the steps as the database does: only an image that some question has. */
  const run = (before: Question[], after: Question[]) => {
    const images = new Map(before.map((q) => [q.id, q.image_key ?? null]));
    const steps = planImageSteps(before, after);
    for (const { id, image_key } of steps) {
      if (image_key && image_key !== images.get(id)) {
        expect([...images.values()], `${id} takes ${image_key}`).toContain(image_key);
      }
      images.set(id, image_key);
    }
    return { steps, images: Object.fromEntries(images) };
  };

  it('gives an image to its new question before taking it from the old one', () => {
    const before = [question('1', { image_key: 'x' }), question('2')];
    const after = [question('1'), question('2', { image_key: 'x' })];

    expect(run(before, after).steps).toEqual([
      { id: '2', image_key: 'x' },
      { id: '1', image_key: null },
    ]);
  });

  it('moves a row of images starting at its free end', () => {
    const before = [
      question('1', { image_key: 'x' }),
      question('2', { image_key: 'y' }),
      question('3'),
    ];
    const after = [
      question('1'),
      question('2', { image_key: 'x' }),
      question('3', { image_key: 'y' }),
    ];

    expect(run(before, after).steps.map(({ id }) => id)).toEqual(['3', '2', '1']);
  });

  it('trades two images by way of a question without one', () => {
    const before = [
      question('1', { image_key: 'x' }),
      question('2', { image_key: 'y' }),
      question('3'),
    ];
    const after = [
      question('1', { image_key: 'y' }),
      question('2', { image_key: 'x' }),
      question('3'),
    ];

    expect(run(before, after).images).toEqual({ 1: 'y', 2: 'x', 3: null });
  });

  it('trades them as well when that question was taken out of the review', () => {
    const before = [
      question('1', { image_key: 'x' }),
      question('2', { image_key: 'y' }),
      question('3'),
    ];
    const after = [question('1', { image_key: 'y' }), question('2', { image_key: 'x' })];

    expect(run(before, after).images).toEqual({ 1: 'y', 2: 'x', 3: null });
  });

  it('comes to an end without a question to spare', () => {
    const before = [question('1', { image_key: 'x' }), question('2', { image_key: 'y' })];
    const after = [question('1', { image_key: 'y' }), question('2', { image_key: 'x' })];

    // The database refuses the second step, and the review says so.
    expect(planImageSteps(before, after)).toHaveLength(2);
  });

  it('gets every arrangement right that the review can bring about', () => {
    let seed = 1;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    for (let round = 0; round < 3000; round++) {
      const before = Array.from({ length: 2 + random(6) }, (_, i) =>
        question(`${i}`, { image_key: random(3) ? `image-${i}` : null }),
      );
      const images = before.map((q) => q.image_key ?? null);
      for (let move = random(12); move > 0; move--) {
        const [from, to] = [random(images.length), random(images.length)];
        if (random(6) === 0) images[from] = null;
        else if (images[from] && !images[to]) {
          [images[from], images[to]] = [null, images[from]];
        }
      }
      const after = before.map((q, i) => ({ ...q, image_key: images[i] }));

      expect(Object.values(run(before, after).images)).toEqual(images);
    }
  });
});

describe('saveReviewedQuestions', () => {
  it('stores the changed fields of the changed questions, and nothing else', async () => {
    const before = [question('1'), question('2'), question('3')];
    const reviewed = [
      question('1'),
      question('2', { question: 'Neu', correctAnswer: 'C' }),
      question('3', { semester: 'SS', year: '2027' }),
    ];

    const result = await saveReviewedQuestions(before, reviewed);

    expect(updateQuestion.mock.calls).toEqual([
      ['2', { question: 'Neu', correctAnswer: 'C' }],
      ['3', { semester: 'SS', year: '2027' }],
    ]);
    expect(result).toEqual({ stored: reviewed, failed: 0, error: undefined });
  });

  it('never stores who a question is shared with', async () => {
    await saveReviewedQuestions(
      [question('1')],
      [question('1', { visibility: 'university', university_id: 'u1' })],
    );

    expect(updateQuestion).not.toHaveBeenCalled();
  });

  it('stores moved and removed images', async () => {
    const before = [
      question('1', { image_key: 'x' }),
      question('2'),
      question('3', { image_key: 'y' }),
    ];
    const reviewed = [question('1'), question('2', { image_key: 'x' }), question('3')];

    expect(await saveReviewedQuestions(before, reviewed)).toMatchObject({ failed: 0 });
    expect(updateQuestion.mock.calls).toEqual([
      ['2', { image_key: 'x' }],
      ['1', { image_key: null }],
      ['3', { image_key: null }],
    ]);
  });

  it('sends at most 20 requests at the same time', async () => {
    let running = 0;
    let most = 0;
    updateQuestion.mockImplementation(async () => {
      most = Math.max(most, ++running);
      await new Promise((resolve) => setTimeout(resolve));
      running--;
    });
    const before = Array.from({ length: 45 }, (_, i) => question(`${i}`));

    await saveReviewedQuestions(
      before,
      before.map((q) => ({ ...q, comment: 'Neu' })),
    );

    expect(updateQuestion).toHaveBeenCalledTimes(45);
    expect(most).toBe(20);
  });

  it('says what was not stored, and the next attempt sends the rest', async () => {
    const before = [question('1'), question('2')];
    const reviewed = [question('1', { comment: 'Eins' }), question('2', { comment: 'Zwei' })];
    const reason = new Error('offline');
    updateQuestion.mockResolvedValueOnce(undefined).mockRejectedValueOnce(reason);

    const first = await saveReviewedQuestions(before, reviewed);

    expect(first).toEqual({ stored: [reviewed[0], before[1]], failed: 1, error: reason });

    updateQuestion.mockClear();
    expect(await saveReviewedQuestions(first.stored, reviewed)).toMatchObject({ failed: 0 });
    expect(updateQuestion.mock.calls).toEqual([['2', { comment: 'Zwei' }]]);
  });

  it('leaves an image where it is when its new question did not take it', async () => {
    const before = [question('1', { image_key: 'x' }), question('2')];
    const reviewed = [question('1'), question('2', { image_key: 'x' })];
    updateQuestion.mockRejectedValue(new Error('refused'));

    expect(await saveReviewedQuestions(before, reviewed)).toMatchObject({
      stored: before,
      failed: 2,
    });
    expect(updateQuestion).toHaveBeenCalledTimes(1);
  });
});
