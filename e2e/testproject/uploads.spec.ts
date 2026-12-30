import { createHash, randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { ACCOUNTS, anonymous, as, SPECIAL, UNI_A, type Login } from './project';

// Uploads as jobs: what a user can do, over the HTTP interface the app will use, with the
// real storage. What the services call afterwards is for the server alone (`FUNCTIONS` in
// every-rule.spec.ts), so it is tried in SQL, see docs/modernisation.md.
//
// Nobody may delete an upload or its file. The SQL in supabase/README.md removes the rows.
const MARK = 'e2e-uploads';
const PDF = 'application/pdf';
const BUCKET = 'uploads';

type Result<T> = { data: T; error: unknown };
const ok = async <T>(query: PromiseLike<Result<T>>) => {
  const { data, error } = await query;
  expect(error).toBeNull();
  return data as NonNullable<T>;
};
const refused = async (code: string, query: PromiseLike<Result<unknown>>) => {
  const { data, error } = await query;
  expect((error as { code?: string } | null)?.code, `returned ${JSON.stringify(data)}`).toBe(code);
};

const client = async (login: Login | null) => (login ? await as(login) : anonymous);
/** A file no other test has: the same one twice is one upload. */
const newFile = () => createHash('sha256').update(randomUUID()).digest('hex');
const create = async (login: Login | null, args: Record<string, unknown> = {}) =>
  (await client(login)).schema('api').rpc('create_upload', {
    p_id: randomUUID(),
    p_reader: 'parser',
    p_filename: `${MARK}.pdf`,
    p_file_sha256: newFile(),
    p_visibility: 'private',
    ...args,
  });
const read = async (login: Login | null, id: string) =>
  (await client(login)).from('uploads').select('*').eq('id', id);
const send = async (login: Login | null, name: string, type = PDF) =>
  (await client(login)).storage.from(BUCKET).upload(name, new Blob(['künstlich'], { type }), {
    contentType: type,
  });

test('an upload is announced once, however often it is sent', async () => {
  const id = randomUUID();
  const args = {
    p_id: id,
    p_exam_name: ' Testklausur 1 ',
    p_exam_year: '2026',
    p_exam_semester: 'WS',
  };
  expect(await ok(create('anna', args))).toBe(id);
  expect(await ok(create('anna', args))).toBe(id);
  expect(await ok(read('anna', id))).toEqual([
    expect.objectContaining({
      user_id: ACCOUNTS.anna.id,
      reader: 'parser',
      filename: `${MARK}.pdf`,
      status: 'waiting',
      visibility: 'private',
      university_id: null,
      exam_name: 'Testklausur 1',
      exam_year: '2026',
      exam_semester: 'WS',
      subject: null,
      question_ids: [],
    }),
  ]);
  // The id of somebody else's upload.
  await refused('23505', create('cleo', { p_id: id }));
});

test('the same file is the same upload, with what was typed last', async () => {
  const [id, p_file_sha256] = [randomUUID(), newFile()];
  await ok(create('anna', { p_id: id, p_file_sha256, p_exam_name: 'Tippfeler' }));
  const again = { p_file_sha256, p_exam_name: 'Tippfehler', p_visibility: 'university' };
  expect(await ok(create('anna', again))).toBe(id);
  expect(await ok(read('anna', id))).toEqual([
    expect.objectContaining({ exam_name: 'Tippfehler', university_id: UNI_A, status: 'waiting' }),
  ]);
  // Nobody learns that somebody else has it.
  const other = randomUUID();
  expect(await ok(create('ben', { p_id: other, p_file_sha256 }))).toBe(other);
});

test('nobody sees the uploads of others, not even an admin', async () => {
  const id = randomUUID();
  await ok(create('anna', { p_id: id, p_visibility: 'university' }));
  expect(await ok(read('anna', id))).toEqual([expect.objectContaining({ university_id: UNI_A })]);
  for (const login of ['ben', 'cleo', 'dora'] as const) {
    expect(await ok(read(login, id)), login).toEqual([]);
  }
  await refused('42501', read(null, id));
  await refused('42501', create(null));
});

test('an upload changes only through the functions', async () => {
  const id = randomUUID();
  await ok(create('anna', { p_id: id }));
  const db = await as('anna');
  const row = {
    user_id: ACCOUNTS.anna.id,
    reader: 'ocr',
    filename: MARK,
    file_sha256: '',
    visibility: 'private',
  };
  await refused('42501', db.from('uploads').insert({ id: randomUUID(), ...row }));
  await refused('42501', db.from('uploads').update({ status: 'done' }).eq('id', id));
  await refused('42501', db.from('uploads').delete().eq('id', id));
});

test('sharing needs a university and a confirmed address, ocr needs premium', async () => {
  for (const login of ['emil', 'finn'] as const) {
    for (const p_visibility of ['university', 'public']) {
      await refused('42501', create(login, { p_visibility }));
    }
    const id = randomUUID();
    await ok(create(login, { p_id: id }));
    expect(await ok(read(login, id))).toEqual([
      expect.objectContaining({ user_id: SPECIAL[login].id }),
    ]);
  }
  const scan = { p_reader: 'ocr', p_filename: `${MARK}.jpeg` };
  await refused('42501', create('anna', scan));
  await ok(create('ben', scan));
});

test('what no reader can use is refused', async () => {
  for (const args of [
    { p_id: null },
    { p_reader: 'other' },
    { p_file_sha256: 'abc' },
    { p_filename: `${MARK}.png` },
    { p_filename: `${'a'.repeat(252)}.pdf` },
    { p_visibility: 'all' },
    { p_exam_year: '26' },
    { p_exam_semester: 'Winter' },
    { p_exam_name: 'a'.repeat(201) },
  ]) {
    await test.step(JSON.stringify(args).slice(0, 60), () =>
      refused('22023', create('anna', args)),
    );
  }
});

test('the file: one per upload, only the own one, and then it is the server’s', async () => {
  // Nobody can delete the file again, so all runs share the one of this upload.
  const id = '00000000-0000-4000-f000-000000000001';
  await ok(create('ben', { p_id: id, p_file_sha256: 'f'.repeat(64) }));
  const [{ status }] = await ok(read('ben', id));
  expect(status, 'taken by hand? Step 3 in supabase/README.md removes it').toBe('waiting');
  const forbidden = { statusCode: '403' };

  for (const login of [null, 'anna', 'dora'] as const) {
    expect((await send(login, id)).error, `${login}`).toMatchObject(forbidden);
  }
  // No upload of this name, and none below or beside the right one.
  for (const name of [randomUUID(), `${id}/${id}`, `${id}.pdf`]) {
    expect((await send('ben', name)).error, name).toMatchObject(forbidden);
  }
  expect((await send('ben', id, 'text/html')).error).toMatchObject({ statusCode: '415' });

  const first = await send('ben', id);
  if (first.error) expect(first.error).toMatchObject({ statusCode: '409' });
  expect((await send('ben', id)).error, 'a second time').toMatchObject({ statusCode: '409' });

  const files = (await as('ben')).storage.from(BUCKET);
  expect((await files.download(id)).data).toBeNull();
  expect((await files.list()).data).toEqual([]);
  expect((await files.remove([id])).data).toEqual([]);
  expect((await files.update(id, new Blob(['x'], { type: PDF }))).error).not.toBeNull();
  const upsert = await files.upload(id, new Blob(['x'], { type: PDF }), { upsert: true });
  expect(upsert.error).not.toBeNull();
  // A private bucket is not even found under a public address.
  const address = files.getPublicUrl(id).data.publicUrl;
  expect((await fetch(address)).ok).toBe(false);
});
