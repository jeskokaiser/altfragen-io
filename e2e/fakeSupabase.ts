import { expect, type Page, type Request, type Route } from '@playwright/test';

type Row = Record<string, unknown>;
export type Tables = Record<string, Row[]>;

export const USER = {
  id: '00000000-0000-4000-8000-000000000001',
  aud: 'authenticated',
  role: 'authenticated',
  email: 'e2e@example.com',
  email_confirmed_at: '2026-01-01T00:00:00Z',
  app_metadata: {},
  user_metadata: {},
  created_at: '2026-01-01T00:00:00Z',
};
export const PASSWORD = 'e2e-password';

const base64url = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');

/**
 * Answers every Supabase request of the page from `tables`, and blocks every
 * other host, so a run needs no credentials and cannot touch live data.
 *
 * shortcut: only `column=eq.value` and `column=in.(...)` filters are applied and
 * RLS is not modelled; a spec that depends on either needs a real database.
 */
export const fakeSupabase = async (page: Page, tables: Tables) => {
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, json: body, headers: { 'access-control-allow-origin': '*' } });

  await page.route(
    (url) => url.hostname !== 'localhost',
    async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      const method = request.method();

      if (!url.hostname.endsWith('.supabase.co')) return route.abort();
      if (method === 'OPTIONS') {
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': '*',
            'access-control-allow-headers': '*, authorization',
            'access-control-allow-methods': '*',
          },
        });
      }

      if (url.pathname === '/auth/v1/token') {
        const { email, password } = request.postDataJSON();
        if (email !== USER.email || password !== PASSWORD) {
          return json(route, 400, {
            code: 'invalid_credentials',
            msg: 'Invalid login credentials',
          });
        }
        const exp = Math.floor(Date.now() / 1000) + 3600;
        return json(route, 200, {
          access_token: `${base64url({ alg: 'HS256', typ: 'JWT' })}.${base64url({ sub: USER.id, exp })}.e2e`,
          token_type: 'bearer',
          expires_in: 3600,
          expires_at: exp,
          refresh_token: 'e2e',
          user: USER,
        });
      }
      if (url.pathname === '/auth/v1/user') return json(route, 200, USER);

      const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1];
      if (!table) return json(route, 200, []); // database functions, Edge Functions

      const rows = (tables[table] ??= []);
      const matches = (row: Row) =>
        [...url.searchParams].every(([column, filter]) => {
          if (filter.startsWith('eq.')) return String(row[column]) === filter.slice(3);
          if (filter.startsWith('in.(')) {
            return filter.slice(4, -1).replaceAll('"', '').split(',').includes(String(row[column]));
          }
          return true;
        });

      let result = rows.filter(matches);
      if (method === 'POST') {
        result = [request.postDataJSON()]
          .flat()
          .map((row) => ({ id: crypto.randomUUID(), ...row }));
        rows.push(...result);
      } else if (method === 'PATCH') {
        result.forEach((row) => Object.assign(row, request.postDataJSON()));
      } else if (method === 'DELETE') {
        tables[table] = rows.filter((row) => !result.includes(row));
      }

      if (!request.headers().accept?.includes('vnd.pgrst.object')) {
        return route.fulfill({
          json: result,
          headers: {
            'access-control-allow-origin': '*',
            // The total that `select(..., { count: 'exact' })` reads.
            'access-control-expose-headers': 'content-range',
            'content-range': `${result.length ? `0-${result.length - 1}` : '*'}/${result.length}`,
          },
        });
      }
      return result.length === 1
        ? json(route, 200, result[0])
        : json(route, 406, {
            code: 'PGRST116',
            message: 'Cannot coerce the result to a single JSON object',
            details: `The result contains ${result.length} rows`,
          });
    },
  );
};

/** Fake Supabase with `tables`, then log in through the form and land on the dashboard. */
export const login = async (page: Page, tables: Tables) => {
  await fakeSupabase(page, tables);
  // The first visit redirects to the tutorial; this user has seen it.
  await page.addInitScript((id) => localStorage.setItem(`hasSeenTutorial_${id}`, 'true'), USER.id);

  await page.goto('/auth');
  await page.getByLabel('E-Mail').fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page).toHaveURL('/dashboard');
};

/**
 * Answer an Edge Function. `reply` gets the request and returns the status and
 * the JSON body. Call it after `login`: Playwright asks the newest route first.
 */
export const fakeFunction = (
  page: Page,
  name: string,
  reply: (request: Request) => { status?: number; json: unknown },
) =>
  page.route(
    (url) => url.pathname === `/functions/v1/${name}`,
    (route) =>
      route.request().method() === 'OPTIONS'
        ? route.fallback()
        : route.fulfill({
            ...reply(route.request()),
            headers: { 'access-control-allow-origin': '*' },
          }),
  );
