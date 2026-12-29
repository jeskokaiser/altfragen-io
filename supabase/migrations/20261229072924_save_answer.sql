-- The first function in `api`: saves one answer of a training session. Nobody
-- calls it yet, `api` is not exposed. Until everything reads `answer_attempts`,
-- it also keeps the old row in `session_question_progress`, so that every
-- statistic stays right and the old path can take over again at any time.
-- See "Answers move to one table" in docs/modernisation.md.

set local lock_timeout = '3s';

create schema private;
comment on schema private is
  'What the functions in `api` need but the browser must not reach. Never expose it. A new function is executable by PUBLIC until its migration revokes that.';
grant usage on schema private to authenticated;

-- SECURITY DEFINER because no API role may write `answer_attempts`. The caller
-- has checked the question under RLS, which does not apply in here: every query
-- names the user, for others can put rows of their own into this session.
create function private.store_answer(
  p_id uuid, p_session_id uuid, p_question_id uuid, p_answer text, p_answered_at timestamptz, p_is_right boolean
) returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_viewed constant boolean := p_answer is null;
  v_said constant text := coalesce(p_answer, 'solution_viewed');
  v_answered_at timestamptz;
  v_before public.answer_attempts;
  v_newest public.answer_attempts;
  v_is_correct boolean;
begin
  -- A wrong clock must not put the answer before its session or into the future.
  -- Session and question are locked before their answers, as a delete does it.
  select greatest(s.created_at, least(p_answered_at, now())) into v_answered_at
  from public.training_sessions as s
  where s.id = p_session_id and s.user_id = v_user_id and p_question_id = any (s.question_ids)
  for key share;
  if found then
    perform 1 from public.questions as q where q.id = p_question_id for key share;
  end if;
  if not found then
    raise exception 'save_answer: no such question in a session of this user' using errcode = '42501';
  end if;

  -- One answer to a question of a session at a time: the outcome depends on the
  -- answers before it. The old path waits at the old row, once there is one.
  perform pg_advisory_xact_lock(hashtextextended(p_session_id::text || p_question_id::text, 0));
  perform 1 from public.session_question_progress as o
  where o.session_id = p_session_id and o.user_id = v_user_id and o.question_id = p_question_id
  for update;

  -- With a clock that slow the times say nothing any more. Such answers count in
  -- the order they arrive.
  if p_answered_at < v_answered_at then
    select greatest(v_answered_at, max(a.answered_at) + interval '1 microsecond') into v_answered_at
    from public.answer_attempts as a
    where a.session_id = p_session_id and a.question_id = p_question_id and a.user_id = v_user_id;
  end if;

  select * into v_before from public.answer_attempts as a
  where a.session_id = p_session_id and a.question_id = p_question_id and a.user_id = v_user_id
    and (a.answered_at, a.id) < (v_answered_at, p_id)
  order by a.answered_at desc, a.id desc limit 1;

  -- Only the first answer can be right. Viewing the solution changes nothing.
  v_is_correct := case
    when v_viewed then coalesce(v_before.is_correct, false)
    else p_is_right and v_before.id is null
  end;

  insert into public.answer_attempts
    (id, user_id, question_id, session_id, answered_at, is_correct, solution_viewed, answer, source)
  values (p_id, v_user_id, p_question_id, p_session_id, v_answered_at, v_is_correct, v_viewed, p_answer, 'app')
  on conflict (id) do nothing;

  if not found then
    select a.is_correct into v_is_correct from public.answer_attempts as a
    where a.id = p_id and a.source = 'app' and a.user_id = v_user_id
      and a.session_id = p_session_id and a.question_id = p_question_id
      and a.answer is not distinct from p_answer;
    if not found then
      raise exception 'save_answer: this id belongs to another answer' using errcode = '23505';
    end if;
    return v_is_correct;
  end if;

  -- It arrived after an answer given later: that one was not the first after all.
  update public.answer_attempts as l
  set is_correct = v_is_correct and not exists (
    select 1 from public.answer_attempts as b
    where b.session_id = p_session_id and b.question_id = p_question_id and b.user_id = v_user_id
      and not b.solution_viewed
      and (b.answered_at, b.id) > (v_answered_at, p_id) and (b.answered_at, b.id) <= (l.answered_at, l.id)
  )
  where l.session_id = p_session_id and l.question_id = p_question_id and l.user_id = v_user_id
    and l.source = 'app' and (l.answered_at, l.id) > (v_answered_at, p_id);

  select * into strict v_newest from public.answer_attempts as a
  where a.session_id = p_session_id and a.question_id = p_question_id and a.user_id = v_user_id
  order by a.answered_at desc, a.id desc limit 1;

  -- The old row, for as long as something reads it. The mirror would bring it
  -- back here as a second answer, so it looks away.
  perform set_config('private.answer_is_stored', 'on', true);
  insert into public.session_question_progress as o (session_id, user_id, question_id, initial_answer, last_answer,
    attempts_count, is_correct, viewed_solution, created_at, updated_at)
  values (p_session_id, v_user_id, p_question_id, v_said, v_said, 1, v_is_correct, v_viewed, v_answered_at, v_answered_at)
  on conflict (session_id, user_id, question_id) do update
  set attempts_count = o.attempts_count + 1,
    is_correct = v_newest.is_correct,
    initial_answer = case when v_before.id is null then v_said else coalesce(o.initial_answer, v_said) end,
    last_answer = case when v_newest.id = p_id then v_said else o.last_answer end,
    viewed_solution = case when v_newest.id = p_id then v_viewed else o.viewed_solution end;
  perform set_config('private.answer_is_stored', 'off', true);

  return v_is_correct;
end;
$function$;
comment on function private.store_answer(uuid, uuid, uuid, text, timestamptz, boolean) is
  'The writing half of api.save_answer. For that function only.';

create function api.save_answer(
  p_id uuid, p_session_id uuid, p_question_id uuid, p_answer text, p_solution_viewed boolean, p_answered_at timestamptz
) returns boolean
language plpgsql
set search_path = ''
as $function$
declare
  v_correct_answer text;
begin
  if auth.uid() is null then
    raise exception 'save_answer: not logged in' using errcode = '42501';
  end if;
  if p_id is null or p_answered_at is null or p_solution_viewed is null
    or p_solution_viewed <> (p_answer is null) or p_answer not in ('A', 'B', 'C', 'D', 'E') then
    raise exception 'save_answer: needs an id, a time, and either a letter from A to E or the viewed solution'
      using errcode = '22023';
  end if;

  -- Under the caller's own rights: a question they may not read is not there.
  select coalesce(q.correct_answer, '') into v_correct_answer from public.questions as q where q.id = p_question_id;
  if not found then
    raise exception 'save_answer: no such question in a session of this user' using errcode = '42501';
  end if;

  return private.store_answer(p_id, p_session_id, p_question_id, p_answer, p_answered_at,
    coalesce(upper(left(v_correct_answer, 1)) = p_answer, false));
end;
$function$;
comment on function api.save_answer(uuid, uuid, uuid, text, boolean, timestamptz) is
  'Saves one answer of a training session and returns whether the question counts as correct after it. The client makes the id: sending the same answer again stores nothing and returns the same.';

revoke execute on function
  private.store_answer(uuid, uuid, uuid, text, timestamptz, boolean),
  api.save_answer(uuid, uuid, uuid, text, boolean, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function
  private.store_answer(uuid, uuid, uuid, text, timestamptz, boolean),
  api.save_answer(uuid, uuid, uuid, text, boolean, timestamptz)
  to authenticated;

-- The mirror as before, with two additions: it leaves alone what save_answer
-- writes, and an old tab that goes on with a question save_answer has already
-- stored adds its one answer. The mapping of a whole old row would count twice.
create or replace function public.mirror_session_question_progress() returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '1s'
as $function$
begin
  if current_setting('private.answer_is_stored', true) = 'on' then
    return null;
  end if;

  if tg_op = 'UPDATE' and exists (
    select 1 from public.answer_attempts as a
    where a.session_id = new.session_id and a.question_id = new.question_id and a.user_id = new.user_id
      and a.source = 'app'
  ) then
    -- One write of the old path is one answer, whatever its count says.
    insert into public.answer_attempts (id, user_id, question_id, session_id, answered_at,
      is_correct, solution_viewed, answer, source)
    values (gen_random_uuid(), new.user_id, new.question_id, new.session_id, new.updated_at, new.is_correct,
      coalesce(new.last_answer = 'solution_viewed', false), nullif(new.last_answer, 'solution_viewed'), 'legacy');
    return null;
  end if;

  if tg_op = 'UPDATE' then
    -- What the row said before, in case it has not been copied yet.
    perform public.store_legacy_answer(old.id, old.user_id, old.question_id, old.session_id, old.initial_answer,
      old.last_answer, old.is_correct, old.attempts_count, old.created_at, old.updated_at, false);
  end if;
  perform public.store_legacy_answer(new.id, new.user_id, new.question_id, new.session_id, new.initial_answer,
    new.last_answer, new.is_correct, new.attempts_count, new.created_at, new.updated_at, true);
  return null;
exception when others then
  raise warning 'answer mirror: session_question_progress % not mirrored: % %', new.id, sqlstate, sqlerrm;
  return null;
end;
$function$;
