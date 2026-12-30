-- Uploads become jobs: the browser creates one, puts the file into private storage and may
-- be closed. The service that reads the file (the parser or OCR) comes for it, and leaves
-- behind what it has saved and what it has skipped. Nothing uses this yet: the app still
-- sends its files to the services directly. See "Uploads become jobs" in
-- docs/modernisation.md.
--
-- A constraint cannot be loosened later without a DROP. So the table holds only what must
-- always be true; which readers and states there are is decided in the functions, and
-- nothing else writes here.
--
-- As applied, but for one comment in private.create_upload (at the limit per day), which
-- reads differently in the live database until the function is replaced the next time.

set local lock_timeout = '3s';

create table public.uploads (
  id uuid not null,
  user_id uuid not null,
  reader text not null,
  filename text not null,
  file_sha256 text not null,
  visibility text not null,
  university_id uuid,
  exam_name text,
  exam_year text,
  exam_semester text,
  subject text,
  status text not null default 'waiting',
  attempts integer not null default 0,
  lease_until timestamptz,
  pages integer,
  pages_done integer,
  question_ids uuid[] not null default '{}',
  skipped jsonb not null default '[]',
  error text,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  constraint uploads_pkey primary key (id),
  constraint uploads_user_id_fkey foreign key (user_id)
    references public.profiles (id) on delete cascade,
  constraint uploads_university_id_fkey foreign key (university_id)
    references public.universities (id),
  -- The same rule as for the questions that will come out of it.
  constraint uploads_university_check check ((visibility = 'university') = (university_id is not null))
);
create index uploads_by_user on public.uploads (user_id, reader, started_at);
create index uploads_open on public.uploads (reader, created_at)
  where status in ('waiting', 'running');

comment on table public.uploads is
  'One row per uploaded file. The file is in the private bucket uploads, under the id, until it has been read.';
comment on column public.uploads.id is
  'Chosen by the browser, so that an upload which is sent twice is still one.';
comment on column public.uploads.reader is 'The service that reads it: parser (PDF, DOCX) or ocr (PDF, PNG, JPEG).';
comment on column public.uploads.file_sha256 is
  'As the browser has worked it out, in hex. It tells when somebody sends the same file again.';
comment on column public.uploads.status is
  'waiting (for the file or for the reader), running, done or failed.';
comment on column public.uploads.attempts is
  'How often a reader has taken it. A reader names the attempt it is, so one that comes back too late changes nothing.';
comment on column public.uploads.lease_until is
  'A running upload that is not heard of until then can be taken again.';
comment on column public.uploads.question_ids is
  'The questions saved from it, in the order of the document. One that is deleted later stays in the list.';
comment on column public.uploads.skipped is
  'What was found but not saved: [{"position": 12, "text": "how it begins", "reason": "why"}].';
comment on column public.uploads.error is 'Why it failed, in German, for the person who uploaded it.';

alter table public.uploads enable row level security;
create policy uploads_select on public.uploads
  for select to authenticated using (user_id = (select auth.uid()));

-- `public` hands every new table to the API roles. Users read what is theirs and write
-- through api.create_upload; the services write through the functions below.
revoke all on table public.uploads from public, anon, authenticated, service_role;
grant select on table public.uploads to authenticated;
grant select, update on table public.uploads to service_role;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'uploads', 'uploads', false, 52428800,
  array[
    'application/pdf',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'image/png',
    'image/jpeg'
  ]
);
-- One file per upload, only the own one and only until a reader has taken it. Nobody but
-- the services reads, replaces or deletes it.
create policy uploads_insert_own_file on storage.objects
  for insert to authenticated with check (
    bucket_id = 'uploads' and exists (
      select 1 from public.uploads as u
      where u.id::text = objects.name and u.user_id = (select auth.uid()) and u.status = 'waiting'
    )
  );

-- Definer, because users neither add rows themselves nor may ask who has premium.
create function private.create_upload(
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

create function api.create_upload(
  p_id uuid, p_reader text, p_filename text, p_file_sha256 text, p_visibility text,
  p_exam_name text default null, p_exam_year text default null,
  p_exam_semester text default null, p_subject text default null, p_again boolean default false
)
returns uuid
language sql
set search_path = ''
as $function$
  select private.create_upload(
    p_id, p_reader, p_filename, p_file_sha256, p_visibility,
    p_exam_name, p_exam_year, p_exam_semester, p_subject, p_again
  );
$function$;
comment on function api.create_upload(uuid, text, text, text, text, text, text, text, text, boolean) is
  'Announces an upload and says under which id: another one than given if this file is there already. If that one waits, the file follows, into the bucket uploads and under this id. Can be sent again.';

create function public.claim_upload(p_reader text, p_lease_seconds integer default 600)
returns setof public.uploads
language plpgsql
set search_path = ''
as $function$
declare
  v_id uuid;
begin
  -- Those nobody will come back to: the third attempt ended without a word, or the file
  -- is not there, because the tab was closed too early.
  update public.uploads as u
  set status = 'failed', finished_at = now(),
    error = case
      when u.attempts >= 3 then 'Die Datei konnte nicht gelesen werden.'
      else 'Die Datei ist nicht angekommen.'
    end
  where u.reader = p_reader
    and (
      (u.status = 'running' and u.lease_until < now())
      or (u.status = 'waiting' and u.created_at < now() - interval '1 hour')
    )
    and (
      u.attempts >= 3
      or not exists (
        select 1 from storage.objects as o where o.bucket_id = 'uploads' and o.name = u.id::text
      )
    );

  -- One at a time per person, and first whoever has waited longest for a turn: nobody
  -- stands behind a hundred files of somebody else.
  select u.id into v_id
  from public.uploads as u
  where u.reader = p_reader
    and (u.status = 'waiting' or (u.status = 'running' and u.lease_until < now()))
    and exists (
      select 1 from storage.objects as o where o.bucket_id = 'uploads' and o.name = u.id::text
    )
    and not exists (
      select 1 from public.uploads as r
      where r.user_id = u.user_id and r.reader = u.reader and r.status = 'running' and r.lease_until >= now()
    )
  order by (
    select max(t.started_at) from public.uploads as t
    where t.user_id = u.user_id and t.reader = u.reader
  ) nulls first, u.created_at
  limit 1
  for update of u skip locked;

  return query
    update public.uploads as u
    set status = 'running', attempts = u.attempts + 1, started_at = now(),
      pages = null, pages_done = null,
      lease_until = now() + make_interval(secs => greatest(60, least(3600, p_lease_seconds)))
    where u.id = v_id
    returning u.*;
end;
$function$;
comment on function public.claim_upload(text, integer) is
  'Hands a reader the next upload whose file is there, or nothing. Call it again and again.';

create function public.report_upload(
  p_id uuid, p_attempt integer, p_pages_done integer default null, p_pages integer default null,
  p_lease_seconds integer default 600
)
returns boolean
language plpgsql
set search_path = ''
as $function$
begin
  update public.uploads as u
  set pages_done = p_pages_done, pages = p_pages,
    lease_until = now() + make_interval(secs => greatest(60, least(3600, p_lease_seconds)))
  where u.id = p_id and u.status = 'running' and u.attempts = p_attempt
    -- Not for ever: a service can hang and still report.
    and u.started_at > now() - interval '2 hours';
  return found;
end;
$function$;
comment on function public.report_upload(uuid, integer, integer, integer, integer) is
  'Says how far the reader is, and that it is still at it. False: the upload is not its own any more, stop.';

create function public.finish_upload(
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
    user_id, filename, visibility, university_id, exam_name, exam_year, exam_semester
  )
  select
    q.id, q.question, coalesce(q.option_a, ''), coalesce(q.option_b, ''), coalesce(q.option_c, ''),
    coalesce(q.option_d, ''), coalesce(q.option_e, ''), coalesce(q.correct_answer, ''),
    coalesce(nullif(q.subject, ''), v_upload.subject, ''),
    q.comment, q.image_key, q.question_case, q.question_exam_number, q.case_text,
    v_upload.user_id, v_upload.filename, v_upload.visibility, v_upload.university_id,
    v_upload.exam_name, v_upload.exam_year, v_upload.exam_semester
  from jsonb_to_recordset(p_questions) as q (
    id uuid, question text, option_a text, option_b text, option_c text, option_d text,
    option_e text, correct_answer text, subject text, comment text, image_key text,
    question_case integer, question_exam_number integer, case_text text
  );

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
comment on function public.finish_upload(uuid, integer, jsonb, jsonb) is
  'Saves the questions a reader has found and closes the upload. Each question has the names of the columns and an id the reader has chosen; whose it is and who sees it comes from the upload. False: the upload is not its own any more, nothing was saved. Can be sent again.';

create function public.fail_upload(p_id uuid, p_attempt integer, p_error text)
returns boolean
language plpgsql
set search_path = ''
as $function$
begin
  update public.uploads as u
  set status = 'failed', finished_at = now(), error = left(p_error, 500)
  where u.id = p_id and u.status = 'running' and u.attempts = p_attempt;
  return found;
end;
$function$;
comment on function public.fail_upload(uuid, integer, text) is
  'Closes an upload that cannot be read, however often it is tried. After anything else a reader just lets go: the upload is handed out again, three times in all.';

create function public.list_upload_leftovers()
returns setof text
language sql
stable
set search_path = ''
as $function$
  select o.name from storage.objects as o
  where o.bucket_id = 'uploads' and not exists (
    select 1 from public.uploads as u where u.id::text = o.name and u.status in ('waiting', 'running')
  )
  order by o.created_at
  limit 1000;
$function$;
comment on function public.list_upload_leftovers() is
  'Files nobody will read any more. SQL cannot delete them, a service does it through the Storage API.';

revoke execute on function
  private.create_upload(uuid, text, text, text, text, text, text, text, text, boolean),
  api.create_upload(uuid, text, text, text, text, text, text, text, text, boolean),
  public.claim_upload(text, integer),
  public.report_upload(uuid, integer, integer, integer, integer),
  public.finish_upload(uuid, integer, jsonb, jsonb),
  public.fail_upload(uuid, integer, text),
  public.list_upload_leftovers()
  from public, anon, authenticated, service_role;
grant execute on function
  private.create_upload(uuid, text, text, text, text, text, text, text, text, boolean),
  api.create_upload(uuid, text, text, text, text, text, text, text, text, boolean)
  to authenticated;
grant execute on function
  public.claim_upload(text, integer),
  public.report_upload(uuid, integer, integer, integer, integer),
  public.finish_upload(uuid, integer, jsonb, jsonb),
  public.fail_upload(uuid, integer, text),
  public.list_upload_leftovers()
  to service_role;
