import { queryOptions } from '@tanstack/react-query';
import { loadSessionChoices } from '@/services/sessionSelection';

/** The question sets a new session can use, all of them or those of an exam. */
export const sessionChoicesQuery = (userId: string, examNames?: string[]) =>
  queryOptions({
    queryKey: ['session-choices', userId, examNames],
    queryFn: () => loadSessionChoices(examNames),
  });
