-- Do the new answer tables say the same as the old ones? Read-only, one row.
-- Run it as `postgres` right before anything starts to read the new tables, and
-- after every repair. What each column means and what may be above zero: "Answers
-- move to one table" in docs/modernisation.md.
with
old_rows as (
  select id, user_id, question_id, session_id, initial_answer as first_answer, last_answer, is_correct,
    coalesce(attempts_count, 1) as attempts, created_at, coalesce(updated_at, created_at) as updated_at
  from public.session_question_progress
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
  from public.answer_attempts where source = 'legacy'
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
)
select * from answers cross join skipped cross join ratings;
