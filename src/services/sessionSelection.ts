import { supabase } from '@/integrations/supabase/client';
import type { Database } from '@/integrations/supabase/types';

/**
 * What a new training session can choose from, and which questions it gets. The
 * database filters them, so that no screen has to load every question first.
 * The rules of both functions are in docs/modernisation.md, "Answers move to one table".
 */
export interface SessionChoice {
  /** The question set. Empty for questions without one. */
  examName: string;
  questions: number;
  subjects: string[];
  years: string[];
}

type PickArgs = Database['api']['Functions']['pick_session_questions']['Args'];
/** Which questions fit. A filter left out does not filter, an empty list fits nothing. */
export type SessionFilters = Omit<PickArgs, 'p_order' | 'p_count'>;
export type SessionOrder = 'new_first' | 'random' | 'most_attempts' | 'fewest_attempts';

/** As for answers: a phone between two networks can leave a request open for minutes. */
const TIMEOUT_MS = 15_000;

/**
 * Without names the user's own questions, those of the university and the public
 * ones; with names every readable question of these sets, as an exam does.
 */
export const loadSessionChoices = async (examNames?: string[]): Promise<SessionChoice[]> => {
  const { data, error } = await supabase
    .schema('api')
    .rpc('load_session_choices', { p_exam_names: examNames })
    .abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  if (error) throw error;

  return data.map(({ exam_name, ...choice }) => ({ examName: exam_name, ...choice }));
};

const pick = async (args: PickArgs) => {
  const { data, error } = await supabase
    .schema('api')
    .rpc('pick_session_questions', args)
    .abortSignal(AbortSignal.timeout(TIMEOUT_MS));
  if (error) throw error;
  return data[0];
};

export const countSessionQuestions = async (filters: SessionFilters): Promise<number> =>
  (await pick(filters)).total;

export interface SessionSelection {
  filters: SessionFilters;
  order: SessionOrder;
  /** How many questions at most. */
  count: number;
}

/** The ids of the questions for a session. Asked again it picks others: keep them. */
export const pickSessionQuestions = async ({
  filters,
  order,
  count,
}: SessionSelection): Promise<string[]> =>
  (await pick({ ...filters, p_order: order, p_count: count })).question_ids;
