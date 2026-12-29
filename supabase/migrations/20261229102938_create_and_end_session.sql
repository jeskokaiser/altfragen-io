-- The last two functions of the training in `api`: one creates a session, the
-- other stores where it stands and ends it. Both write `training_sessions` under
-- the caller's own rights, as the app does today. Nobody calls them yet.
-- See "Answers move to one table" in docs/modernisation.md.

set local lock_timeout = '3s';

create function api.create_session(p_id uuid, p_title text, p_filter_settings jsonb, p_question_ids uuid[])
returns void
language plpgsql
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'create_session: not logged in' using errcode = '42501';
  end if;
  -- The limits are far above what the app sends. A nested list would shift every
  -- position, and an answer belongs to a question, not to a position. The
  -- questions themselves are not checked: loading and answering do that.
  if p_id is null or p_title is null or length(p_title) > 500
    or jsonb_typeof(p_filter_settings) is distinct from 'object' or octet_length(p_filter_settings::text) > 20000
    or array_ndims(p_question_ids) is distinct from 1 or cardinality(p_question_ids) > 10000
    or cardinality(p_question_ids) <> (select count(distinct q.id) from unnest(p_question_ids) as q (id)) then
    raise exception 'create_session: needs an id, a title, the filters as an object and 1 to 10000 different questions'
      using errcode = '22023';
  end if;

  insert into public.training_sessions
    (id, user_id, title, filter_settings, question_ids, current_index, total_questions, status)
  values (p_id, v_user_id, p_title, p_filter_settings, p_question_ids, 0, cardinality(p_question_ids), 'active')
  on conflict (id) do nothing;

  -- Sent before: fine, wherever the session stands by now.
  if not found and not exists (
    select 1 from public.training_sessions as s
    where s.id = p_id and s.user_id = v_user_id and s.question_ids = p_question_ids
  ) then
    raise exception 'create_session: this id belongs to another session' using errcode = '23505';
  end if;
end;
$function$;
comment on function api.create_session(uuid, text, jsonb, uuid[]) is
  'Creates a training session with these questions in this order. The client makes the id: sending the same session again changes nothing.';

create function api.save_session_state(p_session_id uuid, p_current_index integer, p_status text default null)
returns void
language plpgsql
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
begin
  if v_user_id is null then
    raise exception 'save_session_state: not logged in' using errcode = '42501';
  end if;
  if p_session_id is null or p_current_index is null or p_current_index < 0
    or p_status not in ('paused', 'completed') then
    raise exception 'save_session_state: needs a session, a position from 0 on and no status but paused or completed'
      using errcode = '22023';
  end if;

  update public.training_sessions as s
  set current_index = p_current_index, status = coalesce(p_status, s.status)
  where s.id = p_session_id and s.user_id = v_user_id and p_current_index < cardinality(s.question_ids);
  if found then
    return;
  end if;

  if exists (select 1 from public.training_sessions as s where s.id = p_session_id and s.user_id = v_user_id) then
    raise exception 'save_session_state: the session has no such position' using errcode = '22023';
  end if;
  raise exception 'save_session_state: no such session of this user' using errcode = '42501';
end;
$function$;
comment on function api.save_session_state(uuid, integer, text) is
  'Stores where a training session stands (0 is the first question) and, to end it, paused or completed. Without a status that one stays as it is.';

revoke execute on function
  api.create_session(uuid, text, jsonb, uuid[]),
  api.save_session_state(uuid, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function
  api.create_session(uuid, text, jsonb, uuid[]),
  api.save_session_state(uuid, integer, text)
  to authenticated;
