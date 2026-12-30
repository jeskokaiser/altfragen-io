import { expect, test, type Page } from '@playwright/test';
import { fakeFunction, login, USER, type Tables } from './fakeSupabase';

const seed = (): Tables => ({
  profiles: [{ id: USER.id, university_id: 'u1', is_email_verified: true, username: 'e2e' }],
  universities: [{ id: 'u1', name: 'Testuni', email_domain: 'example.com' }],
  subscribers: [],
  questions: [],
});

/** Log in and wait for the university: its arrival rebuilds the upload area. */
const openUpload = async (page: Page, tables: Tables) => {
  await login(page, tables);
  await expect(page.getByText(/Universität Testuni/)).toBeVisible();
};

const upload = (page: Page, tab: string) =>
  page.getByRole('tabpanel', { name: tab }).locator('input[type=file]');

test('a CSV upload saves its questions and skips incomplete rows', async ({ page }) => {
  const tables = seed();
  await openUpload(page, tables);

  await upload(page, 'CSV-Datei').setInputFiles({
    name: 'anatomie.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        'Frage,A,B,C,D,E,Fach,Antwort,Kommentar,Jahr,Semester',
        '"Welcher Knochen, genau?",Femur,Tibia,Fibula,Talus,Patella,Anatomie,B,Merken,2024,WS',
        'Ohne Lösung?,Eins,Zwei,Drei,Vier,Fünf,Anatomie,,,2024,WS',
        'Zweite Frage?,Eins,Zwei,Drei,Vier,Fünf,Anatomie,E,,,',
      ].join('\n'),
    ),
  });

  await expect(page.getByText('2 Fragen aus "anatomie.csv" geladen')).toBeVisible();
  expect(tables.questions).toMatchObject([
    {
      user_id: USER.id,
      question: 'Welcher Knochen, genau?',
      option_a: 'Femur',
      option_e: 'Patella',
      correct_answer: 'B',
      subject: 'Anatomie',
      comment: 'Merken',
      exam_year: '2024',
      exam_semester: 'WS',
      filename: 'anatomie.csv',
      visibility: 'private',
      university_id: null,
    },
    { question: 'Zweite Frage?', correct_answer: 'E', exam_year: null, exam_semester: null },
  ]);
});

test('a CSV without the required columns saves nothing', async ({ page }) => {
  const tables = seed();
  await openUpload(page, tables);

  await upload(page, 'CSV-Datei').setInputFiles({
    name: 'falsch.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('Frage,A,B\nWas?,Eins,Zwei'),
  });

  await expect(page.getByRole('alert').getByText(/^Fehlende Spalten: C, D, E/)).toBeVisible();
  expect(tables.questions).toEqual([]);
});

const taskId = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;

/**
 * Plays `process-pdf`, `check-pdf-status` and the parser behind them. A task is
 * still running at its first status check; at the second it has written its
 * question, or failed when the file's name says so.
 */
const fakeParser = async (page: Page, tables: Tables) => {
  const uploads: Record<string, string>[] = [];
  const checks: string[] = [];
  await fakeFunction(page, 'process-pdf', (request) => {
    const body = request.postDataBuffer()?.toString('latin1') ?? '';
    const fields = Object.fromEntries(
      [...body.matchAll(/name="(\w+)"\r\n\r\n(.*?)\r\n--/g)].map(([, name, value]) => [
        name,
        value,
      ]),
    );
    uploads.push({ ...fields, filename: body.match(/filename="(.*?)"/)?.[1] ?? '' });
    return { status: 202, json: { success: true, task_id: taskId(uploads.length) } };
  });
  await fakeFunction(page, 'check-pdf-status', (request) => {
    const task = new URL(request.url()).searchParams.get('task_id') ?? '';
    checks.push(task);
    if (checks.filter((check) => check === task).length === 1) {
      return { json: { success: true, status: 'processing' } };
    }
    const file = uploads[Number(task.slice(-1)) - 1];
    if (file.filename.startsWith('kaputt')) {
      return { status: 400, json: { success: false, status: 'failed', error: 'Datei defekt' } };
    }
    tables.questions.push({
      id: `q-${task}`,
      question: `Frage aus ${file.filename}`,
      option_a: 'Alpha',
      option_b: 'Beta',
      option_c: 'Gamma',
      option_d: 'Delta',
      option_e: 'Epsilon',
      correct_answer: 'A',
      subject: 'Anatomie',
      difficulty: 3,
      comment: '',
      filename: file.filename,
      user_id: USER.id,
      visibility: file.visibility,
      university_id: file.visibility === 'university' ? 'u1' : null,
      exam_name: file.examName,
      exam_year: file.examYear,
      exam_semester: file.examSemester,
      created_at: '2026-01-01T00:00:00Z',
    });
    return { json: { success: true, status: 'completed', data: {} } };
  });
  return { uploads, checks };
};

/**
 * Lets the page's ten seconds between two checks pass. In small steps, because
 * the page may start the wait only after the first check has been counted, and
 * in one big step a message would be gone again.
 */
const passWait = (page: Page, checks: string[], task: string) =>
  expect(async () => {
    await page.clock.runFor(2_000);
    expect(checks.filter((check) => check === task)).toHaveLength(2);
  }).toPass({ intervals: [50] });

const PDF = 'application/pdf';
const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const file = (name: string, mimeType: string) => ({ name, mimeType, buffer: Buffer.from('test') });

test('documents are parsed, reviewed and saved for the own university', async ({ page }) => {
  const tables = seed();
  await page.clock.install();
  await openUpload(page, tables);
  const { uploads, checks } = await fakeParser(page, tables);

  await page.getByRole('tab', { name: 'Batch Dokumente' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Batch Dokumente' });
  await panel.getByRole('combobox').click();
  await page.getByRole('option', { name: /^Universität/ }).click();
  await upload(page, 'Batch Dokumente').setInputFiles([
    file('Anatomie_WS21.pdf', PDF),
    file('Anatomie_SS2024.docx', DOCX),
  ]);
  // Semester and year come from the file names, the exam's name does not.
  const start = panel.getByRole('button', { name: 'Alle Dokumente verarbeiten' });
  await expect(start).toBeDisabled();
  await panel.getByPlaceholder('z.B. Anatomie Klausur').first().fill('Anatomie');
  await panel.getByRole('button', { name: 'Auf alle anwenden' }).click();
  await start.click();

  // The page asks again every ten seconds.
  await passWait(page, checks, taskId(1));
  await passWait(page, checks, taskId(2));
  await expect(page.getByText('Überprüfe extrahierte Fragen')).toBeVisible();
  expect(checks).toEqual([taskId(1), taskId(1), taskId(2), taskId(2)]);
  const common = { visibility: 'university', examName: 'Anatomie', userId: USER.id };
  expect(uploads).toEqual([
    { ...common, filename: 'Anatomie_WS21.pdf', examSemester: 'WS', examYear: '2021' },
    { ...common, filename: 'Anatomie_SS2024.docx', examSemester: 'SS', examYear: '2024' },
  ]);

  await expect(page.getByLabel('Frage', { exact: true })).toHaveValue(
    'Frage aus Anatomie_WS21.pdf',
  );
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByLabel('Frage', { exact: true }).fill('Korrigierte Frage?');
  await page.getByRole('radio', { name: 'C', exact: true }).click();
  await page.getByRole('button', { name: 'Alle speichern' }).click();
  await page.clock.runFor(1_000);

  await expect(page.getByText('2 Fragen erfolgreich aktualisiert')).toBeVisible();
  const shared = { visibility: 'university', university_id: 'u1', exam_name: 'Anatomie' };
  expect(tables.questions).toMatchObject([
    { ...shared, question: 'Frage aus Anatomie_WS21.pdf', correct_answer: 'A', exam_year: '2021' },
    { ...shared, question: 'Korrigierte Frage?', correct_answer: 'C', exam_year: '2024' },
  ]);
});

const PRIVATE = { visibility: 'private', university_id: null };
const SHARED = { visibility: 'university', university_id: 'u1' };

// The review lists every question of the file, those of an earlier upload
// included. Saving it must neither take shared ones back nor share private ones.
for (const { name, choice, earlier, now } of [
  { name: 'private upload, shared before', choice: /^Privat/, earlier: SHARED, now: PRIVATE },
  { name: 'shared upload, private before', choice: /^Universität/, earlier: PRIVATE, now: SHARED },
]) {
  test(`the review leaves alone who a question is shared with: ${name}`, async ({ page }) => {
    const tables = seed();
    tables.questions.push({
      id: 'q-before',
      question: 'Frage vom ersten Upload',
      option_a: 'Alpha',
      option_b: 'Beta',
      correct_answer: 'A',
      subject: 'Anatomie',
      difficulty: 3,
      filename: 'Anatomie_WS21.pdf',
      user_id: USER.id,
      ...earlier,
      created_at: '2025-01-01T00:00:00Z',
    });
    await page.clock.install();
    await openUpload(page, tables);
    const { checks } = await fakeParser(page, tables);

    await page.getByRole('tab', { name: 'Batch Dokumente' }).click();
    const panel = page.getByRole('tabpanel', { name: 'Batch Dokumente' });
    const visibility = panel.getByRole('combobox').first();
    await visibility.click();
    await page.getByRole('option', { name: choice }).click();
    await upload(page, 'Batch Dokumente').setInputFiles([file('Anatomie_WS21.pdf', PDF)]);
    await panel.getByPlaceholder('z.B. Anatomie Klausur').first().fill('Anatomie');
    await panel.getByRole('button', { name: 'Auf alle anwenden' }).click();
    await panel.getByRole('button', { name: 'Alle Dokumente verarbeiten' }).click();
    // Changing it now would no longer reach the questions.
    await expect(visibility).toBeDisabled();

    await passWait(page, checks, taskId(1));
    await expect(page.getByLabel('Frage', { exact: true })).toHaveValue('Frage vom ersten Upload');
    await page.getByLabel('Frage', { exact: true }).fill('Korrigierte Frage?');
    await page.getByRole('button', { name: 'Alle speichern' }).click();
    await page.clock.runFor(1_000);

    await expect(page.getByText('2 Fragen erfolgreich aktualisiert')).toBeVisible();
    expect(tables.questions).toMatchObject([
      { question: 'Korrigierte Frage?', ...earlier },
      { question: 'Frage aus Anatomie_WS21.pdf', ...now },
    ]);
  });
}

test('a document that fails does not stop the next one', async ({ page }) => {
  const tables = seed();
  await page.clock.install();
  await openUpload(page, tables);
  const { checks } = await fakeParser(page, tables);

  await page.getByRole('tab', { name: 'Batch Dokumente' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Batch Dokumente' });
  await upload(page, 'Batch Dokumente').setInputFiles([
    file('kaputt_WS21.pdf', PDF),
    file('heil_WS21.pdf', PDF),
  ]);
  await panel.getByPlaceholder('z.B. Anatomie Klausur').first().fill('Anatomie');
  await panel.getByRole('button', { name: 'Auf alle anwenden' }).click();
  await panel.getByRole('button', { name: 'Alle Dokumente verarbeiten' }).click();

  await passWait(page, checks, taskId(1));
  await expect(page.getByText('Fehler bei kaputt_WS21.pdf')).toBeVisible();
  await passWait(page, checks, taskId(2));

  await expect(page.getByText('Überprüfe extrahierte Fragen')).toBeVisible();
  await expect(page.getByLabel('Frage', { exact: true })).toHaveValue('Frage aus heil_WS21.pdf');
  expect(tables.questions).toHaveLength(1);
});

/** The review after an upload of `Anatomie_WS21.pdf`. It also lists `earlier`, first. */
const openReview = async (page: Page, tables: Tables, earlier: Tables[string]) => {
  tables.questions.push(
    ...earlier.map((row, i) => ({
      option_a: 'Alpha',
      option_b: 'Beta',
      correct_answer: 'A',
      subject: 'Anatomie',
      difficulty: 3,
      filename: 'Anatomie_WS21.pdf',
      user_id: USER.id,
      ...PRIVATE,
      created_at: `2025-01-0${i + 1}T00:00:00Z`,
      ...row,
    })),
  );
  await page.clock.install();
  await openUpload(page, tables);
  const { checks } = await fakeParser(page, tables);

  await page.getByRole('tab', { name: 'Batch Dokumente' }).click();
  const panel = page.getByRole('tabpanel', { name: 'Batch Dokumente' });
  await upload(page, 'Batch Dokumente').setInputFiles([file('Anatomie_WS21.pdf', PDF)]);
  await panel.getByPlaceholder('z.B. Anatomie Klausur').first().fill('Anatomie');
  await panel.getByRole('button', { name: 'Auf alle anwenden' }).click();
  await panel.getByRole('button', { name: 'Alle Dokumente verarbeiten' }).click();
  await passWait(page, checks, taskId(1));
  await expect(page.getByText('Überprüfe extrahierte Fragen')).toBeVisible();
};

test('the review stores moved and removed images', async ({ page }) => {
  const tables = seed();
  await openReview(page, tables, [
    { id: 'q1', question: 'Eins?', image_key: 'bild-1.png' },
    { id: 'q2', question: 'Zwei?', image_key: null },
    { id: 'q3', question: 'Drei?', image_key: 'bild-3.png' },
  ]);
  const move = async (target: RegExp) => {
    await page
      .getByRole('combobox')
      .filter({ hasText: /^(Zielfrage wählen|Frage \d)/ })
      .click();
    await page.getByRole('option', { name: target }).click();
    await page.getByRole('button', { name: 'Verschieben' }).click();
  };

  // Each question holds one image: a second one would push out the first.
  await move(/^Frage 3/);
  await expect(page.getByText('Frage 3 hat schon ein Bild')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Bild entfernen' })).toBeVisible();
  await move(/^Frage 2/);
  await expect(page.getByRole('button', { name: 'Bild entfernen' })).toBeHidden();

  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByRole('button', { name: 'Bild entfernen' })).toBeVisible();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByRole('button', { name: 'Bild entfernen' }).click();
  await page.getByRole('button', { name: 'Alle speichern' }).click();
  await page.clock.runFor(1_000);

  await expect(page.getByText('4 Fragen erfolgreich aktualisiert')).toBeVisible();
  expect(tables.questions.map(({ id, image_key }) => [id, image_key]).slice(0, 3)).toEqual([
    ['q1', null],
    ['q2', 'bild-1.png'],
    ['q3', null],
  ]);
});

test('an image is not lost with a question taken out of the review', async ({ page }) => {
  const tables = seed();
  await openReview(page, tables, [
    { id: 'q1', question: 'Eins?', image_key: 'bild-1.png' },
    { id: 'q2', question: 'Zwei?', image_key: null },
  ]);

  await page.getByRole('tab', { name: 'Bilder zuordnen' }).click();
  await page.getByRole('button', { name: 'Bild hierhin' }).click();
  await page.getByRole('tab', { name: 'Fragen überprüfen' }).click();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByLabel('Frage', { exact: true })).toHaveValue('Zwei?');
  await page.getByRole('button', { name: 'Frage entfernen' }).click();
  await page.getByRole('button', { name: 'Alle speichern' }).click();
  await page.clock.runFor(1_000);

  // The question stays in the database, and the image with it.
  await expect(page.getByText('2 Fragen erfolgreich aktualisiert')).toBeVisible();
  expect(tables.questions.slice(0, 2)).toMatchObject([
    { id: 'q1', image_key: null },
    { id: 'q2', image_key: 'bild-1.png' },
  ]);
});

test('the review shows the subjects the AI has assigned, and saving keeps them', async ({
  page,
}) => {
  const tables = seed();
  await openReview(page, tables, [
    { id: 'q1', question: 'Eins?', subject: 'Unbekannt' },
    { id: 'q2', question: 'Zwei?', subject: 'Unbekannt' },
    { id: 'q3', question: 'Drei?', subject: 'Unbekannt' },
  ]);
  await fakeFunction(page, 'assign-subjects', (request) => {
    if (request.method() === 'POST') return { json: { success: true, jobId: 'job' } };
    // The worker has stored them one by one; for the third question it found none.
    tables.questions[0].subject = 'Physiologie';
    tables.questions[1].subject = 'Biochemie';
    const result = { total: 4, successful: 3, errors: 0, unmatched: 1 };
    return { json: { status: 'completed', progress: 4, total: 4, result } };
  });
  const subject = page.getByLabel('Fach', { exact: true });
  const next = page.getByRole('button', { name: 'Weiter' });

  // Typed in by hand before the AI is asked.
  await next.click();
  await subject.fill('Pharmakologie');
  await page.getByRole('button', { name: 'Zurück' }).click();
  await expect(subject).toHaveValue('Unbekannt');
  await page.getByRole('button', { name: 'KI-Fach-Zuweisung' }).click();
  await page.getByLabel(/^Verfügbare Fächer/).fill('Physiologie, Biochemie');
  await page.getByRole('button', { name: 'Fächer automatisch zuweisen' }).click();
  await expect(page.getByText('KI-Fach-Zuweisung gestartet')).toBeVisible();
  await page.clock.runFor(3_000);

  await expect(page.getByText(/1 Fragen behalten ihr bisheriges Fach/)).toBeVisible();
  await expect(subject).toHaveValue('Physiologie');
  await next.click();
  await expect(subject).toHaveValue('Pharmakologie');
  await next.click();
  await expect(subject).toHaveValue('Unbekannt');
  await page.getByRole('button', { name: 'Alle speichern' }).click();
  await page.clock.runFor(1_000);

  await expect(page.getByText('4 Fragen erfolgreich aktualisiert')).toBeVisible();
  expect(tables.questions.map((row) => row.subject)).toEqual([
    'Physiologie',
    'Pharmakologie',
    'Unbekannt',
    'Anatomie',
  ]);
});

test('the review stays open until everything is saved', async ({ page }) => {
  const tables = seed();
  await openReview(page, tables, [{ id: 'q1', question: 'Eins?' }]);
  let attempts = 0;
  await page.route(/\/rest\/v1\/questions/, (route) =>
    route.request().method() === 'PATCH' && attempts++ === 0 ? route.abort() : route.fallback(),
  );

  await page.getByLabel('Frage', { exact: true }).fill('Korrigierte Frage?');
  const save = page.getByRole('button', { name: 'Alle speichern' });
  await save.click();
  await page.clock.runFor(1_000);
  await expect(page.getByText('1 Fragen aktualisiert, 1 Fehler')).toBeVisible();
  await expect(page.getByLabel('Frage', { exact: true })).toHaveValue('Korrigierte Frage?');

  await save.click();
  await page.clock.runFor(1_000);
  await expect(page.getByText('2 Fragen erfolgreich aktualisiert')).toBeVisible();
  // Only the question that was changed.
  expect(attempts).toBe(2);
  expect(tables.questions[0].question).toBe('Korrigierte Frage?');
});
