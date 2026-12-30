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
  /**
   * Carries out the steps as the database does: a question takes only an image that some
   * question has. And no image may be gone in between, should the next step fail.
   */
  const run = (before: Question[], after: Question[]) => {
    const images = new Map(before.map((q) => [q.id, q.image_key ?? null]));
    const steps = planImageSteps(before, after);
    for (const { id, image_key } of steps) {
      if (image_key && image_key !== images.get(id)) {
        expect([...images.values()], `${id} takes ${image_key}`).toContain(image_key);
      }
      images.set(id, image_key);
      for (const { image_key: kept } of after) {
        if (kept) expect([...images.values()], `after ${id}`).toContain(kept);
      }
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

  it('keeps an image meanwhile only where no more people see it', () => {
    const shared = { visibility: 'university', university_id: 'u1' } as const;
    const trade = (spare: Question[], changes: Partial<Question> = {}) => {
      const x = question('1', { ...changes, image_key: 'x' });
      const y = question('2', { ...changes, image_key: 'y' });
      return planImageSteps(
        [...spare, x, y],
        [...spare, { ...x, image_key: 'y' }, { ...y, image_key: 'x' }],
      );
    };

    expect(trade([question('s', shared), question('p')])[0].id).toBe('p');
    expect(trade([question('s', shared)], shared)[0].id).toBe('s');
    // Rather no step than one that loses an image.
    expect(trade([question('s', shared)])).toEqual([]);
    expect(trade([])).toEqual([]);
  });

  it('gets every arrangement right that moving and removing images brings about', () => {
    let seed = 1;
    const random = (below: number) => {
      seed = (seed * 48271) % 2147483647;
      return seed % below;
    };
    for (let round = 0; round < 3000; round++) {
      // Now and then two questions have the same image.
      const before = Array.from({ length: 2 + random(6) }, (_, i) =>
        question(`${i}`, { image_key: random(3) ? `image-${random(8) ? i : 0}` : null }),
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
  it('finishes in the next attempt, whichever step of a trade has failed', async () => {
    const before = [
      question('1', { image_key: 'x' }),
      question('2', { image_key: 'y' }),
      question('3'),
    ];
    const reviewed = [
      question('1', { image_key: 'y' }),
      question('2', { image_key: 'x' }),
      question('3'),
    ];
    for (let failing = 1; failing <= 4; failing++) {
      let database = before;
      let call = 0;
      updateQuestion.mockImplementation(async (id, { image_key }) => {
        if (++call === failing) throw new Error('offline');
        const isReadable = database.some((q) => q.image_key === image_key);
        if (image_key && !isReadable) throw new Error('refused');
        database = database.map((q) => (q.id === id ? { ...q, image_key } : q));
      });

      const first = await saveReviewedQuestions(before, reviewed);
      expect(first.failed, `step ${failing}`).toBeGreaterThan(0);
      const stored = before.map((q) => ({ ...q, ...first.saved.get(q.id) }));
      expect(stored).toEqual(database);
      expect(await saveReviewedQuestions(stored, reviewed)).toMatchObject({ failed: 0 });
      expect(database).toEqual(reviewed);
    }
  });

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
    expect(result).toEqual({
      saved: new Map(updateQuestion.mock.calls as [string, Partial<Question>][]),
      failed: 0,
      error: undefined,
    });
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

  it('returns all that was stored of a question, its image next to its fields', async () => {
    const before = [question('1', { image_key: 'x' }), question('2')];
    const reviewed = [question('1'), question('2', { image_key: 'x', comment: 'Neu' })];

    const { saved } = await saveReviewedQuestions(before, reviewed);

    expect(before.map((q) => ({ ...q, ...saved.get(q.id) }))).toEqual(reviewed);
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

    expect(first).toEqual({
      saved: new Map([['1', { comment: 'Eins' }]]),
      failed: 1,
      error: reason,
    });

    updateQuestion.mockClear();
    const stored = before.map((q) => ({ ...q, ...first.saved.get(q.id) }));
    expect(await saveReviewedQuestions(stored, reviewed)).toMatchObject({ failed: 0 });
    expect(updateQuestion.mock.calls).toEqual([['2', { comment: 'Zwei' }]]);
  });

  it('leaves an image where it is when its new question did not take it', async () => {
    const before = [question('1', { image_key: 'x' }), question('2')];
    const reviewed = [question('1'), question('2', { image_key: 'x' })];
    updateQuestion.mockRejectedValue(new Error('refused'));

    expect(await saveReviewedQuestions(before, reviewed)).toMatchObject({
      saved: new Map(),
      failed: 2,
    });
    expect(updateQuestion).toHaveBeenCalledTimes(1);
  });

  it('says so when two images cannot trade places, and leaves both', async () => {
    const [x, y] = [question('1', { image_key: 'x' }), question('2', { image_key: 'y' })];

    expect(
      await saveReviewedQuestions(
        [x, y],
        [
          { ...x, image_key: 'y' },
          { ...y, image_key: 'x' },
        ],
      ),
    ).toMatchObject({ failed: 2 });
    expect(updateQuestion).not.toHaveBeenCalled();
  });

  it('counts a question that still keeps the image of another one', async () => {
    const [x, y, spare] = [
      question('1', { image_key: 'x' }),
      question('2', { image_key: 'y' }),
      question('3'),
    ];
    const reviewed = [{ ...x, image_key: 'y' }, { ...y, image_key: 'x' }, spare];
    // All but the last step, which empties the third question again.
    updateQuestion.mockImplementation(async (id, { image_key }) => {
      if (id === '3' && image_key === null) throw new Error('offline');
    });

    const first = await saveReviewedQuestions([x, y, spare], reviewed);
    expect(first).toMatchObject({ failed: 1 });

    updateQuestion.mockReset();
    const stored = [x, y, spare].map((q) => ({ ...q, ...first.saved.get(q.id) }));
    expect(await saveReviewedQuestions(stored, reviewed)).toMatchObject({ failed: 0 });
    expect(updateQuestion.mock.calls).toEqual([['3', { image_key: null }]]);
  });
});
