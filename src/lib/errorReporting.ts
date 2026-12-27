import {
  captureException,
  dedupeIntegration,
  eventFiltersIntegration,
  globalHandlersIntegration,
  httpContextIntegration,
  init,
  linkedErrorsIntegration,
  type ErrorEvent,
  type EventHint,
} from '@sentry/browser';

/** A lost connection is not a bug in the app, and would use up the monthly event quota. */
const CONNECTION_LOST = /Failed to fetch|Load failed|NetworkError when attempting to fetch/;

/** Auth links carry tokens in the query or the hash. */
const withoutQuery = (url: string | undefined) => url?.split(/[?#]/)[0];

/**
 * Cuts an event down to what the privacy policy (section 3) says we send:
 * error, page and browser. Returns null for an event that is not worth sending.
 */
export const cleanEvent = (event: ErrorEvent, hint: EventHint): ErrorEvent | null => {
  // Supabase errors are plain objects. The SDK attaches them in full, row values
  // included, and GlitchTip titles them "captureException" or "<unknown>".
  const thrown = hint.originalException;
  if (thrown && typeof thrown === 'object' && !(thrown instanceof Error) && 'message' in thrown) {
    event.exception = { values: [{ type: 'Error', value: String(thrown.message) }] };
  }
  const exceptions = event.exception?.values ?? [];

  if (exceptions.some(({ value }) => value && CONNECTION_LOST.test(value))) return null;

  for (const frame of exceptions.flatMap(({ stacktrace }) => stacktrace?.frames ?? [])) {
    frame.filename = withoutQuery(frame.filename);
  }

  return {
    ...event,
    extra: undefined,
    request: {
      url: withoutQuery(event.request?.url),
      headers: { 'User-Agent': event.request?.headers?.['User-Agent'] ?? '' },
    },
  };
};

/** Without VITE_GLITCHTIP_DSN (local, tests, forks) nothing is sent. */
export const startErrorReporting = () =>
  init({
    dsn: import.meta.env.VITE_GLITCHTIP_DSN,
    // Named one by one: the default set also records clicks, console output,
    // request URLs and sessions.
    defaultIntegrations: false,
    integrations: [
      eventFiltersIntegration(),
      globalHandlersIntegration(),
      linkedErrorsIntegration(),
      dedupeIntegration(),
      httpContextIntegration(),
    ],
    dataCollection: { userInfo: false },
    beforeSend: cleanEvent,
  });

/**
 * Reports an error the app catches itself. `action` says what failed, and keeps
 * two actions failing with the same message (a timeout, say) apart.
 */
export const reportError = (error: unknown, action: string) =>
  captureException(error, { tags: { action }, fingerprint: ['{{ default }}', action] });
