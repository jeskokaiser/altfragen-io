import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { expect, type Page } from '@playwright/test';
import type { Database } from '../../src/integrations/supabase/types';

export const LIVE_PROJECT = 'ynzxzhpivcmkpipanltd';

const fromEnvironment = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set, see "Browser tests" in supabase/README.md`);
  return value;
};

export const SUPABASE_URL = fromEnvironment('TESTPROJECT_URL').replace(/\/$/, '');
export const SUPABASE_KEY = fromEnvironment('TESTPROJECT_PUBLISHABLE_KEY');
const PASSWORD = fromEnvironment('TESTPROJECT_PASSWORD');

// Everything the tests talk to passes here first. Any other kind of address
// could be a proxy or a custom domain in front of the live project.
const { protocol, hostname } = new URL(SUPABASE_URL);
if (
  protocol !== 'https:' ||
  !/^[a-z]{20}\.supabase\.co$/.test(hostname) ||
  hostname.startsWith(LIVE_PROJECT)
) {
  throw new Error(`TESTPROJECT_URL must be the test project, not ${SUPABASE_URL}`);
}

/** The accounts of `supabase/seed.sql`, and the numbers of the questions each may read. */
export const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, index) => from + index);
const PUBLIC = range(181, 200);
export const UNI_A = '00000000-0000-4000-a000-00000000000a';
export const UNI_B = '00000000-0000-4000-a000-00000000000b';
/** "Testklausur 1", a question set of University A. */
export const SET_A = '00000000-0000-4000-a100-000000000001';
export const ACCOUNTS = {
  anna: {
    id: '00000000-0000-4000-b000-000000000001',
    email: 'anna@uni-a.test',
    university: UNI_A,
    questions: [...range(1, 150), ...PUBLIC, ...range(201, 260)],
  },
  ben: {
    id: '00000000-0000-4000-b000-000000000002',
    email: 'ben@uni-a.test',
    university: UNI_A,
    questions: [...range(1, 150), ...PUBLIC, ...range(261, 290)],
  },
  cleo: {
    id: '00000000-0000-4000-b000-000000000003',
    email: 'cleo@uni-b.test',
    university: UNI_B,
    questions: [...range(151, 180), ...PUBLIC, ...range(291, 300)],
  },
};
export type Account = keyof typeof ACCOUNTS;
export const NAMES = Object.keys(ACCOUNTS) as Account[];

/** Three more accounts of the seed, without rows of their own: an admin of
 * University A, a member with an unconfirmed address, and one without a university. */
export const SPECIAL = {
  dora: { id: '00000000-0000-4000-b000-000000000004', email: 'dora@uni-a.test' },
  emil: { id: '00000000-0000-4000-b000-000000000005', email: 'emil@uni-a.test' },
  finn: { id: '00000000-0000-4000-b000-000000000006', email: 'finn@ohne-uni.test' },
};
const LOGINS = { ...ACCOUNTS, ...SPECIAL };
export type Login = keyof typeof LOGINS;

const QUESTION_PREFIX = '00000000-0000-4000-c000-';
export const questionId = (n: number) => QUESTION_PREFIX + String(n).padStart(12, '0');
/** The seed's number of a question, or null for one a test has added. */
export const questionNumber = (id: string) =>
  id.startsWith(QUESTION_PREFIX) ? Number(id.slice(QUESTION_PREFIX.length)) : null;
/** The seed gives every account three sessions: finished (1), half way (2), untouched (3). */
export const sessionId = (account: Account, n: 1 | 2 | 3) =>
  `00000000-0000-4000-d000-${String((NAMES.indexOf(account) + 1) * 10 + n).padStart(12, '0')}`;

/**
 * Whoever writes too fast in the rooms of `recall-*.spec.ts` is refused, and the few accounts
 * share that limit between files that run side by side. What is refused has changed nothing,
 * so the clients wait and send it again. Not in the test that is about being refused.
 */
export const pace = { isWaitedFor: true };
const patientFetch: typeof fetch = async (input, init) => {
  const started = Date.now();
  for (;;) {
    const response = await fetch(input, init);
    if (response.status !== 429 || !pace.isWaitedFor || Date.now() - started > 60_000) {
      return response;
    }
    // Any other 429 is not ours to try again.
    if (!(await response.clone().text()).includes('PT429')) return response;
    await new Promise((resolve) => setTimeout(resolve, 2_000));
  }
};

export type Client = SupabaseClient<Database>;
const options = {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: patientFetch },
  // Node's own, which knows the way through a proxy.
  realtime: { transport: globalThis.WebSocket },
};
export const anonymous: Client = createClient<Database>(SUPABASE_URL, SUPABASE_KEY, options);

const clients = new Map<Login, Client>();
/** The database as this account sees it, past the app but not past the access rules. */
export const as = async (account: Login): Promise<Client> => {
  const known = clients.get(account);
  if (known) return known;
  const client = createClient<Database>(SUPABASE_URL, SUPABASE_KEY, options);
  const { error } = await client.auth.signInWithPassword({
    email: LOGINS[account].email,
    password: PASSWORD,
  });
  if (error) throw error;
  clients.set(account, client);
  return client;
};

/**
 * Remove what a spec has added under its `mark`, also what an aborted run left
 * behind. Questions it has shared stay: their owner may not delete them. The SQL
 * in supabase/README.md does.
 */
export const cleanUp = async (mark: string, accounts: Login[] = NAMES) => {
  for (const account of accounts) {
    const db = await as(account);
    for (const { error } of await Promise.all([
      db.from('training_sessions').delete().like('title', `${mark}%`),
      db.from('questions').delete().like('filename', `${mark}%`),
      db.from('question_comments').delete().like('content', `${mark}%`),
    ])) {
      if (error) throw error;
    }
  }
};

/**
 * Log in through the form. The returned list collects what the page should not
 * have done: talk to another host, or get an error from the database.
 */
export const login = async (page: Page, account: Login): Promise<string[]> => {
  const problems: string[] = [];
  await page.route(
    (url) => url.hostname !== 'localhost' && url.origin !== new URL(SUPABASE_URL).origin,
    (route) => {
      problems.push(`blocked ${route.request().url()}`);
      return route.abort();
    },
  );
  page.on('response', (response) => {
    if (response.url().startsWith(`${SUPABASE_URL}/rest/`) && response.status() >= 400) {
      problems.push(`${response.status()} ${response.request().method()} ${response.url()}`);
    }
  });
  await page.addInitScript(
    (id) => localStorage.setItem(`hasSeenTutorial_${id}`, 'true'),
    LOGINS[account].id,
  );

  await page.goto('/auth');
  await page.getByLabel('E-Mail').fill(LOGINS[account].email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL('/dashboard');
  return problems;
};
