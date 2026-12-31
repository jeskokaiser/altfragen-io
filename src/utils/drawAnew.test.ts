import { describe, expect, it } from 'vitest';
import { fittingSize } from './drawAnew';

// The drawing itself needs a browser: e2e/recall-images.spec.ts.
describe('fittingSize', () => {
  it('makes a large image smaller and keeps its proportions', () => {
    expect(fittingSize(4000, 3000)).toEqual({ width: 1600, height: 1200 });
    expect(fittingSize(3000, 4000)).toEqual({ width: 1200, height: 1600 });
  });

  it('leaves a small one as it is', () => {
    expect(fittingSize(640, 480)).toEqual({ width: 640, height: 480 });
  });

  it('never makes an edge vanish', () => {
    expect(fittingSize(16_000, 2)).toEqual({ width: 1600, height: 1 });
  });
});
