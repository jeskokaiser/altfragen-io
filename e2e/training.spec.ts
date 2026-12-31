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

const WORDS = ['Erste', 'Zweite', 'Dritte', 'Vierte'];

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: null, is_email_verified: true, username: 'e2e' }],
  subscribers: [{ user_id: USER.id, subscribed: true, subscription_tier: 'Premium' }],
  questions: [question('q1', `${WORDS[0]} Frage?`, 'A'), question('q2', `${WORDS[1]} Frage?`, 'C')],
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

/** The seeded session with `count` questions: q1, q2, ... */
const seedMany = (count: number) => {
  const tables = seed();
  const more = Array.from({ length: count - 2 }, (_, n) =>
    question(`q${n + 3}`, `${WORDS[n + 2] ?? `${n + 3}.`} Frage?`, 'BD'[n] ?? 'A'),
  );
  tables.questions.push(...more);
  Object.assign(tables.training_sessions[0], {
    question_ids: tables.questions.map((row) => row.id),
    total_questions: count,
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

test('a viewed solution is stored as viewed, and keeps what was answered before', async ({
  page,
}) => {
  const tables = seed();
  await openSession(page, tables);
  const solution = page.getByRole('button', { name: 'Lösung anzeigen' });
  const next = page.getByRole('button', { name: 'Weiter' });

  // Without an answer: never right.
  await expect(next).toBeDisabled();
  await solution.click();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();
  const viewed = { last_answer: 'solution_viewed', viewed_solution: true, is_correct: false };
  await expect
    .poll(() => tables.session_question_progress)
    .toMatchObject([{ question_id: 'q1', ...viewed, attempts_count: 1 }]);
  await next.click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();

  // After a wrong answer: both are stored, and that answer stays the first.
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await solution.click();
  await expect(page.getByRole('button', { name: 'Antwort C: Gamma, richtig' })).toBeVisible();
  await expect
    .poll(() => tables.session_question_progress[1])
    .toMatchObject({ question_id: 'q2', initial_answer: 'B', ...viewed, attempts_count: 2 });
  expect(tables.answer_attempts).toMatchObject([
    { question_id: 'q1', answer: 'solution_viewed' },
    { question_id: 'q2', answer: 'B' },
    { question_id: 'q2', answer: 'solution_viewed' },
  ]);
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

  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();
  expect(tables.user_ignored_questions).toMatchObject([{ user_id: USER.id, question_id: 'q1' }]);

  // The comments of q2 came with its package, so the chevron state is there at once.
  const answerB = page.getByRole('button', { name: 'Antwort B: Beta' });
  await expect(answerB).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByText('Kommentar B q2')).toBeHidden();

  // It still opens on the first answer, by keyboard as well.
  await page.keyboard.press('2');
  await expect(page.getByText('Kommentar B q2')).toBeVisible();
});

test('ignoring questions quickly never jumps back or skips one', async ({ page }) => {
  const tables = seedMany(4);
  await openSession(page, tables);
  // The stored index arrives late.
  await page.route(/\/(training_sessions|save_session_state)/, async (route) => {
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
  const tables = seedMany(3);
  await openSession(page, tables);

  const reads: string[] = [];
  page.on('request', (request) => {
    const read = new URL(request.url()).pathname.match(
      /\/(training_sessions|questions|load_session_questions)$/,
    )?.[1];
    if (read && !['PATCH', 'OPTIONS'].includes(request.method())) reads.push(read);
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

test('a session continued elsewhere resumes at the newer question', async ({ page }) => {
  const tables = seedMany(4);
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

test('steps taken while an earlier one is being stored cannot be overtaken by it', async ({
  page,
}) => {
  const tables = seedMany(4);
  await openSession(page, tables);

  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  const steps: number[] = [];
  await page.route('**/rpc/save_session_state', async (route) => {
    if (route.request().method() === 'POST') {
      steps.push(route.request().postDataJSON().p_current_index);
      if (steps.length === 1) await released;
    }
    await route.fallback();
  });

  const ignore = page.getByRole('button', { name: 'Frage ignorieren' });
  for (const n of [2, 3, 4]) {
    await ignore.click();
    await expect(page.getByRole('heading', { name: `Frage ${n} von 4` })).toBeVisible();
  }
  expect(steps).toEqual([1]);
  release();
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(3);
  // The one in between was out of date before its turn came.
  expect(steps).toEqual([1, 3]);

  await page.goBack();
  await page.getByRole('button', { name: 'Fortsetzen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 4 von 4' })).toBeVisible();
});

test('place and end of a session go out later when the connection was gone', async ({ page }) => {
  const tables = seedMany(3);
  await openSession(page, tables);
  let connected = false;
  await page.route(/\/(training_sessions|save_session_state)/, (route) =>
    connected || ['GET', 'OPTIONS'].includes(route.request().method())
      ? route.fallback()
      : route.abort(),
  );
  const session = tables.training_sessions[0];

  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByText('Zweite Frage?')).toBeVisible();
  await page.getByRole('button', { name: 'Unterbrechen' }).click();
  await expect(page).toHaveURL('/training/session/s1/analytics');
  // The app knows both already, the database neither.
  await expect(page.getByText('Pausiert')).toBeVisible();
  expect(session).toMatchObject({ current_index: 0, status: 'active' });

  await page.getByRole('button', { name: 'Session fortsetzen' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 3' })).toBeVisible();
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByText('Dritte Frage?')).toBeVisible();
  await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
  await page.getByRole('button', { name: 'Fertig' }).click();
  await expect(page).toHaveURL('/training/session/s1/analytics');
  await expect(page.getByText('Abgeschlossen')).toBeVisible();
  // The answer has gone out, so nothing is said about answers.
  await expect(page.getByText('1 von 3 Fragen beantwortet (33%)')).toBeVisible();
  await expect(page.getByText('Antworten sind noch nicht gespeichert')).toHaveCount(0);

  connected = true;
  await expect
    .poll(() => session, { timeout: 40_000 })
    .toMatchObject({ current_index: 2, status: 'completed' });
  await expect(page.getByText('Abgeschlossen')).toBeVisible();
});

test('a session loads five questions at a time, and nothing else for each of them', async ({
  page,
}) => {
  const tables = seedMany(12);
  tables.training_sessions[0].current_index = 1;
  tables.question_comments = [
    {
      id: 'k3',
      question_id: 'q3',
      user_id: USER.id,
      content: 'Meine Notiz',
      is_private: true,
      parent_id: null,
      created_at: now,
      updated_at: now,
      user_name: null,
    },
  ];
  tables.user_progress = [
    { id: 'u3', user_id: USER.id, question_id: 'q3', attempts_count: 4, user_difficulty: 5 },
  ];
  await login(page, tables);

  const packages: number[] = [];
  let requests: string[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (!url.hostname.endsWith('.supabase.co') || request.method() === 'OPTIONS') return;
    if (url.pathname.endsWith('/load_session_questions')) {
      const { p_from, p_count } = request.postDataJSON();
      expect(p_count).toBe(5);
      packages.push(p_from);
    } else {
      requests.push(`${request.method()} ${url.pathname}`);
    }
  });
  await page.goto('/training/session/s1');
  await expect(page.getByRole('heading', { name: 'Frage 2 von 12' })).toBeVisible();
  await expect.poll(() => packages).toEqual([0, 5]);
  await page.waitForTimeout(500);
  requests = [];

  await page.getByRole('button', { name: 'Antwort C: Gamma' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByText('Dritte Frage?')).toBeVisible();
  // What came with the package is shown.
  await expect(page.getByRole('radio', { name: '5' })).toBeChecked();
  await expect(page.getByRole('button', { name: /Kommentare.*1/ })).toBeVisible();
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(2);
  await page.waitForTimeout(500);
  expect(requests.sort()).toEqual([
    'POST /rest/v1/rpc/save_answer',
    'POST /rest/v1/rpc/save_session_state',
  ]);

  // The next package comes with the first question of the one before it.
  for (let n = 4; n <= 5; n++) {
    await page.getByRole('button', { name: 'Frage ignorieren' }).click();
    await expect(page.getByRole('heading', { name: `Frage ${n} von 12` })).toBeVisible();
  }
  expect(packages).toEqual([0, 5]);
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 6 von 12' })).toBeVisible();
  await expect.poll(() => packages).toEqual([0, 5, 10]);
});

test('questions that are gone are skipped in both directions', async ({ page }) => {
  const tables = seedMany(12);
  // A whole package among them, and the last one.
  const gone = ['q2', 'q6', 'q7', 'q8', 'q9', 'q10', 'q12'];
  tables.questions = tables.questions.filter((row) => !gone.includes(String(row.id)));
  await openSession(page, tables);

  const ignore = page.getByRole('button', { name: 'Frage ignorieren' });
  for (const n of [3, 4, 5, 11]) {
    await ignore.click();
    await expect(page.getByRole('heading', { name: `Frage ${n} von 12` })).toBeVisible();
  }
  for (const n of [5, 4, 3, 1]) {
    await page.getByRole('button', { name: 'Zurück' }).click();
    await expect(page.getByRole('heading', { name: `Frage ${n} von 12` })).toBeVisible();
  }

  // The last step has to be stored first, or it replaces what is set here.
  await expect.poll(() => tables.training_sessions[0].current_index).toBe(0);
  // Coming back to one that has gone since goes on with the next.
  tables.training_sessions[0].current_index = 5;
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Frage 11 von 12' })).toBeVisible();
  // Nothing is left behind it.
  await ignore.click();
  await expect(page).toHaveURL('/training/session/s1/analytics');
  expect(tables.training_sessions[0].status).toBe('completed');
});

test('coming back behind the last question left shows that one', async ({ page }) => {
  const tables = seedMany(3);
  tables.questions = tables.questions.filter((row) => row.id !== 'q3');
  tables.training_sessions[0].current_index = 2;
  await login(page, tables);
  await page.goto('/training/session/s1');
  await expect(page.getByRole('heading', { name: 'Frage 2 von 3' })).toBeVisible();
});

test('a package that does not load is fetched again', async ({ page }) => {
  const tables = seedMany(7);
  await login(page, tables);
  let connected = false;
  await page.route('**/rpc/load_session_questions', (route) =>
    connected || route.request().method() === 'OPTIONS' ? route.fallback() : route.abort(),
  );

  await page.goto('/training/session/s1');
  await expect(page.getByText('Die Frage konnte nicht geladen werden.')).toBeVisible({
    timeout: 15_000,
  });
  connected = true;
  await page.getByRole('button', { name: 'Erneut versuchen' }).click();
  await expect(page.getByText('Erste Frage?')).toBeVisible();

  // The second package failed as well. A step asks for it again.
  const second = page.waitForRequest(
    (request) =>
      request.url().endsWith('/load_session_questions') && request.postDataJSON()?.p_from === 5,
  );
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await second;
  await expect(page.getByRole('heading', { name: 'Frage 2 von 7' })).toBeVisible();
});

/** Continue at question 6 of `count`, while the package before it does not load. */
const openAtPackageEdge = async (page: Page, tables: Tables) => {
  tables.training_sessions[0].current_index = 5;
  await login(page, tables);
  await page.route('**/rpc/load_session_questions', (route) =>
    route.request().postDataJSON()?.p_from === 0 ? route.abort() : route.fallback(),
  );
  await page.goto('/training/session/s1');
  await expect(page.getByRole('heading', { name: 'Frage 6 von' })).toBeVisible();
};

test('ignoring a question that has been left does not move the session', async ({ page }) => {
  const tables = seedMany(6);
  await openAtPackageEdge(page, tables);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rest/v1/user_ignored_questions*', async (route) => {
    if (route.request().method() === 'POST') await released;
    await route.fallback();
  });

  const ignoring = page.waitForRequest(
    (request) => /user_ignored_questions/.test(request.url()) && request.method() === 'POST',
  );
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await ignoring;
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(page.getByRole('button', { name: 'Zurück zu Frage 6' })).toBeVisible();
  release();
  await expect.poll(() => tables.user_ignored_questions).toHaveLength(1);
  await page.waitForTimeout(500);
  await expect(page).toHaveURL('/training/session/s1');
  expect(tables.training_sessions[0]).toMatchObject({ status: 'active', current_index: 4 });
});

test('a solution asked for on a question that has been left does not count', async ({ page }) => {
  const tables = seedMany(6);
  tables.subscribers = [];
  await openAtPackageEdge(page, tables);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route('**/rpc/increment_ai_comment_usage', async (route) => {
    if (route.request().method() === 'POST') await released;
    await route.fallback();
  });

  const counting = page.waitForRequest('**/rpc/increment_ai_comment_usage');
  await page.getByRole('button', { name: 'Lösung anzeigen' }).click();
  await counting;
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(page.getByRole('button', { name: 'Zurück zu Frage 6' })).toBeVisible();
  const counted = page.waitForResponse('**/rpc/increment_ai_comment_usage');
  release();
  await counted;
  await page.waitForTimeout(500);
  expect(tables.session_question_progress).toEqual([]);
});

test('without a connection there is a way back from a question that is not loaded', async ({
  page,
  context,
}) => {
  const tables = seedMany(12);
  await openAtPackageEdge(page, tables);
  await context.setOffline(true);
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(page.getByText('Die Frage konnte nicht geladen werden.')).toBeVisible({
    timeout: 15_000,
  });
  await page.getByRole('button', { name: 'Zurück zu Frage 6' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 6 von 12' })).toBeFocused();
  await context.setOffline(false);

  // And one out of the session.
  await page.getByRole('button', { name: 'Zurück' }).click();
  await page.getByRole('button', { name: 'Unterbrechen' }).click();
  await expect(page).toHaveURL('/training/session/s1/analytics');
  expect(tables.training_sessions[0].status).toBe('paused');
});

test('a rating and an ignored question of this visit are still known after going back', async ({
  page,
}) => {
  const tables = seedMany(3);
  await openSession(page, tables);

  await page.getByRole('radio', { name: '5' }).click();
  await expect(page.getByRole('radio', { name: '5' })).toBeChecked();
  await expect.poll(() => tables.user_progress).toMatchObject([{ user_difficulty: 5 }]);
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect(page.getByText('Zweite Frage?')).toBeVisible();
  await expect(page.getByRole('radio', { name: '3' })).toBeChecked();
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(page.getByText('Erste Frage?')).toBeVisible();
  await expect(page.getByRole('radio', { name: '5' })).toBeChecked();
  // It knows as well that this one is ignored: another click takes that back.
  await page.getByRole('button', { name: 'Frage ignorieren' }).click();
  await expect.poll(() => tables.user_ignored_questions).toEqual([]);
});

test('a reload keeps the place and the answers given so far', async ({ page }) => {
  const tables = seedMany(3);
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
  const tables = seedMany(3);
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
  const tables = seedMany(3);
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
  const tables = seedMany(3);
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

test('a question waits for its stored answer', async ({ page }) => {
  const tables = seedMany(3);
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
  await page.route('**/rpc/load_session_questions', async (route) => {
    if (route.request().method() === 'POST') await released;
    await route.fallback();
  });
  await page.goto('/training/session/s1');
  // Answered without it, the second answer would look like the first.
  await expect(page.getByText('Frage wird geladen')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha' })).toHaveCount(0);
  release();
  await expect(page.getByRole('button', { name: 'Antwort B: Beta, falsch' })).toBeVisible();
  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await expect(page.getByRole('button', { name: 'Antwort A: Alpha, richtig' })).toBeVisible();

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

/**
 * Storage with one picture in it, whatever its name. As the real one it deletes no file that
 * a question still has. `asked` and `deleted` are names; a file in `slow` is found only once
 * its promise resolves.
 */
const fakeImages = async (
  page: Page,
  tables: Tables,
  slow: Record<string, Promise<unknown>> = {},
) => {
  const [asked, deleted]: string[][] = [[], []];
  const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
  const picture = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  await page.route('**/storage/v1/object/**', async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname.replace('/storage/v1/object/', '');
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.method() === 'DELETE') {
      const names: string[] = request.postDataJSON().prefixes;
      const isUsed = (name: string) =>
        tables.questions.some((q) => [q.image_key, q.solution_image_key].includes(name));
      deleted.push(...names.filter((name) => !isUsed(name)));
      return route.fulfill({ json: [], headers });
    }
    if (path.startsWith('list/')) {
      const name: string = request.postDataJSON().search;
      asked.push(name);
      await slow[name];
      return route.fulfill({ json: [{ name }], headers });
    }
    if (request.method() === 'POST') {
      return route.fulfill({ json: { signedURL: `/object/${path}?token=e2e` }, headers });
    }
    return route.fulfill({ body: picture, contentType: 'image/png', headers });
  });
  return { asked, deleted };
};
const image = (page: Page, name: string) => page.locator(`img[src*="/${name}"]`);
const TWO_IMAGES = {
  image_key: 'frage.png',
  show_image_after_answer: false,
  solution_image_key: 'loesung.png',
};

for (const [way, button] of [
  ['the right answer', 'Antwort A: Alpha'],
  ['asking for the solution', 'Lösung anzeigen'],
]) {
  test(`a second image explains the answer, and comes only with ${way}`, async ({ page }) => {
    const tables = seed();
    Object.assign(tables.questions[0], TWO_IMAGES);
    await login(page, tables);
    const { asked } = await fakeImages(page, tables);
    await page.goto('/training/session/s1');

    await expect(image(page, 'frage.png')).toBeVisible();
    // It would give the right answer away, so a wrong one does not bring it either.
    await page.getByRole('button', { name: 'Antwort B: Beta' }).click();
    await expect.poll(() => tables.session_question_progress).toHaveLength(1);
    expect(asked).not.toContain('loesung.png');
    await page.getByRole('button', { name: button }).click();
    await expect(image(page, 'loesung.png')).toBeVisible();
    await expect(image(page, 'frage.png')).toBeVisible();
  });
}

for (const { of, images, remove, stored, gone } of [
  {
    of: 'the second of two images',
    images: TWO_IMAGES,
    remove: 'Bild zur Lösung',
    stored: { ...TWO_IMAGES, solution_image_key: null },
    gone: 'loesung.png',
  },
  {
    // The other one takes its place, and still waits for the answer.
    of: 'the first of two images',
    images: TWO_IMAGES,
    remove: 'Bild zur Frage',
    stored: {
      image_key: 'loesung.png',
      show_image_after_answer: true,
      solution_image_key: null,
    },
    gone: 'frage.png',
  },
  {
    of: 'an only image',
    images: { ...TWO_IMAGES, solution_image_key: null },
    remove: 'Aktuelles Bild',
    stored: { ...TWO_IMAGES, image_key: null, solution_image_key: null },
    gone: 'frage.png',
  },
]) {
  test(`${of} can be taken off a question, after changing one’s mind`, async ({ page }) => {
    const tables = seed();
    Object.assign(tables.questions[0], images);
    await login(page, tables);
    const { deleted } = await fakeImages(page, tables);
    await page.goto('/training/session/s1');

    await page.getByRole('button', { name: 'Bearbeiten' }).click();
    const dialog = page.getByRole('dialog', { name: 'Frage bearbeiten' });
    const group = dialog.getByRole('group', { name: remove });
    const takeOff = async () => {
      await group.getByRole('button', { name: 'Bild entfernen' }).click();
      await page.getByRole('alertdialog').getByRole('button', { name: 'Bild entfernen' }).click();
      await expect(group).toHaveCount(0);
    };
    await takeOff();
    await dialog.getByRole('button', { name: 'Rückgängig' }).click();
    await expect(group).toBeVisible();
    expect(tables.questions[0]).toMatchObject(images);
    await takeOff();
    await dialog.getByRole('button', { name: 'Speichern' }).click();

    await expect(dialog).toBeHidden();
    expect(tables.questions[0]).toMatchObject(stored);
    expect(deleted).toEqual([gone]);
  });
}

test('a slow image never takes the place of the one of another question', async ({ page }) => {
  const tables = seed();
  const shown = { show_image_after_answer: false };
  Object.assign(tables.questions[0], { ...shown, image_key: 'eins.png' });
  Object.assign(tables.questions[1], { ...shown, image_key: 'zwei.png' });
  await login(page, tables);
  let arrive = () => {};
  const { asked } = await fakeImages(page, tables, {
    'zwei.png': new Promise<void>((resolve) => (arrive = resolve)),
  });
  await page.goto('/training/session/s1');
  await page.getByRole('button', { name: 'Antwort A: Alpha' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByRole('heading', { name: 'Frage 2 von 2' })).toBeVisible();
  await expect.poll(() => asked).toContain('zwei.png');
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(image(page, 'eins.png')).toBeVisible();

  const link = page.waitForResponse(/object\/sign\/.*zwei\.png/);
  arrive();
  await link;
  // Playwright looks again until it finds what it expects, so give a wrong one time to appear.
  await page.waitForTimeout(300);
  await expect(image(page, 'zwei.png')).toHaveCount(0);
  await expect(image(page, 'eins.png')).toBeVisible();
});
