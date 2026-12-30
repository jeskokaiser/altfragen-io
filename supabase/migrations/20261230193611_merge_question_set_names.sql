-- Four question sets are a module under another name ("WS25 D2 Klausur" is "D2"). They become
-- part of the module's set; semester and year are in their own columns already. An exam links
-- question sets by name, so the names in the exams change in the same transaction.
--
-- Two triggers fire for every question. Neither queues it for new AI commentary: that takes
-- changed content or the status 'pending', and all of these are 'completed'.
--
-- The old rows are in backup.question_set_names_20261230. new_exam_name is what this migration
-- writes, so that going back can leave alone what somebody has changed since. Whose rows they
-- are is left out, and of the exams all but the name: deleting an account does not reach the
-- copies.

set local lock_timeout = '3s';

create table backup.question_set_names_20261230 (
  table_name text not null,
  row_id uuid not null,
  new_exam_name text not null,
  row_data jsonb not null,
  primary key (table_name, row_id)
);
comment on table backup.question_set_names_20261230 is
  'Questions and exams before their question sets were merged on 2026-12-30. Can go once nobody wants the old names back.';
revoke all on table backup.question_set_names_20261230 from public, anon, authenticated, service_role;

do $merge$
declare
  v_modules constant jsonb := '{
    "B3 WS25/26": "B3",
    "G2 SAQ": "G2",
    "SS25 D2 Klausur": "D2",
    "WS25 D2 Klausur": "D2"
  }';
  v_old constant text[] := array(select jsonb_object_keys(v_modules));
  v_found text;
  v_count integer;
begin
  -- Locked first, so that nobody changes them until the commit.
  perform 1 from public.questions as q where q.exam_name = any (v_old) for no key update;
  -- A database built from the migrations does not have them.
  if not found then
    return;
  end if;
  -- The whole table, so that no exam with an old name is added meanwhile. Reading goes on.
  lock table public.upcoming_exams in share row exclusive mode;

  -- Anything else, and somebody has worked on them since this was planned. A private question
  -- would leave its owner's set, and one that is 'pending' would get new commentary.
  select string_agg(
    concat_ws(' ', s.exam_name || ':', s.exam_semester, s.exam_year, s.visibility, s.ai_commentary_status, s.n),
    ', ' order by s.exam_name collate "C"
  )
  into v_found
  from (
    select q.exam_name, q.exam_semester, q.exam_year, q.visibility, q.ai_commentary_status, count(*) as n
    from public.questions as q
    where q.exam_name = any (v_old)
    group by q.exam_name, q.exam_semester, q.exam_year, q.visibility, q.ai_commentary_status, q.university_id
  ) as s;
  if v_found is distinct from
    'B3 WS25/26: WS 2025 university completed 52, G2 SAQ: WS 2024 university completed 1, '
    'SS25 D2 Klausur: SS 2025 university completed 88, WS25 D2 Klausur: WS 2025 university completed 86'
  then
    raise exception 'not the questions this was planned for: %', v_found;
  end if;

  insert into backup.question_set_names_20261230 (table_name, row_id, new_exam_name, row_data)
  select 'questions', q.id, v_modules ->> q.exam_name, to_jsonb(q) - 'user_id'
  from public.questions as q
  where q.exam_name = any (v_old)
  union all
  -- "D2, SS25 D2 Klausur, C2" becomes "D2, C2": every module once, in the order it was in.
  select 'upcoming_exams', e.id, m.names, jsonb_build_object('exam_name', e.exam_name)
  from public.upcoming_exams as e
  cross join lateral (
    select string_agg(o.name, ', ' order by o.place) as names
    from (
      select coalesce(v_modules ->> btrim(n.name), btrim(n.name)) as name, min(n.place) as place
      from unnest(string_to_array(e.exam_name, ',')) with ordinality as n (name, place)
      where btrim(n.name) <> ''
      group by 1
    ) as o
  ) as m
  where exists (
    select 1 from unnest(string_to_array(e.exam_name, ',')) as n (name) where btrim(n.name) = any (v_old)
  );

  update public.questions as q
  set exam_name = b.new_exam_name
  from backup.question_set_names_20261230 as b
  where b.table_name = 'questions' and b.row_id = q.id;
  get diagnostics v_count = row_count;
  if v_count <> 227 then
    raise exception 'expected to change 227 questions, changed %', v_count;
  end if;

  update public.upcoming_exams as e
  set exam_name = b.new_exam_name
  from backup.question_set_names_20261230 as b
  where b.table_name = 'upcoming_exams' and b.row_id = e.id;
  get diagnostics v_count = row_count;
  if v_count <> 50 then
    raise exception 'expected to change 50 exams, changed %', v_count;
  end if;
end;
$merge$;
