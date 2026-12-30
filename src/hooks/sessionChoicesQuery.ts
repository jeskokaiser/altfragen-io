import { queryOptions } from '@tanstack/react-query';
import { loadSessionChoices } from '@/services/sessionSelection';

/** The question sets a new session can use, all of them or those of an exam. */
export const sessionChoicesQuery = (userId: string, examNames?: string[]) =>
  queryOptions({
    queryKey: ['session-choices', userId, examNames],
    queryFn: () => loadSessionChoices(examNames),
    // Long enough for the dialog to take over what an exam has just loaded.
    staleTime: 10_000,
    // Without a connection it fails after its tries. By default it would wait, and open
    // the dialog of an exam whenever the connection is back.
    networkMode: 'always',
  });
