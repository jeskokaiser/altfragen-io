import { describe, expect, it } from 'vitest';
import { isFinished, isStalled, summariseSubjectJob, type SubjectJob } from './subjectJob';

const job = (changes: Partial<SubjectJob>): SubjectJob => ({
  status: 'processing',
  progress: 0,
  total: 0,
  errors: 0,
  message: null,
  updated_at: '2026-01-01T12:00:00Z',
  result: null,
  ...changes,
});

describe('summariseSubjectJob', () => {
  it('counts on with the expected number until the worker names a total', () => {
    expect(summariseSubjectJob(undefined, 40)).toMatchObject({ outcome: 'running', total: 40 });
    expect(summariseSubjectJob(job({ progress: 10, errors: 2 }), 40)).toEqual({
      outcome: 'running',
      total: 40,
      processed: 10,
      assigned: 8,
      notAssigned: 2,
      // Which of the two are errors the worker says at the end.
      unmatched: null,
    });
    expect(summariseSubjectJob(job({ progress: 10, total: 41 }), 40).total).toBe(41);
  });

  it('does not call a job without any question a success', () => {
    // As both versions of the worker end it.
    const empty = job({ status: 'completed', result: { successful: 0 } });
    expect(summariseSubjectJob(empty, 5)).toMatchObject({ outcome: 'empty', total: 0 });
  });

  it('reads a finished job of the worker that never sets the total', () => {
    const done = { status: 'completed', progress: 40 };
    expect(summariseSubjectJob(job({ ...done, result: { successful: 40 } }), 38)).toMatchObject({
      outcome: 'all',
      total: 40,
      assigned: 40,
      // It does not say either that it has guessed.
      unmatched: null,
    });
    const inVain = job({ ...done, errors: 40, result: { successful: 0 } });
    expect(summariseSubjectJob(inVain, 40)).toMatchObject({
      outcome: 'none',
      assigned: 0,
      notAssigned: 40,
    });
  });

  it('keeps answers that are not in the list apart from errors', () => {
    const some = job({
      status: 'completed',
      progress: 40,
      total: 40,
      errors: 5,
      result: { successful: 35, unmatched: 3 },
    });
    expect(summariseSubjectJob(some, 40)).toEqual({
      outcome: 'some',
      total: 40,
      processed: 40,
      assigned: 35,
      notAssigned: 5,
      unmatched: 3,
    });
  });

  it('tells a job without a single subject from one that broke off', () => {
    const failed = { status: 'failed', total: 40 };
    const inVain = job({
      ...failed,
      progress: 40,
      errors: 40,
      result: { successful: 0, unmatched: 40 },
    });
    expect(summariseSubjectJob(inVain, 40).outcome).toBe('none');
    // What was assigned before it broke off stays assigned.
    expect(summariseSubjectJob(job({ ...failed, progress: 20, errors: 1 }), 40)).toMatchObject({
      outcome: 'failed',
      assigned: 19,
    });
    const early = job({ ...failed, progress: 20, errors: 20 });
    expect(summariseSubjectJob(early, 40)).toMatchObject({ outcome: 'failed', assigned: 0 });
    expect(summariseSubjectJob(job(failed), 40).outcome).toBe('failed');
  });
});

describe('isFinished', () => {
  it('goes on asking until the job has ended', () => {
    expect(isFinished(undefined)).toBe(false);
    expect(['pending', 'processing'].some((status) => isFinished(job({ status })))).toBe(false);
    expect(['completed', 'failed'].every((status) => isFinished(job({ status })))).toBe(true);
  });
});

describe('isStalled', () => {
  const minutesLater = (minutes: number) => Date.parse('2026-01-01T12:00:00Z') + minutes * 60_000;

  it('says so when a running job has not moved for ten minutes', () => {
    expect(isStalled(job({}), minutesLater(9))).toBe(false);
    expect(isStalled(job({}), minutesLater(11))).toBe(true);
    expect(isStalled(job({ status: 'pending' }), minutesLater(11))).toBe(true);
    expect(isStalled(job({ status: 'completed' }), minutesLater(11))).toBe(false);

    expect(summariseSubjectJob({ ...job({ progress: 5 }), stalled: true }, 40)).toMatchObject({
      outcome: 'stalled',
      assigned: 5,
    });
  });
});
