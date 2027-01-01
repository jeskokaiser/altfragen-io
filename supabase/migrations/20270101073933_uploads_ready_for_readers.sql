-- What uploads as jobs still need before the services use them: claim_upload stays quick
-- with thousands waiting and gives one person one upload also when called twice at the same
-- moment, a report without pages keeps the progress, and the questions of an upload keep
-- the order of the document. Nothing calls these functions yet. See "Uploads become jobs"
-- in docs/modernisation.md.

set local lock_timeout = '3s';

create or replace function public.claim_upload(p_reader text, p_lease_seconds integer default 600)
returns setof public.uploads
language plpgsql
set search_path = ''
as $function$
declare
  v_next uuid;
  v_id uuid;
begin
  -- One call after the other: each statement below sees what the call before has handed out.
  perform pg_advisory_xact_lock(hashtextextended('claim_upload/' || p_reader, 0));

  -- Which files are there is asked with "in", here and below: that reads the list once. With
  -- "exists" or a join the planner may go through all files for each upload, as long as it
  -- has no statistics about them.

  -- Those nobody will come back to: the third attempt ended without a word, or the file
  -- is not there, because the tab was closed too early. A row that is locked is left for the
  -- next call: to wait here could be a deadlock with delete_user_account.
  with lost as materialized (
    select u.id
    from public.uploads as u
    where u.reader = p_reader
      and (
        (u.status = 'running' and u.lease_until < now())
        or (u.status = 'waiting' and u.created_at < now() - interval '1 hour')
      )
      and (
        u.attempts >= 3
        or u.id::text not in (
          select o.name from storage.objects as o where o.bucket_id = 'uploads' and o.name is not null
        )
      )
    for update of u skip locked
  )
  update public.uploads as u
  set status = 'failed', finished_at = now(),
    error = case
      when u.attempts >= 3 then 'Die Datei konnte nicht gelesen werden.'
      else 'Die Datei ist nicht angekommen.'
    end
  from lost
  where u.id = lost.id;

  -- One at a time per person, and first whoever has waited longest for a turn: nobody
  -- stands behind a hundred files of somebody else. So this lists one upload per person. One
  -- that has been left behind goes before those that wait: its reader may still come back,
  -- and then the person would have two.
  for v_next in
    select (
      array_agg(u.id order by u.status = 'running' desc, u.created_at) filter (
        where u.status = 'running'
          or u.id::text in (select o.name from storage.objects as o where o.bucket_id = 'uploads')
      )
    )[1]
    from public.uploads as u
    where u.reader = p_reader and u.status in ('waiting', 'running')
    group by u.user_id
    having bool_and(u.status = 'waiting' or u.lease_until < now())
    order by (
      select max(t.started_at) from public.uploads as t
      where t.user_id = u.user_id and t.reader = p_reader
    ) nulls first, min(u.created_at)
  loop
    -- No file yet, or the row is locked or has just changed: on to the next person.
    select u.id into v_id
    from public.uploads as u
    where u.id = v_next and u.attempts < 3
      and (u.status = 'waiting' or (u.status = 'running' and u.lease_until < now()))
    for update skip locked;
    exit when found;
  end loop;

  return query
    update public.uploads as u
    set status = 'running', attempts = u.attempts + 1, started_at = now(),
      pages = null, pages_done = null,
      lease_until = now() + make_interval(secs => greatest(60, least(3600, p_lease_seconds)))
    where u.id = v_id
    returning u.*;
end;
$function$;

create or replace function public.report_upload(
  p_id uuid, p_attempt integer, p_pages_done integer default null, p_pages integer default null,
  p_lease_seconds integer default 600
)
returns boolean
language plpgsql
set search_path = ''
as $function$
begin
  update public.uploads as u
  set pages_done = coalesce(p_pages_done, u.pages_done), pages = coalesce(p_pages, u.pages),
    lease_until = now() + make_interval(secs => greatest(60, least(3600, p_lease_seconds)))
  where u.id = p_id and u.status = 'running' and u.attempts = p_attempt
    -- Not for ever: a service can hang and still report.
    and u.started_at > now() - interval '2 hours';
  return found;
end;
$function$;

create or replace function public.finish_upload(
  p_id uuid, p_attempt integer, p_questions jsonb, p_skipped jsonb default '[]'
)
returns boolean
language plpgsql
set search_path = ''
as $function$
declare
  v_upload public.uploads;
begin
  if jsonb_typeof(p_questions) is distinct from 'array' or jsonb_typeof(p_skipped) is distinct from 'array' then
    raise exception 'finish_upload: needs a list of questions and one of what was skipped, even if empty'
      using errcode = '22023';
  end if;

  select u.* into v_upload from public.uploads as u where u.id = p_id;
  if not found or v_upload.attempts is distinct from p_attempt
    or v_upload.status not in ('running', 'done') then
    return false;
  end if;
  -- The answer to the first call got lost.
  if v_upload.status = 'done' then
    return true;
  end if;

  -- All of them or none, together with the result: what has been read twice is saved once.
  -- The upload comes last, because delete_user_account takes its locks in this order.
  insert into public.questions (
    id, question, option_a, option_b, option_c, option_d, option_e, correct_answer, subject,
    comment, image_key, question_case, question_exam_number, case_text,
    user_id, filename, visibility, university_id, exam_name, exam_year, exam_semester, created_at
  )
  select
    q.id, q.question, coalesce(q.option_a, ''), coalesce(q.option_b, ''), coalesce(q.option_c, ''),
    coalesce(q.option_d, ''), coalesce(q.option_e, ''), coalesce(q.correct_answer, ''),
    coalesce(nullif(q.subject, ''), v_upload.subject, ''),
    q.comment, q.image_key, q.question_case, q.question_exam_number, q.case_text,
    v_upload.user_id, v_upload.filename, v_upload.visibility, v_upload.university_id,
    v_upload.exam_name, v_upload.exam_year, v_upload.exam_semester,
    -- In the order of the document, a microsecond apart and none in the future.
    now() - (jsonb_array_length(p_questions) - q.ordinality) * interval '1 microsecond'
  from rows from (jsonb_to_recordset(p_questions) as (
    id uuid, question text, option_a text, option_b text, option_c text, option_d text,
    option_e text, correct_answer text, subject text, comment text, image_key text,
    question_case integer, question_exam_number integer, case_text text
  )) with ordinality as q;

  update public.uploads as u
  set status = 'done', finished_at = now(), skipped = p_skipped,
    question_ids = array(
      select (e.question ->> 'id')::uuid
      from jsonb_array_elements(p_questions) with ordinality as e (question, place)
      order by e.place
    )
  where u.id = p_id and u.status = 'running' and u.attempts = p_attempt;
  if not found then
    -- Overtaken while saving. An error, because it takes the questions back.
    raise exception 'finish_upload: this attempt is over' using errcode = 'PT409';
  end if;
  return true;
end;
$function$;

-- As before, but for the comment at the limit per day: it now reads like the file of
-- create_uploads.
create or replace function private.create_upload(
  p_id uuid, p_reader text, p_filename text, p_file_sha256 text, p_visibility text,
  p_exam_name text, p_exam_year text, p_exam_semester text, p_subject text, p_again boolean
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_exam_name constant text := nullif(btrim(p_exam_name), '');
  v_exam_year constant text := nullif(btrim(p_exam_year), '');
  v_exam_semester constant text := nullif(btrim(p_exam_semester), '');
  v_subject constant text := nullif(btrim(p_subject), '');
  v_university_id uuid;
  v_id uuid;
begin
  -- The lock lets the uploads of one person arrive one by one, so that the same file and
  -- the limit below are seen. The university stays null without a confirmed address.
  select case when p.is_email_verified then p.university_id end into v_university_id
  from public.profiles as p where p.id = v_user_id
  for no key update;
  if not found then
    raise exception 'create_upload: needs a login and a profile' using errcode = '42501';
  end if;

  -- Sent before: fine, wherever it stands by now.
  if exists (select 1 from public.uploads as u where u.id = p_id and u.user_id = v_user_id) then
    return p_id;
  end if;

  if p_id is null or p_again is null
    or p_filename is null or length(p_filename) > 255
    or p_file_sha256 is null or p_file_sha256 !~ '^[0-9a-f]{64}$'
    or p_reader is null or p_reader not in ('parser', 'ocr')
    or p_filename !~* (case p_reader when 'ocr' then '\.(pdf|png|jpe?g)$' else '\.(pdf|docx)$' end)
    or p_visibility is null or p_visibility not in ('private', 'university', 'public')
    or length(v_exam_name) > 200 or length(v_subject) > 200
    or v_exam_year !~ '^[0-9]{4}$' or v_exam_semester not in ('WS', 'SS') then
    raise exception 'create_upload: needs an id, a reader, a file it can read, its hash, who may see the questions, and a year and semester like 2026 and WS if any'
      using errcode = '22023';
  end if;
  -- The rule of the insert policy on public.questions.
  if p_visibility <> 'private' and v_university_id is null then
    raise exception 'create_upload: sharing needs a university and a confirmed email in the profile'
      using errcode = '42501';
  end if;
  if p_visibility <> 'university' then
    v_university_id := null;
  end if;
  if p_reader = 'ocr' and not public.is_premium_user(v_user_id) then
    raise exception 'create_upload: ocr is for premium users' using errcode = '42501';
  end if;

  -- The same file under a new id: whoever closed the tab may not know that it worked. One
  -- that still waits takes over what has been typed now, maybe corrected.
  update public.uploads as u
  set filename = p_filename, visibility = p_visibility, university_id = v_university_id,
    exam_name = v_exam_name, exam_year = v_exam_year, exam_semester = v_exam_semester,
    subject = v_subject, created_at = now()
  where u.user_id = v_user_id and u.reader = p_reader and u.file_sha256 = p_file_sha256
    and u.status = 'waiting'
  returning u.id into v_id;
  -- One that is being read is not read twice, and one that has been only on request, or
  -- when none of its questions is left.
  if v_id is null then
    select u.id into v_id
    from public.uploads as u
    where u.user_id = v_user_id and u.reader = p_reader and u.file_sha256 = p_file_sha256
      and (u.status = 'running' or (u.status = 'done' and not p_again
        and exists (select 1 from public.questions as q where q.id = any (u.question_ids))))
    order by u.status = 'running' desc, u.created_at desc
    limit 1;
  end if;
  if v_id is not null then
    return v_id;
  end if;

  -- Bounds what one person can put into storage. Far above what anybody needs.
  if (
    select count(*) from public.uploads as u
    where u.user_id = v_user_id and u.created_at > now() - interval '1 day'
  ) >= 300 then
    raise exception 'create_upload: too many uploads in one day' using errcode = 'PT429';
  end if;

  insert into public.uploads (
    id, user_id, reader, filename, file_sha256, visibility, university_id,
    exam_name, exam_year, exam_semester, subject
  )
  values (
    p_id, v_user_id, p_reader, p_filename, p_file_sha256, p_visibility, v_university_id,
    v_exam_name, v_exam_year, v_exam_semester, v_subject
  );
  return p_id;
end;
$function$;
