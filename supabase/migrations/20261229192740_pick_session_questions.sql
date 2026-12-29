-- What the dialog for a new training session needs, so that it no longer loads
-- every question to filter them in the browser: one function says what there is
-- to choose from, the other counts and picks the questions. Both only read,
-- under the caller's own rights. Nobody calls them yet.
-- See "Answers move to one table" in docs/modernisation.md.

set local lock_timeout = '3s';

create function api.load_session_choices(p_exam_names text[] default null)
returns table (exam_name text, questions integer, subjects text[], years text[])
language plpgsql
stable
set search_path = ''
-- With and without names are two different plans, and planning is the small part.
set plan_cache_mode = force_custom_plan
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_university_id uuid;
begin
  if v_user_id is null then
    raise exception 'load_session_choices: not logged in' using errcode = '42501';
  end if;
  select p.university_id into v_university_id from public.profiles as p where p.id = v_user_id;

  return query
  select coalesce(q.exam_name, ''), count(*)::integer,
    coalesce(array_agg(distinct q.subject) filter (where q.subject <> ''), '{}'),
    coalesce(array_agg(distinct q.exam_year) filter (where q.exam_year <> ''), '{}')
  from public.questions as q
  -- The same questions as in pick_session_questions: change both together.
  where case when p_exam_names is not null then q.exam_name = any (p_exam_names)
    else q.user_id = v_user_id or q.university_id = v_university_id
      or (q.visibility = 'public' and v_university_id is not null) end
  group by 1
  order by 1;
end;
$function$;
comment on function api.load_session_choices(text[]) is
  'What a new training session can choose from: per question set (an empty name for questions without one) the number of questions, the subjects and the years. Without names the user''s own questions, those of the university and the public ones, with names every readable question of these sets.';

create function api.pick_session_questions(
  p_exam_names text[] default null,
  p_subjects text[] default null,
  p_years text[] default null,
  p_semester text default null,
  p_difficulty integer default null,
  p_with_image boolean default false,
  p_only_new boolean default false,
  p_only_wrong boolean default false,
  p_not_answered_since timestamptz default null,
  p_order text default 'new_first',
  p_count integer default 0
)
returns table (total integer, question_ids uuid[])
language plpgsql
volatile
set search_path = ''
set plan_cache_mode = force_custom_plan
-- The planner expects a handful of questions where there are thousands, and would
-- compare each of them with every ignored one and every answer of the user.
set enable_nestloop = off
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_university_id uuid;
begin
  if v_user_id is null then
    raise exception 'pick_session_questions: not logged in' using errcode = '42501';
  end if;
  if p_count is null or p_count not between 0 and 10000
    or p_order is null or p_order not in ('new_first', 'random', 'most_attempts', 'fewest_attempts') then
    raise exception 'pick_session_questions: needs a count from 0 to 10000 and a known order'
      using errcode = '22023';
  end if;
  select p.university_id into v_university_id from public.profiles as p where p.id = v_user_id;

  return query
  with fitting as materialized (
    select q.id, q.created_at, a.is_correct, coalesce(a.attempts_count, 0) as attempts,
      case when q.user_id = v_user_id then 0 when q.visibility = 'university' then 1 else 2 end as source
    from public.questions as q
    -- The newest answer in a session. Only without one does user_progress count.
    left join (
      select distinct on (o.question_id) o.question_id, o.is_correct, o.attempts_count, o.created_at, o.updated_at
      from public.session_question_progress as o
      where o.user_id = v_user_id
      order by o.question_id, o.updated_at desc, o.id desc
    ) as s on s.question_id = q.id
    left join public.user_progress as p on p.user_id = v_user_id and p.question_id = q.id
    cross join lateral (select
      case when s.question_id is null then p.is_correct else s.is_correct end as is_correct,
      case when s.question_id is null then p.attempts_count else s.attempts_count end as attempts_count,
      case when s.question_id is null then greatest(p.created_at, p.updated_at)
        else greatest(s.created_at, s.updated_at) end as last_at
    ) as a
    where case when p_exam_names is not null then q.exam_name = any (p_exam_names)
      else q.user_id = v_user_id or q.university_id = v_university_id
        or (q.visibility = 'public' and v_university_id is not null) end
      and not exists (
        select 1 from public.user_ignored_questions as i where i.user_id = v_user_id and i.question_id = q.id)
      and (p_subjects is null or q.subject = any (p_subjects))
      and (p_years is null or coalesce(q.exam_year, '') = any (p_years))
      and (p_semester is null or q.exam_semester = p_semester)
      and (p_difficulty is null or coalesce(p.user_difficulty, q.difficulty, 3) = p_difficulty)
      and (p_with_image is not true or q.image_key ~ '\S')
      -- A question that has only been rated is not new either.
      and (p_only_new is not true or (s.question_id is null and p.id is null))
      and (p_only_wrong is not true or a.is_correct = false)
      and (p_not_answered_since is null or a.last_at is null or a.last_at < p_not_answered_since)
  )
  select (select count(*)::integer from fitting), array(
    select f.id from fitting as f
    order by
      case p_order
        when 'new_first' then case when f.is_correct then 2 when not f.is_correct then 1 else 0 end
        when 'most_attempts' then -f.attempts
        when 'fewest_attempts' then f.attempts
      end,
      case when p_order in ('new_first', 'random') then random() end,
      -- Equal numbers of attempts: own questions first, then the newest.
      f.source, f.created_at desc, f.id
    limit p_count);
end;
$function$;
comment on function api.pick_session_questions(text[], text[], text[], text, integer, boolean, boolean, boolean, timestamptz, text, integer) is
  'Counts the questions that fit the filters of a new training session and picks up to p_count of them in its order. Null means no filter, an empty list fits nothing, an empty string in p_years stands for questions without a year. Ignored questions never fit. The user''s own difficulty goes before that of the question.';

revoke execute on function
  api.load_session_choices(text[]),
  api.pick_session_questions(text[], text[], text[], text, integer, boolean, boolean, boolean, timestamptz, text, integer)
  from public, anon, authenticated, service_role;
grant execute on function
  api.load_session_choices(text[]),
  api.pick_session_questions(text[], text[], text[], text, integer, boolean, boolean, boolean, timestamptz, text, integer)
  to authenticated;
