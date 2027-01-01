-- Checks what the services do with uploads: claim_upload, report_upload, finish_upload,
-- fail_upload and list_upload_leftovers, and that nobody else may. The browser tests cannot, they have no key of a
-- service; what users do is in e2e/testproject/uploads.spec.ts. Run it as `postgres` on a
-- local database or the test project, after every change to one of these functions. It always
-- ends with an error, which takes back everything it did:
-- "ROLLED BACK. <n> checks, wrong: none".
--
-- Two calls at the same moment need two connections. Here it only looks whether a call holds
-- the lock that lets the next one wait.
do $check$
declare
  v_people uuid[];
  v_one uuid;
  v_two uuid;
  v_three uuid;
  v_upload public.uploads;
  v_ids uuid[];
  v_got text;
  v_done boolean;
  v_role text;
  v_call text;
  v_start timestamptz;
  v_checks integer := 0;
  v_wrong text[] := '{}';
begin
  set local lock_timeout = '3s';
  select array(select p.id from public.profiles as p order by p.id limit 3) into v_people;
  if cardinality(v_people) < 3 or exists (select 1 from public.uploads where status in ('waiting', 'running')) then
    raise exception 'needs three accounts and no open uploads';
  end if;
  v_one := v_people[1];
  v_two := v_people[2];
  v_three := v_people[3];

  -- The filename says what is to happen. Not before their turn: one has had one an hour ago,
  -- two a day ago, three none.
  insert into public.uploads (id, user_id, reader, filename, file_sha256, visibility, status, attempts, created_at, started_at, lease_until)
  select gen_random_uuid(), u.user_id, u.reader, u.filename, md5(u.filename), 'private', u.status, u.attempts,
    now() - u.created, now() - u.started, now() - u.ran_out
  from (values
    (v_one, 'parser', 'had one an hour ago', 'done', 1, interval '5 days', interval '1 hour', interval '50 minutes'),
    (v_two, 'parser', 'had one a day ago', 'failed', 1, interval '5 days', interval '1 day', interval '23 hours'),
    (v_one, 'parser', 'third', 'waiting', 0, interval '9 hours', null, null),
    (v_one, 'parser', 'later', 'waiting', 0, interval '8 hours', null, null),
    (v_two, 'parser', 'second', 'waiting', 0, interval '7 hours', null, null),
    (v_three, 'parser', 'first', 'waiting', 0, interval '2 hours', null, null),
    (v_three, 'parser', 'no file for three hours', 'waiting', 0, interval '3 hours', null, null),
    (v_three, 'parser', 'no file yet', 'waiting', 0, interval '50 minutes', null, null),
    (v_two, 'parser', 'three attempts', 'running', 3, interval '6 days', interval '2 days', interval '1 day'),
    (v_three, 'ocr', 'the other service', 'running', 1, interval '1 day', interval '1 hour', interval '-5 minutes'),
    (v_two, 'ocr', 'left behind', 'running', 2, interval '1 day', interval '1 hour', interval '1 minute'),
    (v_two, 'ocr', 'older than that', 'waiting', 0, interval '2 days', null, null)
  ) as u (user_id, reader, filename, status, attempts, created, started, ran_out);
  insert into storage.objects (bucket_id, name, version)
  select 'uploads', u.id::text, 'v1' from public.uploads as u
  where u.status in ('waiting', 'running') and u.filename not like 'no file%';
  update public.uploads as u
  set pages = 9, pages_done = 8, exam_name = 'E', exam_year = '2026', exam_semester = 'WS', subject = 'F'
  where u.filename = 'left behind';

  -- Only the services. The same error comes from the table, so it has to name the function.
  foreach v_role in array array['anon', 'authenticated'] loop
    foreach v_call in array array[
      $$select public.claim_upload('parser')$$,
      $$select public.report_upload(gen_random_uuid(), 1)$$,
      $$select public.finish_upload(gen_random_uuid(), 1, '[]')$$,
      $$select public.fail_upload(gen_random_uuid(), 1, '')$$,
      $$select public.list_upload_leftovers()$$
    ] loop
      v_checks := v_checks + 1;
      begin
        execute format('set local role %I', v_role);
        execute v_call;
        v_wrong := v_wrong || format('%s may %s', v_role, v_call);
      exception when insufficient_privilege then
        if sqlerrm not like 'permission denied for function %' then
          v_wrong := v_wrong || format('%s may %s: %s', v_role, v_call, sqlerrm);
        end if;
      end;
      reset role;
    end loop;
  end loop;

  set local role service_role;

  -- Whoever has waited longest for a turn, and one at a time per person.
  v_checks := v_checks + 1;
  v_got := '';
  for i in 1..4 loop
    select u.* into v_upload from public.claim_upload('parser') as u;
    v_got := v_got || coalesce(v_upload.filename, 'nothing') || ', ';
  end loop;
  if v_got <> 'first, second, third, nothing, ' then
    v_wrong := v_wrong || format('handed out: %s', v_got);
  end if;

  v_checks := v_checks + 1;
  if not exists (
    select 1 from pg_catalog.pg_locks as l
    where l.locktype = 'advisory' and l.pid = pg_backend_pid() and l.mode = 'ExclusiveLock' and l.granted
  ) then
    v_wrong := v_wrong || 'two calls at the same moment do not wait for each other'::text;
  end if;

  -- What nobody will come back to is closed, and nothing else.
  v_checks := v_checks + 1;
  select string_agg(concat_ws(': ', u.filename, u.status, u.error), ', ' order by u.created_at) into v_got
  from public.uploads as u
  where u.reader = 'parser' and u.filename in ('later', 'no file for three hours', 'no file yet', 'three attempts');
  if v_got is distinct from 'three attempts: failed: Die Datei konnte nicht gelesen werden., later: waiting, '
    || 'no file for three hours: failed: Die Datei ist nicht angekommen., no file yet: waiting' then
    v_wrong := v_wrong || format('closed: %s', v_got);
  end if;

  -- The next one of a person, once the one before is over.
  v_checks := v_checks + 1;
  select u.* into v_upload from public.uploads as u where u.filename = 'third';
  v_got := public.fail_upload(v_upload.id, 2, 'somebody else')::text;
  v_got := v_got || ' ' || public.fail_upload(v_upload.id, 1, 'not readable');
  select v_got || ' ' || u.status || ' ' || u.error into v_got from public.uploads as u where u.id = v_upload.id;
  select u.* into v_upload from public.claim_upload('parser', 1) as u;
  v_got := concat_ws(', ', v_got, v_upload.filename, v_upload.lease_until - now());
  if v_got is distinct from 'false true failed not readable, later, 00:01:00' then
    v_wrong := v_wrong || format('the end and the next one: %s', v_got);
  end if;

  -- The other service has its own. What a reader has left behind starts again from nothing,
  -- and before the others of this person, or that reader could come back to a second one.
  v_checks := v_checks + 1;
  select u.* into v_upload from public.claim_upload('ocr', 120) as u;
  v_got := concat_ws(' ', v_upload.filename, v_upload.attempts, v_upload.pages_done, v_upload.pages, v_upload.lease_until - now());
  if v_got is distinct from 'left behind 3 00:02:00' then
    v_wrong := v_wrong || format('handed out again: %s', v_got);
  end if;

  -- The progress stays when a report does not name it, and counts for the own attempt only.
  v_checks := v_checks + 1;
  v_got := '';
  for v_call in select unnest(array['3, null, 20', '3, 4, 20', '3, null, null', '3, 5, null', '2, 9, 99', '3, 0, 30']) loop
    execute format('select public.report_upload(%L, %s, 3000)', v_upload.id, v_call) into v_done;
    select v_got || format('%s %s/%s, ', v_done, u.pages_done, u.pages) into v_got
    from public.uploads as u where u.id = v_upload.id;
  end loop;
  if v_got is distinct from 't /20, t 4/20, t 4/20, t 5/20, f 5/20, t 0/30, ' then
    v_wrong := v_wrong || format('progress: %s', v_got);
  end if;
  v_checks := v_checks + 1;
  if (select u.lease_until from public.uploads as u where u.id = v_upload.id) is distinct from now() + interval '50 minutes' then
    v_wrong := v_wrong || 'a report does not give more time'::text;
  end if;
  -- Not for ever.
  v_checks := v_checks + 1;
  update public.uploads as u set started_at = now() - interval '121 minutes' where u.id = v_upload.id;
  if public.report_upload(v_upload.id, 3) then
    v_wrong := v_wrong || 'a report counts after more than two hours'::text;
  end if;

  -- The questions come in the order of the document, and never from the future. Ids that
  -- would sort the other way round, and enough of them to notice a mix-up.
  select array(select gen_random_uuid() as id from generate_series(1, 500) order by id desc) into v_ids;
  select public.finish_upload(v_upload.id, 3, jsonb_agg(jsonb_build_object('id', e.id, 'question', 'Q' || e.place) order by e.place),
    '[{"position": 2, "text": "S", "reason": "R"}]') into v_done
  from unnest(v_ids) with ordinality as e (id, place);
  v_checks := v_checks + 1;
  select u.* into v_upload from public.uploads as u where u.id = v_upload.id;
  if v_done is not true or v_upload.status <> 'done' or v_upload.question_ids <> v_ids
    or v_upload.skipped -> 0 ->> 'text' is distinct from 'S' then
    v_wrong := v_wrong || format('finished: %s %s %s', v_done, v_upload.status, v_upload.skipped);
  end if;
  reset role;
  v_checks := v_checks + 1;
  if array(select q.id from public.questions as q where q.id = any (v_ids) order by q.created_at) <> v_ids
    or (select count(distinct q.created_at) from public.questions as q where q.id = any (v_ids)) <> 500 then
    v_wrong := v_wrong || 'the questions are not in the order of the document'::text;
  end if;
  v_checks := v_checks + 1;
  select concat_ws(' ', max(q.created_at) - now(), now() - min(q.created_at) < interval '1 second',
    bool_and((q.user_id, q.filename, q.visibility, q.exam_name, q.exam_year, q.exam_semester, q.subject)
      = (v_two, 'left behind', 'private', 'E', '2026', 'WS', 'F') and q.university_id is null)) into v_got
  from public.questions as q where q.id = any (v_ids);
  if v_got is distinct from '00:00:00 t t' then
    v_wrong := v_wrong || format('the questions are not from now or not of the upload: %s', v_got);
  end if;

  -- Sent again: fine, and nothing twice. Without any question: fine as well.
  v_checks := v_checks + 1;
  set local role service_role;
  v_got := public.finish_upload(v_upload.id, 3, jsonb_build_array(jsonb_build_object('id', gen_random_uuid(), 'question', 'again')))::text;
  select u.* into v_upload from public.uploads as u where u.filename = 'later';
  v_got := v_got || ' ' || public.finish_upload(v_upload.id, 1, '[]') || ' ' || public.finish_upload(v_upload.id, 2, '[]');
  reset role;
  v_got := v_got || ' ' || (select count(*) from public.questions as q where q.question = 'again');
  if v_got is distinct from 'true true false 0' then
    v_wrong := v_wrong || format('finished again, without questions, by somebody else: %s', v_got);
  end if;

  -- A file nobody will read any more, and none that is still to be read.
  v_checks := v_checks + 1;
  set local role service_role;
  select string_agg(u.filename, ', ' order by u.filename) into v_got
  from public.list_upload_leftovers() as l (name) join public.uploads as u on u.id::text = l.name;
  reset role;
  if v_got is distinct from 'later, left behind, third, three attempts' then
    v_wrong := v_wrong || format('left over: %s', v_got);
  end if;

  -- Quick, however many wait: 3,000 files of three people. Comparing each with every file
  -- takes more than a second. Planned anew: a plan from the calls above can hide it, and so
  -- can a database that has statistics about many such files.
  v_checks := v_checks + 1;
  insert into public.uploads (id, user_id, reader, filename, file_sha256, visibility, created_at)
  select gen_random_uuid(), v_people[1 + n % 3], 'many', 'many', md5(n::text), 'private', now() - interval '2 hours' + n * interval '1 second'
  from generate_series(1, 3000) as n;
  insert into storage.objects (bucket_id, name, version)
  select 'uploads', u.id::text, 'v1' from public.uploads as u where u.reader = 'many';
  set local plan_cache_mode = force_custom_plan;
  v_start := clock_timestamp();
  select u.* into v_upload from public.claim_upload('many') as u;
  if v_upload.id is null or clock_timestamp() - v_start > interval '500 milliseconds' then
    v_wrong := v_wrong || format('with 3,000 waiting it takes %s', clock_timestamp() - v_start);
  end if;

  raise exception 'ROLLED BACK. % checks, wrong: %', v_checks, coalesce(nullif(array_to_string(v_wrong, E'\n'), ''), 'none');
end;
$check$;
