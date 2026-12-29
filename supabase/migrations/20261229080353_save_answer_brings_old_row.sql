-- Two gaps to close before the app calls `api.save_answer`. See "Answers move to
-- one table" in docs/modernisation.md.

set local lock_timeout = '3s';

-- 1. As before, except that the old row is brought into `answer_attempts` first,
-- and that an answer never goes in before one of the old path.
create or replace function private.store_answer(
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
  v_old public.session_question_progress;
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
  select * into v_old from public.session_question_progress as o
  where o.session_id = p_session_id and o.user_id = v_user_id and o.question_id = p_question_id
  for update;

  -- Bring in what the mirror may have missed, or this answer would count as the
  -- first. This is the mirror's own mapping, so a row it did not miss keeps its
  -- values. Not once save_answer has written here: the old row then sums up
  -- answers that are rows of their own already.
  if v_old.id is not null and not exists (
    select 1 from public.answer_attempts as a
    where a.session_id = p_session_id and a.question_id = p_question_id and a.user_id = v_user_id
      and a.source = 'app'
  ) then
    perform public.store_legacy_answer(v_old.id, v_old.user_id, v_old.question_id, v_old.session_id, v_old.initial_answer,
      v_old.last_answer, v_old.is_correct, v_old.attempts_count, v_old.created_at, v_old.updated_at, true);
  end if;

  -- With a clock that slow the times say nothing any more. Nor do they before an
  -- answer of the old path: that one has the server's time and was here first.
  -- Such answers count in the order they arrive.
  if p_answered_at < v_answered_at or exists (
    select 1 from public.answer_attempts as a
    where a.session_id = p_session_id and a.question_id = p_question_id and a.user_id = v_user_id
      and a.source = 'legacy' and a.answered_at >= v_answered_at
  ) then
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

-- 2. Rows of the old table only in a session of one's own. The function above
-- and the service role are not subject to this. Last, because it blocks the
-- table until the commit.
alter policy sqp_insert on public.session_question_progress
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.training_sessions as s
      where s.id = session_question_progress.session_id and s.user_id = (select auth.uid())
    )
  );
alter policy sqp_update on public.session_question_progress
  with check (
    (select auth.uid()) = user_id
    and exists (
      select 1 from public.training_sessions as s
      where s.id = session_question_progress.session_id and s.user_id = (select auth.uid())
    )
  );
