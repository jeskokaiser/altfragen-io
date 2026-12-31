import { describe, expect, it } from 'vitest';
import { withoutImages } from './questionImages';

describe('withoutImages', () => {
  const one = { image_key: 'frage.png', show_image_after_answer: false, solution_image_key: null };
  const two = { ...one, solution_image_key: 'loesung.png' };

  it('empties the field of an only image, and names no other', () => {
    expect(withoutImages(one, { image: true })).toEqual({ image_key: null });
  });

  it('leaves the first one alone when the second one goes', () => {
    expect(withoutImages(two, { solutionImage: true })).toEqual({ solution_image_key: null });
  });

  it('moves the second one up when the first one goes, still for after the answer', () => {
    expect(withoutImages(two, { image: true })).toEqual({
      image_key: 'loesung.png',
      show_image_after_answer: true,
      solution_image_key: null,
    });
  });

  it('empties both', () => {
    expect(withoutImages(two, { image: true, solutionImage: true })).toEqual({
      image_key: null,
      solution_image_key: null,
    });
  });

  it('changes nothing when nothing is removed, or nothing is there', () => {
    expect(withoutImages(two, {})).toEqual({});
    expect(withoutImages({ image_key: null }, { image: true, solutionImage: true })).toEqual({});
  });
});
