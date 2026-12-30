import { expect, test, type Page } from '@playwright/test';
import { login, USER, type Tables } from './fakeSupabase';

const HOUR = 3_600_000;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

/** A text somebody else has written, unless `own` says what this user has done. */
const text = (id: string, card: string, kind: string, body: string, own: object = {}) => ({
  id,
  room_id: 'r1',
  card_id: card,
  kind,
  body,
  confirmed_by: 1,
  votes: 0,
  created_at: ago(HOUR),
  recall_confirmations: [],
  recall_votes: [],
  ...own,
});

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: 'u1', is_email_verified: true }],
  universities: [{ id: 'u1', name: 'Testuni' }],
  subscribers: [],
  questions: [],
  recall_rooms: [
    {
      id: 'r1',
      university_id: 'u1',
      exam_name: 'E3',
      exam_semester: 'WS',
      exam_year: '2026',
      opens_at: ago(HOUR),
    },
  ],
  recall_cards: [
    { id: 'c1', room_id: 'r1' },
    { id: 'c2', room_id: 'r1' },
  ],
  recall_entries: [
    text('t1', 'c1', 'topic', 'Aortenstenose, Auskultation'),
    text('q1', 'c1', 'question', 'Welches Geräusch hört man?'),
    text('a1', 'c1', 'answer', 'Systolikum', { votes: 2, confirmed_by: 3 }),
    text('a2', 'c1', 'answer', 'Diastolikum', { votes: 1 }),
    text('t2', 'c2', 'topic', 'Pankreatitis'),
    text('q2', 'c2', 'question', 'Welcher Wert ist erhöht?', { confirmed_by: 2 }),
    ...['Lipase', 'CK', 'TSH', 'PSA', 'BNP'].map((body, n) =>
      text(`b${n}`, 'c2', 'answer', body, { votes: n === 0 ? 4 : 0 }),
    ),
  ],
});

const openRoom = async (page: Page, tables = seed(), path = '/recall/r1') => {
  await login(page, tables);
  await page.goto(path);
};
/**
 * What others have done meanwhile shows when somebody comes back to the tab. Until `check`
 * passes this comes back again: an answer that is on its way already is taken as it is,
 * and it can be older than what the test has just changed. Then the next poll would bring
 * it, up to 30 seconds later.
 */
const seeAfterReturning = (page: Page, check: () => Promise<void>) =>
  expect(async () => {
    await page.evaluate(`window.dispatchEvent(new Event('visibilitychange'))`);
    await check();
  }).toPass({ timeout: 5_000 });
const SOON = { timeout: 1_000 };
const item = (page: Page, body: string) => page.getByRole('listitem').filter({ hasText: body });
const section = (page: Page, name: string) => page.getByRole('region', { name, exact: true });
const entry = (tables: Tables, body: string) =>
  tables.recall_entries.find((row) => row.body === body);

test('the list shows what is missing first, and leads to a question', async ({ page }) => {
  await openRoom(page);

  await expect(page.getByRole('heading', { level: 1, name: 'E3, WS 2026/27' })).toBeVisible();
  await expect(page.getByRole('heading', { level: 2 })).toHaveText([
    'Hier fehlt noch etwas (1)',
    'Vollständig (1)',
  ]);
  const incomplete = page.getByRole('link', { name: /Aortenstenose/ });
  await expect(incomplete).toContainText('2 von 5 Antworten');
  await expect(incomplete).toContainText('Noch nicht bestätigt');

  await incomplete.click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Aortenstenose, Auskultation' }),
  ).toBeFocused();
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();
});

test('write down a question: the keyword first, then the rest', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);

  await page.getByLabel('Neue Frage: Worum ging es?').fill('  Herzinfarkt, EKG ');
  await page.getByRole('button', { name: 'Frage anlegen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Herzinfarkt, EKG' })).toBeVisible();
  // Everybody else sees it from now on.
  expect(entry(tables, 'Herzinfarkt, EKG')).toMatchObject({ kind: 'topic', room_id: 'r1' });

  await page.getByLabel('Wie lautete die Frage?').fill('Was zeigt das EKG?');
  await page.getByRole('button', { name: 'Fragetext eintragen' }).click();
  await expect(section(page, 'Fragetext').getByText('Was zeigt das EKG?')).toBeVisible();

  // Enter sends an answer, and the field is ready for the next.
  const answer = page.getByLabel('Antwort ergänzen');
  for (const [n, body] of ['ST-Hebung', 'Delta-Welle'].entries()) {
    await answer.fill(body);
    await answer.press('Enter');
    await expect(section(page, 'Antworten').getByText(`${n + 1} von 5`)).toBeVisible();
    await expect(answer).toHaveValue('');
    await expect(answer).toBeFocused();
  }
  const card = entry(tables, 'Herzinfarkt, EKG')?.card_id;
  const answers = tables.recall_entries.filter(
    (row) => row.card_id === card && row.kind === 'answer',
  );
  expect(answers.map((row) => row.body)).toEqual(['ST-Hebung', 'Delta-Welle']);

  await page.getByRole('link', { name: 'Nächste Frage eintragen' }).click();
  await expect(page.getByLabel('Neue Frage: Worum ging es?')).toBeFocused();
  await expect(page.getByRole('link', { name: /Herzinfarkt/ })).toContainText('Lösung offen');
});

test('confirm, vote, change the vote, take both back', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c1');
  const right = item(page, 'Systolikum');
  const wrong = item(page, 'Diastolikum');
  const confirm = right.getByRole('button', { name: 'Stand so da' });
  const vote = right.getByRole('button', { name: 'Halte ich für richtig' });

  await expect(right).toContainText('3 Personen erinnern sich so · 2 von 3 halten das für richtig');
  await confirm.click();
  await expect(confirm).toHaveAttribute('aria-pressed', 'true');
  await expect(right).toContainText('4 Personen erinnern sich so');

  await vote.click();
  await expect(right).toContainText('3 von 4 halten das für richtig');
  await wrong.getByRole('button', { name: 'Halte ich für richtig' }).click();
  await expect(wrong).toContainText('2 von 4 halten das für richtig');
  await expect(vote).toHaveAttribute('aria-pressed', 'false');

  await confirm.click();
  await expect(confirm).toHaveAttribute('aria-pressed', 'false');
  expect(entry(tables, 'Systolikum')).toMatchObject({ confirmed_by: 3, votes: 2 });
});

test('the same text again confirms it, and only an own text can be deleted', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c1');
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('diastolikum');
  await answer.press('Enter');
  await expect(page.getByText('Stand schon da, du hast es bestätigt.')).toBeVisible();
  await expect(item(page, 'Diastolikum')).toContainText('2 Personen erinnern sich so');
  await expect(page.getByRole('button', { name: 'Löschen' })).toHaveCount(0);

  await answer.fill('Kontinuierlich');
  await answer.press('Enter');
  const own = item(page, 'Kontinuierlich');
  await expect(own).toContainText('Von dir eingetragen, noch nicht bestätigt');
  await own.getByRole('button', { name: 'Halte ich für richtig' }).click();
  await expect(own).toContainText('1 von 4 halten das für richtig');
  await expect(page.getByText('Gelöscht.')).toHaveCount(0);

  // Somebody has confirmed it, and this page does not know yet: the text stays.
  Object.assign(entry(tables, 'Kontinuierlich')!, { confirmed_by: 2 });
  await own.getByRole('button', { name: 'Löschen' }).click();
  await expect(own.getByRole('button', { name: 'Stand so da' })).toBeVisible();
  await expect(page.getByText('Gelöscht.')).toHaveCount(0);

  await own.getByRole('button', { name: 'Stand so da' }).click();
  await expect(own).toContainText('2 Personen erinnern sich so');
  Object.assign(entry(tables, 'Kontinuierlich')!, { confirmed_by: 1 });
  const remove = own.getByRole('button', { name: 'Löschen' });
  await seeAfterReturning(page, () => expect(remove).toBeVisible(SOON));
  await remove.click();
  await expect(own).toHaveCount(0);
  await expect(page.getByText('Gelöscht.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Antworten' })).toBeFocused();
});

test('what others write appears', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();

  tables.recall_entries.push(text('t3', 'c3', 'topic', 'Lungenembolie', { created_at: ago(1000) }));
  const card = page.getByRole('link', { name: /Lungenembolie/ });
  await seeAfterReturning(page, () => expect(card).toContainText('Wird gerade eingetragen', SOON));

  await card.click();
  await expect(page.getByLabel('Wie lautete die Frage?')).toBeVisible();
  tables.recall_entries.push(text('q3', 'c3', 'question', 'Was macht man zuerst?'));
  await seeAfterReturning(page, () =>
    expect(item(page, 'Was macht man zuerst?')).toBeVisible(SOON),
  );
});

test('nothing typed is lost when the connection is, and sent again it is there once', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c1');
  // Stored, but every reply gets lost.
  let calls = 0;
  let isOffline = true;
  await page.route(
    (url) => url.pathname === '/rest/v1/rpc/add_recall_entry',
    async (route) => {
      if (!isOffline || route.request().method() === 'OPTIONS') return route.fallback();
      calls += 1;
      if (calls === 1) {
        const byUser = { recall_confirmations: [{ is_author: true, confirmed: true }] };
        tables.recall_entries.push(text('a3', 'c1', 'answer', 'Kontinuierlich', byUser));
      }
      return route.abort();
    },
  );
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Kontinuierlich');
  await answer.press('Enter');
  await expect(page.getByRole('alert')).toContainText('nicht geklappt', { timeout: 20_000 });
  expect(calls).toBe(3);
  await expect(answer).toHaveValue('Kontinuierlich');

  isOffline = false;
  await answer.press('Enter');
  await expect(item(page, 'Kontinuierlich')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('what somebody types survives loading the page anew, until it is stored', async ({ page }) => {
  await openRoom(page, seed(), '/recall/r1/c1');
  const answer = page.getByLabel('Antwort ergänzen');
  const question = page.getByLabel('Wie lautete die Frage?');
  /** The privacy policy says: only in this tab, and only until it is stored. */
  const kept = async () => ({
    tab: await page.evaluate<string>('JSON.stringify(sessionStorage)'),
    browser: await page.evaluate<string>('JSON.stringify(localStorage)'),
  });
  await answer.fill('Kontinuierlich');
  await page.getByRole('button', { name: 'Andere Fassung eintragen' }).click();
  await question.fill('Was hört man?');

  await page.reload();
  await expect(answer).toHaveValue('Kontinuierlich');
  await expect(question).toHaveValue('Was hört man?');
  expect((await kept()).browser).not.toContain('Kontinuierlich');

  await answer.press('Enter');
  await expect(item(page, 'Kontinuierlich')).toBeVisible();
  await expect(answer).toHaveValue('');
  expect((await kept()).tab).not.toContain('Kontinuierlich');
  await page.reload();
  await expect(question).toHaveValue('Was hört man?');
  await expect(answer).toHaveValue('');

  // Emptied by hand it is gone as well.
  await question.fill('');
  expect((await kept()).tab).not.toContain('recall_draft_');
});

/** Holds back every call of this function until `release`. */
const holdBack = async (page: Page, name: string) => {
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === `/rest/v1/rpc/${name}`,
    async (route) => {
      await released;
      return route.fallback();
    },
  );
  return release;
};

test('loaded anew while a text is being stored: it can be sent again and is there once', async ({
  page,
}) => {
  await openRoom(page, seed(), '/recall/r1/c1');
  const release = await holdBack(page, 'add_recall_entry');
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Kontinuierlich');
  await answer.press('Enter');
  await expect(page.getByRole('button', { name: 'Wird gespeichert …' })).toBeVisible();

  await page.reload();
  release();
  await expect(answer).toHaveValue('Kontinuierlich');
  await expect(answer).toBeEditable();
  await answer.press('Enter');
  await expect(answer).toHaveValue('');
  await expect(item(page, 'Kontinuierlich')).toHaveCount(1);
});

test('loaded anew in a closed room the text is still there', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  const topic = page.getByLabel('Neue Frage: Worum ging es?');
  await topic.fill('Herzinfarkt');
  tables.recall_rooms[0].opens_at = new Date(Date.now() + HOUR).toISOString();
  await page.reload();
  await expect(page.getByText('Eintragen geht gerade nicht')).toBeVisible();
  await expect(topic).toHaveValue('Herzinfarkt');
});

test('what one person has typed is not for the next one at this computer', async ({ page }) => {
  await openRoom(page, seed(), '/recall/r1/c1');
  // Somebody whose login has ended by itself.
  await page.evaluate(
    `sessionStorage.setItem('recall_draft_somebody-else/r1/c1/answer', '{"text":"Fremd"}')`,
  );
  await page.reload();
  const answer = page.getByLabel('Antwort ergänzen');
  await expect(answer).toHaveValue('');
  await answer.fill('Kontinuierlich');

  await page.getByRole('button', { name: 'Konto-Menü' }).click();
  await page.getByRole('menuitem', { name: 'Abmelden' }).click();
  await expect(page).not.toHaveURL(/recall/);
  await expect
    .poll(() => page.evaluate<string>('JSON.stringify(sessionStorage)'))
    .not.toContain('recall_draft_');
});

test('somebody else is faster: what one is typing stays and becomes a second version', async ({
  page,
}) => {
  const tables = seed();
  tables.recall_entries.push(text('t3', 'c3', 'topic', 'Lungenembolie'));
  tables.recall_cards.push({ id: 'c3', room_id: 'r1' });
  await openRoom(page, tables, '/recall/r1/c3');
  const question = page.getByLabel('Wie lautete die Frage?');
  await question.fill('Was tut man bei Verdacht?');

  tables.recall_entries.push(text('q3', 'c3', 'question', 'Was macht man zuerst?'));
  await seeAfterReturning(page, () =>
    expect(item(page, 'Was macht man zuerst?')).toBeVisible(SOON),
  );
  await expect(question).toHaveValue('Was tut man bei Verdacht?');

  // Emptied to begin again, the field stays as well.
  await question.fill('');
  await expect(question).toBeFocused();
  await question.fill('Was tut man bei Verdacht?');
  await page.getByRole('button', { name: 'Fragetext eintragen' }).click();
  await expect(item(page, 'Was tut man bei Verdacht?')).toBeVisible();
  await expect(question).toHaveCount(0);
  // The field is gone, so the focus goes to the heading above and not to nowhere.
  await expect(page.getByRole('heading', { name: 'Fragetext' })).toBeFocused();
});

test('the only keyword is taken back while somebody else is typing', async ({ page }) => {
  const tables = seed();
  tables.recall_entries.push(text('t3', 'c3', 'topic', 'Lungenembolie'));
  tables.recall_cards.push({ id: 'c3', room_id: 'r1' });
  await openRoom(page, tables, '/recall/r1/c3');
  const question = page.getByLabel('Wie lautete die Frage?');
  await question.fill('Was tut man bei Verdacht?');

  tables.recall_entries.find((row) => row.id === 't3')!.body = null;
  await seeAfterReturning(page, () =>
    expect(page.getByRole('heading', { level: 1, name: 'Ohne Stichwort' })).toBeVisible(SOON),
  );
  await expect(question).toHaveValue('Was tut man bei Verdacht?');

  // Stored, but the page cannot read it again: it must not say that the question is gone.
  const reads = (url: URL) => url.pathname === '/rest/v1/recall_entries';
  await page.route(reads, (route) => route.abort());
  await page.getByRole('button', { name: 'Fragetext eintragen' }).click();
  await expect(page.getByText('Eingetragen.')).toBeVisible();
  await expect(page.getByText('Hier steht nichts mehr')).toHaveCount(0);
  await page.unroute(reads);
  await seeAfterReturning(page, () =>
    expect(item(page, 'Was tut man bei Verdacht?')).toBeVisible(SOON),
  );
});

test('a question nobody stands behind any more is gone', async ({ page }) => {
  const tables = seed();
  tables.recall_cards.push({ id: 'c3', room_id: 'r1' });
  tables.recall_entries.push(
    text('t3', 'c3', 'topic', 'Lungenembolie', {
      recall_confirmations: [{ is_author: true, confirmed: true }],
    }),
  );
  await openRoom(page, tables);
  await page.getByRole('link', { name: /Lungenembolie/ }).click();
  await page.getByRole('button', { name: 'Löschen' }).click();
  await expect(
    page.getByRole('heading', { level: 1, name: 'Diese Frage gibt es nicht mehr' }),
  ).toBeFocused();
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();
  await expect(page.getByRole('link', { name: /Lungenembolie/ })).toHaveCount(0);
});

test('the room closes while somebody is typing, and opens again', async ({ page }) => {
  await page.clock.install();
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c1');
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Kontinuierlich');
  await page.clock.fastForward('20:00');

  const move = async (minutes: number) => {
    const now = await page.evaluate<number>('Date.now()');
    tables.recall_rooms[0].opens_at = new Date(now + minutes * 60_000).toISOString();
  };
  const send = page.getByRole('button', { name: 'Antwort eintragen' });
  await move(30);
  await seeAfterReturning(page, () =>
    expect(page.getByText('Der Raum ist geschlossen. Dein Text bleibt')).toBeVisible(SOON),
  );
  await expect(answer).toHaveValue('Kontinuierlich');
  await expect(send).toBeDisabled();

  // Opened a minute ago, long after the page was: it notices at once.
  await move(-1);
  await seeAfterReturning(page, () => expect(send).toBeEnabled(SOON));
  await answer.press('Enter');
  await expect(item(page, 'Kontinuierlich')).toBeVisible();

  // And without being told when the time has simply come.
  await move(10);
  await seeAfterReturning(page, () => expect(answer).toHaveCount(0, SOON));
  await page.clock.fastForward('10:01');
  await expect(answer).toBeVisible();
});

test('whoever moves on while a question is being stored stays there', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables);
  const release = await holdBack(page, 'add_recall_card');
  await page.getByLabel('Neue Frage: Worum ging es?').fill('Herzinfarkt');
  await page.getByRole('button', { name: 'Frage anlegen' }).click();
  await expect(page.getByRole('button', { name: 'Wird gespeichert …' })).toBeVisible();
  await page.getByRole('link', { name: /Aortenstenose/ }).click();
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Kontinuierlich');

  release();
  await expect.poll(() => entry(tables, 'Herzinfarkt')).toBeTruthy();
  // As long as going there would have taken.
  await page.waitForTimeout(500);
  await expect(page).toHaveURL('/recall/r1/c1');
  await expect(answer).toHaveValue('Kontinuierlich');
});

test('what fails after moving on is reported, and the text is still in its field', async ({
  page,
}) => {
  await openRoom(page, seed(), '/recall/r1/c1');
  await page.route(
    (url) => url.pathname === '/rest/v1/rpc/add_recall_entry',
    (route) => (route.request().method() === 'OPTIONS' ? route.fallback() : route.abort()),
  );
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Kontinuierlich');
  await answer.press('Enter');
  await page.getByRole('link', { name: 'Alle Fragen' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'E3, WS 2026/27' })).toBeFocused();

  await expect(page.getByText('„Kontinuierlich“: Das hat nicht geklappt.')).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole('link', { name: /Aortenstenose/ }).click();
  await expect(answer).toHaveValue('Kontinuierlich');
});

test('a vote that is tried again does not undo the next one', async ({ page }) => {
  const tables = seed();
  await openRoom(page, tables, '/recall/r1/c1');
  let calls = 0;
  await page.route(
    (url) => url.pathname === '/rest/v1/rpc/vote_recall_entry',
    (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      calls += 1;
      return calls === 1 ? route.abort() : route.fallback();
    },
  );
  const vote = (body: string) =>
    item(page, body).getByRole('button', { name: 'Halte ich für richtig' });
  await vote('Systolikum').click();
  await vote('Diastolikum').click();
  await expect(vote('Diastolikum')).toHaveAttribute('aria-pressed', 'true', { timeout: 10_000 });
  await expect(vote('Systolikum')).toHaveAttribute('aria-pressed', 'false');
  expect(calls).toBe(3);
  expect(entry(tables, 'Systolikum')).toMatchObject({ votes: 2 });
});

test('a new question sent again stays one card, another keyword is another card', async ({
  page,
}) => {
  test.setTimeout(60_000);
  const tables = seed();
  await openRoom(page, tables);
  const sent: { p_id: string; p_topic: string }[] = [];
  let isOffline = true;
  await page.route(
    (url) => url.pathname === '/rest/v1/rpc/add_recall_card',
    (route) => {
      if (route.request().method() === 'OPTIONS') return route.fallback();
      sent.push(route.request().postDataJSON());
      return isOffline ? route.abort() : route.fallback();
    },
  );
  const topic = page.getByLabel('Neue Frage: Worum ging es?');
  const failed = page.getByRole('alert').filter({ hasText: 'nicht geklappt' });
  await topic.fill('Herzinfarkt');
  for (const tries of [3, 6]) {
    await topic.press('Enter');
    await expect.poll(() => sent.length, { timeout: 15_000 }).toBe(tries);
    await expect(failed).toBeVisible();
  }
  // Also after loading the page anew.
  await page.reload();
  await expect(topic).toHaveValue('Herzinfarkt');
  await topic.press('Enter');
  await expect.poll(() => sent.length, { timeout: 15_000 }).toBe(9);
  await expect(failed).toBeVisible();

  isOffline = false;
  await topic.fill('Niereninsuffizienz');
  await topic.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'Niereninsuffizienz' })).toBeVisible();

  const [first] = sent;
  expect(sent.slice(0, 9)).toEqual(Array(9).fill(first));
  expect(sent[9].p_id).not.toBe(first.p_id);
});

test('saving does not take the focus away from another field', async ({ page }) => {
  await openRoom(page, seed(), '/recall/r1/c1');
  const release = await holdBack(page, 'add_recall_entry');
  const answer = page.getByLabel('Antwort ergänzen');
  await answer.fill('Kontinuierlich');
  await answer.press('Enter');
  await page.getByRole('button', { name: 'Andere Fassung eintragen' }).click();
  const question = page.getByLabel('Wie lautete die Frage?');
  await question.pressSequentially('Was ');
  release();
  await expect(item(page, 'Kontinuierlich')).toBeVisible();
  await page.keyboard.type('hört man?');
  await expect(question).toHaveValue('Was hört man?');
});

test('a text that is too long is not cut off', async ({ page }) => {
  await openRoom(page);
  const topic = page.getByLabel('Neue Frage: Worum ging es?');
  await topic.fill('ä'.repeat(201));
  await topic.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Höchstens 200 Zeichen, das hier sind 201.');
  await expect(topic).toHaveValue('ä'.repeat(201));
});

test('before the last group has finished nobody writes', async ({ page }) => {
  const tables = seed();
  tables.recall_rooms[0].opens_at = new Date(Date.now() + HOUR).toISOString();
  await openRoom(page, tables);
  await expect(page.getByText('Eintragen geht gerade nicht')).toBeVisible();
  await expect(page.getByRole('link', { name: /Pankreatitis/ })).toBeVisible();
  await expect(page.getByLabel('Neue Frage: Worum ging es?')).toHaveCount(0);

  await page.goto('/recall/r1/c1');
  await expect(item(page, 'Systolikum').getByRole('button').first()).toBeDisabled();
  await expect(page.getByLabel('Antwort ergänzen')).toHaveCount(0);
});

test('a link to no room says so', async ({ page }) => {
  await openRoom(page, seed(), '/recall/r2');
  await expect(page.getByText('Diesen Raum gibt es nicht')).toBeVisible();
});

test.describe('on a small phone', () => {
  test.use({ viewport: { width: 320, height: 568 }, hasTouch: true, isMobile: true });

  test('everything fits, also long words', async ({ page }) => {
    const tables = seed();
    const long = 'Pneumonoultramicroscopicsilicovolcanoconiosis'.repeat(3);
    tables.recall_entries.push(
      text('t4', 'c4', 'topic', long),
      text('q4', 'c4', 'question', long),
      text('a4', 'c4', 'answer', long, { confirmed_by: 12, votes: 11 }),
    );
    await openRoom(page, tables);
    const overflow = () =>
      page.evaluate<number>('document.documentElement.scrollWidth - window.innerWidth');
    await expect(page.getByRole('link', { name: /Pneumono/ })).toBeVisible();
    expect(await overflow()).toBe(0);

    await page.getByRole('link', { name: /Pneumono/ }).click();
    const buttons = section(page, 'Antworten').getByRole('button');
    await expect(buttons.first()).toBeVisible();
    expect(await overflow()).toBe(0);
    for (const button of await buttons.all()) {
      const box = await button.boundingBox();
      expect(box!.height).toBeGreaterThanOrEqual(44);
      expect(box!.x + box!.width).toBeLessThanOrEqual(320);
    }
  });
});
