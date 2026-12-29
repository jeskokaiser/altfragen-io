import { expect, test, type Page } from '@playwright/test';
import { fakeSupabase, login, USER, type Tables } from './fakeSupabase';

const now = '2026-01-01T00:00:00Z';

const question = (id: string, text: string, correct: string) => ({
  id,
  question: text,
  option_a: 'Alpha',
  option_b: 'Beta',
  option_c: 'Gamma',
  option_d: 'Delta',
  option_e: 'Epsilon',
  correct_answer: correct,
  subject: 'Anatomie',
  difficulty: 3,
  visibility: 'private',
  user_id: USER.id,
  created_at: now,
});

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: null, is_email_verified: true, username: 'e2e' }],
  subscribers: [{ user_id: USER.id, subscribed: true, subscription_tier: 'Premium' }],
  questions: [question('q1', 'Erste Frage?', 'A'), question('q2', 'Zweite Frage?', 'C')],
  training_sessions: [
    {
      id: 's1',
      user_id: USER.id,
      title: 'Testsession',
      filter_settings: {},
      question_ids: ['q1', 'q2'],
      current_index: 0,
      total_questions: 2,
      status: 'active',
      created_at: now,
      updated_at: now,
    },
  ],
  session_question_progress: [],
});

const seedThree = () => {
  const tables = seed();
  tables.questions.push(question('q3', 'Dritte Frage?', 'B'));
  Object.assign(tables.training_sessions[0], {
    question_ids: ['q1', 'q2', 'q3'],
    total_questions: 3,
  });
  return tables;
};

/** Log in and continue the seeded session at its first question. */
const openSession = async (page: Page, tables: Tables) => {
  await login(page, tables);

  await page.goto('/training/sessions');
  await page.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(page.getByRole('heading', { name: /^Frage 1 von/ })).toBeVisible();
};

test('login, continue a session, answer, finish', async ({ page }) => {
  const tables = seed();
  await openSession(page, tables);

  const next = page.getByRole('button', { name: 'Weiter' });
  const progress = (id: string) =>
    tables.session_question_progress.find((row) => row.question_id === id);

  // Wrong first, then right: the question counts as wrong and keeps the first answer.
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();
  await expect(next).toBeDisabled();
  await expect
    .poll(() => progress('q1'))
    .toMatchObject({
      user_id: USER.id,
      session_id: 's1',
      initial_answer: 'B',
      attempts_count: 1,
      is_correct: false,
    });
  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();
  await expect
    .poll(() => progress('q1'))
    .toMatchObject({
      initial_answer: 'B',
      last_answer: 'A',
      attempts_count: 2,
      is_correct: false,
    });

  // Right at once.
  await next.click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();
  await page.getByRole('button', { name: 'Antwort C: Gamma' }).click();
  await expect
    .poll(() => progress('q2'))
    .toMatchObject({
      initial_answer: 'C',
      attempts_count: 1,
      is_correct: true,
    });

  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page).toHaveURL('/training/session/s1/analytics');
  expect(tables.training_sessions[0].status).toBe('completed');
});

test('ignoring a question leaves the AI comments of the next one closed', async ({ page }) => {
  const tables = seed();
  tables.ai_answer_comments = ['q1', 'q2'].map((id) => ({
    id: `c-${id}`,
    question_id: id,
    processing_status: 'completed',
    chatgpt_chosen_answer: 'A',
    chatgpt_general_comment: `Allgemein ${id}`,
    chatgpt_comment_a: `Kommentar A ${id}`,
    chatgpt_comment_b: `Kommentar B ${id}`,
  }));
  await openSession(page, tables);

  // A wrong answer opens its comment without revealing the solution.
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await expect(page.getByText('Kommentar B q1')).toBeVisible();

  const comments = page.waitForResponse((response) =>
    /ai_answer_comments.*q2/.test(response.url()),
  );
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();
  expect(tables.user_ignored_questions).toMatchObject([{ user_id: USER.id, question_id: 'q1' }]);
  await comments;

  // The chevron state exists only once the comments of q2 have arrived.
  const answerB = page.getByRole('button', { name: 'Antwort B: Beta' });
  await expect(answerB).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Kommentar B q2')).toBeHidden();

  // It still opens on the first answer, by keyboard as well.
  await page.keyboard.press('2');
  await expect(page.getByText('Kommentar B q2')).toBeVisible();
});

test('ignoring questions quickly never jumps back or skips one', async ({ page }) => {
  const tables = seed();
  tables.questions.push(question('q3', 'Dritte Frage?', 'B'), question('q4', 'Vierte Frage?', 'D'));
  Object.assign(tables.training_sessions[0], {
    question_ids: ['q1', 'q2', 'q3', 'q4'],
    total_questions: 4,
  });
  await openSession(page, tables);
  // The stored index arrives late, and every update changes the session's timestamp.
  let updates = 0;
  await page.route('**/rest/v1/training_sessions*', async (route) => {
    if (route.request().method() === 'PATCH') {
      tables.training_sessions[0].updated_at = `2026-01-01T00:00:0${++updates}Z`;
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fallback();
  });

  const headings: string[] = [];
  await page.exposeFunction('recordHeading', (text: string) => headings.push(text));
  // As a string: the specs are type-checked without the DOM library.
  await page.evaluate(`{
    const heading = () => document.body.innerText.match(/Frage \\d von 4/)?.[0];
    let last = heading();
    new MutationObserver(() => {
      const text = heading();
      if (text && text !== last) recordHeading((last = text));
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
  }`);

  const ignore = page.getByRole('button', { name: 'Frage ignorieren' });
  await ignore.dblclick({ delay: 80 });
  await expect(page.getByRole('heading', { name: 'Frage 2 von 4' })).toBeVisible();
  await page.waitForTimeout(400);
  await ignore.click();
  await expect(page.getByRole('heading', { name: 'Frage 3 von 4' })).toBeVisible();
  await page.waitForTimeout(1500);

  expect(headings).toEqual(['Frage 2 von 4', 'Frage 3 von 4']);
  expect(tables.user_ignored_questions.map((row) => row.question_id)).toEqual(['q1', 'q2']);
});

test('a step loads neither the session nor its questions again', async ({ page }) => {
  const tables = seedThree();
  await openSession(page, tables);

  // As in the database, every update changes the session's timestamp.
  let updates = 0;
  await page.route('**/rest/v1/training_sessions*', async (route) => {
    if (route.request().method() === 'PATCH') {
      tables.training_sessions[0].updated_at = `2026-01-01T00:00:0${++updates}Z`;
    }
    await route.fallback();
  });
  const reads: string[] = [];
  page.on('request', (request) => {
    const table = new URL(request.url()).pathname.match(/\/(training_sessions|questions)$/)?.[1];
    if (table && request.method() === 'GET') reads.push(table);
  });

  // An edit shows at once ...
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  await page.getByRole('dialog').getByLabel('Frage', { exact: true }).fill('Geänderte Frage?');
  await page.getByRole('dialog').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Geänderte Frage?')).toBeVisible();

  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 3' })).toBeVisible();
  await expect(page.getByText('Zweite Frage?')).toBeVisible();
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(1);

  // ... and is still there after going back.
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 1 von 3' })).toBeVisible();
  await expect(page.getByText('Geänderte Frage?')).toBeVisible();
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(0);
  // Time for a reload that should not come.
  await page.waitForTimeout(500);
  expect(reads).toEqual([]);

  // Leaving and coming back within the app continues at the same question.
  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(1);
  await page.goBack();
  await page.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 3' })).toBeVisible();
});

const seedFour = () => {
  const tables = seed();
  tables.questions.push(question('q3', 'Dritte Frage?', 'B'), question('q4', 'Vierte Frage?', 'D'));
  Object.assign(tables.training_sessions[0], {
    question_ids: ['q1', 'q2', 'q3', 'q4'],
    total_questions: 4,
  });
  return tables;
};

test('a session continued elsewhere resumes at the newer question', async ({ page }) => {
  const tables = seedFour();
  await page.clock.install();
  await openSession(page, tables);
  await page.goBack();
  await expect(page.getByRole('button', { name: 'Fortsetzen' })).toBeVisible();

  // Another device moves on while this one's copy goes stale.
  Object.assign(tables.training_sessions[0], {
    current_index: 2,
    updated_at: '2026-01-01T00:10:00Z',
  });
  await page.clock.fastForward('06:00');
  await page.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 3 von 4' })).toBeVisible();
  await expect(page.getByText('Dritte Frage?')).toBeVisible();

  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(3);
});

test('a late answer to an earlier step does not move the session back', async ({ page }) => {
  const tables = seedFour();
  await openSession(page, tables);

  // The first step is stored at once, but its response arrives after the second one's.
  let first = true;
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rest/v1/training_sessions*', async (route) => {
    if (route.request().method() !== 'PATCH' || !first) return route.fallback();
    first = false;
    Object.assign(tables.training_sessions[0], route.request().postDataJSON());
    await released;
    await route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
  });

  const ignore = page.getByRole('button', { name: 'Frage ignorieren' });
  await ignore.click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 4' })).toBeVisible();
  await ignore.click();
  await expect(page.getByRole('heading', { name: 'Frage 3 von 4' })).toBeVisible();
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(2);
  const late = page.waitForResponse((response) => response.status() === 204);
  release();
  await late;
  await page.waitForTimeout(300);

  await page.goBack();
  await page.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 3 von 4' })).toBeVisible();
});

test('a step loads questions again that are missing', async ({ page }) => {
  const tables = seed();
  tables.questions[1] = question('q3', 'Dritte Frage?', 'B');
  Object.assign(tables.training_sessions[0], {
    question_ids: ['q1', 'q3', 'q2'],
    total_questions: 3,
  });
  await openSession(page, tables);

  const reads: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.endsWith('/questions') && request.method() === 'GET') {
      reads.push(url.searchParams.get('id') ?? '');
    }
  });
  tables.questions.push(question('q2', 'Zweite Frage?', 'C'));
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByText('Dritte Frage?')).toBeVisible();
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByText('Zweite Frage?')).toBeVisible();
  // Only the missing one, and only until it is there.
  expect(reads).toEqual(['in.(q2)']);
});

test('a reload keeps the place and the answers given so far', async ({ page }) => {
  const tables = seedThree();
  const progress = (id: string) =>
    tables.session_question_progress.find((row) => row.question_id === id);
  await openSession(page, tables);

  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await expect.poll(() => progress('q1')).toMatchObject({ is_correct: true });
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByText('Zweite Frage?')).toBeVisible();
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await expect.poll(() => progress('q2')).toMatchObject({ attempts_count: 1 });
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(1);

  await page.reload();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 3' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();
  // The solution stays hidden and the question open.
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeDisabled();

  // The answer from before the reload still counts as the first one.
  await page.getByRole('button', { name: 'Antwort C: Gamma' }).click();
  await expect
    .poll(() => progress('q2'))
    .toMatchObject({
      initial_answer: 'B',
      last_answer: 'C',
      attempts_count: 2,
      is_correct: false,
    });

  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(page.getByText('Erste Frage?')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();
  expect(tables.session_question_progress).toHaveLength(2);
});

test('an interrupted session shows its results and continues to the end', async ({ page }) => {
  const tables = seedThree();
  await openSession(page, tables);

  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByText('Zweite Frage?')).toBeVisible();
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await expect.poll(() => tables.session_question_progress).toHaveLength(2);
  await page.getByRole('button', { name: 'Unterbrechen' }).click();

  await expect(page).toHaveURL('/training/session/s1/analytics');
  await expect(page.getByText('Pausiert')).toBeVisible();
  await expect(page.getByText('2 von 3 Fragen beantwortet (67%)')).toBeVisible();
  await expect(page.getByText('1 von 3 Fragen richtig (33%)')).toBeVisible();
  await expect(page.getByText('1 von 3 Fragen falsch (33%)')).toBeVisible();

  await page.getByRole('button', { name: 'Session fortsetzen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 3' })).toBeVisible();
  // Answering before the stored answer has arrived would lose the new one.
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();
  await page.getByRole('button', { name: 'Antwort C: Gamma' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByText('Dritte Frage?')).toBeVisible();
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await expect.poll(() => tables.session_question_progress).toHaveLength(3);
  await page.getByRole('button', { name: 'Fertig' }).click();

  await expect(page).toHaveURL('/training/session/s1/analytics');
  await expect(page.getByText('Abgeschlossen')).toBeVisible();
  await expect(page.getByText('3 von 3 Fragen beantwortet (100%)')).toBeVisible();
  await expect(page.getByText('2 von 3 Fragen richtig (67%)')).toBeVisible();

  // A finished session can be looked at, not continued.
  await page.getByRole('button', { name: 'Zurück zu Sessions' }).click();
  await expect(page.getByRole('button', { name: 'Auswertung' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fortsetzen' })).toHaveCount(0);
});

test('answers given without a connection go out later, each of them once', async ({ page }) => {
  const tables = seedThree();
  await openSession(page, tables);

  // The first call arrives, but its reply is lost. The next ones do not get through.
  let connected = false;
  const calls: string[] = [];
  await page.route('**/rpc/save_answer', async (route) => {
    if (route.request().method() === 'OPTIONS' || connected) return route.fallback();
    calls.push(route.request().postDataJSON().p_id);
    if (calls.length === 1) {
      tables.answer_attempts = [{ id: calls[0], question_id: 'q1', answer: 'B' }];
      tables.session_question_progress.push({
        id: 'p1',
        user_id: USER.id,
        session_id: 's1',
        question_id: 'q1',
        initial_answer: 'B',
        last_answer: 'B',
        attempts_count: 1,
        is_correct: false,
        viewed_solution: false,
        updated_at: now,
      });
    }
    return route.abort();
  });

  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByText('Zweite Frage?')).toBeVisible();
  await page.getByRole('button', { name: 'Antwort C: Gamma' }).click();
  await expect(page.getByText('Antworten sind noch nicht gespeichert')).toBeVisible();

  // Going back shows what was answered, although the database does not know it yet.
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();

  connected = true;
  await expect(page.getByText('Alle Antworten sind gespeichert')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Antworten sind noch nicht gespeichert')).toBeHidden();
  expect(tables.session_question_progress).toMatchObject([
    { question_id: 'q1', initial_answer: 'B', last_answer: 'A', attempts_count: 2 },
    { question_id: 'q2', initial_answer: 'C', attempts_count: 1, is_correct: true },
  ]);
  expect(tables.session_question_progress[0].is_correct).toBe(false);
  expect(new Set(calls).size).toBe(1);
  expect(await page.evaluate('Object.keys(localStorage).join()')).not.toContain('unsaved_answer');
});

test('an answer that could not be sent survives closing the page', async ({ page }) => {
  const tables = seedThree();
  await openSession(page, tables);
  let connected = false;
  await page.route('**/rpc/save_answer', (route) => (connected ? route.fallback() : route.abort()));

  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();
  await page.goto('about:blank');
  expect(tables.session_question_progress).toEqual([]);

  // Still no connection for answers: the page knows this one all the same.
  await page.goto('/training/session/s1');
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();

  connected = true;
  // Any page of the app sends it.
  await page.goto('/dashboard');
  await expect
    .poll(() => tables.session_question_progress)
    .toMatchObject([{ question_id: 'q1', initial_answer: 'B', attempts_count: 1 }]);
});

test('an answer given before the stored one has loaded stays', async ({ page }) => {
  const tables = seedThree();
  tables.session_question_progress.push({
    id: 'p1',
    user_id: USER.id,
    session_id: 's1',
    question_id: 'q1',
    initial_answer: 'B',
    last_answer: 'B',
    attempts_count: 1,
    is_correct: false,
    viewed_solution: false,
    updated_at: now,
  });
  await login(page, tables);

  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rest/v1/session_question_progress*', async (route) => {
    const stored = structuredClone(tables.session_question_progress[0]);
    await released;
    await route.fulfill({ json: stored, headers: { 'access-control-allow-origin': '*' } });
  });
  await page.goto('/training/session/s1');
  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();

  const loaded = page.waitForResponse('**/rest/v1/session_question_progress*');
  release();
  await loaded;
  await page.waitForTimeout(300);
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeEnabled();

  // Going back shows both, the earlier one included.
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByText('Zweite Frage?')).toBeVisible();
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();
});

test('finishing on a slow connection leaves no blank question to answer again', async ({
  page,
}) => {
  const tables = seed();
  tables.training_sessions[0].current_index = 1;
  await login(page, tables);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rpc/save_answer', async (route) => {
    if (route.request().method() === 'POST') await released;
    await route.fallback();
  });

  await page.goto('/training/session/s1');
  await page.getByRole('button', { name: 'Antwort C: Gamma' }).click();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page.getByText('Session wird gespeichert')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Antwort C: Gamma' })).toHaveCount(0);
  await page.keyboard.press('3');

  // The analysis opens after a few seconds all the same, and counts the answer once it is in.
  await expect(page).toHaveURL('/training/session/s1/analytics');
  await expect(page.getByText('0 von 2 Fragen beantwortet (0%)')).toBeVisible();
  release();
  await expect(page.getByText('1 von 2 Fragen beantwortet (50%)')).toBeVisible();
  expect(tables.session_question_progress).toMatchObject([{ attempts_count: 1, is_correct: true }]);
});

for (const { action, button, saved } of [
  { action: 'asking for the solution', button: 'Lösung anzeigen', saved: [] },
  {
    action: 'a right answer',
    button: 'Antwort A: Alpha',
    saved: [{ question_id: 'q1', is_correct: true }],
  },
]) {
  test(`free user: ${action} never reveals the next question`, async ({ page }) => {
    const tables = seed();
    tables.subscribers = [];
    await openSession(page, tables);

    // Free users wait for the usage count before anything is shown; hold it back.
    let release = () => {};
    const released = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/rpc/increment_ai_comment_usage', async (route) => {
      if (route.request().method() === 'POST') await released;
      await route.fallback();
    });

    const counting = page.waitForRequest('**/rpc/increment_ai_comment_usage');
    await page.getByRole('button', { name: button }).click();
    await counting;
    await page.getByRole('button', { name: 'Frage ignorieren' }).click();
    await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();

    const counted = page.waitForResponse('**/rpc/increment_ai_comment_usage');
    release();
    await counted;
    // Let the page handle the late answer before looking at the question.
    await page.waitForTimeout(500);
    expect(tables.session_question_progress).toMatchObject(saved);
    await expect(page.getByText('Protokollierte Antwort')).toBeHidden();
    await expect(
      page.getByRole('button', { name: /^Antwort .*, (richtig|falsch|gewählt)$/ }),
    ).toHaveCount(0);
  });
}

test('a wrong password stays on the login page', async ({ page }) => {
  await fakeSupabase(page, seed());
  await page.goto('/auth');
  await page.getByLabel('E-Mail').fill(USER.email);
  await page.getByLabel('Passwort', { exact: true }).fill('falsch');
  await page.getByRole('button', { name: 'Anmelden', exact: true }).click();
  await expect(page.getByText('Ungültige Anmeldedaten')).toBeVisible();
  await expect(page).toHaveURL('/auth');
});

test('a select inside a dialog opens above it', async ({ page }) => {
  const tables = seed();
  await login(page, tables);

  await page.goto('/training/session/s1');
  await page.getByRole('button', { name: 'Bearbeiten' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox').filter({ hasText: '3' }).click();
  // Playwright refuses to click an option the dialog covers.
  await page.getByRole('option', { name: '5' }).click();
  await dialog.getByRole('button', { name: 'Speichern' }).click();
  await expect.poll(() => tables.questions[0].difficulty).toBe(5);
});
