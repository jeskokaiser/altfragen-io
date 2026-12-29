-- The second function in `api`: loads a few questions of a training session,
-- each with everything the training screen shows for it and reads one by one
-- today. It only reads, under the caller's own rights. Nobody calls it yet.
-- See "Answers move to one table" in docs/modernisation.md.

set local lock_timeout = '3s';

create function api.load_session_questions(p_session_id uuid, p_from integer default null, p_count integer default 5)
returns jsonb
language plpgsql
stable
set search_path = ''
-- Planning costs more than running it, and there is only one sensible plan.
set plan_cache_mode = force_generic_plan
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_current_index integer;
  v_total integer;
  v_from integer;
  v_ids uuid[];
  v_questions jsonb;
begin
  if v_user_id is null then
    raise exception 'load_session_questions: not logged in' using errcode = '42501';
  end if;
  if p_session_id is null or p_from < 0 or p_count is null or p_count not between 1 and 10 then
    raise exception 'load_session_questions: needs a session, a position from 0 on and a count from 1 to 10'
      using errcode = '22023';
  end if;

  select s.current_index, cardinality(s.question_ids), f.first, s.question_ids[f.first + 1 : f.first + p_count]
  into v_current_index, v_total, v_from, v_ids
  from public.training_sessions as s
  cross join lateral (
    select greatest(0, least(coalesce(p_from, s.current_index), cardinality(s.question_ids))) as first
  ) as f
  where s.id = p_session_id and s.user_id = v_user_id;
  if not found then
    raise exception 'load_session_questions: no such session of this user' using errcode = '42501';
  end if;

  -- One index lookup per question and table, however large the tables are. A
  -- question the caller cannot read keeps its position and has no content.
  select coalesce(jsonb_agg(
    jsonb_build_object('position', v_from + i.n - 1, 'question_id', i.id) || coalesce(d.details, '{"question": null}')
    order by i.n), '[]')
  into v_questions
  from unnest(v_ids) with ordinality as i (id, n)
  left join lateral (
    select jsonb_build_object(
      'question', (select to_jsonb(r) from (select
        q.id, q.question, q.option_a, q.option_b, q.option_c, q.option_d, q.option_e, q.correct_answer,
        q.subject, q.comment, q.difficulty, q.filename, q.exam_name, q.exam_semester, q.exam_year, q.created_at,
        q.user_id, q.visibility, q.university_id, q.image_key, q.show_image_after_answer,
        q.question_case, q.case_text,
        q.first_answer_stats, q.first_answer_stats_updated_at, q.first_answer_sample_size) as r),

      -- Only what is filled, under the names of the columns. The app shows the
      -- three old models only where no new one has a comment.
      'ai_comments', (
        select jsonb_strip_nulls(to_jsonb(r) || case when m.has_new then '{}' else to_jsonb(l) end)
        from public.ai_answer_comments as c
        cross join lateral (select exists (
          select 1 from unnest(array[c.chatgpt_general_comment, c.gemini_new_general_comment,
            c.claude_new_general_comment, c.mistral_general_comment, c.perplexity_general_comment,
            c.deepseek_general_comment]) as g (comment)
          where g.comment <> '' and g.comment not like 'Fehler:%') as has_new) as m
        cross join lateral (select
          c.chatgpt_chosen_answer, c.chatgpt_general_comment, c.chatgpt_comment_a, c.chatgpt_comment_b,
          c.chatgpt_comment_c, c.chatgpt_comment_d, c.chatgpt_comment_e,
          c.gemini_chosen_answer, c.gemini_new_general_comment, c.gemini_new_comment_a, c.gemini_new_comment_b,
          c.gemini_new_comment_c, c.gemini_new_comment_d, c.gemini_new_comment_e,
          c.claude_chosen_answer, c.claude_new_general_comment, c.claude_new_comment_a, c.claude_new_comment_b,
          c.claude_new_comment_c, c.claude_new_comment_d, c.claude_new_comment_e,
          c.mistral_chosen_answer, c.mistral_general_comment, c.mistral_comment_a, c.mistral_comment_b,
          c.mistral_comment_c, c.mistral_comment_d, c.mistral_comment_e,
          c.perplexity_chosen_answer, c.perplexity_general_comment, c.perplexity_comment_a, c.perplexity_comment_b,
          c.perplexity_comment_c, c.perplexity_comment_d, c.perplexity_comment_e, c.perplexity_sources,
          c.deepseek_chosen_answer, c.deepseek_general_comment, c.deepseek_comment_a, c.deepseek_comment_b,
          c.deepseek_comment_c, c.deepseek_comment_d, c.deepseek_comment_e,
          c.chatgpt_regenerated_question, c.chatgpt_regenerated_option_a, c.chatgpt_regenerated_option_b,
          c.chatgpt_regenerated_option_c, c.chatgpt_regenerated_option_d, c.chatgpt_regenerated_option_e,
          c.gemini_regenerated_question, c.gemini_regenerated_option_a, c.gemini_regenerated_option_b,
          c.gemini_regenerated_option_c, c.gemini_regenerated_option_d, c.gemini_regenerated_option_e,
          c.claude_regenerated_question, c.claude_regenerated_option_a, c.claude_regenerated_option_b,
          c.claude_regenerated_option_c, c.claude_regenerated_option_d, c.claude_regenerated_option_e) as r
        cross join lateral (select
          c.openai_general_comment, c.openai_comment_a, c.openai_comment_b, c.openai_comment_c,
          c.openai_comment_d, c.openai_comment_e,
          c.claude_general_comment, c.claude_comment_a, c.claude_comment_b, c.claude_comment_c,
          c.claude_comment_d, c.claude_comment_e,
          c.gemini_general_comment, c.gemini_comment_a, c.gemini_comment_b, c.gemini_comment_c,
          c.gemini_comment_d, c.gemini_comment_e) as l
        where c.question_id = q.id),

      -- From the old table: save_answer and the old path both keep it right, and
      -- accounts without a profile have their answers only there.
      'session_answer', (
        select jsonb_build_object('initial_answer', o.initial_answer, 'last_answer', o.last_answer,
          'attempts_count', o.attempts_count, 'is_correct', o.is_correct, 'viewed_solution', o.viewed_solution)
        from public.session_question_progress as o
        where o.session_id = p_session_id and o.user_id = v_user_id and o.question_id = q.id),
      -- Answers outside of sessions, and the user's own rating.
      'user_progress', (
        select jsonb_build_object('attempts_count', p.attempts_count, 'user_difficulty', p.user_difficulty)
        from public.user_progress as p
        where p.user_id = v_user_id and p.question_id = q.id),
      'is_ignored', exists (
        select 1 from public.user_ignored_questions as u where u.user_id = v_user_id and u.question_id = q.id),

      'comments', (
        select coalesce(jsonb_agg(jsonb_build_object('id', k.id, 'question_id', k.question_id, 'user_id', k.user_id,
          'content', k.content, 'is_private', k.is_private, 'parent_id', k.parent_id, 'created_at', k.created_at,
          'updated_at', k.updated_at, 'user_name', a.username) order by k.created_at, k.id), '[]')
        from public.question_comments as k
        left join public.profiles as a on a.id = k.user_id
        where k.question_id = q.id)
    ) as details
    from public.questions as q
    where q.id = i.id
  ) as d on true
  -- Users write their sessions themselves: a nested list has more in one slice.
  where i.n <= p_count;

  return jsonb_build_object('current_index', v_current_index, 'total_questions', v_total, 'questions', v_questions);
end;
$function$;
comment on function api.load_session_questions(uuid, integer, integer) is
  'Up to 10 questions of a training session from a position on (0 is the first, null is where the session stands), each with everything the training screen shows for it.';

revoke execute on function api.load_session_questions(uuid, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function api.load_session_questions(uuid, integer, integer) to authenticated;
