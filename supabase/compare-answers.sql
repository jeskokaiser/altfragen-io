-- Do the new answer tables say the same as the old ones? Read-only, one row.
-- Run it as `postgres` right before anything starts to read the new tables, and
-- after every repair. What each column means and what may be above zero: "Answers
-- move to one table" in docs/modernisation.md.
with
-- Questions of a session that `api.save_answer` has written: each answer is a row
-- of its own there, whatever wrote it, so the mapping below does not apply.
saved as (
  select session_id, user_id, question_id, sum(attempts_count) as attempts,
    (array_agg(coalesce(answer, 'solution_viewed') order by answered_at desc, id desc))[1] as said,
    (array_agg(is_correct order by answered_at desc, id desc))[1] as is_correct
  from public.answer_attempts
  where (session_id, user_id, question_id) in (
    select session_id, user_id, question_id from public.answer_attempts where source = 'app')
  group by session_id, user_id, question_id
),
old_rows as (
  select id, user_id, question_id, session_id, initial_answer as first_answer, last_answer, is_correct,
    coalesce(attempts_count, 1) as attempts, created_at, coalesce(updated_at, created_at) as updated_at
  from public.session_question_progress as o
  where not exists (select 1 from saved as s
    where s.session_id = o.session_id and s.user_id = o.user_id and s.question_id = o.question_id)
  union all
  select id, user_id, question_id, null, null, user_answer, is_correct,
    coalesce(attempts_count, 1), created_at, coalesce(updated_at, created_at)
  from public.user_progress
),
-- Left out on purpose: accounts without a profile. Rows without an answer are only
-- a rating; should one have attempts after all, `without_answer` counts it.
taken_over as (
  select o.* from old_rows as o join public.profiles as p on p.id = o.user_id
  where o.last_answer is not null
),
expected as (
  select case when attempts > 1 then md5(id || ':last')::uuid else id end as id, user_id, question_id, session_id,
    false as is_first, last_answer as said, is_correct, greatest(attempts - 1, 1) as attempts,
    case when attempts > 1 then updated_at else created_at end as answered_at
  from taken_over
  union all
  select id, user_id, question_id, session_id, true, first_answer, null, 1, created_at
  from taken_over where attempts > 1
),
stored as (
  select *, coalesce(answer, case when solution_viewed then 'solution_viewed' end) as said
  from public.answer_attempts as a
  where source = 'legacy'
    and not exists (select 1 from saved as s
      where s.session_id = a.session_id and s.user_id = a.user_id and s.question_id = a.question_id)
),
answers as (
  select count(e.id) as expected, count(s.id) as stored,
    sum(e.attempts) as attempts_expected, sum(s.attempts_count) as attempts_stored,
    count(*) filter (where s.id is null) as missing,
    count(*) filter (where e.id is null) as extra,
    count(*) filter (where e.id = s.id
      and (e.user_id, e.question_id, e.session_id) is distinct from (s.user_id, s.question_id, s.session_id)) as id_taken,
    count(*) filter (where e.id = s.id and not e.is_first
      and (e.said, e.is_correct, e.attempts) is distinct from (s.said, s.is_correct, s.attempts_count)) as outcome_differs,
    count(*) filter (where e.id = s.id and e.is_first
      and (s.attempts_count <> 1 or (e.said is not null and e.said is distinct from s.said))) as first_differs,
    count(*) filter (where e.id = s.id and e.answered_at <> s.answered_at) as time_differs
  from expected as e full join stored as s on s.id = e.id
),
skipped as (
  select count(*) as without_answer
  from old_rows as o join public.profiles as p on p.id = o.user_id
  where o.last_answer is null and o.attempts > 0
),
ratings as (
  select count(o.user_id) as ratings_expected, count(r.user_id) as ratings_stored,
    count(*) filter (where r.user_id is null) as ratings_missing,
    count(*) filter (where o.user_id is null) as ratings_extra,
    count(*) filter (where o.user_difficulty <> r.difficulty) as ratings_differ
  from (
    select u.user_id, u.question_id, u.user_difficulty
    from public.user_progress as u join public.profiles as p on p.id = u.user_id
    where u.user_difficulty is not null
  ) as o
  full join public.question_difficulty_ratings as r on r.user_id = o.user_id and r.question_id = o.question_id
),
app as (
  select count(*) as app_questions,
    count(*) filter (where o.id is null) as app_not_in_old,
    count(*) filter (where o.attempts_count <> s.attempts) as app_attempts_differ,
    count(*) filter (where o.is_correct is distinct from s.is_correct and o.id is not null) as app_outcome_differs,
    count(*) filter (where o.last_answer <> s.said) as app_answer_differs
  from saved as s
  left join public.session_question_progress as o
    on o.session_id = s.session_id and o.user_id = s.user_id and o.question_id = s.question_id
)
select * from answers cross join skipped cross join ratings cross join app;
