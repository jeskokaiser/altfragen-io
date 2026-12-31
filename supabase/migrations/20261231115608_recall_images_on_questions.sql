-- Writing down an exam together: a card that becomes a question takes its images along. For
-- that a question gets room for a second image, which is shown only after the answer. See
-- "Writing down an exam together: images" in docs/modernisation.md.

set local lock_timeout = '3s';

create function private.recall_card_images(p_card_id uuid)
returns table (question_image text, solution_image text)
language sql
stable
rows 1
set search_path = ''
as $function$
  with images as (
    -- Of each kind the one the page shows first. As with the wording, somebody else has to
    -- have confirmed it: on the question nobody sees any more that it is one person's.
    select distinct on (e.kind) e.kind, e.body
    from public.recall_entries as e
    where e.shown_on = p_card_id and e.same_as is null and e.body is not null
      and e.kind in ('question_image', 'solution_image') and e.confirmed_by > 1
      -- A file that is gone, or has an owner again, nobody can see: recall_images_no_owner.
      and exists (
        select 1 from storage.objects as o
        where o.bucket_id = 'exam-images' and o.name = e.body and o.owner_id is null
      )
    order by e.kind, e.confirmed_by desc, e.created_at, e.id
  )
  select
    (select i.body from images as i where i.kind = 'question_image'),
    (select i.body from images as i where i.kind = 'solution_image');
$function$;
comment on function private.recall_card_images(uuid) is
  'The images a card takes along when it becomes a question, at most one of each kind: the most confirmed one, if somebody else has confirmed it. The others stay in the room.';
revoke execute on function private.recall_card_images(uuid) from public, anon, authenticated, service_role;

create or replace function private.recall_card_as_question(p_card_id uuid)
returns table (wording text, options text[], solution text, exam_number integer)
language sql
stable
set search_path = ''
as $function$
  with texts as (
    -- What a page shows on the card, see recall_entries.shown_on.
    select e.id, e.kind, e.body, e.confirmed_by, e.votes, e.created_at
    from public.recall_entries as e
    where e.shown_on = p_card_id and e.same_as is null and e.body is not null
  ),
  all_answers as (
    select t.id, t.body, t.votes > 0 and t.votes = max(t.votes) over () as is_right,
      -- Two people stand behind it: two confirm it, two vote for it, or one confirms it and
      -- another one votes for it. Deleted accounts are one person here, nobody can tell more.
      greatest(t.confirmed_by, t.votes) > 1 or (
        select count(*) from (
          select c.user_id from public.recall_entries as s
          join public.recall_confirmations as c on c.entry_id = s.id
          where s.shown_on = p_card_id and (s.id = t.id or s.same_as = t.id) and c.confirmed
          union
          select v.user_id from public.recall_entries as s
          join public.recall_votes as v on v.card_id = s.card_id and v.entry_id = s.id
          where s.shown_on = p_card_id and (s.id = t.id or s.same_as = t.id)
        ) as people
      ) > 1 as is_backed
    from texts as t where t.kind = 'answer'
  ),
  answers as (
    select a.body, a.is_right,
      -- By their random id. What people remember first is often the right answer, and in the
      -- order of writing that would be A too often.
      chr(64 + (row_number() over (order by a.id))::integer) as letter
    from all_answers as a
    -- More than five: one is there in two wordings, or belongs to another question. If that
    -- leaves exactly five with somebody else behind them, it is those, unless one with the
    -- most votes would be missing. Otherwise people have to sort it out on the card.
    where (select count(*) from all_answers) <= 5
      or a.is_backed and (
        select count(*) filter (where o.is_backed) = 5 and bool_and(o.is_backed or not o.is_right)
        from all_answers as o
      )
  ),
  choice as (
    select array_agg(a.body order by a.letter) as options,
      coalesce(string_agg(a.letter, '/' order by a.letter) filter (where a.is_right), '') as letters
    from answers as a
  )
  select q.body, o.options,
    -- "B/D?" if as many people say B as D, as some uploads write it.
    o.letters || case when length(o.letters) > 1 then '?' else '' end,
    (
      select t.body::integer from texts as t where t.kind = 'number'
      order by t.confirmed_by desc, t.created_at, t.id limit 1
    )
  from public.recall_cards as c
  join public.recall_rooms as r on r.id = c.room_id
  cross join choice as o
  cross join (
    -- The one the page shows first.
    select t.body, t.confirmed_by from texts as t where t.kind = 'question'
    order by t.confirmed_by desc, t.created_at, t.id limit 1
  ) as q
  where c.id = p_card_id
    -- An admin closes a room by moving this, and stops it that way.
    and r.opens_at <= now()
    and q.confirmed_by > 1
    and cardinality(o.options) > 1
    -- Nobody has changed anything for a day. For a week if something is missing, or if cards
    -- have been put together: people can still fill the gap, or take them apart, which starts
    -- the time anew for both.
    and (select max(e.updated_at) from public.recall_entries as e where e.shown_on = p_card_id)
      < now() - case
        when cardinality(o.options) = 5 and length(o.letters) = 1
          and not exists (select 1 from public.recall_cards as t where t.merged_into = p_card_id)
          -- There is an image, but none of its kind that would go along.
          and not exists (
            select 1 from texts as t cross join private.recall_card_images(p_card_id) as i
            where t.kind = 'question_image' and i.question_image is null
              or t.kind = 'solution_image' and i.solution_image is null
          )
        then interval '1 day' else interval '7 days' end
    -- Neither the card nor one that has been put to it is a question already.
    and not exists (
      select 1 from public.recall_cards as t
      where t.id in (select private.recall_cards_together(p_card_id)) and t.taken_over_at is not null
    );
$function$;
comment on function private.recall_card_as_question(uuid) is
  'The question a card becomes, or no row while it is not ready: in an open room, the wording confirmed by somebody else, at least two answers but no more than five that count, none left out that has the most votes, and unchanged for a day, or for a week if there are fewer than five answers, no clear solution, an image nobody else has confirmed, or cards put to it. For its images see recall_card_images.';

create or replace function private.take_over_recall_cards()
returns integer
language plpgsql
set search_path = ''
as $function$
declare
  v_card_id uuid;
  v_question_id uuid;
  v_taken integer := 0;
  v_error text;
begin
  for v_card_id in
    select d.id from (
      select c.id from public.recall_cards as c
      -- Not one that has been put to another: it shows no text itself.
      where c.taken_over_at is null and c.merged_into is null
        and exists (select 1 from private.recall_card_as_question(c.id))
      -- Whoever writes on one of them waits until the end of the run. The others come an hour
      -- later. Drawn, so that some that fail every time do not keep others from their turn.
      order by random() limit 100
    ) as d
    -- Two runs at once lock them in the same order, or each would wait for the other.
    order by d.id
  loop
    -- One that fails does not keep the others.
    begin
      perform private.lock_recall_cards(v_card_id);
      -- Everything is read again after the wait: somebody may have changed the card.
      insert into public.questions (
        visibility, university_id, exam_name, exam_semester, exam_year, question_exam_number, question,
        option_a, option_b, option_c, option_d, option_e,
        correct_answer, is_unclear, marked_unclear_at, subject, comment, filename,
        image_key, show_image_after_answer, solution_image_key
      )
      select 'university', r.university_id, r.exam_name, r.exam_semester, r.exam_year, q.exam_number, q.wording,
        q.options[1], q.options[2], coalesce(q.options[3], ''), coalesce(q.options[4], ''), coalesce(q.options[5], ''),
        q.solution, length(q.solution) <> 1, case when length(q.solution) <> 1 then now() end,
        '', '', 'Gedächtnisprotokoll',
        -- An only image goes where every question has it.
        coalesce(i.question_image, i.solution_image), i.question_image is null,
        case when i.question_image is not null then i.solution_image end
      from public.recall_cards as c
      join public.recall_rooms as r on r.id = c.room_id
      cross join private.recall_card_as_question(c.id) as q
      cross join private.recall_card_images(c.id) as i
      where c.id = v_card_id
      returning id into v_question_id;
      if found then
        -- All of them, or somebody could make more questions of one text: put it to another
        -- card, wait, take it off, and so on.
        update public.recall_cards as c set taken_over_at = now(), question_id = v_question_id
        where c.id in (select private.recall_cards_together(v_card_id));
        v_taken := v_taken + 1;
      end if;
    exception when others then
      v_error := format('card %s failed: %s (%s)', v_card_id, sqlerrm, sqlstate);
      raise warning 'take_over_recall_cards: %', v_error;
    end;
  end loop;
  -- Nothing is undone by this, and pg_cron shows the run as failed.
  if v_taken = 0 and v_error is not null then
    raise exception 'take_over_recall_cards: nothing taken over, the last %', v_error;
  end if;
  return v_taken;
end;
$function$;

create or replace function private.add_recall_image(p_id uuid, p_card_id uuid, p_kind text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_name constant text := 'recall-' || p_id;
  v_entry public.recall_entries;
  v_room_id uuid;
  v_shown_on uuid;
begin
  if p_id is null or p_kind is null or p_kind not in ('question_image', 'solution_image') then
    raise exception 'add_recall_image: needs an id, and question_image or solution_image' using errcode = '22023';
  end if;
  -- Announced before, it stays with its card.
  p_card_id := coalesce((select e.card_id from public.recall_entries as e where e.id = p_id), p_card_id);
  v_room_id := private.lock_recall_card(p_card_id);
  v_shown_on := private.recall_shown_on(p_card_id);

  select e.* into v_entry from public.recall_entries as e where e.id = p_id;
  if v_entry.id is not null and (
    v_entry.kind <> p_kind
    -- Announced for another card while this one waited: only this one is locked.
    or private.recall_shown_on(v_entry.card_id) is distinct from v_shown_on
    or not exists (
      select 1 from public.recall_confirmations as c
      where c.entry_id = p_id and c.user_id = v_user_id and c.is_author
    )
  ) then
    raise exception 'add_recall_image: this id belongs to something else' using errcode = '23505';
  end if;
  if v_entry.body is not null then
    return true;
  end if;
  -- Shown before. An id is good for one image: somebody could still look at the first one
  -- and confirm the second.
  if v_entry.updated_at > v_entry.created_at then
    raise exception 'add_recall_image: this image has been taken back, or an admin has hidden it' using errcode = '23505';
  end if;

  if (
    select count(*) from public.recall_entries as e
    where e.shown_on = v_shown_on and e.kind in ('question_image', 'solution_image') and e.body is not null
  ) >= 10 then
    raise exception 'add_recall_image: no more than 10 images on a card' using errcode = '22023';
  end if;
  if v_entry.id is null then
    -- A file can have 10 MB. As with texts, what somebody has taken back counts as well.
    if (
      select count(*) from public.recall_confirmations as c
      join public.recall_entries as e on e.id = c.entry_id
      where c.user_id = v_user_id and c.is_author and e.room_id = v_room_id
        and e.kind in ('question_image', 'solution_image')
    ) >= 60 then
      raise exception 'add_recall_image: too many images of one person in this room' using errcode = '22023';
    end if;
    insert into public.recall_entries (id, room_id, card_id, shown_on, kind, confirmed_by)
    values (
      p_id, v_room_id,
      -- As in add_recall_entry.
      case when private.recall_texts_fit(array[v_shown_on]) then p_card_id else v_shown_on end,
      v_shown_on, p_kind, 0
    );
    insert into public.recall_confirmations (entry_id, user_id, is_author, confirmed)
    values (p_id, v_user_id, true, false);
  end if;

  -- From here on nothing at the file says whose it is, everybody in the room sees it
  -- (recall_images_select), and deleting the account leaves it.
  update storage.objects as o set owner = null, owner_id = null
  where o.bucket_id = 'exam-images' and o.name = v_name and o.owner_id = v_user_id::text;
  if not found then
    return false;
  end if;
  -- It would stay there when it is taken back or hidden.
  if private.question_has_image(v_name) then
    raise exception 'add_recall_image: a question has this image already' using errcode = '23505';
  end if;
  update public.recall_confirmations as c set confirmed = true where c.entry_id = p_id and c.user_id = v_user_id;
  if not found then
    raise exception 'add_recall_image: this account has just been deleted' using errcode = '42501';
  end if;
  update public.recall_entries as e
  set body = v_name, text_key = md5(private.recall_text_key(v_name)), shown_on = v_shown_on,
    confirmed_by = 1, updated_at = clock_timestamp()
  where e.id = p_id;
  return true;
end;
$function$;

CREATE OR REPLACE FUNCTION public.delete_user_account(p_user_id uuid) RETURNS TABLE(bucket_id text, object_name text)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO ''
    AS $$
DECLARE
  v_email text;
  v_email_confirmed boolean;
  v_private_question_ids uuid[];
  v_private_image_keys text[];
BEGIN
  SELECT u.email, u.email_confirmed_at IS NOT NULL
    INTO v_email, v_email_confirmed
    FROM auth.users u
   WHERE u.id = p_user_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'user % not found', p_user_id USING ERRCODE = 'no_data_found';
  END IF;

  -- Private questions go; shared ones stay without an owner (Terms 6.3).
  SELECT coalesce(array_agg(q.id), '{}'),
         coalesce(array_agg(DISTINCT q.image_key) FILTER (WHERE q.image_key <> ''), '{}')
           || coalesce(array_agg(DISTINCT q.solution_image_key) FILTER (WHERE q.solution_image_key <> ''), '{}')
    INTO v_private_question_ids, v_private_image_keys
    FROM public.questions q
   WHERE q.user_id = p_user_id
     AND q.visibility = 'private';

  -- These two reference questions without ON DELETE CASCADE.
  DELETE FROM public.user_progress WHERE question_id = ANY (v_private_question_ids);
  DELETE FROM public.ai_commentary_summaries WHERE question_id = ANY (v_private_question_ids);
  DELETE FROM public.questions WHERE id = ANY (v_private_question_ids);

  UPDATE public.questions SET user_id = NULL WHERE user_id = p_user_id;
  UPDATE public.campaigns SET created_by = NULL WHERE created_by = p_user_id;
  UPDATE public.university_moderators SET created_by = NULL WHERE created_by = p_user_id;

  -- No ON DELETE CASCADE on auth.users, or no foreign key at all.
  DELETE FROM public.user_progress WHERE user_id = p_user_id;
  DELETE FROM public.user_private_ai_quota WHERE user_id = p_user_id;
  DELETE FROM public.subject_jobs WHERE user_id = p_user_id;
  DELETE FROM public.profiles WHERE id = p_user_id;

  -- A row the webhook could not link is matched by email, but only for an
  -- address this user has proven to own.
  DELETE FROM public.subscribers s
   WHERE s.user_id = p_user_id
      OR (v_email_confirmed AND lower(s.email) = lower(v_email));

  -- Everything else cascades. Deleting here rather than through the Auth API
  -- keeps the whole account in one transaction: all of it goes, or none.
  DELETE FROM auth.users WHERE id = p_user_id;

  -- An image a remaining question still shows has to stay, without the owner.
  -- Not one of a card: that has an owner only if it was never shown, or if somebody has
  -- replaced it. Nobody sees such a file, and without the owner everybody would.
  UPDATE storage.objects o
     SET owner = NULL, owner_id = NULL
   WHERE o.bucket_id = 'exam-images'
     AND (o.owner = p_user_id OR o.owner_id = p_user_id::text)
     AND o.name NOT LIKE 'recall-%'
     AND private.question_has_image(o.name);

  -- storage.protect_delete forbids deleting objects in SQL: the caller removes
  -- these through the Storage API once this transaction has committed.
  RETURN QUERY
    SELECT o.bucket_id::text, o.name::text
      FROM storage.objects o
     WHERE o.owner = p_user_id
        OR o.owner_id = p_user_id::text
        OR (o.bucket_id = 'exam-images'
            AND o.name = ANY (v_private_image_keys)
            AND NOT private.question_has_image(o.name)
            -- Nor one that a card has, hidden or not.
            AND NOT EXISTS (
              SELECT 1 FROM public.recall_entries e
               WHERE e.kind IN ('question_image', 'solution_image') AND e.body = o.name)
            AND NOT EXISTS (SELECT 1 FROM public.recall_hidden_texts h WHERE h.body = o.name));
END;
$$;

-- The training screen shows the second image as well.
create or replace function api.load_session_questions(p_session_id uuid, p_from integer default null, p_count integer default 5)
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
        q.user_id, q.visibility, q.university_id, q.image_key, q.show_image_after_answer, q.solution_image_key,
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

-- As before, for either of the two: a trigger names the column if it is not image_key.
create or replace function public.guard_question_image_key()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if not row_security_active(tg_relid) then
    return new;
  end if;

  if not exists (
    select 1
    from storage.objects o
    where o.bucket_id = 'exam-images'
      and o.name = case when tg_argv[0] = 'solution_image_key' then new.solution_image_key else new.image_key end
  ) then
    raise exception 'A question can only use an image its editor can read'
      using errcode = '42501';
  end if;

  return new;
end;
$function$;

-- Whoever reads a file has a lock on the first and then asks the second. The other way
-- round, each could wait for the other.
lock table storage.objects, public.questions in access exclusive mode;

alter table public.questions add column solution_image_key text;
comment on column public.questions.image_key is
  'The name of a file in exam-images: the image of the question, or its only one. show_image_after_answer says when it is shown.';
comment on column public.questions.solution_image_key is
  'The name of a file in exam-images: a second image, which explains the right answer and is never shown before it. An only image is in image_key.';
create index idx_questions_solution_image_key on public.questions (solution_image_key)
  where solution_image_key is not null;
create trigger guard_question_solution_image_key_insert
  before insert on public.questions for each row
  when (new.solution_image_key <> '')
  execute function public.guard_question_image_key('solution_image_key');
create trigger guard_question_solution_image_key_update
  before update on public.questions for each row
  when (new.solution_image_key <> '' and new.solution_image_key is distinct from old.solution_image_key)
  execute function public.guard_question_image_key('solution_image_key');

create function private.question_has_image(p_name text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (select 1 from public.questions as q where q.image_key = p_name)
    or exists (select 1 from public.questions as q where q.solution_image_key = p_name);
$function$;
comment on function private.question_has_image(text) is
  'Whether any question has this file, also one the caller may not read: somebody can have the image of a shared question on a private one. For deciding whether the file may go, never whether somebody may see it.';
revoke execute on function private.question_has_image(text) from public, anon, authenticated, service_role;
-- A rule is checked with the rights of the caller. The API does not reach `private`.
grant execute on function private.question_has_image(text) to authenticated;

alter policy "Unser can see images 1cmuz8m_0" on storage.objects using (
  bucket_id = 'exam-images' and (
    owner_id = (select auth.uid())::text
    or exists (select 1 from public.questions as q where q.image_key = objects.name)
    -- Said twice for the planner: until it knows how few there are, it would read all questions.
    or exists (
      select 1 from public.questions as q
      where q.solution_image_key = objects.name and q.solution_image_key is not null
    )
  )
);
alter policy recall_images_delete on storage.objects using (
  bucket_id = 'exam-images' and name like 'recall-%' and exists (
    select 1 from public.recall_confirmations as c
    join public.recall_entries as e on e.id = c.entry_id
    where 'recall-' || c.entry_id = objects.name and c.user_id = (select auth.uid()) and e.confirmed_by = 0
      -- Without an owner before it is shown: it is being shown at this moment.
      and (objects.owner_id is not null or e.updated_at > e.created_at)
  )
  and not private.question_has_image(name)
);
