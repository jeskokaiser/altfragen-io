/** What `reassign-subjects?jobId=…` returns of a row in `subject_jobs`. */
export interface SubjectJob {
  status: string;
  progress: number | null;
  /** 0 until the worker has found the questions. An older worker never sets it. */
  total: number | null;
  /** Questions without a new subject, for whatever reason. */
  errors: number | null;
  message: string | null;
  updated_at: string;
  /** Only there once the worker has gone through all questions. */
  result: {
    successful?: number;
    /** The model named no subject from the list. An older worker does not tell. */
    unmatched?: number;
  } | null;
}

export type SubjectJobOutcome =
  | 'running'
  /** Not finished, and nothing has happened for long: the worker may have restarted. */
  | 'stalled'
  | 'all'
  | 'some'
  /** There were questions, and none got a subject. */
  | 'none'
  /** There was no question to begin with. The worker calls that `completed`, too. */
  | 'empty'
  /** The job broke off. */
  | 'failed';

export const isFinished = (job: SubjectJob | undefined): boolean =>
  job?.status === 'completed' || job?.status === 'failed';

// The worker writes after every five questions, and tries again for a while in between.
const STALLED_AFTER = 10 * 60_000;

export const isStalled = (job: SubjectJob, now: number): boolean =>
  !isFinished(job) && now - Date.parse(job.updated_at) > STALLED_AFTER;

/** The figures of a job. `expected` is how many questions the form counted before it started. */
export const summariseSubjectJob = (
  job: (SubjectJob & { stalled?: boolean }) | undefined,
  expected: number,
) => {
  const processed = job?.progress ?? 0;
  const notAssigned = job?.errors ?? 0;
  const assigned = job?.result?.successful ?? Math.max(processed - notAssigned, 0);
  const total = job?.total || (job?.status === 'completed' ? processed : expected);

  const outcome = (): SubjectJobOutcome => {
    if (!isFinished(job)) return job?.stalled ? 'stalled' : 'running';
    if (job?.status === 'completed' && processed === 0) return 'empty';
    // `failed` can also mean that the worker went through all of them in vain.
    if (assigned === 0 && processed > 0 && processed >= total) return 'none';
    if (job?.status === 'failed') return 'failed';
    return assigned < total ? 'some' : 'all';
  };

  return {
    outcome: outcome(),
    total,
    processed,
    assigned,
    notAssigned,
    /** How many of `notAssigned` the model found no subject for. Null: the worker has not said. */
    unmatched: job?.result?.unmatched ?? null,
  };
};
