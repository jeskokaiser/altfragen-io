import { expect, test, type Page } from '@playwright/test';
import { fakeSupabase, PASSWORD, USER, type Tables } from './fakeSupabase';

// The link of an exam room goes around in chats. Most who follow it are logged out, on a
// phone that has never seen the app, or have no account yet, and must still get there.

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: 'u1', is_email_verified: true }],
  universities: [{ id: 'u1', name: 'Testuni', email_domain: 'example.com' }],
  subscribers: [],
  questions: [],
  upcoming_exams: [],
  recall_rooms: [
    {
      id: 'r1',
      exam_name: 'E3',
      exam_semester: 'WS',
      exam_year: '2026',
      opens_at: '2026-01-01T00:00:00Z',
    },
  ],
  recall_cards: [{ id: 'c1', room_id: 'r1' }],
  recall_entries: [
    {
      id: 'topic',
      room_id: 'r1',
      card_id: 'c1',
      kind: 'topic',
      body: 'Aortenstenose',
      confirmed_by: 1,
      votes: 0,
      created_at: '2026-01-01T00:00:00Z',
      recall_confirmations: [],
      recall_votes: [],
    },
  ],
});

const email = (page: Page) => page.getByLabel('E-Mail', { exact: true });
const logIn = async (page: Page) => {
  await email(page).fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
};
const expectRoom = async (page: Page) => {
  await expect(page.getByLabel('Neue Frage: Worum ging es?')).toBeVisible();
  await expect(page).toHaveURL('/recall/r1');
};

/** Answer a request to the login server that would send a mail, and return where its link leads. */
const catchMail = async (page: Page, path: string) => {
  const links: string[] = [];
  await page.route(
    (url) => url.pathname === `/auth/v1/${path}`,
    (route) => {
      const request = route.request();
      if (request.method() !== 'POST') return route.fallback();
      links.push(new URL(request.url()).searchParams.get('redirect_to') ?? '');
      const unconfirmed = { ...USER, email_confirmed_at: null };
      return route.fulfill({ json: unconfirmed, headers: { 'access-control-allow-origin': '*' } });
    },
  );
  return links;
};

/** Open the link of a mail as the login server sends it on: with a session behind the `#`. */
const openMail = async (page: Page, link: string, type: string) => {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const session = new URLSearchParams({
    access_token: `${part({ alg: 'HS256', typ: 'JWT' })}.${part({ sub: USER.id, exp })}.e2e`,
    expires_at: String(exp),
    expires_in: '3600',
    refresh_token: 'e2e',
    token_type: 'bearer',
    type,
  });
  // A mail opens a new page. From the same address only the part behind the `#` would change.
  await page.goto('about:blank');
  await page.goto(`${link}#${session}`);
};

test('logged out and for the first time, the link leads through the login into the room', async ({
  page,
}) => {
  await fakeSupabase(page, seed());
  await page.goto('/recall/r1');
  await logIn(page);
  await expectRoom(page);

  // Still the first visit when it is followed again, now logged in.
  await page.goto('/recall/r1');
  await expectRoom(page);

  // The introduction only waits until somebody goes on.
  await page.goto('/dashboard');
  await expect(page).toHaveURL('/tutorial');
});

test('a link to one question leads there, also when the login has ended', async ({ page }) => {
  await fakeSupabase(page, seed());
  for (const _ of ['first login', 'login gone']) {
    await page.goto('/recall/r1/c1');
    await logIn(page);
    await expect(page.getByRole('heading', { name: 'Aortenstenose' })).toBeVisible();
    await expect(page).toHaveURL('/recall/r1/c1');
    await page.evaluate('localStorage.clear()');
  }
});

test('the link survives signing up, also when the mail opens in another browser', async ({
  page,
  browser,
}) => {
  await fakeSupabase(page, seed());
  const links = await catchMail(page, 'signup');
  await page.goto('/recall/r1');
  await page.getByRole('button', { name: 'Noch kein Konto? Hier registrieren' }).click();
  await email(page).fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill('Ein-gutes-Passwort-1');
  await expect(page.getByText('Du registrierst dich mit einer E-Mail von Testuni')).toBeVisible();
  await page.getByLabel(/^Ich akzeptiere die/).click();
  await page.getByRole('button', { name: 'Registrieren', exact: true }).click();
  await expect(page.getByText('E-Mail-Verifizierung ausstehend')).toBeVisible();
  expect(links).toHaveLength(1);

  // Asked for once more, the mail has the same link.
  const again = await catchMail(page, 'resend');
  await page.getByRole('button', { name: 'Bestätigungslink erneut senden' }).click();
  await expect(page.getByText('Bestätigungslink wurde erneut gesendet')).toBeVisible();
  expect(again).toEqual(links);

  const other = await (await browser.newContext()).newPage();
  await fakeSupabase(other, seed());
  await openMail(other, links[0], 'signup');
  await other.getByRole('button', { name: 'Zum Gedächtnisprotokoll' }).click();
  await expectRoom(other);
  await other.context().close();

  // And in the first one, whoever goes back to the login.
  await page.getByRole('button', { name: 'Zurück zur Anmeldung' }).click();
  await page.getByRole('button', { name: 'Bereits registriert? Hier anmelden' }).click();
  await logIn(page);
  await expectRoom(page);
});

test('the link survives a login before the address is confirmed', async ({ page }) => {
  await fakeSupabase(page, seed());
  const links = await catchMail(page, 'resend');
  await page.route(
    (url) => url.pathname === '/auth/v1/token',
    (route) =>
      route.request().method() === 'POST'
        ? route.fulfill({
            status: 400,
            json: { code: 'email_not_confirmed', msg: 'Email not confirmed' },
            headers: { 'access-control-allow-origin': '*' },
          })
        : route.fallback(),
  );
  await page.goto('/recall/r1');
  await logIn(page);
  await page.getByRole('button', { name: 'Bestätigungslink erneut senden' }).click();
  await expect.poll(() => links).toHaveLength(1);
  await openMail(page, links[0], 'signup');
  await page.getByRole('button', { name: 'Zum Gedächtnisprotokoll' }).click();
  await expectRoom(page);
});

test('the link survives a new password', async ({ page }) => {
  await fakeSupabase(page, seed());
  const links = await catchMail(page, 'recover');
  await page.goto('/recall/r1');
  await page.getByRole('button', { name: 'Passwort vergessen?' }).click();
  await email(page).fill(USER.email);
  await page.getByRole('button', { name: 'Passwort zurücksetzen' }).click();
  await expect(page.getByText('Eine E-Mail zum Zurücksetzen des Passworts')).toBeVisible();

  // Too late, or used before: back to the login, which still knows the room.
  await page.goto(`${links[0]}#error=access_denied&error_code=otp_expired`);
  await expect(page.getByText('Der Link ist abgelaufen oder ungültig')).toBeVisible();
  await expect(page).toHaveURL('/auth?next=%2Frecall%2Fr1');

  await openMail(page, links[0], 'recovery');
  await page.getByLabel('Neues Passwort').fill('Ein-gutes-Passwort-1');
  await page.getByRole('button', { name: 'Passwort aktualisieren' }).click();
  await expectRoom(page);
});

test('every other way into the app stays as it was', async ({ page }) => {
  await fakeSupabase(page, seed());
  const links = await catchMail(page, 'recover');
  await page.goto('/settings');
  await expect(page.getByRole('button', { name: 'Anmelden', exact: true })).toBeVisible();
  await expect(page).toHaveURL('/auth');
  await page.getByRole('button', { name: 'Passwort vergessen?' }).click();
  await email(page).fill(USER.email);
  await page.getByRole('button', { name: 'Passwort zurücksetzen' }).click();
  await expect.poll(() => links).toEqual(['http://localhost:4173/auth?type=recovery']);

  await page.goto('/auth');
  await logIn(page);
  await expect(page).toHaveURL('/tutorial');
  await page.getByRole('button', { name: 'Zum Dashboard fortfahren' }).click();
  await expect(page).toHaveURL('/dashboard');
});

test('the login follows nothing but the link of a room', async ({ page }) => {
  await fakeSupabase(page, seed());
  await page.goto('/auth?next=//evil.example/recall/r1');
  await logIn(page);
  await expect(page).toHaveURL('/tutorial');
});

test('logging out in a room ends on the landing page as everywhere', async ({ page }) => {
  await fakeSupabase(page, seed());
  await page.goto('/recall/r1');
  await logIn(page);
  await expectRoom(page);

  await page.getByRole('button', { name: 'Konto-Menü' }).click();
  await page.getByRole('menuitem', { name: 'Abmelden' }).click();
  await expect(page.getByText('Du wurdest erfolgreich abgemeldet')).toBeVisible();
  await expect(page).toHaveURL('/');
});
