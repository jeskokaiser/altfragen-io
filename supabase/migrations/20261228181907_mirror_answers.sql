-- Step 2 of the new answer storage: whatever the old path writes from now on
-- also reaches `answer_attempts` and `question_difficulty_ratings`. Older rows
-- are copied in step 3. What this leaves out on purpose: "Answers move to one
-- table" in docs/modernisation.md.

set local lock_timeout = '3s';

-- One old row as one or two attempts. The copy of the older rows will use it too
-- (p_overwrite false: a row that is already there stays), and so will repairs.
create function public.store_legacy_answer(
  p_id uuid, p_user_id uuid, p_question_id uuid, p_session_id uuid,
  p_first_answer text, p_last_answer text, p_is_correct boolean, p_attempts_count integer,
  p_created_at timestamptz, p_updated_at timestamptz, p_overwrite boolean
) returns void
language plpgsql
set search_path = ''
as $function$
begin
  -- No answer: only a rating. No profile: such an account is not taken over.
  if p_last_answer is null
    or not exists (select 1 from public.profiles as p where p.id = p_user_id) then
    return;
  end if;

  insert into public.answer_attempts as kept (id, user_id, question_id, session_id, answered_at,
    attempts_count, is_correct, solution_viewed, answer, source)
  select a.id, p_user_id, p_question_id, p_session_id, a.answered_at,
    a.attempts_count, a.is_correct, coalesce(a.answer = 'solution_viewed', false), nullif(a.answer, 'solution_viewed'), 'legacy'
  from (
    -- The only attempt.
    select p_id, p_created_at, 1, p_is_correct, p_last_answer
    where coalesce(p_attempts_count, 1) <= 1
    union all
    -- The first of several. The old row has lost its result.
    select p_id, p_created_at, 1, null, p_first_answer
    where p_attempts_count > 1
    union all
    -- The last, standing for all after the first.
    select md5(p_id || ':last')::uuid, coalesce(p_updated_at, p_created_at), p_attempts_count - 1, p_is_correct, p_last_answer
    where p_attempts_count > 1
  ) as a (id, answered_at, attempts_count, is_correct, answer)
  on conflict (id) do update
    set answered_at = excluded.answered_at, attempts_count = excluded.attempts_count,
      is_correct = excluded.is_correct, solution_viewed = excluded.solution_viewed, answer = excluded.answer
    where p_overwrite
      -- Once there are several, the first stays as it was stored, with its result.
      and (kept.id <> p_id or coalesce(p_attempts_count, 1) <= 1)
      -- The client may choose the id of an old row, so it can be somebody else's.
      and kept.source = 'legacy'
      and kept.user_id = excluded.user_id
      and kept.question_id = excluded.question_id
      and kept.session_id is not distinct from excluded.session_id;
end;
$function$;
comment on function public.store_legacy_answer(uuid, uuid, uuid, uuid, text, text, boolean, integer, timestamptz, timestamptz, boolean) is
  'Stores a row of user_progress or session_question_progress in answer_attempts. For the mirror, the copy and repairs only.';

-- Both triggers are SECURITY DEFINER because the API roles may not write the new
-- tables. They would rather lose the copy than the answer: every error becomes a
-- warning in the Postgres logs, and no lock is waited for longer than a second.
create function public.mirror_session_question_progress() returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '1s'
as $function$
begin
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
comment on function public.mirror_session_question_progress() is
  'Mirrors answers of the old path into answer_attempts. Never makes the old write fail.';

create function public.mirror_user_progress() returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '1s'
as $function$
begin
  if tg_op = 'UPDATE' then
    perform public.store_legacy_answer(old.id, old.user_id, old.question_id, null, null,
      old.user_answer, old.is_correct, old.attempts_count, old.created_at, old.updated_at, false);
  end if;
  -- A rating alone moves updated_at as well, but it is not an answer.
  if tg_op = 'INSERT'
    or (new.user_answer, new.is_correct, new.attempts_count)
      is distinct from (old.user_answer, old.is_correct, old.attempts_count) then
    perform public.store_legacy_answer(new.id, new.user_id, new.question_id, null, null,
      new.user_answer, new.is_correct, new.attempts_count, new.created_at, new.updated_at, true);
  end if;

  if new.user_difficulty is not null
    and exists (select 1 from public.profiles as p where p.id = new.user_id) then
    insert into public.question_difficulty_ratings as kept (user_id, question_id, difficulty, updated_at)
    values (new.user_id, new.question_id, new.user_difficulty, coalesce(new.updated_at, new.created_at))
    on conflict (user_id, question_id) do update
      set difficulty = excluded.difficulty, updated_at = excluded.updated_at
      where kept.difficulty <> excluded.difficulty;
  end if;
  return null;
exception when others then
  raise warning 'answer mirror: user_progress % not mirrored: % %', new.id, sqlstate, sqlerrm;
  return null;
end;
$function$;
comment on function public.mirror_user_progress() is
  'Mirrors answers and ratings of the old path into answer_attempts and question_difficulty_ratings. Never makes the old write fail.';

-- Nobody calls these: a trigger fires without the right.
revoke execute on function
  public.store_legacy_answer(uuid, uuid, uuid, uuid, text, text, boolean, integer, timestamptz, timestamptz, boolean),
  public.mirror_session_question_progress(),
  public.mirror_user_progress()
  from public, anon, authenticated, service_role;

-- Last, because these block writes to the old tables until the commit.
create trigger mirror_answer
  after insert or update of user_answer, is_correct, attempts_count, user_difficulty on public.user_progress
  for each row execute function public.mirror_user_progress();
create trigger mirror_answer
  after insert or update of last_answer, is_correct, attempts_count on public.session_question_progress
  for each row execute function public.mirror_session_question_progress();
