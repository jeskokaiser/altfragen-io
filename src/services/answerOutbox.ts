import { supabase } from '@/integrations/supabase/client';
import { reportError } from '@/lib/errorReporting';
import { TrainingSessionService } from '@/services/TrainingSessionService';

/**
 * Saves the answers of training sessions through `api.save_answer`, and keeps
 * each one until the database has confirmed it: in memory, and in localStorage
 * for the next visit. An answer has its own id, so sending it twice counts once.
 * Where a session stands goes out the same way through `api.save_session_state`,
 * but waits in memory only.
 * The rules of the functions are in docs/modernisation.md, "Answers move to one table".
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

export interface SessionState {
  userId: string;
  sessionId: string;
  /** 0 is the first question. */
  index: number;
  /** Only when the session ends. */
  status?: 'paused' | 'completed';
}

type Waiting = WaitingAnswer | SessionState;

export type OutboxEvent =
  | { type: 'saved' | 'refused'; answer: WaitingAnswer }
  /** Stored, or refused for good: from now on the database knows best. */
  | { type: 'state-settled'; state: SessionState }
  /** Answers failed to go out repeatedly, or all of them have gone out after that. */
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

/** Answers under their own id, the state of a session under the session's. */
const waiting = new Map<string, Waiting>();
const listeners = new Set<(event: OutboxEvent) => void>();
let activeUserId: string | null = null;
let round: Promise<void> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | undefined;
let failures = 0;
let isStuck = false;

const isAnswer = (entry: Waiting): entry is WaitingAnswer => 'questionId' in entry;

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

const forget = (key: string, entry: Waiting) => {
  // A newer state may have taken the place of the one that went out.
  if (waiting.get(key) === entry) waiting.delete(key);
  if (!isAnswer(entry)) return;
  try {
    localStorage.removeItem(storageKey(entry));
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

/** Where an error report says it comes from. */
const sourceOf = (entry: Waiting) => (isAnswer(entry) ? 'save-answer' : 'save-session-state');

type Outcome =
  | 'saved'
  | 'refused'
  /** This call failed, others may still go through. */
  | 'failed'
  /** Nothing goes through right now. */
  | 'offline';

const callSaveAnswer = async (answer: WaitingAnswer) => {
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
  // The function always says whether the answer counts as right.
  return { error, status, isReply: typeof data === 'boolean' };
};

const callSaveState = async (state: SessionState) => {
  const { error, status } = await supabase
    .schema('api')
    .rpc('save_session_state', {
      p_session_id: state.sessionId,
      p_current_index: state.index,
      p_status: state.status,
    })
    .abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  // The function returns nothing, which the API answers with "204 No Content". The
  // client library turns an empty 404 into the same, so that one passes as well.
  return { error, status, isReply: status === 204 };
};

const send = async (entry: Waiting): Promise<Outcome> => {
  if (!(await isLoggedIn(entry.userId))) return 'offline';

  const { error, status, isReply } = await (isAnswer(entry)
    ? callSaveAnswer(entry)
    : callSaveState(entry));

  // Anything else is not the function's reply, however successful it looks.
  if (!error) return isReply ? 'saved' : 'offline';
  // 0: no reply. 401: the login has expired, which comes as 42501 as well.
  if (status === 0 || status === 401) return 'offline';
  if (error.code === NO_PROFILE && isAnswer(entry)) {
    const viewedSolution = entry.answer === 'solution_viewed';
    await TrainingSessionService.recordAttempt({ ...entry, viewedSolution });
    return 'saved';
  }
  const refused = REFUSED.includes(error.code);
  if (refused && !(await isLoggedIn(entry.userId))) return 'offline';
  if (refused || failures === 0) reportError(error, sourceOf(entry)); // not every retry
  if (refused) return 'refused';
  // Five characters are an error of the database about this one call. Anything
  // else comes from the API or a gateway in front of it.
  return /^[0-9A-Z]{5}$/.test(error.code ?? '') ? 'failed' : 'offline';
};

const sendWaiting = async (): Promise<void> => {
  // Lets `sendAnswers` note the round first, so that ending it below counts.
  await Promise.resolve();
  // The answers to a question go out in their order, so one that failed holds
  // back the later ones. So does the state of a session.
  const heldBack = new Set<string>();
  let failed = false;

  // Also reaches what is added while this runs. The round ends in the same moment
  // as the loop: an answer in between would find nobody to send it.
  for (const [key, entry] of waiting) {
    if (entry.userId !== activeUserId) continue;
    const lane = isAnswer(entry) ? `${entry.sessionId} ${entry.questionId}` : entry.sessionId;
    if (heldBack.has(lane)) continue;

    const outcome = await send(entry).catch((error): Outcome => {
      if (failures === 0) reportError(error, sourceOf(entry));
      return 'failed';
    });
    if (outcome === 'saved' || outcome === 'refused') {
      forget(key, entry);
      if (isAnswer(entry)) emit({ type: outcome, answer: entry });
      else emit({ type: 'state-settled', state: entry });
      continue;
    }
    failed = true;
    if (outcome === 'offline') break;
    heldBack.add(lane);
  }
  round = null;

  failures = failed ? failures + 1 : 0;
  // The notice speaks of answers, so a state alone does not bring it up or keep it.
  const answersWait = [...waiting.values()].some(
    (entry) => isAnswer(entry) && entry.userId === activeUserId,
  );
  if (isStuck && !answersWait) {
    isStuck = false;
    emit({ type: 'recovered' });
  } else if (!isStuck && answersWait && failures >= FAILURES_UNTIL_STUCK) {
    isStuck = true;
    emit({ type: 'stuck' });
  }
  if (!failed) return;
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

/**
 * Takes where the user stands in a session, and how it ended. Only the newest
 * state counts, so it replaces one that still waits.
 */
export const saveSessionState = (state: SessionState) => {
  // Without a status of its own it takes over the older one, or the end would be lost.
  const status = state.status ?? waitingState(state.sessionId)?.status;
  // To the end of the queue, where a round that is under way still finds it.
  waiting.delete(state.sessionId);
  waiting.set(state.sessionId, { ...state, status });
  // After a failure the next attempt is already due. One more with every step would
  // only make the pauses longer and the notice come sooner.
  if (failures === 0) void sendAnswers();
};

/** The state of a session that the database may not have yet. */
export const waitingState = (sessionId: string): SessionState | undefined => {
  const entry = waiting.get(sessionId);
  return entry && !isAnswer(entry) ? entry : undefined;
};

/** The answers of a session that the database may not have yet, oldest first. */
export const waitingAnswers = (sessionId: string): WaitingAnswer[] =>
  [...waiting.values()].filter(isAnswer).filter((answer) => answer.sessionId === sessionId);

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
    isStuck = false;
    clearTimeout(retryTimer);
  };
};
