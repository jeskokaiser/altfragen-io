-- Deletes the owner's three test uploads of 2026-12-28 at his request: 678
-- private questions of his test account. Everything that goes with them is
-- copied to backup.test_uploads_20261228 first.

set local lock_timeout = '3s';

create table backup.test_uploads_20261228 (
  id bigint generated always as identity primary key,
  table_name text not null,
  row_data jsonb not null
);
comment on table backup.test_uploads_20261228 is
  'Rows of the test uploads deleted on 2026-12-28. Can go once nobody wants them back.';
revoke all on table backup.test_uploads_20261228 from public, anon, authenticated, service_role;

do $delete$
declare
  owner_id uuid;
  ids uuid[];
  n integer;
begin
  -- A database built from the migrations has no questions yet.
  if not exists (select 1 from public.questions) then
    return;
  end if;

  -- The account: whoever uploaded in that minute. More than one is an error.
  select distinct q.user_id into strict owner_id
  from public.questions as q
  where q.created_at >= '2026-12-28 18:41:00+00' and q.created_at < '2026-12-28 18:42:00+00';

  -- Locked first, so that nothing new can refer to them until the commit.
  perform 1 from public.questions as q where q.user_id = owner_id for update;

  select array_agg(q.id) into ids
  from public.questions as q
  where q.user_id = owner_id
    and q.visibility = 'private'
    and (q.created_at >= '2026-12-28 18:41:00+00' and q.created_at < '2026-12-28 18:42:00+00'
      or q.created_at >= '2026-12-28 22:48:00+00' and q.created_at < '2026-12-28 22:49:00+00'
      or q.created_at >= '2026-12-28 22:52:00+00' and q.created_at < '2026-12-28 22:53:00+00');
  if cardinality(ids) is distinct from 678 then
    raise exception 'expected 678 questions, found %', cardinality(ids);
  end if;

  -- Nobody has worked with them.
  if exists (select 1 from public.user_progress where question_id = any (ids))
    or exists (select 1 from public.session_question_progress where question_id = any (ids))
    or exists (select 1 from public.answer_attempts where question_id = any (ids))
    or exists (select 1 from public.question_difficulty_ratings where question_id = any (ids))
    or exists (select 1 from public.question_comments where question_id = any (ids))
    or exists (select 1 from public.user_ignored_questions where question_id = any (ids))
    or exists (select 1 from public.upcoming_exam_questions where question_id = any (ids))
    or exists (select 1 from public.training_sessions where question_ids && ids)
    or exists (select 1 from public.ai_commentary_priority where question_id = any (ids))
    or exists (select 1 from public.ai_commentary_summaries where question_id = any (ids)) then
    raise exception 'something else refers to these questions by now';
  end if;

  insert into backup.test_uploads_20261228 (table_name, row_data)
  select 'questions', to_jsonb(t) from public.questions as t where t.id = any (ids)
  union all
  select 'ai_answer_comments', to_jsonb(t) from public.ai_answer_comments as t where t.question_id = any (ids)
  union all
  select 'ai_commentary_job_queue', to_jsonb(t) from public.ai_commentary_job_queue as t where t.question_id = any (ids)
  union all
  select 'ai_commentary_state', to_jsonb(t) from public.ai_commentary_state as t where t.question_id = any (ids)
  union all
  -- These rows stay, so the quota stays used. They only lose the question.
  select 'ai_private_quota_ledger', to_jsonb(t) from public.ai_private_quota_ledger as t where t.question_id = any (ids);

  delete from public.questions where id = any (ids);
  get diagnostics n = row_count;
  if n <> 678 then
    raise exception 'expected to delete 678 questions, deleted %', n;
  end if;
end;
$delete$;
