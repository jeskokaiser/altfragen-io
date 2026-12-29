-- Step 3 of the new answer storage: copies the answers and ratings that are
-- older than the mirror. A pg_cron job takes about 1,000 old rows every two
-- seconds, each time in a short transaction of its own: the mirror waits no
-- longer than a second for a row the copy has just written. The job removes
-- itself when it is done, and nothing is scheduled where there is nothing to
-- copy. It touches nothing outside this database, so unlike the jobs in
-- supabase/cron.sql it may run anywhere.
--
-- Progress: select * from backup.answer_copy_progress;
-- Pause:    select cron.alter_job(jobid, active := false) from cron.job where jobname = 'Copy old answers';

set local lock_timeout = '3s';

-- One row: how far the copy is and what it left out.
create table backup.answer_copy_progress (
  only_row boolean primary key default true check (only_row),
  last_user uuid not null default '00000000-0000-0000-0000-000000000000',
  last_question uuid not null default '00000000-0000-0000-0000-000000000000',
  batches integer not null default 0,
  progress_rows integer not null default 0,
  session_rows integer not null default 0,
  rows_without_profile integer not null default 0,
  ratings_added integer not null default 0,
  failures_in_a_row integer not null default 0,
  last_error text,
  started_at timestamptz,
  finished_at timestamptz
);
comment on table backup.answer_copy_progress is
  'Log of the copy into answer_attempts, 2026-12. Can go once the old answer tables are gone.';
revoke all on table backup.answer_copy_progress from public, anon, authenticated, service_role;

insert into backup.answer_copy_progress (only_row)
select true
where exists (select 1 from public.user_progress) or exists (select 1 from public.session_question_progress);

-- In the order of user and question, so that one user's answers end up close
-- together in the new table. The old ids are random.
select cron.schedule('Copy old answers', '2 seconds', $job$
set statement_timeout = '800ms';
do $copy$
declare
  c backup.answer_copy_progress;
  to_user uuid;
  to_question uuid;
  is_last boolean;
  n_progress integer;
  n_session integer;
  n_no_profile integer;
  n_ratings integer;
begin
  -- Give way before the mirror would.
  perform set_config('lock_timeout', '200ms', true);
  select * into strict c from backup.answer_copy_progress where finished_at is null for update;

  begin
    select o.user_id, o.question_id into to_user, to_question
    from (
      -- The limit in each half keeps this on the indexes.
      (select user_id, question_id from public.user_progress
       where (user_id, question_id) > (c.last_user, c.last_question)
       order by user_id, question_id limit 1000)
      union all
      (select user_id, question_id from public.session_question_progress
       where (user_id, question_id) > (c.last_user, c.last_question)
       order by user_id, question_id limit 1000)
    ) as o
    order by o.user_id, o.question_id
    offset 999 limit 1;
    is_last := not found;
    if is_last then
      to_user := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
      to_question := 'ffffffff-ffff-ffff-ffff-ffffffffffff';
    end if;

    perform public.store_legacy_answer(o.id, o.user_id, o.question_id, null, null, o.user_answer,
      o.is_correct, o.attempts_count, o.created_at, o.updated_at, false)
    from public.user_progress as o
    where (o.user_id, o.question_id) > (c.last_user, c.last_question)
      and (o.user_id, o.question_id) <= (to_user, to_question)
    order by o.user_id, o.question_id;
    get diagnostics n_progress = row_count;

    perform public.store_legacy_answer(o.id, o.user_id, o.question_id, o.session_id, o.initial_answer, o.last_answer,
      o.is_correct, o.attempts_count, o.created_at, o.updated_at, false)
    from public.session_question_progress as o
    where (o.user_id, o.question_id) > (c.last_user, c.last_question)
      and (o.user_id, o.question_id) <= (to_user, to_question)
    order by o.user_id, o.question_id;
    get diagnostics n_session = row_count;

    insert into public.question_difficulty_ratings (user_id, question_id, difficulty, updated_at)
    select o.user_id, o.question_id, o.user_difficulty, coalesce(o.updated_at, o.created_at)
    from public.user_progress as o
    join public.profiles as p on p.id = o.user_id
    where (o.user_id, o.question_id) > (c.last_user, c.last_question)
      and (o.user_id, o.question_id) <= (to_user, to_question)
      and o.user_difficulty is not null
    order by o.user_id, o.question_id
    on conflict (user_id, question_id) do nothing;
    get diagnostics n_ratings = row_count;

    select count(*) into n_no_profile
    from (
      select user_id from public.user_progress
      where (user_id, question_id) > (c.last_user, c.last_question)
        and (user_id, question_id) <= (to_user, to_question)
      union all
      select user_id from public.session_question_progress
      where (user_id, question_id) > (c.last_user, c.last_question)
        and (user_id, question_id) <= (to_user, to_question)
    ) as o
    where not exists (select 1 from public.profiles as p where p.id = o.user_id);

    update backup.answer_copy_progress as kept
    set last_user = to_user, last_question = to_question,
      batches = kept.batches + 1,
      progress_rows = kept.progress_rows + n_progress,
      session_rows = kept.session_rows + n_session,
      rows_without_profile = kept.rows_without_profile + n_no_profile,
      ratings_added = kept.ratings_added + n_ratings,
      failures_in_a_row = 0,
      started_at = coalesce(kept.started_at, now()),
      finished_at = case when is_last then now() end;

    if is_last then
      perform cron.unschedule('Copy old answers');
    end if;
  -- The same rows again next time. "others" leaves out what statement_timeout raises.
  exception when query_canceled or others then
    update backup.answer_copy_progress as kept
    set failures_in_a_row = kept.failures_in_a_row + 1, last_error = now() || ' ' || sqlstate || ' ' || sqlerrm;
    if c.failures_in_a_row >= 19 then
      perform cron.alter_job(jobid, active := false) from cron.job where jobname = 'Copy old answers';
    end if;
  end;
end;
$copy$;
$job$)
where exists (select 1 from backup.answer_copy_progress);
