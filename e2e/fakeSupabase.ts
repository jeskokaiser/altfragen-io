import { expect, type Page, type Request, type Route, type WebSocketRoute } from '@playwright/test';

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
 * `api.save_answer` in short: one row per id, only the first answer can be
 * right, and the old row follows. The rest of its rules need the real function,
 * see e2e/testproject/save-answer.spec.ts.
 */
const saveAnswer = (tables: Tables, call: Row) => {
  const attempts = (tables.answer_attempts ??= []);
  if (attempts.some((row) => row.id === call.p_id)) return;
  const said = call.p_answer ?? 'solution_viewed';
  attempts.push({ id: call.p_id, question_id: call.p_question_id, answer: said });

  const question = tables.questions.find((row) => row.id === call.p_question_id);
  const progress = (tables.session_question_progress ??= []);
  const before = progress.find(
    (row) => row.session_id === call.p_session_id && row.question_id === call.p_question_id,
  );
  const now = new Date().toISOString();
  const latest = { last_answer: said, viewed_solution: call.p_solution_viewed, updated_at: now };
  if (before) {
    Object.assign(before, latest, {
      attempts_count: Number(before.attempts_count) + 1,
      is_correct: call.p_solution_viewed ? before.is_correct : false,
    });
  } else {
    progress.push({
      id: crypto.randomUUID(),
      user_id: USER.id,
      session_id: call.p_session_id,
      question_id: call.p_question_id,
      initial_answer: said,
      attempts_count: 1,
      is_correct: question?.correct_answer === said,
      created_at: now,
      ...latest,
    });
  }
};

/** `api.create_session` in short: one row per id. Its limits need the real function. */
const createSession = (tables: Tables, call: Row) => {
  const sessions = (tables.training_sessions ??= []);
  if (sessions.some((row) => row.id === call.p_id)) return;
  const now = new Date().toISOString();
  sessions.push({
    id: call.p_id,
    user_id: USER.id,
    title: call.p_title,
    filter_settings: call.p_filter_settings,
    question_ids: call.p_question_ids,
    current_index: 0,
    total_questions: (call.p_question_ids as string[]).length,
    status: 'active',
    created_at: now,
    updated_at: now,
  });
};

/**
 * `api.load_session_questions` in short, without RLS: a question that is not in
 * `tables` keeps its position and has no content. The rest of its rules need the
 * real function, see e2e/testproject/load-session-questions.spec.ts.
 */
const loadSessionQuestions = (tables: Tables, call: Row) => {
  const session = tables.training_sessions.find((row) => row.id === call.p_session_id);
  if (!session) return null;
  const ids = session.question_ids as string[];
  const from = Number(call.p_from ?? session.current_index);
  const of = (table: string, id: string) =>
    (tables[table] ?? []).filter((row) => row.question_id === id);

  return {
    current_index: session.current_index,
    total_questions: ids.length,
    questions: ids.slice(from, from + Number(call.p_count ?? 5)).map((id, n) => {
      const place = { position: from + n, question_id: id };
      const question = tables.questions.find((row) => row.id === id);
      if (!question) return { ...place, question: null };
      return {
        ...place,
        question,
        ai_comments: of('ai_answer_comments', id)[0] ?? null,
        session_answer:
          of('session_question_progress', id).find((row) => row.session_id === session.id) ?? null,
        user_progress: of('user_progress', id)[0] ?? null,
        is_ignored: of('user_ignored_questions', id).length > 0,
        comments: of('question_comments', id),
      };
    }),
  };
};

/** `api.load_session_choices` in short, without RLS and in the order of `tables`. */
const loadSessionChoices = (tables: Tables, { p_exam_names }: { p_exam_names?: string[] }) => {
  const sets = new Map<string, Row[]>();
  for (const question of tables.questions) {
    const name = String(question.exam_name ?? '');
    if (p_exam_names && !p_exam_names.includes(name)) continue;
    sets.set(name, [...(sets.get(name) ?? []), question]);
  }
  const distinct = (rows: Row[], column: string) => [
    ...new Set(rows.map((row) => row[column]).filter(Boolean)),
  ];
  return [...sets].map(([exam_name, rows]) => ({
    exam_name,
    questions: rows.length,
    subjects: distinct(rows, 'subject'),
    years: distinct(rows, 'exam_year'),
  }));
};

/**
 * `api.pick_session_questions` in short: only the filters below, and always in the
 * order of `tables`. The rest of its rules need the real function, see
 * e2e/testproject/pick-session-questions.spec.ts.
 */
const pickSessionQuestions = (
  tables: Tables,
  call: {
    p_exam_names?: string[];
    p_subjects?: string[];
    p_years?: string[];
    p_difficulty?: number;
    p_count?: number;
  },
) => {
  const allows = (list: string[] | undefined, value: unknown) =>
    !list || list.includes(String(value ?? ''));
  const ids = tables.questions
    .filter((row) => {
      const own = (tables.user_progress ?? []).find((progress) => progress.question_id === row.id);
      return (
        allows(call.p_exam_names, row.exam_name) &&
        allows(call.p_subjects, row.subject) &&
        allows(call.p_years, row.exam_year) &&
        (!call.p_difficulty || call.p_difficulty === (own?.user_difficulty ?? row.difficulty ?? 3))
      );
    })
    .map((row) => row.id);
  return [{ total: ids.length, question_ids: ids.slice(0, call.p_count ?? 0) }];
};

/** A row says which card shows it, and maybe which other row has its text already. */
const shownOn = (row: Row) => row.shown_on ?? row.card_id;
type OwnTable = 'recall_confirmations' | 'recall_votes';
const isOwn = (row: Row, table: OwnTable) =>
  ((row[table] ?? []) as Row[]).some((own) => own.confirmed !== false);
/** A row with those that have the same text on the cards put to it. */
const sameTexts = (tables: Tables, entry: Row) => [
  entry,
  ...tables.recall_entries.filter((row) => row.same_as === entry.id),
];

/**
 * Shows the texts of all cards put to `card` on it, and each text once: the numbers of a
 * row with `same_as` are in those of the row it names, the user counted once.
 */
const placeRecallEntries = (tables: Tables, card: unknown) => {
  const topOf = (id: unknown): unknown => {
    const into = tables.recall_cards.find((row) => row.id === id)?.merged_into;
    return into ? topOf(into) : id;
  };
  const shared = (one: Row, other: Row, table: OwnTable) =>
    Number(isOwn(one, table) && isOwn(other, table));
  const add = (one: Row, other: Row, sign: 1 | -1) => {
    one.confirmed_by =
      Number(one.confirmed_by) +
      sign * (Number(other.confirmed_by) - shared(one, other, 'recall_confirmations'));
    one.votes =
      Number(one.votes) + sign * (Number(other.votes) - shared(one, other, 'recall_votes'));
  };
  const texts = tables.recall_entries.filter((row) => row.body !== null);
  const moving = texts.filter((row) => topOf(row.card_id) === card || shownOn(row) === card);
  for (const row of moving.filter((one) => one.same_as)) {
    add(
      texts.find(({ id }) => id === row.same_as)!,
      row,
      -1,
    );
    row.same_as = null;
  }
  for (const row of moving) row.shown_on = topOf(row.card_id);
  for (const row of moving.filter((one) => one.card_id !== one.shown_on)) {
    const same = moving.find(
      (one) =>
        one !== row &&
        !one.same_as &&
        one.shown_on === row.shown_on &&
        one.kind === row.kind &&
        String(one.body).toLowerCase() === String(row.body).toLowerCase(),
    );
    if (!same) continue;
    row.same_as = same.id;
    add(same, row, 1);
  }
};

/** The files of images on cards, in `exam-images`: each with its `name` and `content`. */
export const recallFiles = (tables: Tables) => (tables.recall_files ??= []);

/** The storage as far as images on a card need it. The rules are in recall-images.spec.ts
 * of e2e/testproject. */
const answerForFile = (tables: Tables, request: Request) => {
  const files = recallFiles(tables);
  const name = new URL(request.url()).pathname.replace('/storage/v1/object/exam-images', '');
  const known = files.find((row) => `/${row.name}` === name);
  if (request.method() === 'POST') {
    if (known) return { status: 400, json: { statusCode: '409', error: 'Duplicate' } };
    // The body is a form with the file in it.
    const form = request.postDataBuffer()!;
    const start = form.indexOf(Buffer.from([0xff, 0xd8, 0xff]));
    const content = form.subarray(start, form.lastIndexOf('\r\n--'));
    files.push({ name: name.slice(1), content });
    return { json: { Key: `exam-images${name}` } };
  }
  if (request.method() === 'DELETE') {
    const isFree = (file: Row) =>
      !tables.recall_entries.some(
        ({ id, confirmed_by }) => file.name === `recall-${id}` && Number(confirmed_by) > 0,
      );
    const { prefixes } = request.postDataJSON();
    const gone = files.filter((file) => prefixes.includes(file.name) && isFree(file));
    tables.recall_files = files.filter((file) => !gone.includes(file));
    return { json: gone.map((file) => ({ name: file.name })) };
  }
  return known
    ? { body: known.content as Buffer, contentType: 'image/jpeg' }
    : { status: 400, json: { statusCode: '404', error: 'not_found' } };
};

/**
 * The functions for writing down an exam together, in short. `tables.recall_entries`
 * holds the numbers, and with each text what the logged-in user has done, as the page
 * reads it, and `tables.recall_comments` whether the user wrote it (`is_own`). The rest of
 * the rules need the real functions, see e2e/testproject/recall-rooms.spec.ts.
 */
const recallFunctions: Record<string, (tables: Tables, call: Row) => unknown> = {
  save_recall_room: (tables, call) => {
    const rooms = (tables.recall_rooms ??= []);
    const known = rooms.find((row) => row.id === call.p_id);
    const room = known ?? { id: call.p_id };
    if (!known) rooms.push(room);
    Object.assign(room, {
      exam_name: call.p_exam_name,
      exam_semester: call.p_exam_semester,
      exam_year: call.p_exam_year,
      opens_at: call.p_opens_at,
    });
  },
  add_recall_card: (tables, call) => {
    const { p_id: p_card_id, p_room_id: room_id, p_topic: p_body } = call;
    (tables.recall_cards ??= []).push({ id: p_card_id, room_id });
    recallFunctions.add_recall_entry(tables, { p_card_id, p_kind: 'topic', p_body });
  },
  add_recall_entry: (tables, call) => {
    const same = (body: unknown) =>
      String(body).toLowerCase() === String(call.p_body).toLowerCase();
    const on = tables.recall_entries.find((row) => row.card_id === call.p_card_id);
    const known = tables.recall_entries.find(
      (row) =>
        shownOn(row) === (on ? shownOn(on) : call.p_card_id) &&
        !row.same_as &&
        row.kind === call.p_kind &&
        same(row.body),
    );
    if (known) {
      recallFunctions.confirm_recall_entry(tables, { p_entry_id: known.id, p_confirm: true });
      return known.id;
    }
    const id = crypto.randomUUID();
    tables.recall_entries.push({
      id,
      room_id: tables.recall_cards.find((row) => row.id === call.p_card_id)?.room_id,
      card_id: call.p_card_id,
      shown_on: on ? shownOn(on) : call.p_card_id,
      kind: call.p_kind,
      body: call.p_body,
      confirmed_by: 1,
      votes: 0,
      created_at: new Date().toISOString(),
      recall_confirmations: [{ is_author: true, confirmed: true }],
      recall_votes: [],
    });
    return id;
  },
  add_recall_image: (tables, { p_id, p_card_id, p_kind }) => {
    const name = `recall-${p_id}`;
    let entry = tables.recall_entries.find((row) => row.id === p_id);
    if (!entry) {
      const on = tables.recall_entries.find((row) => row.card_id === p_card_id);
      const announcedAt = new Date().toISOString();
      entry = {
        id: p_id,
        room_id: on?.room_id,
        card_id: p_card_id,
        shown_on: on ? shownOn(on) : p_card_id,
        kind: p_kind,
        body: null,
        confirmed_by: 0,
        votes: 0,
        created_at: announcedAt,
        recall_confirmations: [{ is_author: true, confirmed: false }],
        recall_votes: [],
      };
      tables.recall_entries.push(entry);
    }
    if (entry.body !== null) return true;
    if (!recallFiles(tables).some((row) => row.name === name)) return false;
    Object.assign(entry, {
      body: name,
      confirmed_by: 1,
      recall_confirmations: [{ is_author: true, confirmed: true }],
    });
    return true;
  },
  confirm_recall_entry: (tables, { p_entry_id, p_confirm }) => {
    const entry = tables.recall_entries.find((row) => row.id === p_entry_id)!;
    const same = sameTexts(tables, entry);
    if (same.some((row) => isOwn(row, 'recall_confirmations')) !== p_confirm) {
      for (const row of p_confirm ? [entry] : same) {
        const [own] = row.recall_confirmations as Row[];
        if (row === entry || own?.confirmed) {
          row.confirmed_by = Number(row.confirmed_by) + (p_confirm ? 1 : -1);
        }
        row.recall_confirmations = [{ is_author: own?.is_author ?? false, confirmed: p_confirm }];
      }
    }
    if (!p_confirm) recallFunctions.vote_recall_entry(tables, { p_entry_id, p_vote: false });
    for (const row of same) {
      if (Number(row.confirmed_by) + Number(row.votes) === 0) row.body = null;
    }
  },
  vote_recall_entry: (tables, { p_entry_id, p_vote }) => {
    const entry = tables.recall_entries.find((row) => row.id === p_entry_id)!;
    const onCard = tables.recall_entries.filter((row) => shownOn(row) === shownOn(entry));
    for (const row of onCard.filter((one) => !one.same_as)) {
      const same = sameTexts(tables, row);
      const had = same.some((one) => isOwn(one, 'recall_votes'));
      const has = row === entry ? p_vote : had && !p_vote;
      if (has === had) continue;
      for (const one of has ? [row] : same) {
        if (one === row || isOwn(one, 'recall_votes'))
          one.votes = Number(one.votes) + (has ? 1 : -1);
        one.recall_votes = has ? [{ id: 'own' }] : [];
      }
    }
  },
  hide_recall_entry: (tables, { p_entry_id, p_hide }) => {
    const entry = tables.recall_entries.find((row) => row.id === p_entry_id)!;
    const hidden = (tables.recall_hidden_texts ??= []);
    const known = hidden.findIndex((row) => row.entry_id === p_entry_id);
    if (p_hide && entry.body !== null) {
      const hidden_at = new Date().toISOString();
      hidden.push({ entry_id: p_entry_id, body: entry.body, hidden_at, recall_entries: entry });
      entry.body = null;
    } else if (!p_hide && known >= 0) {
      entry.body = hidden.splice(known, 1)[0].body;
    }
  },
  load_recall_comments: (tables, { p_card_id }) => {
    const topOf = (id: unknown): unknown => {
      const into = (tables.recall_cards ?? []).find((row) => row.id === id)?.merged_into;
      return into ? topOf(into) : id;
    };
    return (tables.recall_comments ?? [])
      .filter((row) => topOf(row.card_id) === topOf(p_card_id))
      .sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
  },
  add_recall_comment: (tables, { p_id, p_card_id, p_body }) => {
    const comments = (tables.recall_comments ??= []);
    if (comments.some((row) => row.id === p_id)) return;
    const now = new Date().toISOString();
    comments.push({
      id: p_id,
      room_id: tables.recall_cards.find((row) => row.id === p_card_id)?.room_id,
      card_id: p_card_id,
      body: p_body,
      is_own: true,
      created_at: now,
      updated_at: now,
    });
  },
  take_back_recall_comment: (tables, { p_comment_id }) => {
    tables.recall_comments.find((row) => row.id === p_comment_id)!.body = null;
  },
  hide_recall_comment: (tables, { p_comment_id, p_hide }) => {
    const comment = tables.recall_comments.find((row) => row.id === p_comment_id)!;
    const hidden = (tables.recall_hidden_comments ??= []);
    const known = hidden.findIndex((row) => row.comment_id === p_comment_id);
    if (p_hide && comment.body !== null) {
      const hidden_at = new Date().toISOString();
      const { body } = comment;
      hidden.push({ comment_id: p_comment_id, body, hidden_at, recall_comments: comment });
      comment.body = null;
    } else if (!p_hide && known >= 0) {
      comment.body = hidden.splice(known, 1)[0].body;
    }
  },
  merge_recall_cards: (tables, { p_card_id, p_into_card_id }) => {
    const card = tables.recall_cards.find((row) => row.id === p_card_id)!;
    card.merged_into = p_into_card_id;
    placeRecallEntries(tables, p_into_card_id);
    return p_card_id;
  },
  split_recall_card: (tables, { p_card_id }) => {
    const card = tables.recall_cards.find((row) => row.id === p_card_id)!;
    const from = card.merged_into;
    card.merged_into = null;
    placeRecallEntries(tables, from);
  },
};

/** What the database fills in, so that a spec only names it when it matters. */
const withPlace = (row: Row): Row => ({
  ...row,
  shown_on: shownOn(row),
  same_as: row.same_as ?? null,
});

/**
 * Answers every Supabase request of the page from `tables`, and blocks every
 * other host, so a run needs no credentials and cannot touch live data.
 *
 * shortcut: only the filters `column=eq.value`, `column=in.(...)` and `column=not.is.null` are applied and RLS is
 * not modelled; a spec that depends on either needs a real database. Realtime is out of
 * reach, unless a spec asks for `fakeRealtime`.
 */
export const fakeSupabase = async (page: Page, tables: Tables) => {
  const json = (route: Route, status: number, body: unknown) =>
    route.fulfill({ status, json: body, headers: { 'access-control-allow-origin': '*' } });

  await page.routeWebSocket(
    (url) => url.hostname !== 'localhost',
    (socket) => socket.close(),
  );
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

      if (url.pathname === '/rest/v1/rpc/save_answer') {
        // Only the schema `api` has it.
        if (request.headers()['content-profile'] !== 'api') return json(route, 404, {});
        saveAnswer(tables, request.postDataJSON());
        return json(route, 200, true);
      }

      if (url.pathname === '/rest/v1/rpc/create_session') {
        if (request.headers()['content-profile'] !== 'api') return json(route, 404, {});
        createSession(tables, request.postDataJSON());
        return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
      }

      if (url.pathname === '/rest/v1/rpc/load_session_choices') {
        if (request.headers()['content-profile'] !== 'api') return json(route, 404, {});
        return json(route, 200, loadSessionChoices(tables, request.postDataJSON()));
      }

      if (url.pathname === '/rest/v1/rpc/pick_session_questions') {
        if (request.headers()['content-profile'] !== 'api') return json(route, 404, {});
        return json(route, 200, pickSessionQuestions(tables, request.postDataJSON()));
      }

      if (url.pathname === '/rest/v1/rpc/save_session_state') {
        if (request.headers()['content-profile'] !== 'api') return json(route, 404, {});
        const { p_session_id, p_current_index, p_status } = request.postDataJSON();
        const session = tables.training_sessions.find((row) => row.id === p_session_id);
        if (!session) {
          return json(route, 403, { code: '42501', message: 'no such session of this user' });
        }
        Object.assign(session, {
          current_index: p_current_index,
          status: p_status ?? session.status,
          updated_at: new Date().toISOString(),
        });
        return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
      }

      if (url.pathname === '/rest/v1/rpc/load_session_questions') {
        if (request.headers()['content-profile'] !== 'api') return json(route, 404, {});
        const loaded = loadSessionQuestions(tables, request.postDataJSON());
        return loaded
          ? json(route, 200, loaded)
          : json(route, 403, { code: '42501', message: 'no such session of this user' });
      }

      const recall = recallFunctions[url.pathname.replace('/rest/v1/rpc/', '')];
      if (recall) {
        if (request.headers()['content-profile'] !== 'api') return json(route, 404, {});
        const returned = recall(tables, request.postDataJSON());
        return returned !== undefined
          ? json(route, 200, returned)
          : route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
      }

      if (url.pathname === '/rest/v1/rpc/list_question_exam_names') {
        return json(route, 200, [...new Set(tables.questions.map((row) => row.exam_name))]);
      }

      if (/^\/storage\/v1\/object\/exam-images(\/recall-|$)/.test(url.pathname)) {
        return route.fulfill({
          ...answerForFile(tables, request),
          headers: { 'access-control-allow-origin': '*' },
        });
      }

      const table = url.pathname.match(/^\/rest\/v1\/(\w+)$/)?.[1];
      if (!table) return json(route, 200, []); // database functions, Edge Functions

      const rows = (tables[table] ??= []);
      const isRecall = table === 'recall_entries';
      const matches = (stored: Row) =>
        [...url.searchParams].every(([column, filter]) => {
          const row = isRecall ? withPlace(stored) : stored;
          // A filter on an embedded table narrows only what is embedded.
          if (column.includes('.')) return true;
          if (filter === 'not.is.null') return row[column] != null;
          if (filter.startsWith('eq.')) return String(row[column]) === filter.slice(3);
          if (filter.startsWith('in.(')) {
            return filter.slice(4, -1).replaceAll('"', '').split(',').includes(String(row[column]));
          }
          return true;
        });

      let result = rows.filter(matches);
      if (isRecall) result = result.map(withPlace);
      if (table === 'recall_hidden_texts') {
        // Read with the entry, and only where that is not on another card as well.
        result = result
          .map((row): Row => ({ ...row, recall_entries: withPlace(row.recall_entries as Row) }))
          .filter((row) => (row.recall_entries as Row).same_as === null);
      }
      if (method === 'POST') {
        result = [request.postDataJSON()]
          .flat()
          .map((row) => ({ id: crypto.randomUUID(), ...row }));
        rows.push(...result);
      } else if (method === 'PATCH') {
        const changes = request.postDataJSON();
        // As the trigger `guard_question_image_key` does: only an image that a question has.
        const images = (row: Row) => [row.image_key, row.solution_image_key].filter(Boolean);
        const known = new Set(rows.flatMap(images));
        if (table === 'questions' && !images(changes).every((image) => known.has(image))) {
          return json(route, 403, {
            code: '42501',
            message: 'A question can only use an image its editor can read',
          });
        }
        result.forEach((row) => Object.assign(row, changes));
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
 * Realtime as far as the app uses it: changes of tables, for whoever has joined for them with
 * a filter `column=eq.value` that fits. Call it after `login` and before the page that
 * listens is loaded.
 */
export const fakeRealtime = async (page: Page) => {
  const sockets = new Set<WebSocketRoute>();
  /** By their topic, which the app never uses twice. */
  const channels = new Map<string, { socket: WebSocketRoute; changes: Row[] }>();
  let joined = 0;
  let isReachable = true;

  await page.routeWebSocket(
    (url) => url.hostname.endsWith('.supabase.co'),
    (socket) => {
      if (!isReachable) return void socket.close();
      sockets.add(socket);
      socket.onMessage((message) => {
        const { topic, event, payload, ref } = JSON.parse(String(message));
        const send = (type: string, body: object, to: string | null = null) =>
          socket.send(JSON.stringify({ topic, event: type, payload: body, ref: to }));
        const reply = (response: object) => send('phx_reply', { status: 'ok', response }, ref);

        if (event === 'phx_join') {
          const changes = payload.config.postgres_changes.map((change: Row, n: number) => ({
            id: n + 1,
            ...change,
          }));
          channels.set(topic, { socket, changes });
          joined += 1;
          reply({ postgres_changes: changes });
          send('system', { extension: 'postgres_changes', status: 'ok' });
        } else if (event === 'phx_leave') {
          channels.delete(topic);
          reply({});
        } else if (event === 'heartbeat') {
          reply({});
        }
      });
    },
  );

  return {
    /** How often somebody has joined, and how many are there now. */
    joined: () => joined,
    listening: () => channels.size,
    /** Send the row as it is now to everybody whose filter it fits. */
    send: (
      table: string,
      { recall_confirmations: _, recall_votes: __, is_own: ___, ...row }: Row,
    ) => {
      const placed = table === 'recall_entries' ? withPlace(row) : row;
      const record = { ...placed, updated_at: new Date().toISOString() };
      for (const [topic, { socket, changes }] of channels) {
        const ids = changes
          .filter((change) => {
            const [column, value] = String(change.filter).split('=eq.');
            return change.table === table && String(row[column]) === value;
          })
          .map(({ id }) => id);
        if (ids.length === 0) continue;
        const data = {
          schema: 'public',
          table,
          type: 'UPDATE',
          columns: [],
          record,
          old_record: { id: row.id },
        };
        const payload = { ids, data };
        socket.send(JSON.stringify({ topic, event: 'postgres_changes', payload, ref: null }));
      }
    },
    /** Cut every connection. The app may connect again, at once or after `reconnect`. */
    disconnect: async (mayReconnect = true) => {
      isReachable = mayReconnect;
      channels.clear();
      await Promise.all([...sockets].map((socket) => socket.close({ code: 1011 })));
      sockets.clear();
    },
    reconnect: () => {
      isReachable = true;
    },
  };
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
