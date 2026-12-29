import { supabase } from '@/integrations/supabase/client';
import { reportError } from '@/lib/errorReporting';
import { TrainingSessionService } from '@/services/TrainingSessionService';

/**
 * Saves the answers of training sessions through `api.save_answer`, and keeps
 * each one until the database has confirmed it: in memory, and in localStorage
 * for the next visit. An answer has its own id, so sending it twice counts once.
 * The rules of the function are in docs/modernisation.md, "Answers move to one table".
 */
export interface SessionAnswer {
  userId: string;
  sessionId: string;
  questionId: string;
  /** A letter, or `solution_viewed`. */
  answer: string;
  // The database works these two out itself. Only the old path needs them.
  isCorrect: boolean;
  isFirstAttempt: boolean;
}

export interface WaitingAnswer extends SessionAnswer {
  id: string;
  answeredAt: string;
}

export type OutboxEvent =
  | { type: 'saved' | 'refused'; answer: WaitingAnswer }
  /** The connection failed repeatedly, or everything has gone out after that. */
  | { type: 'stuck' | 'recovered' };

const KEY_PREFIX = 'unsaved_answer_';
/** A phone between two networks can leave a request open for minutes. */
const TIMEOUT_MS = 15_000;
const FIRST_RETRY_MS = 2_000;
const LONGEST_RETRY_MS = 60_000;
const FAILURES_UNTIL_STUCK = 2;

/** No use in sending these again: wrong session, malformed, id taken, unusable old row. */
const REFUSED = ['42501', '22023', '23505', '23514'];
/** An account without a profile. The new table does not take it, the old path does. */
const NO_PROFILE = '23503';

const waiting = new Map<string, WaitingAnswer>();
const listeners = new Set<(event: OutboxEvent) => void>();
let activeUserId: string | null = null;
let round: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;

const emit = (event: OutboxEvent) => listeners.forEach((listener) => listener(event));

const storageKey = (answer: WaitingAnswer) => `${KEY_PREFIX}${answer.userId}_${answer.id}`;

/** One key per answer, so that two tabs cannot overwrite each other's. */
const store = (answer: WaitingAnswer) => {
  try {
    localStorage.setItem(storageKey(answer), JSON.stringify(answer));
  } catch {
    // Full or switched off: the answer still waits in memory.
  }
};

const forget = (answer: WaitingAnswer) => {
  waiting.delete(answer.id);
  try {
    localStorage.removeItem(storageKey(answer));
  } catch {
    // As above.
  }
};

const readStored = (userId: string): WaitingAnswer[] => {
  const read = (key: string): WaitingAnswer[] => {
    try {
      return [JSON.parse(localStorage.getItem(key) ?? '')];
    } catch {
      return []; // An unreadable one must not hide the others.
    }
  };
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(`${KEY_PREFIX}${userId}_`))
      .flatMap(read)
      .sort((a, b) => a.answeredAt.localeCompare(b.answeredAt));
  } catch {
    return [];
  }
};

/** Another tab can change the login before this one hears of it. */
const isLoggedIn = async (userId: string) => {
  const { data } = await supabase.auth.getSession();
  return data.session?.user.id === userId;
};

type Outcome =
  | 'saved'
  | 'refused'
  /** This answer failed, others may still go through. */
  | 'failed'
  /** Nothing goes through right now. */
  | 'offline';

const send = async (answer: WaitingAnswer): Promise<Outcome> => {
  if (!(await isLoggedIn(answer.userId))) return 'offline';

  const viewed = answer.answer === 'solution_viewed';
  const { data, error, status } = await supabase
    .schema('api')
    .rpc('save_answer', {
      p_id: answer.id,
      p_session_id: answer.sessionId,
      p_question_id: answer.questionId,
      // The generated types do not know that an argument may be null.
      p_answer: (viewed ? null : answer.answer) as string,
      p_solution_viewed: viewed,
      p_answered_at: answer.answeredAt,
    })
    .abortSignal(AbortSignal.timeout(TIMEOUT_MS));

  // The function always says whether the answer counts as right. Anything else is
  // not its reply, however successful it looks.
  if (!error) return typeof data === 'boolean' ? 'saved' : 'offline';
  // 0: no reply. 401: the login has expired, which comes as 42501 as well.
  if (status === 0 || status === 401) return 'offline';
  if (error.code === NO_PROFILE) {
    await TrainingSessionService.recordAttempt({ ...answer, viewedSolution: viewed });
    return 'saved';
  }
  const refused = REFUSED.includes(error.code);
  if (refused && !(await isLoggedIn(answer.userId))) return 'offline';
  if (refused || failures === 0) reportError(error, 'save-answer'); // not every retry
  if (refused) return 'refused';
  // Five characters are an error of the database about this one call. Anything
  // else comes from the API or a gateway in front of it.
  return /^[0-9A-Z]{5}$/.test(error.code ?? '') ? 'failed' : 'offline';
};

const sendWaiting = async (): Promise<void> => {
  // Lets `sendAnswers` note the round first, so that ending it below counts.
  await Promise.resolve();
  // The answers to a question go out in their order, so one that failed holds
  // back the later ones.
  const heldBack = new Set<string>();
  let failed = false;

  // Also reaches what is added while this runs. The round ends in the same moment
  // as the loop: an answer in between would find nobody to send it.
  for (const answer of waiting.values()) {
    if (answer.userId !== activeUserId) continue;
    const question = `${answer.sessionId} ${answer.questionId}`;
    if (heldBack.has(question)) continue;

    const outcome = await send(answer).catch((error): Outcome => {
      if (failures === 0) reportError(error, 'save-answer');
      return 'failed';
    });
    if (outcome === 'saved' || outcome === 'refused') {
      forget(answer);
      emit({ type: outcome, answer });
      continue;
    }
    failed = true;
    if (outcome === 'offline') break;
    heldBack.add(question);
  }
  round = null;

  if (!failed) {
    if (failures >= FAILURES_UNTIL_STUCK) emit({ type: 'recovered' });
    failures = 0;
    return;
  }
  failures += 1;
  if (failures === FAILURES_UNTIL_STUCK) emit({ type: 'stuck' });
  // Spread out, or everybody comes back at the same moment after an outage.
  const delay = Math.min(LONGEST_RETRY_MS, FIRST_RETRY_MS * 2 ** (failures - 1));
  retryTimer = setTimeout(sendAnswers, delay * (0.5 + Math.random() / 2));
};

/** Sends what is waiting now. Resolves after one attempt, successful or not. */
export const sendAnswers = (): Promise<void> => {
  if (!activeUserId) return Promise.resolve();
  clearTimeout(retryTimer);
  round ??= sendWaiting();
  return round;
};

/** Takes an answer at the moment of the click. It is sent in the background. */
export const saveSessionAnswer = (answer: SessionAnswer) => {
  const entry = { ...answer, id: crypto.randomUUID(), answeredAt: new Date().toISOString() };
  waiting.set(entry.id, entry);
  store(entry);
  void sendAnswers();
};

/** The answers to a question that the database may not have yet, oldest first. */
export const waitingAnswers = (sessionId: string, questionId: string): WaitingAnswer[] =>
  [...waiting.values()].filter(
    (answer) => answer.sessionId === sessionId && answer.questionId === questionId,
  );

/**
 * Sends the answers of this user from now on, beginning with those an earlier
 * visit left behind. The answers of another account wait for its next login.
 */
export const startAnswerOutbox = (
  userId: string,
  listener: (event: OutboxEvent) => void,
): (() => void) => {
  activeUserId = userId;
  listeners.add(listener);
  readStored(userId).forEach((answer) => {
    if (!waiting.has(answer.id)) waiting.set(answer.id, answer);
  });
  void sendAnswers();

  return () => {
    listeners.delete(listener);
    activeUserId = null;
    failures = 0;
    clearTimeout(retryTimer);
  };
};
