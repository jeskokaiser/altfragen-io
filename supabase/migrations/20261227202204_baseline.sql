-- The live database as of 2026-12-28, in one file: everything the 28 migrations
-- before this repository kept any left behind, and what was made by hand in the
-- dashboard. It carries the version of the last of them, so the live project
-- counts it as applied and it never runs there. See supabase/README.md.
--
-- Not in here: cron jobs (supabase/cron.sql), Vault secrets, every row of data,
-- the `backup` schema's tables, and two storage policies for a role no client
-- uses.

create extension if not exists pg_trgm with schema extensions;
create extension if not exists unaccent with schema extensions;
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- Copies of rows a migration overwrites or deletes go here, out of reach of
-- the API roles.
create schema if not exists backup;

-- What a new object in `public` gets by itself. Spelled out because newer
-- Supabase projects start with narrower defaults than the live one.
alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant select, insert, update, delete, truncate, references, trigger on tables
  to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant usage, select, update on sequences to anon, authenticated, service_role;
alter default privileges for role postgres in schema public
  grant execute on functions to anon, authenticated, service_role;

-- Some old functions name tables that no longer exist, so their bodies cannot
-- be checked. All names below are qualified.
set check_function_bodies = off;
set search_path = '';

-- TYPE: app_role

CREATE TYPE public.app_role AS ENUM (
    'admin',
    'moderator',
    'user'
);

-- TYPE: exam_cohort_stats

CREATE TYPE public.exam_cohort_stats AS (
	mean_score numeric,
	stddev_score numeric,
	sample_size integer,
	user_score numeric,
	user_percentile numeric,
	user_answered integer,
	user_correct integer,
	user_answered_percentile numeric,
	user_accuracy_percentile numeric,
	cohort_answered_mean numeric,
	cohort_answered_median numeric,
	cohort_answered_p80 numeric,
	cohort_accuracy_mean numeric,
	cohort_accuracy_median numeric,
	p0 numeric,
	score_distribution jsonb,
	answered_distribution jsonb,
	accuracy_distribution jsonb
);

SET default_tablespace = '';

SET default_table_access_method = heap;

-- TABLE: ai_commentary_job_queue

CREATE TABLE public.ai_commentary_job_queue (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    question_id uuid NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    target_level text DEFAULT 'full'::text NOT NULL,
    claimed_by text,
    claimed_at timestamp with time zone,
    lease_expires_at timestamp with time zone,
    attempts integer DEFAULT 0 NOT NULL,
    last_error text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_commentary_job_queue_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text, 'dead'::text, 'blocked'::text]))),
    CONSTRAINT ai_commentary_job_queue_target_level_check CHECK ((target_level = ANY (ARRAY['full'::text, 'partial'::text])))
);

-- FUNCTION: ai_commentary_claim_next_batch(integer, text, integer)

CREATE FUNCTION public.ai_commentary_claim_next_batch(batch_size integer, worker_id text, lease_seconds integer DEFAULT 900) RETURNS SETOF public.ai_commentary_job_queue
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if batch_size is null or batch_size <= 0 then
    raise exception 'batch_size must be > 0';
  end if;
  if worker_id is null or length(worker_id) = 0 then
    raise exception 'worker_id is required';
  end if;

  -- Priority questions that already have comments are 'completed' or 'failed';
  -- the backend only takes 'pending' ones. Reopen the next batch of them.
  with nxt as (
    select po.question_id
    from public.ai_commentary_priority_open po
    join public.questions q on q.id = po.question_id
    where q.ai_commentary_status <> 'processing'
    order by po.rank
    limit batch_size
  )
  update public.questions q
  set ai_commentary_status = 'pending'
  from nxt
  where q.id = nxt.question_id
    and q.ai_commentary_status in ('completed', 'failed');

  -- Partly commented private questions get their full commentary when quota is free.
  with partial_only as (
    select q.id, q.user_id, s.last_partial_processed_at
    from public.ai_commentary_state s
    join public.questions q on q.id = s.question_id
    where s.last_partial_processed_at is not null
      and s.last_full_processed_at is null
      and q.visibility = 'private'
      and q.ai_commentary_status = 'completed'
  ),
  owners as materialized (
    select o.user_id,
      100 + greatest(0, public.ai_private_credits_remaining(o.user_id))
        - public.ai_private_full_used_30d(o.user_id)
        - (select count(*) from public.questions w
           where w.user_id = o.user_id
             and w.visibility = 'private'
             and w.ai_commentary_status = 'pending') as free_slots
    from (select distinct user_id from partial_only) o
    where public.is_premium_user(o.user_id) is true
  ),
  nxt as (
    select p.id, o.free_slots,
      row_number() over (
        partition by p.user_id order by p.last_partial_processed_at, p.id
      ) as rn
    from partial_only p
    join owners o on o.user_id = p.user_id
  )
  update public.questions q
  set ai_commentary_status = 'pending'
  from nxt
  where q.id = nxt.id
    and nxt.rn <= nxt.free_slots
    and q.ai_commentary_status = 'completed';

  return query
  with
  premium_users as (
    select p.id as user_id
    from public.profiles p
    where public.is_premium_user(p.id) is true
  ),
  premium_quota as (
    select
      pu.user_id,
      public.ai_private_full_used_30d(pu.user_id) as full_used_30d,
      greatest(0, public.ai_private_credits_remaining(pu.user_id)) as credits_remaining
    from premium_users pu
  ),
  fairness_gate as (
    select not exists (
      select 1
      from premium_quota pq
      where
        (pq.full_used_30d < (100 + pq.credits_remaining))
        and exists (
          select 1
          from public.questions q
          left join public.ai_commentary_state s on s.question_id = q.id
          where q.user_id = pq.user_id
            and q.visibility = 'private'
            and q.ai_commentary_status = 'pending'
            and (
              s.last_full_processed_at is null
              or (s.last_full_content_hash is distinct from public.ai_question_content_hash(q.id))
            )
        )
    ) as allow_overflow_partial
  ),
  candidates as (
    select po.question_id, 'full'::text as target_level, 0 as tier, po.rank as prio,
           null::timestamptz as order_ts
    from public.ai_commentary_priority_open po
    union all
    select q.id as question_id, 'full'::text as target_level, 1 as tier, 0 as prio, q.created_at as order_ts
    from public.questions q
    left join public.ai_commentary_state s on s.question_id = q.id
    where q.visibility = 'university'
      and coalesce(s.last_full_processed_at, q.ai_commentary_processed_at) is null
    union all
    select q.id as question_id, 'full'::text as target_level, 2 as tier, 0 as prio, q.updated_at::timestamptz as order_ts
    from public.questions q
    left join public.ai_commentary_state s on s.question_id = q.id
    where q.visibility = 'university'
      and coalesce(s.last_full_processed_at, q.ai_commentary_processed_at) is not null
      and q.updated_at::timestamptz > coalesce(s.last_full_processed_at, q.ai_commentary_processed_at)
    union all
    select q.id as question_id, 'full'::text as target_level, 3 as tier, 0 as prio,
           coalesce(s.last_partial_processed_at, q.created_at) as order_ts
    from public.questions q
    join premium_quota pq on pq.user_id = q.user_id
    left join public.ai_commentary_state s on s.question_id = q.id
    where q.visibility = 'private'
      and public.is_premium_user(q.user_id) is true
      and s.last_partial_processed_at is not null
      and (
        s.last_full_processed_at is null
        or (s.last_full_content_hash is distinct from public.ai_question_content_hash(q.id))
      )
      and pq.full_used_30d < (100 + pq.credits_remaining)
    union all
    select q.id as question_id, 'full'::text as target_level, 4 as tier, 0 as prio, q.created_at as order_ts
    from public.questions q
    join premium_quota pq on pq.user_id = q.user_id
    left join public.ai_commentary_state s on s.question_id = q.id
    where q.visibility = 'private'
      and public.is_premium_user(q.user_id) is true
      and (
        s.last_full_processed_at is null
        or (s.last_full_content_hash is distinct from public.ai_question_content_hash(q.id))
      )
      and pq.full_used_30d < (100 + pq.credits_remaining)
    union all
    select q.id as question_id, 'partial'::text as target_level, 5 as tier, 0 as prio, q.created_at as order_ts
    from public.questions q
    join premium_quota pq on pq.user_id = q.user_id
    left join public.ai_commentary_state s on s.question_id = q.id
    cross join fairness_gate fg
    where q.visibility = 'private'
      and public.is_premium_user(q.user_id) is true
      and fg.allow_overflow_partial is true
      and (
        s.last_partial_processed_at is null
        or (s.last_partial_content_hash is distinct from public.ai_question_content_hash(q.id))
      )
      and pq.full_used_30d >= (100 + pq.credits_remaining)
  ),
  ranked as (
    select
      c.*,
      row_number() over (partition by c.question_id order by c.tier asc, c.prio asc, c.order_ts asc) as rn
    from candidates c
    join public.questions q on q.id = c.question_id
    where q.ai_commentary_status = 'pending'
      -- A job still under lease must not take a slot in the batch limit below.
      and not exists (
        select 1 from public.ai_commentary_job_queue jq
        where jq.question_id = c.question_id and jq.status = 'processing'
      )
  ),
  ordered as (
    select r.question_id, r.target_level, r.tier, r.prio, r.order_ts
    from ranked r
    where r.rn = 1
    order by r.tier asc, r.prio asc, r.order_ts asc
    limit batch_size
  ),
  inserted as (
    insert into public.ai_commentary_job_queue (question_id, target_level, status, updated_at)
    select o.question_id, o.target_level, 'pending', now()
    from ordered o
    where not exists (
      select 1 from public.ai_commentary_job_queue jq where jq.question_id = o.question_id
    )
    returning question_id
  ),
  requeued as (
    update public.ai_commentary_job_queue jq
    set target_level = o.target_level, status = 'pending', updated_at = now()
    from ordered o
    where jq.question_id = o.question_id
      and jq.status in ('completed','failed','dead','blocked')
    returning jq.id
  ),
  adjusted as (
    update public.ai_commentary_job_queue jq
    set target_level = o.target_level, updated_at = now()
    from ordered o
    where jq.question_id = o.question_id
      and jq.status not in ('completed','failed','dead','blocked')
    returning jq.id
  ),
  to_claim as (
    select jq.*, o.tier, o.prio, o.order_ts
    from public.ai_commentary_job_queue jq
    join ordered o on o.question_id = jq.question_id
    where jq.status = 'pending'
    order by o.tier asc, o.prio asc, o.order_ts asc
    for update skip locked
    limit batch_size
  ),
  claimed as (
    update public.ai_commentary_job_queue jq
    set
      status = 'processing',
      claimed_by = worker_id,
      claimed_at = now(),
      lease_expires_at = now() + make_interval(secs => lease_seconds),
      attempts = jq.attempts + 1,
      updated_at = now()
    from to_claim tc
    where jq.id = tc.id
    returning jq.*
  )
  select * from claimed;

  -- Count claims per priority entry, so a question that keeps failing drops out after 3.
  update public.ai_commentary_priority p
  set attempts = p.attempts + 1,
      last_claimed_at = now()
  from public.ai_commentary_job_queue jq
  where jq.question_id = p.question_id
    and jq.claimed_by = worker_id
    and jq.claimed_at = now();
end;
$$;

-- FUNCTION: ai_private_credits_remaining(uuid)

CREATE FUNCTION public.ai_private_credits_remaining(p_user_id uuid) RETURNS integer
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and (auth.uid() is null or p_user_id is distinct from auth.uid()) then
    raise exception 'ai_private_credits_remaining: a user may only read their own credits'
      using errcode = '42501';
  end if;

  return (
    select coalesce(sum(l.credits_delta), 0)
    from public.ai_private_credits_ledger l
    where l.user_id = p_user_id
  );
end;
$$;

-- FUNCTION: ai_private_full_used_30d(uuid)

CREATE FUNCTION public.ai_private_full_used_30d(p_user_id uuid) RETURNS integer
    LANGUAGE plpgsql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and (auth.uid() is null or p_user_id is distinct from auth.uid()) then
    raise exception 'ai_private_full_used_30d: a user may only read their own usage'
      using errcode = '42501';
  end if;

  return (
    -- Count completed full-process entries in the ledger (source of truth)
    (select count(*)::int
     from public.ai_private_quota_ledger l
     where l.user_id = p_user_id
       and l.kind = 'full'
       and l.event_ts >= now() - interval '30 days')
    +
    -- Count in-flight (processing) private questions with full target level
    -- that are NOT yet in the ledger. This prevents the race condition where
    -- multiple batches are claimed before any complete.
    (select count(*)::int
     from public.ai_commentary_job_queue jq
     join public.questions q on q.id = jq.question_id
     where q.user_id = p_user_id
       and q.visibility = 'private'
       and jq.target_level = 'full'
       and jq.status = 'processing')
  );
end;
$$;

-- FUNCTION: ai_question_content_hash(uuid)

CREATE FUNCTION public.ai_question_content_hash(p_question_id uuid) RETURNS text
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select md5(
    coalesce(q.question,'') || '||' ||
    coalesce(q.option_a,'') || '||' ||
    coalesce(q.option_b,'') || '||' ||
    coalesce(q.option_c,'') || '||' ||
    coalesce(q.option_d,'') || '||' ||
    coalesce(q.option_e,'') || '||' ||
    coalesce(q.correct_answer,'') || '||' ||
    coalesce(q.comment,'') || '||' ||
    coalesce(q.image_key,'')
  )
  from public.questions q
  where q.id = p_question_id;
$$;

-- FUNCTION: check_user_university_match(uuid, uuid)

CREATE FUNCTION public.check_user_university_match(user_uuid uuid, university_uuid uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.profiles
    WHERE id = user_uuid 
    AND university_id = university_uuid
  );
$$;

-- FUNCTION: delete_user_account(uuid)

CREATE FUNCTION public.delete_user_account(p_user_id uuid) RETURNS TABLE(bucket_id text, object_name text)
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
  UPDATE storage.objects o
     SET owner = NULL, owner_id = NULL
   WHERE o.bucket_id = 'exam-images'
     AND (o.owner = p_user_id OR o.owner_id = p_user_id::text)
     AND EXISTS (SELECT 1 FROM public.questions q WHERE q.image_key = o.name);

  -- storage.protect_delete forbids deleting objects in SQL: the caller removes
  -- these through the Storage API once this transaction has committed.
  RETURN QUERY
    SELECT o.bucket_id::text, o.name::text
      FROM storage.objects o
     WHERE o.owner = p_user_id
        OR o.owner_id = p_user_id::text
        OR (o.bucket_id = 'exam-images'
            AND o.name = ANY (v_private_image_keys)
            AND NOT EXISTS (SELECT 1 FROM public.questions q WHERE q.image_key = o.name));
END;
$$;

-- FUNCTION: exam_recon_assign_tasks(uuid, text)

CREATE FUNCTION public.exam_recon_assign_tasks(p_workspace_id uuid, p_seed text DEFAULT NULL::text) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
declare
  run_id uuid := gen_random_uuid();
  seed text := coalesce(p_seed, p_workspace_id::text);
  n int;
  s int;
  base int;
  extra int;
begin
  -- Ensure there is a task row for every slot in the workspace.
  insert into public.exam_recon_assignment_tasks (workspace_id, slot_id, status, created_at, updated_at)
  select p_workspace_id, vs.id, 'unassigned', now(), now()
  from public.exam_recon_variant_slots vs
  join public.exam_recon_variants v on v.id = vs.variant_id
  where v.workspace_id = p_workspace_id
  on conflict (slot_id) do nothing;

  -- Count assignable tasks.
  select count(*) into n
  from public.exam_recon_assignment_tasks t
  where t.workspace_id = p_workspace_id
    and t.status in ('unassigned', 'stale');

  -- Active students (or moderators acting as contributors if role = student).
  select count(*) into s
  from public.exam_recon_memberships m
  where m.workspace_id = p_workspace_id
    and m.active = true
    and m.role = 'student';

  if n = 0 or s = 0 then
    return run_id;
  end if;

  -- Balanced distribution (difference max/min <= 1).
  base := n / s;
  extra := n % s;

  with
  users as (
    select
      m.user_id,
      row_number() over (
        order by encode(digest(seed || ':' || m.user_id::text, 'sha256'), 'hex')
      ) as u_rank
    from public.exam_recon_memberships m
    where m.workspace_id = p_workspace_id
      and m.active = true
      and m.role = 'student'
  ),
  tasks as (
    select
      t.id as task_id,
      t.slot_id,
      row_number() over (
        order by encode(digest(seed || ':' || t.slot_id::text, 'sha256'), 'hex')
      ) as t_rank
    from public.exam_recon_assignment_tasks t
    where t.workspace_id = p_workspace_id
      and t.status in ('unassigned', 'stale')
  ),
  user_capacity as (
    select
      u.user_id,
      u.u_rank,
      (base + case when u.u_rank <= extra then 1 else 0 end) as cap,
      (select coalesce(sum(base + case when uu.u_rank <= extra then 1 else 0 end), 0)
         from users uu
         where uu.u_rank < u.u_rank) as cap_prefix
    from users u
  ),
  assignment as (
    -- Map task ranks to the user whose cumulative capacity range contains the rank.
    select
      t.task_id,
      t.slot_id,
      uc.user_id
    from tasks t
    join user_capacity uc
      on t.t_rank > uc.cap_prefix
     and t.t_rank <= (uc.cap_prefix + uc.cap)
  )
  update public.exam_recon_assignment_tasks t
     set assigned_to = a.user_id,
         status = 'assigned',
         assigned_at = now(),
         algorithm_run_id = run_id,
         updated_at = now()
    from assignment a
   where t.id = a.task_id;

  -- Reflect assignment on slots that are still unassigned.
  update public.exam_recon_variant_slots vs
     set status = 'assigned',
         updated_at = now()
    from public.exam_recon_assignment_tasks t
    join public.exam_recon_variants v on v.id = vs.variant_id
   where v.workspace_id = p_workspace_id
     and t.slot_id = vs.id
     and vs.status = 'unassigned'
     and t.status = 'assigned';

  return run_id;
end;
$$;

-- FUNCTION: exam_recon_create_split_canonical(uuid, uuid)

CREATE FUNCTION public.exam_recon_create_split_canonical(p_from uuid, p_created_by uuid DEFAULT NULL::uuid) RETURNS uuid
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'auth', 'extensions'
    AS $$
declare
  ws_id uuid;
  new_id uuid := gen_random_uuid();
  actor uuid := coalesce(p_created_by, auth.uid());
begin
  select workspace_id into ws_id from public.exam_recon_canonical_questions where id = p_from;
  if ws_id is null then
    raise exception 'canonical not found';
  end if;
  if not public.exam_recon_is_moderator(ws_id) then
    raise exception 'not authorized';
  end if;

  insert into public.exam_recon_canonical_questions (id, workspace_id, question_type, created_by)
  values (new_id, ws_id, 'unknown', actor);

  insert into public.exam_recon_question_drafts (canonical_question_id, content, revision, last_edited_by)
  values (new_id, '{}'::jsonb, 0, actor);

  insert into public.exam_recon_events (workspace_id, actor_user_id, entity_type, entity_id, event_type, payload)
  values (ws_id, auth.uid(), 'canonical_question', new_id, 'canonical_split_created', jsonb_build_object('from', p_from, 'new', new_id));

  return new_id;
end;
$$;

-- FUNCTION: exam_recon_find_similar_canonicals(uuid, uuid, real, integer)

CREATE FUNCTION public.exam_recon_find_similar_canonicals(p_workspace_id uuid, p_canonical_id uuid, p_threshold real DEFAULT 0.70, p_limit integer DEFAULT 10) RETURNS TABLE(candidate_id uuid, similarity real, normalized_prompt text, prompt_hash text)
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'extensions'
    AS $$
  with base as (
    select cq.normalized_prompt as base_prompt
    from public.exam_recon_canonical_questions cq
    where cq.id = p_canonical_id
      and cq.workspace_id = p_workspace_id
  ),
  candidates as (
    select
      cq.id as candidate_id,
      similarity(cq.normalized_prompt, (select base_prompt from base)) as similarity,
      cq.normalized_prompt,
      cq.prompt_hash
    from public.exam_recon_canonical_questions cq
    where cq.workspace_id = p_workspace_id
      and cq.id <> p_canonical_id
      and cq.superseded_by is null
  )
  select *
  from candidates
  where similarity >= p_threshold
  order by similarity desc
  limit p_limit;
$$;

-- FUNCTION: exam_recon_is_member(uuid)

CREATE FUNCTION public.exam_recon_is_member(p_workspace_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- Early return if no authenticated user
  SELECT CASE 
    WHEN auth.uid() IS NULL THEN false
    ELSE (
      select exists (
        select 1
        from public.exam_recon_memberships m
        where m.workspace_id = p_workspace_id
          and m.user_id = auth.uid()
          and m.active = true
      )
    )
  END;
$$;

-- FUNCTION: exam_recon_is_moderator(uuid)

CREATE FUNCTION public.exam_recon_is_moderator(p_workspace_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- Early return if no authenticated user
  SELECT CASE 
    WHEN auth.uid() IS NULL THEN false
    ELSE (
      select public.is_admin()
         or exists (
           select 1
           from public.exam_recon_memberships m
           where m.workspace_id = p_workspace_id
             and m.user_id = auth.uid()
             and m.role = 'moderator'
             and m.active = true
         )
    )
  END;
$$;

-- FUNCTION: exam_recon_mark_stale_tasks(uuid, interval)

CREATE FUNCTION public.exam_recon_mark_stale_tasks(p_workspace_id uuid, p_stale_after interval DEFAULT '24:00:00'::interval) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
declare
  affected int := 0;
begin
  with stale as (
    select t.id, t.assigned_to
    from public.exam_recon_assignment_tasks t
    where t.workspace_id = p_workspace_id
      and t.status in ('assigned', 'in_progress')
      and t.updated_at < now() - p_stale_after
  )
  update public.exam_recon_assignment_tasks t
     set status = 'unassigned',
         reassigned_from = stale.assigned_to,
         assigned_to = null,
         updated_at = now()
    from stale
   where t.id = stale.id;

  get diagnostics affected = row_count;
  return affected;
end;
$$;

-- FUNCTION: exam_recon_merge_canonicals(uuid, uuid, text)

CREATE FUNCTION public.exam_recon_merge_canonicals(p_from uuid, p_to uuid, p_reason text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'auth', 'extensions'
    AS $$
declare
  ws_id uuid;
  to_ws_id uuid;
begin
  if p_from is null or p_to is null then
    raise exception 'merge requires non-null ids';
  end if;
  if p_from = p_to then
    raise exception 'cannot merge a canonical into itself';
  end if;

  select workspace_id into ws_id from public.exam_recon_canonical_questions where id = p_from;
  select workspace_id into to_ws_id from public.exam_recon_canonical_questions where id = p_to;
  if ws_id is null or to_ws_id is null then
    raise exception 'canonical not found';
  end if;
  if ws_id <> to_ws_id then
    raise exception 'canonicals must belong to same workspace';
  end if;

  if not public.exam_recon_is_moderator(ws_id) then
    raise exception 'not authorized';
  end if;

  update public.exam_recon_canonical_questions
     set superseded_by = p_to,
         merge_reason = p_reason,
         updated_at = now()
   where id = p_from;

  -- Move any slots linked to p_from over to p_to (keeps coverage).
  update public.exam_recon_variant_slots
     set canonical_question_id = p_to,
         updated_at = now()
   where canonical_question_id = p_from;

  insert into public.exam_recon_events (workspace_id, actor_user_id, entity_type, entity_id, event_type, payload)
  values (
    ws_id,
    auth.uid(),
    'canonical_question',
    p_to,
    'canonical_merged',
    jsonb_build_object('from', p_from, 'to', p_to, 'reason', p_reason)
  );
end;
$$;

-- FUNCTION: exam_recon_normalize_text(text)

CREATE FUNCTION public.exam_recon_normalize_text(p_text text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'extensions'
    AS $$
  select trim(
    regexp_replace(
      regexp_replace(
        lower(unaccent(coalesce(p_text, ''))),
        '[^a-z0-9]+',
        ' ',
        'g'
      ),
      '\s+',
      ' ',
      'g'
    )
  );
$$;

-- FUNCTION: exam_recon_prompt_hash(text)

CREATE FUNCTION public.exam_recon_prompt_hash(p_text text) RETURNS text
    LANGUAGE sql STABLE
    SET search_path TO 'public', 'extensions'
    AS $$
  select encode(digest(public.exam_recon_normalize_text(p_text), 'sha256'), 'hex');
$$;

-- FUNCTION: exam_recon_publish_workspace(uuid)

CREATE FUNCTION public.exam_recon_publish_workspace(p_workspace_id uuid) RETURNS integer
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
DECLARE
  v_workspace RECORD;
  v_slot RECORD;
  v_canonical RECORD;
  v_draft RECORD;
  v_question_count INTEGER := 0;
  v_exam_name TEXT;
BEGIN
  -- Get workspace details
  SELECT * INTO v_workspace
  FROM exam_recon_workspaces
  WHERE id = p_workspace_id;
  
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Workspace not found: %', p_workspace_id;
  END IF;
  
  -- Determine exam_name: use dataset_filename if available, otherwise workspace title
  v_exam_name := COALESCE(v_workspace.dataset_filename, v_workspace.title);
  
  -- Get all complete or auto_linked slots
  FOR v_slot IN
    SELECT s.*
    FROM exam_recon_variant_slots s
    JOIN exam_recon_variants v ON v.id = s.variant_id
    WHERE v.workspace_id = p_workspace_id
      AND s.status IN ('complete', 'auto_linked')
      AND s.canonical_question_id IS NOT NULL
  LOOP
    -- Get canonical question
    SELECT * INTO v_canonical
    FROM exam_recon_canonical_questions
    WHERE id = v_slot.canonical_question_id;
    
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    
    -- Get draft content
    SELECT * INTO v_draft
    FROM exam_recon_question_drafts
    WHERE canonical_question_id = v_canonical.id;
    
    IF NOT FOUND OR v_draft.content IS NULL THEN
      CONTINUE;
    END IF;
    
    -- Extract question data from draft content
    -- Insert into questions table with dataset metadata
    INSERT INTO questions (
      question,
      option_a,
      option_b,
      option_c,
      option_d,
      option_e,
      subject,
      correct_answer,
      comment,
      filename,
      difficulty,
      visibility,
      university_id,
      exam_name,
      exam_semester,
      exam_year,
      show_image_after_answer,
      ai_commentary_status
    ) VALUES (
      COALESCE(v_draft.content->>'prompt', ''),
      COALESCE((v_draft.content->'options'->0->>'text')::TEXT, ''),
      COALESCE((v_draft.content->'options'->1->>'text')::TEXT, ''),
      COALESCE((v_draft.content->'options'->2->>'text')::TEXT, ''),
      COALESCE((v_draft.content->'options'->3->>'text')::TEXT, ''),
      COALESCE((v_draft.content->'options'->4->>'text')::TEXT, ''),
      COALESCE(v_workspace.dataset_subject, v_workspace.subject, ''),
      COALESCE(v_draft.content->>'correct_answer', ''),
      COALESCE(v_draft.content->>'solution_explanation', ''),
      v_exam_name,
      3, -- default difficulty
      'university',
      v_workspace.university_id,
      v_exam_name,
      v_workspace.dataset_semester,
      v_workspace.dataset_year,
      COALESCE((v_draft.content->>'show_image_after_answer')::BOOLEAN, true),
      'pending'
    );
    
    v_question_count := v_question_count + 1;
  END LOOP;
  
  -- Update workspace status to published
  UPDATE exam_recon_workspaces
  SET status = 'published',
      published_at = NOW()
  WHERE id = p_workspace_id;
  
  RETURN v_question_count;
END;
$$;

-- FUNCTION: exam_recon_resolve_canonical(uuid)

CREATE FUNCTION public.exam_recon_resolve_canonical(p_canonical_id uuid) RETURNS uuid
    LANGUAGE plpgsql STABLE
    SET search_path TO 'public', 'extensions'
    AS $$
declare
  cur uuid := p_canonical_id;
  next_id uuid;
  hops int := 0;
begin
  if cur is null then
    return null;
  end if;

  loop
    select cq.superseded_by into next_id
    from public.exam_recon_canonical_questions cq
    where cq.id = cur;

    if next_id is null then
      return cur;
    end if;

    cur := next_id;
    hops := hops + 1;
    if hops > 50 then
      -- defensive: prevent infinite loops on bad data
      raise exception 'exam_recon_resolve_canonical: too many hops (cycle?) starting at %', p_canonical_id;
    end if;
  end loop;
end;
$$;

-- FUNCTION: exam_recon_split_move_slots(uuid, uuid, uuid[], text)

CREATE FUNCTION public.exam_recon_split_move_slots(p_from uuid, p_new uuid, p_slot_ids uuid[], p_reason text DEFAULT NULL::text) RETURNS void
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'auth', 'extensions'
    AS $$
declare
  ws_id uuid;
begin
  select workspace_id into ws_id from public.exam_recon_canonical_questions where id = p_from;
  if ws_id is null then
    raise exception 'canonical not found';
  end if;
  if not public.exam_recon_is_moderator(ws_id) then
    raise exception 'not authorized';
  end if;

  update public.exam_recon_variant_slots
     set canonical_question_id = p_new,
         updated_at = now()
   where id = any(p_slot_ids)
     and canonical_question_id = p_from;

  insert into public.exam_recon_events (workspace_id, actor_user_id, entity_type, entity_id, event_type, payload)
  values (
    ws_id,
    auth.uid(),
    'canonical_question',
    p_new,
    'canonical_split_moved_slots',
    jsonb_build_object('from', p_from, 'to', p_new, 'slot_ids', p_slot_ids, 'reason', p_reason)
  );
end;
$$;

-- FUNCTION: exam_recon_sync_canonical_from_draft()

CREATE FUNCTION public.exam_recon_sync_canonical_from_draft() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'extensions'
    AS $$
declare
  prompt_text text;
  norm text;
  phash text;
begin
  prompt_text := coalesce(new.content->>'prompt', '');
  norm := public.exam_recon_normalize_text(prompt_text);
  phash := public.exam_recon_prompt_hash(prompt_text);

  update public.exam_recon_canonical_questions
    set normalized_prompt = norm,
        prompt_hash = nullif(phash, ''),
        updated_at = now()
  where id = new.canonical_question_id;

  new.updated_at := now();
  return new;
end;
$$;

-- FUNCTION: get_exam_cohort_stats(uuid, uuid)

CREATE FUNCTION public.get_exam_cohort_stats(p_exam_id uuid, p_user_id uuid) RETURNS public.exam_cohort_stats
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$declare
  v_university_id uuid;
  v_exam_name     text;

  -- Scoring-Parameter
  v_m               numeric := 75;    -- COHORT_PRIOR_M
  v_n_ref           numeric := 2000;   -- COHORT_N_REF
  v_w_quality       numeric := 0.85;   -- COHORT_QUALITY_WEIGHT
  v_w_activity      numeric := 0.15;   -- COHORT_ACTIVITY_WEIGHT

  v_p0                      numeric;
  v_mean_score               numeric;
  v_stddev_score             numeric;
  v_sample_size              integer;
  v_user_score               numeric;
  v_user_answered            integer;
  v_user_correct             integer;
  v_user_percentile          numeric;
  v_user_answered_percentile  numeric;  -- NEW
  v_user_accuracy_percentile  numeric;  -- NEW
  v_cohort_answered_mean      numeric;
  v_cohort_answered_median    numeric;
  v_cohort_answered_p80      numeric;
  v_cohort_accuracy_mean      numeric;
  v_cohort_accuracy_median    numeric;
  v_score_distribution        jsonb;
  v_answered_distribution     jsonb;   -- NEW
  v_accuracy_distribution     jsonb;    -- NEW
begin
  if coalesce(auth.role(), '') <> 'service_role'
     and (auth.uid() is null or p_user_id is distinct from auth.uid()) then
    raise exception 'get_exam_cohort_stats: a user may only read their own standing'
      using errcode = '42501';
  end if;

  -- 1) University for the exam
  select university_id
    into v_university_id
  from upcoming_exams
  where id = p_exam_id;

  if v_university_id is null then
    return null;
  end if;

  -- 2) Derive exam_name (most frequent among uni-visible questions)
  with exam_questions as (
    select q.exam_name
    from upcoming_exam_questions uq
    join questions q on q.id = uq.question_id
    where uq.exam_id = p_exam_id
      and q.visibility = 'university'
      and q.university_id = v_university_id
      and q.exam_name is not null
  )
  select eq.exam_name
    into v_exam_name
  from exam_questions eq
  group by eq.exam_name
  order by count(*) desc
  limit 1;

  if v_exam_name is null then
    return null;
  end if;

  -- 3..6) Compute cohort, per-user scores, and aggregates
  with cohort_questions as (
    select q.id
    from questions q
    where q.visibility = 'university'
      and q.university_id = v_university_id
      and q.exam_name = v_exam_name
  ),
  combined_progress as (
    -- Session-based answers (newer system)
    select
      sqp.user_id,
      sqp.question_id,
      sqp.is_correct,
      coalesce(sqp.updated_at, sqp.created_at) as answer_timestamp
    from session_question_progress sqp
    join cohort_questions cq on cq.id = sqp.question_id
    
    union all
    
    -- Legacy user_progress answers
    select
      up.user_id,
      up.question_id,
      up.is_correct,
      coalesce(up.updated_at, up.created_at) as answer_timestamp
    from user_progress up
    join cohort_questions cq on cq.id = up.question_id
    where up.user_answer is not null
  ),
  latest_answers as (
    select distinct on (user_id, question_id)
      user_id,
      question_id,
      is_correct
    from combined_progress
    order by user_id, question_id, answer_timestamp desc nulls last
  ),
  user_question_stats as (
    select
      la.user_id,
      la.question_id,
      bool_or(la.is_correct) as is_correct
    from latest_answers la
    group by la.user_id, la.question_id
  ),
  per_user as (
    select
      uqs.user_id,
      count(*) as n,
      count(*) filter (where uqs.is_correct) as r
    from user_question_stats uqs
    group by uqs.user_id
  ),
  baseline as (
    select
      sum(r)::numeric / nullif(sum(n), 0)::numeric as p0
    from per_user
  ),
  scored as (
    select
      pu.user_id,
      pu.n,
      pu.r,
      ((pu.r + b.p0 * v_m) / (pu.n + v_m))                         as p_bayes,
      least(1.0, ln(1 + pu.n) / nullif(ln(1 + v_n_ref), 0))        as a_n,
      100.0 * (
        v_w_quality  * ((pu.r + b.p0 * v_m) / (pu.n + v_m)) +
        v_w_activity * least(1.0, ln(1 + pu.n) / nullif(ln(1 + v_n_ref), 0))
      )                                                            as score,
      case when pu.n > 0 then pu.r::numeric / pu.n::numeric else 0.0 end as accuracy
    from per_user pu
    cross join baseline b
  ),
  cohort_agg as (
    select
      avg(score)                 as mean_score,
      stddev_pop(score)          as stddev_score,
      count(*)                   as sample_size,
      avg(n)                     as cohort_answered_mean,
      percentile_cont(0.5) within group (order by n) as cohort_answered_median,
      percentile_cont(0.8) within group (order by n) as cohort_answered_p80,
      avg(accuracy)              as cohort_accuracy_mean,
      percentile_cont(0.5) within group (order by accuracy) as cohort_accuracy_median
    from scored
  ),
  current_u as (
    select
      s.user_id,
      s.n,
      s.r,
      s.score,
      s.accuracy,
      ca.*
    from scored s
    cross join cohort_agg ca
    where s.user_id = p_user_id
  ),
  percentile_calc as (
    with user_score_val as (
      select score as user_score_val
      from scored
      where user_id = p_user_id
    ),
    score_counts as (
      select
        count(*) filter (where s.score < us.user_score_val) as count_below,
        count(*) as total_count
      from scored s
      cross join user_score_val us
    )
    select
      p_user_id as user_id,
      case 
        when sc.total_count > 1 then
          100.0 * sc.count_below::numeric / (sc.total_count - 1)::numeric
        else 50.0
      end as user_percentile
    from score_counts sc
  ),
  -- NEW: Percentile calculation for answered questions
  answered_percentile_calc as (
    with user_answered_val as (
      select n as user_answered_val
      from scored
      where user_id = p_user_id
    ),
    answered_counts as (
      select
        count(*) filter (where s.n < ua.user_answered_val) as count_below,
        count(*) as total_count
      from scored s
      cross join user_answered_val ua
    )
    select
      p_user_id as user_id,
      case 
        when ac.total_count > 1 then
          100.0 * ac.count_below::numeric / (ac.total_count - 1)::numeric
        else 50.0
      end as user_answered_percentile
    from answered_counts ac
  ),
  -- NEW: Percentile calculation for accuracy
  accuracy_percentile_calc as (
    with user_accuracy_val as (
      select accuracy as user_accuracy_val
      from scored
      where user_id = p_user_id
    ),
    accuracy_counts as (
      select
        count(*) filter (where s.accuracy < ua.user_accuracy_val) as count_below,
        count(*) as total_count
      from scored s
      cross join user_accuracy_val ua
    )
    select
      p_user_id as user_id,
      case 
        when ac.total_count > 1 then
          100.0 * ac.count_below::numeric / (ac.total_count - 1)::numeric
        else 50.0
      end as user_accuracy_percentile
    from accuracy_counts ac
  ),
  -- Score histogram buckets (20 buckets from 0-100, each 5 points wide)
  histogram_buckets as (
    select
      floor(s.score / 5.0) * 5.0 as bucket_min,
      floor(s.score / 5.0) * 5.0 + 5.0 as bucket_max,
      count(*) as bucket_count
    from scored s
    group by floor(s.score / 5.0)
    order by bucket_min
  ),
  histogram_json as (
    select jsonb_agg(
      jsonb_build_object(
        'bucketMin', bucket_min,
        'bucketMax', bucket_max,
        'count', bucket_count
      )
    ) as distribution
    from histogram_buckets
  ),
  -- NEW: Histogram for answered questions
  -- Use dynamic bucket sizes based on max value (buckets of 10, 25, 50, 100, etc.)
  answered_histogram_buckets as (
    with max_answered as (
      select max(n) as max_val from scored
    ),
    bucket_size as (
      select case
        when max_val <= 50 then 5
        when max_val <= 100 then 10
        when max_val <= 250 then 25
        when max_val <= 500 then 50
        else 100
      end as size
      from max_answered
    )
    select
      floor(s.n::numeric / bs.size) * bs.size as bucket_min,
      floor(s.n::numeric / bs.size) * bs.size + bs.size as bucket_max,
      count(*) as bucket_count
    from scored s
    cross join bucket_size bs
    group by floor(s.n::numeric / bs.size), bs.size
    order by bucket_min
  ),
  answered_histogram_json as (
    select jsonb_agg(
      jsonb_build_object(
        'bucketMin', bucket_min,
        'bucketMax', bucket_max,
        'count', bucket_count
      )
    ) as distribution
    from answered_histogram_buckets
  ),
  -- NEW: Histogram for accuracy (0-100%, buckets of 5%)
  accuracy_histogram_buckets as (
    select
      floor((s.accuracy * 100) / 5.0) * 5.0 as bucket_min,
      floor((s.accuracy * 100) / 5.0) * 5.0 + 5.0 as bucket_max,
      count(*) as bucket_count
    from scored s
    group by floor((s.accuracy * 100) / 5.0)
    order by bucket_min
  ),
  accuracy_histogram_json as (
    select jsonb_agg(
      jsonb_build_object(
        'bucketMin', bucket_min,
        'bucketMax', bucket_max,
        'count', bucket_count
      )
    ) as distribution
    from accuracy_histogram_buckets
  )
  select
    ca.mean_score,
    ca.stddev_score,
    ca.sample_size,
    cu.score           as user_score,
    pc.user_percentile,
    cu.n               as user_answered,
    cu.r               as user_correct,
    apc.user_answered_percentile,
    acpc.user_accuracy_percentile,
    ca.cohort_answered_mean,
    ca.cohort_answered_median,
    ca.cohort_answered_p80,
    ca.cohort_accuracy_mean,
    ca.cohort_accuracy_median,
    (select p0 from baseline),
    (select distribution from histogram_json),
    (select distribution from answered_histogram_json),
    (select distribution from accuracy_histogram_json)
  into
    v_mean_score,
    v_stddev_score,
    v_sample_size,
    v_user_score,
    v_user_percentile,
    v_user_answered,
    v_user_correct,
    v_user_answered_percentile,
    v_user_accuracy_percentile,
    v_cohort_answered_mean,
    v_cohort_answered_median,
    v_cohort_answered_p80,
    v_cohort_accuracy_mean,
    v_cohort_accuracy_median,
    v_p0,
    v_score_distribution,
    v_answered_distribution,
    v_accuracy_distribution
  from current_u cu
  join cohort_agg ca on true
  join percentile_calc pc on pc.user_id = cu.user_id
  join answered_percentile_calc apc on apc.user_id = cu.user_id
  join accuracy_percentile_calc acpc on acpc.user_id = cu.user_id;

  -- If no cohort or user row
  if v_sample_size is null or v_sample_size < 1 then
    return null;
  end if;

  return (
    v_mean_score,
    coalesce(v_stddev_score, 0),
    v_sample_size,
    v_user_score,
    v_user_percentile,
    v_user_answered,
    v_user_correct,
    v_user_answered_percentile,
    v_user_accuracy_percentile,
    v_cohort_answered_mean,
    v_cohort_answered_median,
    v_cohort_answered_p80,
    v_cohort_accuracy_mean,
    v_cohort_accuracy_median,
    v_p0,
    v_score_distribution,
    v_answered_distribution,
    v_accuracy_distribution
  )::public.exam_cohort_stats;
end;$$;

-- FUNCTION: get_question_session_id(uuid)

CREATE FUNCTION public.get_question_session_id(question_uuid uuid) RETURNS text
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
BEGIN
  RETURN (
    SELECT session_id 
    FROM public.draft_questions 
    WHERE id = question_uuid
  );
END;
$$;

-- FUNCTION: guard_question_image_key()

CREATE FUNCTION public.guard_question_image_key() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
begin
  if not row_security_active(tg_relid) then
    return new;
  end if;

  if not exists (
    select 1
    from storage.objects o
    where o.bucket_id = 'exam-images'
      and o.name = new.image_key
  ) then
    raise exception 'A question can only use an image its editor can read'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

-- FUNCTION: guard_question_ownership()

CREATE FUNCTION public.guard_question_ownership() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO ''
    AS $$
declare
  v_university_id uuid;
begin
  if not row_security_active(tg_relid) then
    return new;
  end if;

  if new.id is distinct from old.id or new.user_id is distinct from old.user_id then
    raise exception 'The id and the owner of a question cannot be changed'
      using errcode = '42501';
  end if;

  if old.user_id is distinct from (select auth.uid()) then
    raise exception 'Only the owner can change who a question is shared with'
      using errcode = '42501';
  end if;

  -- The trigger gets here only when visibility or university_id changes, so
  -- older rows that break this rule stay editable. It is the rule of the insert
  -- policy on public.questions: change both together.
  if new.visibility = 'private' and new.university_id is null then
    return new;
  end if;

  -- Stays null without a profile, a university or a confirmed email.
  select p.university_id into v_university_id
  from public.profiles p
  where p.id = (select auth.uid()) and p.is_email_verified;

  if v_university_id is not null
     and ((new.visibility = 'university' and new.university_id = v_university_id)
          or (new.visibility = 'public' and new.university_id is null)) then
    return new;
  end if;

  raise exception 'A question can only be shared with the own university or publicly, and only with a university and a confirmed email in the profile'
    using errcode = '42501';
end;
$$;

-- FUNCTION: handle_new_user()

CREATE FUNCTION public.handle_new_user() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_catalog'
    AS $$
DECLARE
    domain text;
    matching_university_id uuid;
BEGIN
    -- Extract domain from email
    domain := split_part(NEW.email, '@', 2);
    
    -- Look up university by email domain
    SELECT id INTO matching_university_id
    FROM public.universities
    WHERE email_domain = domain;

    -- Insert into profiles with university_id if found
    INSERT INTO public.profiles (
        id,
        email,
        university_id,
        is_email_verified
    )
    VALUES (
        NEW.id,
        NEW.email,
        matching_university_id,
        COALESCE(NEW.email_confirmed_at IS NOT NULL, false)
    );

    RETURN NEW;
END;
$$;

-- FUNCTION: has_role(uuid, public.app_role)

CREATE FUNCTION public.has_role(_user_id uuid, _role public.app_role) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'pg_temp', 'public'
    AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles
    WHERE user_id = _user_id
      AND role = _role
  )
$$;

-- FUNCTION: increment_ai_comment_usage(date)

CREATE FUNCTION public.increment_ai_comment_usage(p_date date) RETURNS integer
    LANGUAGE sql
    SET search_path TO ''
    AS $$
  insert into public.user_ai_comment_usage (user_id, date, usage_count)
  values ((select auth.uid()), p_date, 1)
  on conflict (user_id, date)
  do update set usage_count = public.user_ai_comment_usage.usage_count + 1,
                updated_at = now()
  returning usage_count;
$$;

-- FUNCTION: is_admin()

CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE
    SET search_path TO 'public'
    AS $$
  select exists (
    select 1
    from public.profiles p
    where p.id = auth.uid()
      and p.is_admin = true
  );
$$;

-- FUNCTION: is_premium_user(uuid)

CREATE FUNCTION public.is_premium_user(p_user_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  select
    coalesce((select p.is_premium from public.profiles p where p.id = p_user_id), false)
    or exists (
      select 1
      from public.subscribers s
      where s.user_id = p_user_id
        and s.subscribed is true
        and (s.subscription_end is null or s.subscription_end > now())
    );
$$;

-- FUNCTION: is_verified_in_university(uuid)

CREATE FUNCTION public.is_verified_in_university(p_university_id uuid) RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
  -- Early return if no authenticated user to prevent recursion
  SELECT CASE 
    WHEN auth.uid() IS NULL THEN false
    ELSE (
      with me as (
        select u.id, lower(u.email) as email, u.email_confirmed_at
        from auth.users u
        where u.id = auth.uid()
      ),
      uni as (
        select id, email_domain
        from public.universities
        where id = p_university_id
      )
      select coalesce((
        select exists (
          select 1
          from me
          left join public.profiles p on p.id = me.id
          cross join uni
          where (p.is_email_verified = true or me.email_confirmed_at is not null)
            and (
              p.university_id = uni.id
              or (uni.email_domain is not null and me.email like '%' || '@' || uni.email_domain)
            )
        )
      ), false)
    )
  END;
$$;

-- FUNCTION: list_question_exam_names()

CREATE FUNCTION public.list_question_exam_names() RETURNS text[]
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select coalesce(array_agg(distinct q.exam_name), '{}')
  from public.questions q
  where q.exam_name is not null;
$$;

-- FUNCTION: list_question_subjects()

CREATE FUNCTION public.list_question_subjects() RETURNS text[]
    LANGUAGE sql STABLE
    SET search_path TO ''
    AS $$
  select coalesce(array_agg(distinct q.subject), '{}') from public.questions q;
$$;

-- FUNCTION: public_landing_stats()

CREATE FUNCTION public.public_landing_stats() RETURNS json
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select json_build_object(
    'users', (select count(*) from public.profiles),
    'questions', (select count(*) from public.questions)
  );
$$;

-- COMMENT: FUNCTION public_landing_stats()

COMMENT ON FUNCTION public.public_landing_stats() IS 'Landing page totals (registered users, uploaded questions). Counts only; callable without login.';

-- FUNCTION: public_offer_settings()

CREATE FUNCTION public.public_offer_settings() RETURNS json
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO ''
    AS $$
  select json_build_object(
    'max_free_sessions', s.max_free_sessions,
    'free_ai_daily_limit', s.free_ai_daily_limit,
    'lifetime_status', s.lifetime_status,
    'lifetime_promotion_end_date', s.lifetime_promotion_end_date)
  from public.ai_commentary_settings s
  order by s.created_at limit 1;
$$;

-- FUNCTION: set_ai_commentary_pending_on_university_edit()

CREATE FUNCTION public.set_ai_commentary_pending_on_university_edit() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
begin
  if new.visibility <> 'university' then
    return new;
  end if;

  -- Only re-queue if content-relevant fields changed.
  if
    new.question is distinct from old.question
    or new.option_a is distinct from old.option_a
    or new.option_b is distinct from old.option_b
    or new.option_c is distinct from old.option_c
    or new.option_d is distinct from old.option_d
    or new.option_e is distinct from old.option_e
    or new.correct_answer is distinct from old.correct_answer
    or new.comment is distinct from old.comment
    or new.image_key is distinct from old.image_key
  then
    if new.ai_commentary_status is distinct from 'pending' then
      new.ai_commentary_status := 'pending';
    end if;
  end if;

  return new;
end;
$$;

-- FUNCTION: set_campaigns_updated_at()

CREATE FUNCTION public.set_campaigns_updated_at() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'auth', 'extensions'
    AS $$
BEGIN
  -- qualify all object names explicitly
  NEW.updated_at := timezone('utc', now());
  RETURN NEW;
END;
$$;

-- FUNCTION: set_updated_at()

CREATE FUNCTION public.set_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  NEW.updated_at := NOW();
  RETURN NEW;
END;
$$;

-- FUNCTION: sync_profile_email_verified()

CREATE FUNCTION public.sync_profile_email_verified() RETURNS trigger
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  UPDATE public.profiles p
    SET is_email_verified = (NEW.email_confirmed_at IS NOT NULL)
  WHERE p.id = NEW.id;

  RETURN NEW;
END;
$$;

-- FUNCTION: update_question_answer_stats()

CREATE FUNCTION public.update_question_answer_stats() RETURNS TABLE(updated_count integer, execution_time_ms numeric)
    LANGUAGE plpgsql SECURITY DEFINER
    SET search_path TO 'public', 'pg_temp'
    AS $$
DECLARE
  start_time TIMESTAMPTZ;
  end_time TIMESTAMPTZ;
  rows_updated INTEGER := 0;
BEGIN
  start_time := clock_timestamp();
  
  -- Update questions table with calculated statistics
  WITH stats AS (
    SELECT * FROM calculate_first_answer_stats()
  )
  UPDATE questions q
  SET 
    first_answer_stats = s.answer_distribution,
    first_answer_stats_updated_at = NOW(),
    first_answer_sample_size = s.sample_size
  FROM stats s
  WHERE q.id = s.question_id;
  
  GET DIAGNOSTICS rows_updated = ROW_COUNT;
  
  end_time := clock_timestamp();
  
  RETURN QUERY
  SELECT 
    rows_updated,
    EXTRACT(EPOCH FROM (end_time - start_time)) * 1000;
END;
$$;

-- FUNCTION: update_question_comments_updated_at()

CREATE FUNCTION public.update_question_comments_updated_at() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public'
    AS $$
BEGIN
  NEW.updated_at := pg_catalog.now();
  RETURN NEW;
END;
$$;

-- FUNCTION: update_updated_at_column()

CREATE FUNCTION public.update_updated_at_column() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  -- Use pg_catalog for built-ins to avoid shadowing
  NEW.updated_at = pg_catalog.now();
  RETURN NEW;
END;
$$;

-- TABLE: ai_answer_comments

CREATE TABLE public.ai_answer_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    question_id uuid,
    openai_general_comment text,
    claude_general_comment text,
    gemini_general_comment text,
    openai_comment_a text,
    openai_comment_b text,
    openai_comment_c text,
    openai_comment_d text,
    openai_comment_e text,
    claude_comment_a text,
    claude_comment_b text,
    claude_comment_c text,
    claude_comment_d text,
    claude_comment_e text,
    gemini_comment_a text,
    gemini_comment_b text,
    gemini_comment_c text,
    gemini_comment_d text,
    gemini_comment_e text,
    processing_status text DEFAULT 'completed'::text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    chatgpt_chosen_answer text,
    chatgpt_general_comment text,
    chatgpt_comment_a text,
    chatgpt_comment_b text,
    chatgpt_comment_c text,
    chatgpt_comment_d text,
    chatgpt_comment_e text,
    chatgpt_regenerated_question text,
    chatgpt_regenerated_option_a text,
    chatgpt_regenerated_option_b text,
    chatgpt_regenerated_option_c text,
    chatgpt_regenerated_option_d text,
    chatgpt_regenerated_option_e text,
    gemini_chosen_answer text,
    gemini_regenerated_question text,
    gemini_regenerated_option_a text,
    gemini_regenerated_option_b text,
    gemini_regenerated_option_c text,
    gemini_regenerated_option_d text,
    gemini_regenerated_option_e text,
    mistral_chosen_answer text,
    mistral_general_comment text,
    mistral_comment_a text,
    mistral_comment_b text,
    mistral_comment_c text,
    mistral_comment_d text,
    mistral_comment_e text,
    perplexity_chosen_answer text,
    perplexity_general_comment text,
    perplexity_comment_a text,
    perplexity_comment_b text,
    perplexity_comment_c text,
    perplexity_comment_d text,
    perplexity_comment_e text,
    deepseek_chosen_answer text,
    deepseek_general_comment text,
    deepseek_comment_a text,
    deepseek_comment_b text,
    deepseek_comment_c text,
    deepseek_comment_d text,
    deepseek_comment_e text,
    gemini_new_comment_a text,
    gemini_new_comment_b text,
    gemini_new_comment_c text,
    gemini_new_comment_d text,
    gemini_new_comment_e text,
    gemini_new_general_comment text,
    chatgpt_model_version text,
    gemini_model_version text,
    mistral_model_version text,
    perplexity_model_version text,
    deepseek_model_version text,
    claude_chosen_answer text,
    claude_new_general_comment text,
    claude_new_comment_a text,
    claude_new_comment_b text,
    claude_new_comment_c text,
    claude_new_comment_d text,
    claude_new_comment_e text,
    claude_regenerated_question text,
    claude_regenerated_option_a text,
    claude_regenerated_option_b text,
    claude_regenerated_option_c text,
    claude_regenerated_option_d text,
    claude_regenerated_option_e text,
    claude_model_version text,
    perplexity_sources jsonb
);

-- TABLE: ai_commentary_batch_jobs

CREATE TABLE public.ai_commentary_batch_jobs (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    provider text NOT NULL,
    batch_id text NOT NULL,
    status text DEFAULT 'pending'::text NOT NULL,
    question_ids uuid[] NOT NULL,
    input_file_id text,
    output_file_id text,
    error_file_id text,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- COMMENT: TABLE ai_commentary_batch_jobs

COMMENT ON TABLE public.ai_commentary_batch_jobs IS 'Tracks batch jobs submitted to AI providers (OpenAI, Gemini, Mistral) for generating commentary on questions';

-- TABLE: ai_commentary_priority

CREATE TABLE public.ai_commentary_priority (
    question_id uuid NOT NULL,
    rank integer NOT NULL,
    reason text NOT NULL,
    requested_at timestamp with time zone DEFAULT now() NOT NULL,
    attempts integer DEFAULT 0 NOT NULL,
    last_claimed_at timestamp with time zone,
    CONSTRAINT ai_commentary_priority_reason_check CHECK ((reason = ANY (ARRAY['new_university'::text, 'top_usage'::text])))
);

-- COMMENT: TABLE ai_commentary_priority

COMMENT ON TABLE public.ai_commentary_priority IS 'Questions ai_commentary_claim_next_batch takes first, by rank. Done once ai_commentary_state.last_full_processed_at >= requested_at; skipped after 3 claims without success.';

-- TABLE: ai_commentary_state

CREATE TABLE public.ai_commentary_state (
    question_id uuid NOT NULL,
    last_partial_processed_at timestamp with time zone,
    last_full_processed_at timestamp with time zone,
    last_partial_content_hash text,
    last_full_content_hash text,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- TABLE: questions

CREATE TABLE public.questions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    question text NOT NULL,
    option_a text NOT NULL,
    option_b text NOT NULL,
    option_c text NOT NULL,
    option_d text NOT NULL,
    option_e text NOT NULL,
    subject text NOT NULL,
    correct_answer text NOT NULL,
    comment text,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    filename text NOT NULL,
    difficulty integer DEFAULT 3,
    is_unclear boolean DEFAULT false,
    marked_unclear_at timestamp with time zone,
    visibility text DEFAULT 'private'::text,
    university_id uuid,
    exam_name text,
    image_key text,
    exam_semester text,
    exam_year text,
    show_image_after_answer boolean DEFAULT true,
    ai_commentary_status text DEFAULT 'pending'::text,
    ai_commentary_queued_at timestamp with time zone DEFAULT now(),
    ai_commentary_processed_at timestamp with time zone,
    updated_at timestamp without time zone DEFAULT CURRENT_TIMESTAMP NOT NULL,
    first_answer_stats jsonb,
    first_answer_stats_updated_at timestamp with time zone,
    first_answer_sample_size integer DEFAULT 0,
    question_case integer,
    case_text text,
    question_exam_number integer,
    CONSTRAINT questions_ai_commentary_status_check CHECK ((ai_commentary_status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text]))),
    CONSTRAINT questions_difficulty_check CHECK (((difficulty >= 1) AND (difficulty <= 5))),
    CONSTRAINT questions_visibility_check CHECK ((visibility = ANY (ARRAY['private'::text, 'university'::text, 'public'::text])))
);

-- COMMENT: TABLE questions

COMMENT ON TABLE public.questions IS 'Table storing all questions with university visibility support and semester/year organization';

-- COMMENT: COLUMN questions.exam_name

COMMENT ON COLUMN public.questions.exam_name IS 'describes the exam';

-- COMMENT: COLUMN questions.first_answer_stats

COMMENT ON COLUMN public.questions.first_answer_stats IS 'Distribution of first-time answers: {a: 10, b: 50, c: 20, d: 15, e: 5, total: 100}';

-- COMMENT: COLUMN questions.first_answer_stats_updated_at

COMMENT ON COLUMN public.questions.first_answer_stats_updated_at IS 'Last time statistics were calculated';

-- COMMENT: COLUMN questions.first_answer_sample_size

COMMENT ON COLUMN public.questions.first_answer_sample_size IS 'Number of unique users who answered this question (sample size)';

-- VIEW: ai_commentary_priority_open

CREATE VIEW public.ai_commentary_priority_open WITH (security_invoker='true') AS
 SELECT p.question_id,
    p.rank,
    p.reason
   FROM ((public.ai_commentary_priority p
     JOIN public.questions q ON ((q.id = p.question_id)))
     LEFT JOIN public.ai_commentary_state s ON ((s.question_id = p.question_id)))
  WHERE ((q.visibility = 'university'::text) AND (p.attempts < 3) AND ((s.last_full_processed_at IS NULL) OR (s.last_full_processed_at < p.requested_at)));

-- VIEW: ai_commentary_pipeline_status

CREATE VIEW public.ai_commentary_pipeline_status WITH (security_invoker='true') AS
 WITH prio AS (
         SELECT p.reason,
                CASE
                    WHEN (s.last_full_processed_at >= p.requested_at) THEN 'fertig'::text
                    WHEN (q.ai_commentary_status = 'processing'::text) THEN 'in_arbeit'::text
                    WHEN (p.attempts >= 3) THEN 'aufgegeben'::text
                    ELSE 'offen'::text
                END AS state
           FROM ((public.ai_commentary_priority p
             JOIN public.questions q ON ((q.id = p.question_id)))
             LEFT JOIN public.ai_commentary_state s ON ((s.question_id = p.question_id)))
        ), rest_uni AS (
         SELECT q.ai_commentary_status AS st
           FROM public.questions q
          WHERE ((q.visibility = 'university'::text) AND (q.ai_commentary_status = ANY (ARRAY['pending'::text, 'processing'::text])) AND (NOT (EXISTS ( SELECT 1
                   FROM public.ai_commentary_priority_open po
                  WHERE (po.question_id = q.id)))))
        ), rest_private AS (
         SELECT q.ai_commentary_status AS st
           FROM public.questions q
          WHERE ((q.visibility = 'private'::text) AND (q.ai_commentary_status = ANY (ARRAY['pending'::text, 'processing'::text])) AND (public.is_premium_user(q.user_id) IS TRUE))
        )
 SELECT
        CASE prio.reason
            WHEN 'new_university'::text THEN 1
            ELSE 2
        END AS reihenfolge,
        CASE prio.reason
            WHEN 'new_university'::text THEN 'Uni-Fragen ohne Kommentar'::text
            ELSE 'Top 5.000 meistgekreuzt, neu kommentieren'::text
        END AS gruppe,
    count(*) AS gesamt,
    count(*) FILTER (WHERE (prio.state = 'fertig'::text)) AS fertig,
    count(*) FILTER (WHERE (prio.state = 'in_arbeit'::text)) AS in_arbeit,
    count(*) FILTER (WHERE (prio.state = 'offen'::text)) AS offen,
    count(*) FILTER (WHERE (prio.state = 'aufgegeben'::text)) AS aufgegeben
   FROM prio
  GROUP BY prio.reason
UNION ALL
 SELECT 3 AS reihenfolge,
    'Danach: übrige Uni-Fragen (bearbeitet oder alt offen)'::text AS gruppe,
    NULL::bigint AS gesamt,
    NULL::bigint AS fertig,
    count(*) FILTER (WHERE (rest_uni.st = 'processing'::text)) AS in_arbeit,
    count(*) FILTER (WHERE (rest_uni.st = 'pending'::text)) AS offen,
    NULL::bigint AS aufgegeben
   FROM rest_uni
UNION ALL
 SELECT 4 AS reihenfolge,
    'Danach: private Fragen von Premium-Nutzern (im Kontingent)'::text AS gruppe,
    NULL::bigint AS gesamt,
    NULL::bigint AS fertig,
    count(*) FILTER (WHERE (rest_private.st = 'processing'::text)) AS in_arbeit,
    count(*) FILTER (WHERE (rest_private.st = 'pending'::text)) AS offen,
    NULL::bigint AS aufgegeben
   FROM rest_private
  ORDER BY 1;

-- TABLE: ai_commentary_settings

CREATE TABLE public.ai_commentary_settings (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    feature_enabled boolean DEFAULT true,
    auto_trigger_enabled boolean DEFAULT true,
    models_enabled jsonb DEFAULT '{"claude": true, "gemini": true, "openai": true}'::jsonb,
    rate_limit_per_user_per_day integer DEFAULT 50,
    processing_delay_minutes integer DEFAULT 60,
    batch_size integer DEFAULT 5,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    free_ai_daily_limit integer DEFAULT 10,
    max_free_sessions integer,
    lifetime_status boolean,
    lifetime_promotion_end_date timestamp with time zone
);

-- TABLE: ai_commentary_summaries

CREATE TABLE public.ai_commentary_summaries (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    question_id uuid,
    summary_general_comment text,
    summary_comment_a text,
    summary_comment_b text,
    summary_comment_c text,
    summary_comment_d text,
    summary_comment_e text,
    model_agreement_analysis text,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now()
);

-- TABLE: ai_private_credits_ledger

CREATE TABLE public.ai_private_credits_ledger (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    credits_delta integer NOT NULL,
    source text NOT NULL,
    ref text NOT NULL,
    event_ts timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

-- TABLE: ai_private_quota_ledger

CREATE TABLE public.ai_private_quota_ledger (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    question_id uuid,
    kind text NOT NULL,
    event_ts timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT ai_private_quota_ledger_kind_check CHECK ((kind = 'full'::text))
);

-- TABLE: campaigns

CREATE TABLE public.campaigns (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    description text NOT NULL,
    code text,
    discount_percentage integer,
    active boolean DEFAULT true,
    start_date timestamp with time zone DEFAULT now(),
    end_date timestamp with time zone,
    created_at timestamp with time zone DEFAULT now(),
    updated_at timestamp with time zone DEFAULT now(),
    created_by uuid,
    priority integer DEFAULT 0,
    display_type text DEFAULT 'banner'::text,
    show_to_premium boolean DEFAULT false,
    campaign_type character varying(50) DEFAULT 'discount'::character varying,
    action_type character varying(50) DEFAULT 'subscription'::character varying,
    action_url text,
    action_text character varying(255),
    styling_variant character varying(50) DEFAULT 'default'::character varying,
    CONSTRAINT campaigns_display_type_check CHECK ((display_type = ANY (ARRAY['banner'::text, 'modal'::text, 'toast'::text])))
);

-- COMMENT: COLUMN campaigns.show_to_premium

COMMENT ON COLUMN public.campaigns.show_to_premium IS 'Whether to show this campaign to premium subscribers';

-- COMMENT: COLUMN campaigns.campaign_type

COMMENT ON COLUMN public.campaigns.campaign_type IS 'Type of campaign: discount, maintenance, feedback, announcement';

-- COMMENT: COLUMN campaigns.action_type

COMMENT ON COLUMN public.campaigns.action_type IS 'Button behavior: subscription, navigate, external_link, dismiss_only, feedback_form';

-- COMMENT: COLUMN campaigns.action_url

COMMENT ON COLUMN public.campaigns.action_url IS 'URL for navigate or external_link action types';

-- COMMENT: COLUMN campaigns.action_text

COMMENT ON COLUMN public.campaigns.action_text IS 'Custom text for the action button';

-- COMMENT: COLUMN campaigns.styling_variant

COMMENT ON COLUMN public.campaigns.styling_variant IS 'Visual styling variant: default, warning, info, success, error';

-- TABLE: contract_cancellations

CREATE TABLE public.contract_cancellations (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    received_at timestamp with time zone DEFAULT now() NOT NULL,
    email text NOT NULL,
    name text,
    contract text NOT NULL,
    kind text NOT NULL,
    reason text,
    end_on date,
    confirmation_sent_at timestamp with time zone,
    CONSTRAINT contract_cancellations_check CHECK (((kind = 'ordinary'::text) OR (reason IS NOT NULL))),
    CONSTRAINT contract_cancellations_contract_check CHECK ((contract = ANY (ARRAY['premium_monthly'::text, 'premium_semester'::text, 'lifetime'::text]))),
    CONSTRAINT contract_cancellations_email_check CHECK ((char_length(email) <= 320)),
    CONSTRAINT contract_cancellations_kind_check CHECK ((kind = ANY (ARRAY['ordinary'::text, 'extraordinary'::text]))),
    CONSTRAINT contract_cancellations_name_check CHECK ((char_length(name) <= 200)),
    CONSTRAINT contract_cancellations_reason_check CHECK ((char_length(reason) <= 2000))
);

-- COMMENT: TABLE contract_cancellations

COMMENT ON TABLE public.contract_cancellations IS 'Cancellations from the "Verträge hier kündigen" page (§ 312k BGB). Written only by the submit-cancellation Edge Function with the service role; end_on null means the earliest possible date.';

-- TABLE: disposable_email_blocklist

CREATE TABLE public.disposable_email_blocklist (
    id text DEFAULT 'main'::text NOT NULL,
    domains jsonb DEFAULT '[]'::jsonb NOT NULL,
    fetched_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- COMMENT: TABLE disposable_email_blocklist

COMMENT ON TABLE public.disposable_email_blocklist IS 'Stores the disposable email domain blocklist cached from GitHub';

-- COMMENT: COLUMN disposable_email_blocklist.id

COMMENT ON COLUMN public.disposable_email_blocklist.id IS 'Primary key, always set to "main" for singleton pattern';

-- COMMENT: COLUMN disposable_email_blocklist.domains

COMMENT ON COLUMN public.disposable_email_blocklist.domains IS 'JSONB array of disposable email domains';

-- COMMENT: COLUMN disposable_email_blocklist.fetched_at

COMMENT ON COLUMN public.disposable_email_blocklist.fetched_at IS 'Timestamp when the blocklist was last fetched from GitHub';

-- TABLE: job_progress

CREATE TABLE public.job_progress (
    id text NOT NULL,
    status text NOT NULL,
    progress integer DEFAULT 0 NOT NULL,
    total integer DEFAULT 0 NOT NULL,
    errors integer DEFAULT 0 NOT NULL,
    message text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    result jsonb,
    CONSTRAINT job_progress_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text])))
);

-- TABLE: profiles

CREATE TABLE public.profiles (
    id uuid NOT NULL,
    email text,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    university_id uuid,
    is_email_verified boolean DEFAULT false,
    is_premium boolean DEFAULT false,
    is_admin boolean DEFAULT false,
    marketing_consent boolean DEFAULT false,
    marketing_consent_at timestamp with time zone,
    reminder_count integer DEFAULT 0,
    last_reminder_at timestamp with time zone,
    subscription_consent boolean DEFAULT false,
    subscription_consent_at timestamp with time zone,
    username text,
    is_email_exported boolean DEFAULT false
);

-- COMMENT: COLUMN profiles.subscription_consent

COMMENT ON COLUMN public.profiles.subscription_consent IS 'Records user consent for subscription terms before withdrawal period expiry';

-- COMMENT: COLUMN profiles.subscription_consent_at

COMMENT ON COLUMN public.profiles.subscription_consent_at IS 'Timestamp when subscription consent was given';

-- TABLE: question_comments

CREATE TABLE public.question_comments (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    question_id uuid NOT NULL,
    user_id uuid NOT NULL,
    content text NOT NULL,
    is_private boolean DEFAULT false NOT NULL,
    parent_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- COMMENT: TABLE question_comments

COMMENT ON TABLE public.question_comments IS 'Comments and private notes on questions. Private notes are visible only to the creator. Public comments are visible to all users in the same university on shared questions.';

-- COMMENT: COLUMN question_comments.is_private

COMMENT ON COLUMN public.question_comments.is_private IS 'If true, this is a private note visible only to the creator. If false, this is a public comment visible to university users.';

-- COMMENT: COLUMN question_comments.parent_id

COMMENT ON COLUMN public.question_comments.parent_id IS 'If set, this comment is a reply to another comment. Null indicates a top-level comment.';

-- TABLE: session_question_progress

CREATE TABLE public.session_question_progress (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    session_id uuid NOT NULL,
    user_id uuid NOT NULL,
    question_id uuid NOT NULL,
    last_answer text,
    attempts_count integer DEFAULT 0 NOT NULL,
    is_correct boolean,
    viewed_solution boolean DEFAULT false NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    initial_answer text
);

-- TABLE: subject_jobs

CREATE TABLE public.subject_jobs (
    id uuid NOT NULL,
    type text NOT NULL,
    status text NOT NULL,
    exam_name text,
    university_id uuid,
    only_null_subjects boolean,
    available_subjects text[],
    user_id uuid,
    payload jsonb,
    progress integer DEFAULT 0 NOT NULL,
    total integer DEFAULT 0 NOT NULL,
    errors integer DEFAULT 0 NOT NULL,
    message text,
    result jsonb,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT subject_jobs_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'processing'::text, 'completed'::text, 'failed'::text]))),
    CONSTRAINT subject_jobs_type_check CHECK ((type = ANY (ARRAY['assign'::text, 'reassign'::text])))
);

-- TABLE: subscribers

CREATE TABLE public.subscribers (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    email text NOT NULL,
    stripe_customer_id text,
    subscribed boolean DEFAULT false NOT NULL,
    subscription_tier text,
    subscription_end timestamp with time zone,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

-- TABLE: training_sessions

CREATE TABLE public.training_sessions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    title text NOT NULL,
    filter_settings jsonb NOT NULL,
    question_ids uuid[] NOT NULL,
    current_index integer DEFAULT 0 NOT NULL,
    total_questions integer DEFAULT 0 NOT NULL,
    status text DEFAULT 'active'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT training_sessions_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'completed'::text])))
);

-- TABLE: universities

CREATE TABLE public.universities (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    name text NOT NULL,
    email_domain text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- TABLE: university_moderators

CREATE TABLE public.university_moderators (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    university_id uuid NOT NULL,
    user_id uuid NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    created_by uuid
);

-- TABLE: upcoming_exam_questions

CREATE TABLE public.upcoming_exam_questions (
    exam_id uuid NOT NULL,
    question_id uuid NOT NULL,
    source text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT upcoming_exam_questions_source_check CHECK ((source = ANY (ARRAY['personal'::text, 'university'::text])))
);

-- TABLE: upcoming_exams

CREATE TABLE public.upcoming_exams (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    title text NOT NULL,
    due_date timestamp with time zone NOT NULL,
    description text,
    subject text,
    created_by uuid NOT NULL,
    university_id uuid,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    exam_name text
);

-- TABLE: user_ai_comment_usage

CREATE TABLE public.user_ai_comment_usage (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    date date NOT NULL,
    usage_count integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- TABLE: user_ignored_questions

CREATE TABLE public.user_ignored_questions (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    question_id uuid NOT NULL,
    marked_unclear_at timestamp with time zone DEFAULT now() NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL
);

-- TABLE: user_preferences

CREATE TABLE public.user_preferences (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    immediate_feedback boolean DEFAULT false,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()),
    updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()),
    archived_datasets text[] DEFAULT '{}'::text[],
    selected_university_datasets text[] DEFAULT '{}'::text[],
    keyboard_bindings jsonb DEFAULT '{"answerA": "1", "answerB": "2", "answerC": "3", "answerD": "4", "answerE": "5", "nextQuestion": " ", "showSolution": "s", "confirmAnswer": " "}'::jsonb,
    statistics_date_range jsonb DEFAULT '{"preset": "all"}'::jsonb,
    selected_ai_models jsonb DEFAULT '["chatgpt", "new-gemini", "new-claude", "mistral", "perplexity", "deepseek"]'::jsonb,
    enhanced_ai_version text DEFAULT 'none'::text,
    CONSTRAINT user_preferences_enhanced_ai_version_check CHECK ((enhanced_ai_version = ANY (ARRAY['none'::text, 'chatgpt'::text, 'gemini'::text, 'claude'::text])))
);

-- COMMENT: COLUMN user_preferences.statistics_date_range

COMMENT ON COLUMN public.user_preferences.statistics_date_range IS 'Date range filter for dashboard statistics: {preset: "all"|"7days"|"30days"|"90days"|"custom", start?: ISO date, end?: ISO date}';

-- TABLE: user_private_ai_quota

CREATE TABLE public.user_private_ai_quota (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid NOT NULL,
    month_start date NOT NULL,
    free_used_count integer DEFAULT 0 NOT NULL,
    paid_credits_remaining integer DEFAULT 0 NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

-- TABLE: user_progress

CREATE TABLE public.user_progress (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    user_id uuid,
    question_id uuid,
    user_answer text,
    is_correct boolean,
    created_at timestamp with time zone DEFAULT timezone('utc'::text, now()) NOT NULL,
    attempts_count integer DEFAULT 1,
    updated_at timestamp with time zone DEFAULT timezone('utc'::text, now()),
    user_difficulty integer
);

-- CONSTRAINT: ai_answer_comments ai_answer_comments_pkey

ALTER TABLE ONLY public.ai_answer_comments
    ADD CONSTRAINT ai_answer_comments_pkey PRIMARY KEY (id);

-- CONSTRAINT: ai_commentary_batch_jobs ai_commentary_batch_jobs_pkey

ALTER TABLE ONLY public.ai_commentary_batch_jobs
    ADD CONSTRAINT ai_commentary_batch_jobs_pkey PRIMARY KEY (id);

-- CONSTRAINT: ai_commentary_batch_jobs ai_commentary_batch_jobs_provider_batch_id_key

ALTER TABLE ONLY public.ai_commentary_batch_jobs
    ADD CONSTRAINT ai_commentary_batch_jobs_provider_batch_id_key UNIQUE (provider, batch_id);

-- CONSTRAINT: ai_commentary_job_queue ai_commentary_job_queue_pkey

ALTER TABLE ONLY public.ai_commentary_job_queue
    ADD CONSTRAINT ai_commentary_job_queue_pkey PRIMARY KEY (id);

-- CONSTRAINT: ai_commentary_job_queue ai_commentary_job_queue_question_id_key

ALTER TABLE ONLY public.ai_commentary_job_queue
    ADD CONSTRAINT ai_commentary_job_queue_question_id_key UNIQUE (question_id);

-- CONSTRAINT: ai_commentary_priority ai_commentary_priority_pkey

ALTER TABLE ONLY public.ai_commentary_priority
    ADD CONSTRAINT ai_commentary_priority_pkey PRIMARY KEY (question_id);

-- CONSTRAINT: ai_commentary_settings ai_commentary_settings_pkey

ALTER TABLE ONLY public.ai_commentary_settings
    ADD CONSTRAINT ai_commentary_settings_pkey PRIMARY KEY (id);

-- CONSTRAINT: ai_commentary_state ai_commentary_state_pkey

ALTER TABLE ONLY public.ai_commentary_state
    ADD CONSTRAINT ai_commentary_state_pkey PRIMARY KEY (question_id);

-- CONSTRAINT: ai_commentary_summaries ai_commentary_summaries_pkey

ALTER TABLE ONLY public.ai_commentary_summaries
    ADD CONSTRAINT ai_commentary_summaries_pkey PRIMARY KEY (id);

-- CONSTRAINT: ai_private_credits_ledger ai_private_credits_ledger_pkey

ALTER TABLE ONLY public.ai_private_credits_ledger
    ADD CONSTRAINT ai_private_credits_ledger_pkey PRIMARY KEY (id);

-- CONSTRAINT: ai_private_credits_ledger ai_private_credits_ledger_source_ref_key

ALTER TABLE ONLY public.ai_private_credits_ledger
    ADD CONSTRAINT ai_private_credits_ledger_source_ref_key UNIQUE (source, ref);

-- CONSTRAINT: ai_private_quota_ledger ai_private_quota_ledger_pkey

ALTER TABLE ONLY public.ai_private_quota_ledger
    ADD CONSTRAINT ai_private_quota_ledger_pkey PRIMARY KEY (id);

-- CONSTRAINT: ai_private_quota_ledger ai_private_quota_ledger_user_id_question_id_kind_key

ALTER TABLE ONLY public.ai_private_quota_ledger
    ADD CONSTRAINT ai_private_quota_ledger_user_id_question_id_kind_key UNIQUE (user_id, question_id, kind);

-- CONSTRAINT: campaigns campaigns_pkey

ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_pkey PRIMARY KEY (id);

-- CONSTRAINT: contract_cancellations contract_cancellations_pkey

ALTER TABLE ONLY public.contract_cancellations
    ADD CONSTRAINT contract_cancellations_pkey PRIMARY KEY (id);

-- CONSTRAINT: disposable_email_blocklist disposable_email_blocklist_pkey

ALTER TABLE ONLY public.disposable_email_blocklist
    ADD CONSTRAINT disposable_email_blocklist_pkey PRIMARY KEY (id);

-- CONSTRAINT: job_progress job_progress_pkey

ALTER TABLE ONLY public.job_progress
    ADD CONSTRAINT job_progress_pkey PRIMARY KEY (id);

-- CONSTRAINT: profiles profiles_pkey

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_pkey PRIMARY KEY (id);

-- CONSTRAINT: question_comments question_comments_pkey

ALTER TABLE ONLY public.question_comments
    ADD CONSTRAINT question_comments_pkey PRIMARY KEY (id);

-- CONSTRAINT: questions questions_pkey

ALTER TABLE ONLY public.questions
    ADD CONSTRAINT questions_pkey PRIMARY KEY (id);

-- CONSTRAINT: session_question_progress session_question_progress_pkey

ALTER TABLE ONLY public.session_question_progress
    ADD CONSTRAINT session_question_progress_pkey PRIMARY KEY (id);

-- CONSTRAINT: session_question_progress session_question_progress_session_id_user_id_question_id_key

ALTER TABLE ONLY public.session_question_progress
    ADD CONSTRAINT session_question_progress_session_id_user_id_question_id_key UNIQUE (session_id, user_id, question_id);

-- CONSTRAINT: subject_jobs subject_jobs_pkey

ALTER TABLE ONLY public.subject_jobs
    ADD CONSTRAINT subject_jobs_pkey PRIMARY KEY (id);

-- CONSTRAINT: subscribers subscribers_email_key

ALTER TABLE ONLY public.subscribers
    ADD CONSTRAINT subscribers_email_key UNIQUE (email);

-- CONSTRAINT: subscribers subscribers_pkey

ALTER TABLE ONLY public.subscribers
    ADD CONSTRAINT subscribers_pkey PRIMARY KEY (id);

-- CONSTRAINT: training_sessions training_sessions_pkey

ALTER TABLE ONLY public.training_sessions
    ADD CONSTRAINT training_sessions_pkey PRIMARY KEY (id);

-- CONSTRAINT: user_preferences unique_user_preferences

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT unique_user_preferences UNIQUE (user_id);

-- CONSTRAINT: user_progress unique_user_question

ALTER TABLE ONLY public.user_progress
    ADD CONSTRAINT unique_user_question UNIQUE (user_id, question_id);

-- CONSTRAINT: profiles unique_username

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT unique_username UNIQUE (username);

-- CONSTRAINT: universities universities_email_domain_key

ALTER TABLE ONLY public.universities
    ADD CONSTRAINT universities_email_domain_key UNIQUE (email_domain);

-- CONSTRAINT: universities universities_pkey

ALTER TABLE ONLY public.universities
    ADD CONSTRAINT universities_pkey PRIMARY KEY (id);

-- CONSTRAINT: university_moderators university_moderators_pkey

ALTER TABLE ONLY public.university_moderators
    ADD CONSTRAINT university_moderators_pkey PRIMARY KEY (id);

-- CONSTRAINT: university_moderators university_moderators_university_id_user_id_key

ALTER TABLE ONLY public.university_moderators
    ADD CONSTRAINT university_moderators_university_id_user_id_key UNIQUE (university_id, user_id);

-- CONSTRAINT: upcoming_exam_questions upcoming_exam_questions_pkey

ALTER TABLE ONLY public.upcoming_exam_questions
    ADD CONSTRAINT upcoming_exam_questions_pkey PRIMARY KEY (exam_id, question_id);

-- CONSTRAINT: upcoming_exams upcoming_exams_pkey

ALTER TABLE ONLY public.upcoming_exams
    ADD CONSTRAINT upcoming_exams_pkey PRIMARY KEY (id);

-- CONSTRAINT: user_ai_comment_usage user_ai_comment_usage_pkey

ALTER TABLE ONLY public.user_ai_comment_usage
    ADD CONSTRAINT user_ai_comment_usage_pkey PRIMARY KEY (id);

-- CONSTRAINT: user_ai_comment_usage user_ai_comment_usage_user_id_date_key

ALTER TABLE ONLY public.user_ai_comment_usage
    ADD CONSTRAINT user_ai_comment_usage_user_id_date_key UNIQUE (user_id, date);

-- CONSTRAINT: user_preferences user_preferences_pkey

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_pkey PRIMARY KEY (id);

-- CONSTRAINT: user_private_ai_quota user_private_ai_quota_pkey

ALTER TABLE ONLY public.user_private_ai_quota
    ADD CONSTRAINT user_private_ai_quota_pkey PRIMARY KEY (id);

-- CONSTRAINT: user_private_ai_quota user_private_ai_quota_user_id_month_start_key

ALTER TABLE ONLY public.user_private_ai_quota
    ADD CONSTRAINT user_private_ai_quota_user_id_month_start_key UNIQUE (user_id, month_start);

-- CONSTRAINT: user_progress user_progress_pkey

ALTER TABLE ONLY public.user_progress
    ADD CONSTRAINT user_progress_pkey PRIMARY KEY (id);

-- CONSTRAINT: user_ignored_questions user_unclear_questions_pkey

ALTER TABLE ONLY public.user_ignored_questions
    ADD CONSTRAINT user_unclear_questions_pkey PRIMARY KEY (id);

-- CONSTRAINT: user_ignored_questions user_unclear_questions_user_id_question_id_key

ALTER TABLE ONLY public.user_ignored_questions
    ADD CONSTRAINT user_unclear_questions_user_id_question_id_key UNIQUE (user_id, question_id);

-- INDEX: ai_answer_comments_question_id_key

CREATE UNIQUE INDEX ai_answer_comments_question_id_key ON public.ai_answer_comments USING btree (question_id);

-- INDEX: ai_commentary_job_queue_status_idx

CREATE INDEX ai_commentary_job_queue_status_idx ON public.ai_commentary_job_queue USING btree (status, target_level, lease_expires_at);

-- INDEX: ai_commentary_priority_rank_idx

CREATE INDEX ai_commentary_priority_rank_idx ON public.ai_commentary_priority USING btree (rank);

-- INDEX: ai_private_credits_ledger_user_ts_idx

CREATE INDEX ai_private_credits_ledger_user_ts_idx ON public.ai_private_credits_ledger USING btree (user_id, event_ts DESC);

-- INDEX: ai_private_quota_ledger_question_id_idx

CREATE INDEX ai_private_quota_ledger_question_id_idx ON public.ai_private_quota_ledger USING btree (question_id);

-- INDEX: ai_private_quota_ledger_user_ts_idx

CREATE INDEX ai_private_quota_ledger_user_ts_idx ON public.ai_private_quota_ledger USING btree (user_id, event_ts DESC);

-- INDEX: contract_cancellations_email_received_idx

CREATE INDEX contract_cancellations_email_received_idx ON public.contract_cancellations USING btree (email, received_at DESC);

-- INDEX: idx_ai_answer_comments_question_id

CREATE INDEX idx_ai_answer_comments_question_id ON public.ai_answer_comments USING btree (question_id);

-- INDEX: idx_ai_commentary_batch_jobs_batch_id

CREATE INDEX idx_ai_commentary_batch_jobs_batch_id ON public.ai_commentary_batch_jobs USING btree (batch_id);

-- INDEX: idx_ai_commentary_batch_jobs_provider_status

CREATE INDEX idx_ai_commentary_batch_jobs_provider_status ON public.ai_commentary_batch_jobs USING btree (provider, status);

-- INDEX: idx_ai_commentary_summaries_question_id

CREATE INDEX idx_ai_commentary_summaries_question_id ON public.ai_commentary_summaries USING btree (question_id);

-- INDEX: idx_ai_commentary_summaries_question_id_created_at

CREATE INDEX idx_ai_commentary_summaries_question_id_created_at ON public.ai_commentary_summaries USING btree (question_id, created_at);

-- INDEX: idx_campaigns_active

CREATE INDEX idx_campaigns_active ON public.campaigns USING btree (active, end_date) WHERE (active = true);

-- INDEX: idx_campaigns_created_by

CREATE INDEX idx_campaigns_created_by ON public.campaigns USING btree (created_by);

-- INDEX: idx_campaigns_show_to_premium

CREATE INDEX idx_campaigns_show_to_premium ON public.campaigns USING btree (show_to_premium);

-- INDEX: idx_campaigns_type

CREATE INDEX idx_campaigns_type ON public.campaigns USING btree (campaign_type);

-- INDEX: idx_disposable_email_blocklist_domains

CREATE INDEX idx_disposable_email_blocklist_domains ON public.disposable_email_blocklist USING gin (domains);

-- INDEX: idx_profiles_university_id

CREATE INDEX idx_profiles_university_id ON public.profiles USING btree (university_id);

-- INDEX: idx_profiles_username

CREATE INDEX idx_profiles_username ON public.profiles USING btree (username);

-- INDEX: idx_question_comments_parent_id

CREATE INDEX idx_question_comments_parent_id ON public.question_comments USING btree (parent_id);

-- INDEX: idx_question_comments_private

CREATE INDEX idx_question_comments_private ON public.question_comments USING btree (question_id, is_private);

-- INDEX: idx_question_comments_question_id

CREATE INDEX idx_question_comments_question_id ON public.question_comments USING btree (question_id);

-- INDEX: idx_question_comments_user_id

CREATE INDEX idx_question_comments_user_id ON public.question_comments USING btree (user_id);

-- INDEX: idx_questions_ai_commentary_queued_at

CREATE INDEX idx_questions_ai_commentary_queued_at ON public.questions USING btree (ai_commentary_queued_at);

-- INDEX: idx_questions_ai_commentary_status

CREATE INDEX idx_questions_ai_commentary_status ON public.questions USING btree (ai_commentary_status);

-- INDEX: idx_questions_exam_name

CREATE INDEX idx_questions_exam_name ON public.questions USING btree (exam_name) WHERE (exam_name IS NOT NULL);

-- INDEX: idx_questions_filename

CREATE INDEX idx_questions_filename ON public.questions USING btree (filename);

-- INDEX: idx_questions_image_key

CREATE INDEX idx_questions_image_key ON public.questions USING btree (image_key) WHERE (image_key IS NOT NULL);

-- INDEX: idx_questions_semester

CREATE INDEX idx_questions_semester ON public.questions USING btree (exam_semester) WHERE (exam_semester IS NOT NULL);

-- INDEX: idx_questions_stats_updated

CREATE INDEX idx_questions_stats_updated ON public.questions USING btree (first_answer_stats_updated_at) WHERE (first_answer_stats_updated_at IS NOT NULL);

-- INDEX: idx_questions_university_id

CREATE INDEX idx_questions_university_id ON public.questions USING btree (university_id);

-- INDEX: idx_questions_user_created

CREATE INDEX idx_questions_user_created ON public.questions USING btree (user_id, created_at);

-- INDEX: idx_questions_visibility

CREATE INDEX idx_questions_visibility ON public.questions USING btree (visibility);

-- INDEX: idx_questions_year

CREATE INDEX idx_questions_year ON public.questions USING btree (exam_year) WHERE (exam_year IS NOT NULL);

-- INDEX: idx_session_question_progress_user_id

CREATE INDEX idx_session_question_progress_user_id ON public.session_question_progress USING btree (user_id);

-- INDEX: idx_sqp_question

CREATE INDEX idx_sqp_question ON public.session_question_progress USING btree (question_id);

-- INDEX: idx_sqp_session_user

CREATE INDEX idx_sqp_session_user ON public.session_question_progress USING btree (session_id, user_id);

-- INDEX: idx_sqp_user_question

CREATE INDEX idx_sqp_user_question ON public.session_question_progress USING btree (user_id, question_id);

-- INDEX: idx_sqp_user_session

CREATE INDEX idx_sqp_user_session ON public.session_question_progress USING btree (user_id, session_id);

-- INDEX: idx_subscribers_user_id

CREATE INDEX idx_subscribers_user_id ON public.subscribers USING btree (user_id);

-- INDEX: idx_training_sessions_user

CREATE INDEX idx_training_sessions_user ON public.training_sessions USING btree (user_id, updated_at DESC);

-- INDEX: idx_universities_email_domain

CREATE INDEX idx_universities_email_domain ON public.universities USING btree (email_domain);

-- INDEX: idx_upcoming_exam_questions_exam

CREATE INDEX idx_upcoming_exam_questions_exam ON public.upcoming_exam_questions USING btree (exam_id);

-- INDEX: idx_upcoming_exam_questions_question_id

CREATE INDEX idx_upcoming_exam_questions_question_id ON public.upcoming_exam_questions USING btree (question_id);

-- INDEX: idx_upcoming_exams_created_by

CREATE INDEX idx_upcoming_exams_created_by ON public.upcoming_exams USING btree (created_by);

-- INDEX: idx_upcoming_exams_created_by_due

CREATE INDEX idx_upcoming_exams_created_by_due ON public.upcoming_exams USING btree (created_by, due_date);

-- INDEX: idx_upcoming_exams_due_date

CREATE INDEX idx_upcoming_exams_due_date ON public.upcoming_exams USING btree (due_date);

-- INDEX: idx_upcoming_exams_university_due_date

CREATE INDEX idx_upcoming_exams_university_due_date ON public.upcoming_exams USING btree (university_id, due_date);

-- INDEX: idx_upcoming_exams_university_id

CREATE INDEX idx_upcoming_exams_university_id ON public.upcoming_exams USING btree (university_id);

-- INDEX: idx_user_ai_comment_usage_user_date

CREATE INDEX idx_user_ai_comment_usage_user_date ON public.user_ai_comment_usage USING btree (user_id, date);

-- INDEX: idx_user_progress_question_id

CREATE INDEX idx_user_progress_question_id ON public.user_progress USING btree (question_id);

-- INDEX: idx_user_progress_question_user

CREATE INDEX idx_user_progress_question_user ON public.user_progress USING btree (question_id, user_id);

-- INDEX: idx_user_progress_user_created

CREATE INDEX idx_user_progress_user_created ON public.user_progress USING btree (user_id, created_at);

-- INDEX: idx_user_progress_user_id

CREATE INDEX idx_user_progress_user_id ON public.user_progress USING btree (user_id);

-- INDEX: idx_user_progress_user_updated

CREATE INDEX idx_user_progress_user_updated ON public.user_progress USING btree (user_id, updated_at);

-- INDEX: idx_user_unclear_questions_question_id

CREATE INDEX idx_user_unclear_questions_question_id ON public.user_ignored_questions USING btree (question_id);

-- INDEX: idx_user_unclear_questions_user_id

CREATE INDEX idx_user_unclear_questions_user_id ON public.user_ignored_questions USING btree (user_id);

-- INDEX: questions_created_at_idx

CREATE INDEX questions_created_at_idx ON public.questions USING btree (created_at);

-- INDEX: questions_exam_name_idx

CREATE INDEX questions_exam_name_idx ON public.questions USING btree (exam_name);

-- INDEX: questions_subject_idx

CREATE INDEX questions_subject_idx ON public.questions USING btree (subject);

-- INDEX: subject_jobs_status_type_idx

CREATE INDEX subject_jobs_status_type_idx ON public.subject_jobs USING btree (status, type, created_at);

-- INDEX: university_moderators_created_by_idx

CREATE INDEX university_moderators_created_by_idx ON public.university_moderators USING btree (created_by);

-- INDEX: university_moderators_user_id_idx

CREATE INDEX university_moderators_user_id_idx ON public.university_moderators USING btree (user_id);

-- INDEX: user_private_ai_quota_user_id_idx

CREATE INDEX user_private_ai_quota_user_id_idx ON public.user_private_ai_quota USING btree (user_id);

-- TRIGGER: questions guard_question_image_key_insert

CREATE TRIGGER guard_question_image_key_insert BEFORE INSERT ON public.questions FOR EACH ROW WHEN ((new.image_key <> ''::text)) EXECUTE FUNCTION public.guard_question_image_key();

-- TRIGGER: questions guard_question_image_key_update

CREATE TRIGGER guard_question_image_key_update BEFORE UPDATE ON public.questions FOR EACH ROW WHEN (((new.image_key <> ''::text) AND (new.image_key IS DISTINCT FROM old.image_key))) EXECUTE FUNCTION public.guard_question_image_key();

-- TRIGGER: questions guard_question_ownership

CREATE TRIGGER guard_question_ownership BEFORE UPDATE ON public.questions FOR EACH ROW WHEN (((new.id IS DISTINCT FROM old.id) OR (new.user_id IS DISTINCT FROM old.user_id) OR (new.visibility IS DISTINCT FROM old.visibility) OR (new.university_id IS DISTINCT FROM old.university_id))) EXECUTE FUNCTION public.guard_question_ownership();

-- TRIGGER: campaigns set_campaigns_updated_at_trg

CREATE TRIGGER set_campaigns_updated_at_trg BEFORE INSERT OR UPDATE ON public.campaigns FOR EACH ROW EXECUTE FUNCTION public.set_campaigns_updated_at();

-- TRIGGER: session_question_progress trg_sqp_updated

CREATE TRIGGER trg_sqp_updated BEFORE UPDATE ON public.session_question_progress FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- TRIGGER: training_sessions trg_training_sessions_updated

CREATE TRIGGER trg_training_sessions_updated BEFORE UPDATE ON public.training_sessions FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- TRIGGER: questions trg_university_requeue_ai_commentary

CREATE TRIGGER trg_university_requeue_ai_commentary BEFORE UPDATE ON public.questions FOR EACH ROW EXECUTE FUNCTION public.set_ai_commentary_pending_on_university_edit();

-- TRIGGER: question_comments trigger_update_question_comments_updated_at

CREATE TRIGGER trigger_update_question_comments_updated_at BEFORE UPDATE ON public.question_comments FOR EACH ROW EXECUTE FUNCTION public.update_question_comments_updated_at();

-- TRIGGER: ai_answer_comments update_ai_answer_comments_updated_at

CREATE TRIGGER update_ai_answer_comments_updated_at BEFORE UPDATE ON public.ai_answer_comments FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- TRIGGER: ai_commentary_settings update_ai_commentary_settings_updated_at

CREATE TRIGGER update_ai_commentary_settings_updated_at BEFORE UPDATE ON public.ai_commentary_settings FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- TRIGGER: ai_commentary_summaries update_ai_commentary_summaries_updated_at

CREATE TRIGGER update_ai_commentary_summaries_updated_at BEFORE UPDATE ON public.ai_commentary_summaries FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- TRIGGER: questions update_questions_updated_at

CREATE TRIGGER update_questions_updated_at BEFORE UPDATE ON public.questions FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- TRIGGER: universities update_universities_updated_at

CREATE TRIGGER update_universities_updated_at BEFORE UPDATE ON public.universities FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- TRIGGER: user_preferences update_user_preferences_updated_at

CREATE TRIGGER update_user_preferences_updated_at BEFORE UPDATE ON public.user_preferences FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- TRIGGER: user_progress update_user_progress_updated_at

CREATE TRIGGER update_user_progress_updated_at BEFORE UPDATE ON public.user_progress FOR EACH ROW EXECUTE FUNCTION public.update_updated_at_column();

-- FK CONSTRAINT: ai_answer_comments ai_answer_comments_question_id_fkey

ALTER TABLE ONLY public.ai_answer_comments
    ADD CONSTRAINT ai_answer_comments_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON UPDATE CASCADE ON DELETE CASCADE;

-- FK CONSTRAINT: ai_commentary_job_queue ai_commentary_job_queue_question_id_fkey

ALTER TABLE ONLY public.ai_commentary_job_queue
    ADD CONSTRAINT ai_commentary_job_queue_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;

-- FK CONSTRAINT: ai_commentary_priority ai_commentary_priority_question_id_fkey

ALTER TABLE ONLY public.ai_commentary_priority
    ADD CONSTRAINT ai_commentary_priority_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;

-- FK CONSTRAINT: ai_commentary_state ai_commentary_state_question_id_fkey

ALTER TABLE ONLY public.ai_commentary_state
    ADD CONSTRAINT ai_commentary_state_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;

-- FK CONSTRAINT: ai_commentary_summaries ai_commentary_summaries_question_id_fkey

ALTER TABLE ONLY public.ai_commentary_summaries
    ADD CONSTRAINT ai_commentary_summaries_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id);

-- FK CONSTRAINT: ai_private_credits_ledger ai_private_credits_ledger_user_id_fkey

ALTER TABLE ONLY public.ai_private_credits_ledger
    ADD CONSTRAINT ai_private_credits_ledger_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: ai_private_quota_ledger ai_private_quota_ledger_question_id_fkey

ALTER TABLE ONLY public.ai_private_quota_ledger
    ADD CONSTRAINT ai_private_quota_ledger_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE SET NULL;

-- FK CONSTRAINT: ai_private_quota_ledger ai_private_quota_ledger_user_id_fkey

ALTER TABLE ONLY public.ai_private_quota_ledger
    ADD CONSTRAINT ai_private_quota_ledger_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: campaigns campaigns_created_by_fkey

ALTER TABLE ONLY public.campaigns
    ADD CONSTRAINT campaigns_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);

-- FK CONSTRAINT: profiles profiles_id_fkey

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_id_fkey FOREIGN KEY (id) REFERENCES auth.users(id);

-- FK CONSTRAINT: profiles profiles_university_id_fkey

ALTER TABLE ONLY public.profiles
    ADD CONSTRAINT profiles_university_id_fkey FOREIGN KEY (university_id) REFERENCES public.universities(id);

-- FK CONSTRAINT: question_comments question_comments_parent_id_fkey

ALTER TABLE ONLY public.question_comments
    ADD CONSTRAINT question_comments_parent_id_fkey FOREIGN KEY (parent_id) REFERENCES public.question_comments(id) ON DELETE CASCADE;

-- FK CONSTRAINT: question_comments question_comments_question_id_fkey

ALTER TABLE ONLY public.question_comments
    ADD CONSTRAINT question_comments_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;

-- FK CONSTRAINT: question_comments question_comments_user_id_fkey

ALTER TABLE ONLY public.question_comments
    ADD CONSTRAINT question_comments_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: questions questions_university_id_fkey

ALTER TABLE ONLY public.questions
    ADD CONSTRAINT questions_university_id_fkey FOREIGN KEY (university_id) REFERENCES public.universities(id);

-- FK CONSTRAINT: questions questions_user_id_fkey

ALTER TABLE ONLY public.questions
    ADD CONSTRAINT questions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);

-- FK CONSTRAINT: session_question_progress session_question_progress_question_id_fkey

ALTER TABLE ONLY public.session_question_progress
    ADD CONSTRAINT session_question_progress_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;

-- FK CONSTRAINT: session_question_progress session_question_progress_session_id_fkey

ALTER TABLE ONLY public.session_question_progress
    ADD CONSTRAINT session_question_progress_session_id_fkey FOREIGN KEY (session_id) REFERENCES public.training_sessions(id) ON DELETE CASCADE;

-- FK CONSTRAINT: session_question_progress session_question_progress_user_id_fkey

ALTER TABLE ONLY public.session_question_progress
    ADD CONSTRAINT session_question_progress_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: subscribers subscribers_user_id_fkey

ALTER TABLE ONLY public.subscribers
    ADD CONSTRAINT subscribers_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: training_sessions training_sessions_user_id_fkey

ALTER TABLE ONLY public.training_sessions
    ADD CONSTRAINT training_sessions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: university_moderators university_moderators_created_by_fkey

ALTER TABLE ONLY public.university_moderators
    ADD CONSTRAINT university_moderators_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id);

-- FK CONSTRAINT: university_moderators university_moderators_university_id_fkey

ALTER TABLE ONLY public.university_moderators
    ADD CONSTRAINT university_moderators_university_id_fkey FOREIGN KEY (university_id) REFERENCES public.universities(id) ON DELETE CASCADE;

-- FK CONSTRAINT: university_moderators university_moderators_user_id_fkey

ALTER TABLE ONLY public.university_moderators
    ADD CONSTRAINT university_moderators_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: upcoming_exam_questions upcoming_exam_questions_exam_id_fkey

ALTER TABLE ONLY public.upcoming_exam_questions
    ADD CONSTRAINT upcoming_exam_questions_exam_id_fkey FOREIGN KEY (exam_id) REFERENCES public.upcoming_exams(id) ON DELETE CASCADE;

-- FK CONSTRAINT: upcoming_exam_questions upcoming_exam_questions_question_id_fkey

ALTER TABLE ONLY public.upcoming_exam_questions
    ADD CONSTRAINT upcoming_exam_questions_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;

-- FK CONSTRAINT: upcoming_exams upcoming_exams_created_by_fkey

ALTER TABLE ONLY public.upcoming_exams
    ADD CONSTRAINT upcoming_exams_created_by_fkey FOREIGN KEY (created_by) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: upcoming_exams upcoming_exams_university_id_fkey

ALTER TABLE ONLY public.upcoming_exams
    ADD CONSTRAINT upcoming_exams_university_id_fkey FOREIGN KEY (university_id) REFERENCES public.universities(id) ON DELETE SET NULL;

-- FK CONSTRAINT: user_ai_comment_usage user_ai_comment_usage_user_id_fkey

ALTER TABLE ONLY public.user_ai_comment_usage
    ADD CONSTRAINT user_ai_comment_usage_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: user_preferences user_preferences_user_id_fkey

ALTER TABLE ONLY public.user_preferences
    ADD CONSTRAINT user_preferences_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- FK CONSTRAINT: user_private_ai_quota user_private_ai_quota_user_id_fkey

ALTER TABLE ONLY public.user_private_ai_quota
    ADD CONSTRAINT user_private_ai_quota_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);

-- FK CONSTRAINT: user_progress user_progress_question_id_fkey

ALTER TABLE ONLY public.user_progress
    ADD CONSTRAINT user_progress_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id);

-- FK CONSTRAINT: user_progress user_progress_user_id_fkey

ALTER TABLE ONLY public.user_progress
    ADD CONSTRAINT user_progress_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id);

-- FK CONSTRAINT: user_ignored_questions user_unclear_questions_question_id_fkey

ALTER TABLE ONLY public.user_ignored_questions
    ADD CONSTRAINT user_unclear_questions_question_id_fkey FOREIGN KEY (question_id) REFERENCES public.questions(id) ON DELETE CASCADE;

-- FK CONSTRAINT: user_ignored_questions user_unclear_questions_user_id_fkey

ALTER TABLE ONLY public.user_ignored_questions
    ADD CONSTRAINT user_unclear_questions_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE CASCADE;

-- POLICY: campaigns Admins can delete campaigns

CREATE POLICY "Admins can delete campaigns" ON public.campaigns FOR DELETE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true)))));

-- POLICY: campaigns Admins can insert campaigns

CREATE POLICY "Admins can insert campaigns" ON public.campaigns FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true)))));

-- POLICY: campaigns Admins can update campaigns

CREATE POLICY "Admins can update campaigns" ON public.campaigns FOR UPDATE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true)))));

-- POLICY: universities Allow public read access to universities

CREATE POLICY "Allow public read access to universities" ON public.universities FOR SELECT USING (true);

-- POLICY: user_ignored_questions Enable delete for own unclear questions

CREATE POLICY "Enable delete for own unclear questions" ON public.user_ignored_questions FOR DELETE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: questions Enable delete for users and admins

CREATE POLICY "Enable delete for users and admins" ON public.questions FOR DELETE TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR ((visibility = 'university'::text) AND (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true) AND (profiles.is_email_verified = true) AND (profiles.university_id = questions.university_id)))))));

-- POLICY: questions Enable insert for authenticated users

CREATE POLICY "Enable insert for authenticated users" ON public.questions FOR INSERT TO authenticated WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND (((visibility = 'private'::text) AND (university_id IS NULL)) OR ((visibility = 'university'::text) AND (university_id = ( SELECT p.university_id
   FROM public.profiles p
  WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND p.is_email_verified)))) OR ((visibility = 'public'::text) AND (university_id IS NULL) AND ( SELECT (EXISTS ( SELECT 1
           FROM public.profiles p
          WHERE ((p.id = ( SELECT auth.uid() AS uid)) AND p.is_email_verified AND (p.university_id IS NOT NULL)))) AS "exists")))));

-- POLICY: user_preferences Enable insert for own preferences

CREATE POLICY "Enable insert for own preferences" ON public.user_preferences FOR INSERT TO authenticated WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: user_ignored_questions Enable insert for own unclear questions

CREATE POLICY "Enable insert for own unclear questions" ON public.user_ignored_questions FOR INSERT TO authenticated WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: user_ai_comment_usage Enable insert for own usage

CREATE POLICY "Enable insert for own usage" ON public.user_ai_comment_usage FOR INSERT TO authenticated WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: ai_commentary_settings Enable read access for all users

CREATE POLICY "Enable read access for all users" ON public.ai_commentary_settings FOR SELECT TO authenticated USING (true);

-- POLICY: ai_answer_comments Enable read access for authenticated users

CREATE POLICY "Enable read access for authenticated users" ON public.ai_answer_comments FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.questions q
  WHERE (q.id = ai_answer_comments.question_id))));

-- POLICY: ai_commentary_summaries Enable read access for authenticated users

CREATE POLICY "Enable read access for authenticated users" ON public.ai_commentary_summaries FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.questions q
  WHERE (q.id = ai_commentary_summaries.question_id))));

-- POLICY: user_preferences Enable read access for own preferences

CREATE POLICY "Enable read access for own preferences" ON public.user_preferences FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: subscribers Enable read access for own subscription

CREATE POLICY "Enable read access for own subscription" ON public.subscribers FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: user_ignored_questions Enable read access for own unclear questions

CREATE POLICY "Enable read access for own unclear questions" ON public.user_ignored_questions FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: user_ai_comment_usage Enable read access for own usage

CREATE POLICY "Enable read access for own usage" ON public.user_ai_comment_usage FOR SELECT TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: questions Enable read access for users

CREATE POLICY "Enable read access for users" ON public.questions FOR SELECT TO authenticated USING (((visibility = 'public'::text) OR (( SELECT auth.uid() AS uid) = user_id) OR ((visibility = 'university'::text) AND (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_email_verified = true) AND (profiles.university_id = questions.university_id)))))));

-- POLICY: user_preferences Enable update for own preferences

CREATE POLICY "Enable update for own preferences" ON public.user_preferences FOR UPDATE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: user_ai_comment_usage Enable update for own usage

CREATE POLICY "Enable update for own usage" ON public.user_ai_comment_usage FOR UPDATE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: questions Enable update for users and admins

CREATE POLICY "Enable update for users and admins" ON public.questions FOR UPDATE TO authenticated USING (((( SELECT auth.uid() AS uid) = user_id) OR ((visibility = 'university'::text) AND (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_email_verified = true) AND (profiles.university_id = questions.university_id))))) OR (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true)))))) WITH CHECK (((( SELECT auth.uid() AS uid) = user_id) OR ((visibility = 'university'::text) AND (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_email_verified = true) AND (profiles.university_id = questions.university_id))))) OR (EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true))))));

-- POLICY: question_comments Users can delete their own comments

CREATE POLICY "Users can delete their own comments" ON public.question_comments FOR DELETE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: profiles Users can delete their own profile

CREATE POLICY "Users can delete their own profile" ON public.profiles FOR DELETE TO authenticated USING ((id = ( SELECT auth.uid() AS uid)));

-- POLICY: user_progress Users can delete their own progress

CREATE POLICY "Users can delete their own progress" ON public.user_progress FOR DELETE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

-- POLICY: question_comments Users can insert their own comments

CREATE POLICY "Users can insert their own comments" ON public.question_comments FOR INSERT TO authenticated WITH CHECK (((user_id = ( SELECT auth.uid() AS uid)) AND ((is_private = true) OR ((is_private = false) AND (EXISTS ( SELECT 1
   FROM (public.questions q
     JOIN public.profiles p ON ((p.id = ( SELECT auth.uid() AS uid))))
  WHERE ((q.id = question_comments.question_id) AND (q.visibility = 'university'::text) AND (q.university_id = p.university_id))))))));

-- POLICY: user_private_ai_quota Users can insert their own private AI quota row

CREATE POLICY "Users can insert their own private AI quota row" ON public.user_private_ai_quota FOR INSERT WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: profiles Users can insert their own profiles (secure)

CREATE POLICY "Users can insert their own profiles (secure)" ON public.profiles FOR INSERT TO authenticated WITH CHECK (((( SELECT auth.uid() AS uid) = id) AND (is_admin = false) AND (is_premium = false)));

-- POLICY: user_progress Users can insert their own progress

CREATE POLICY "Users can insert their own progress" ON public.user_progress FOR INSERT TO authenticated WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

-- POLICY: campaigns Users can read active campaigns

CREATE POLICY "Users can read active campaigns" ON public.campaigns FOR SELECT TO authenticated USING (((active = true) AND ((end_date IS NULL) OR (end_date > now()))));

-- POLICY: user_private_ai_quota Users can read their own private AI quota

CREATE POLICY "Users can read their own private AI quota" ON public.user_private_ai_quota FOR SELECT USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: question_comments Users can update their own comments

CREATE POLICY "Users can update their own comments" ON public.question_comments FOR UPDATE TO authenticated USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: user_private_ai_quota Users can update their own private AI quota row

CREATE POLICY "Users can update their own private AI quota row" ON public.user_private_ai_quota FOR UPDATE USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: profiles Users can update their own profile (secure)

CREATE POLICY "Users can update their own profile (secure)" ON public.profiles FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = id)) WITH CHECK ((( SELECT auth.uid() AS uid) = id));

-- POLICY: user_progress Users can update their own progress

CREATE POLICY "Users can update their own progress" ON public.user_progress FOR UPDATE TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

-- POLICY: profiles Users can view their own profile

CREATE POLICY "Users can view their own profile" ON public.profiles FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = id));

-- POLICY: user_progress Users can view their own progress

CREATE POLICY "Users can view their own progress" ON public.user_progress FOR SELECT TO authenticated USING ((( SELECT auth.uid() AS uid) = user_id));

-- ROW SECURITY: ai_answer_comments

ALTER TABLE public.ai_answer_comments ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: ai_commentary_batch_jobs

ALTER TABLE public.ai_commentary_batch_jobs ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: ai_commentary_job_queue

ALTER TABLE public.ai_commentary_job_queue ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: ai_commentary_priority

ALTER TABLE public.ai_commentary_priority ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: ai_commentary_settings

ALTER TABLE public.ai_commentary_settings ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: ai_commentary_state

ALTER TABLE public.ai_commentary_state ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: ai_commentary_summaries

ALTER TABLE public.ai_commentary_summaries ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: ai_private_credits_ledger

ALTER TABLE public.ai_private_credits_ledger ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: ai_private_quota_ledger

ALTER TABLE public.ai_private_quota_ledger ENABLE ROW LEVEL SECURITY;

-- POLICY: question_comments auth_can_read_allowed_comments

CREATE POLICY auth_can_read_allowed_comments ON public.question_comments FOR SELECT TO authenticated USING ((((is_private = true) AND (user_id = ( SELECT auth.uid() AS uid))) OR ((is_private = false) AND (EXISTS ( SELECT 1
   FROM (public.questions q
     JOIN public.profiles p ON ((p.id = ( SELECT auth.uid() AS uid))))
  WHERE ((q.id = question_comments.question_id) AND (q.visibility = 'university'::text) AND (p.is_email_verified = true) AND (q.university_id = p.university_id)))))));

-- ROW SECURITY: campaigns

ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: contract_cancellations

ALTER TABLE public.contract_cancellations ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: disposable_email_blocklist

ALTER TABLE public.disposable_email_blocklist ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: job_progress

ALTER TABLE public.job_progress ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: profiles

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: question_comments

ALTER TABLE public.question_comments ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: questions

ALTER TABLE public.questions ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: session_question_progress

ALTER TABLE public.session_question_progress ENABLE ROW LEVEL SECURITY;

-- POLICY: session_question_progress sqp_delete

CREATE POLICY sqp_delete ON public.session_question_progress FOR DELETE USING ((( SELECT auth.uid() AS uid) = user_id));

-- POLICY: session_question_progress sqp_insert

CREATE POLICY sqp_insert ON public.session_question_progress FOR INSERT WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

-- POLICY: session_question_progress sqp_select

CREATE POLICY sqp_select ON public.session_question_progress FOR SELECT USING ((( SELECT auth.uid() AS uid) = user_id));

-- POLICY: session_question_progress sqp_update

CREATE POLICY sqp_update ON public.session_question_progress FOR UPDATE USING ((( SELECT auth.uid() AS uid) = user_id)) WITH CHECK ((( SELECT auth.uid() AS uid) = user_id));

-- ROW SECURITY: subject_jobs

ALTER TABLE public.subject_jobs ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: subscribers

ALTER TABLE public.subscribers ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: training_sessions

ALTER TABLE public.training_sessions ENABLE ROW LEVEL SECURITY;

-- POLICY: training_sessions training_sessions_delete

CREATE POLICY training_sessions_delete ON public.training_sessions FOR DELETE USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: training_sessions training_sessions_insert

CREATE POLICY training_sessions_insert ON public.training_sessions FOR INSERT WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: training_sessions training_sessions_select

CREATE POLICY training_sessions_select ON public.training_sessions FOR SELECT USING ((user_id = ( SELECT auth.uid() AS uid)));

-- POLICY: training_sessions training_sessions_update

CREATE POLICY training_sessions_update ON public.training_sessions FOR UPDATE USING ((user_id = ( SELECT auth.uid() AS uid))) WITH CHECK ((user_id = ( SELECT auth.uid() AS uid)));

-- ROW SECURITY: universities

ALTER TABLE public.universities ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: university_moderators

ALTER TABLE public.university_moderators ENABLE ROW LEVEL SECURITY;

-- POLICY: university_moderators university_moderators_delete

CREATE POLICY university_moderators_delete ON public.university_moderators FOR DELETE USING ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true)))));

-- POLICY: university_moderators university_moderators_insert

CREATE POLICY university_moderators_insert ON public.university_moderators FOR INSERT WITH CHECK ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true)))));

-- POLICY: university_moderators university_moderators_select

CREATE POLICY university_moderators_select ON public.university_moderators FOR SELECT USING (((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true)))) OR (university_id IN ( SELECT profiles.university_id
   FROM public.profiles
  WHERE (profiles.id = ( SELECT auth.uid() AS uid))))));

-- POLICY: university_moderators university_moderators_update

CREATE POLICY university_moderators_update ON public.university_moderators FOR UPDATE USING ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true))))) WITH CHECK ((EXISTS ( SELECT 1
   FROM public.profiles
  WHERE ((profiles.id = ( SELECT auth.uid() AS uid)) AND (profiles.is_admin = true)))));

-- ROW SECURITY: upcoming_exam_questions

ALTER TABLE public.upcoming_exam_questions ENABLE ROW LEVEL SECURITY;

-- POLICY: upcoming_exam_questions upcoming_exam_questions_delete_by_owner

CREATE POLICY upcoming_exam_questions_delete_by_owner ON public.upcoming_exam_questions FOR DELETE TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.upcoming_exams e
  WHERE ((e.id = upcoming_exam_questions.exam_id) AND (e.created_by = ( SELECT auth.uid() AS uid))))));

-- POLICY: upcoming_exam_questions upcoming_exam_questions_insert_by_owner

CREATE POLICY upcoming_exam_questions_insert_by_owner ON public.upcoming_exam_questions FOR INSERT TO authenticated WITH CHECK ((EXISTS ( SELECT 1
   FROM public.upcoming_exams e
  WHERE ((e.id = upcoming_exam_questions.exam_id) AND (e.created_by = ( SELECT auth.uid() AS uid))))));

-- POLICY: upcoming_exam_questions upcoming_exam_questions_select_by_owner

CREATE POLICY upcoming_exam_questions_select_by_owner ON public.upcoming_exam_questions FOR SELECT TO authenticated USING ((EXISTS ( SELECT 1
   FROM public.upcoming_exams e
  WHERE ((e.id = upcoming_exam_questions.exam_id) AND (e.created_by = ( SELECT auth.uid() AS uid))))));

-- ROW SECURITY: upcoming_exams

ALTER TABLE public.upcoming_exams ENABLE ROW LEVEL SECURITY;

-- POLICY: upcoming_exams upcoming_exams_delete_own

CREATE POLICY upcoming_exams_delete_own ON public.upcoming_exams FOR DELETE USING ((( SELECT auth.uid() AS uid) = created_by));

-- POLICY: upcoming_exams upcoming_exams_insert_own

CREATE POLICY upcoming_exams_insert_own ON public.upcoming_exams FOR INSERT WITH CHECK ((( SELECT auth.uid() AS uid) = created_by));

-- POLICY: upcoming_exams upcoming_exams_select_own

CREATE POLICY upcoming_exams_select_own ON public.upcoming_exams FOR SELECT USING ((( SELECT auth.uid() AS uid) = created_by));

-- POLICY: upcoming_exams upcoming_exams_update_own

CREATE POLICY upcoming_exams_update_own ON public.upcoming_exams FOR UPDATE USING ((( SELECT auth.uid() AS uid) = created_by));

-- ROW SECURITY: user_ai_comment_usage

ALTER TABLE public.user_ai_comment_usage ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: user_ignored_questions

ALTER TABLE public.user_ignored_questions ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: user_preferences

ALTER TABLE public.user_preferences ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: user_private_ai_quota

ALTER TABLE public.user_private_ai_quota ENABLE ROW LEVEL SECURITY;

-- ROW SECURITY: user_progress

ALTER TABLE public.user_progress ENABLE ROW LEVEL SECURITY;

reset search_path;
reset check_function_bodies;

-- Triggers on auth.users: every sign-up gets a profile
CREATE TRIGGER on_auth_user_created AFTER INSERT ON auth.users FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();
CREATE TRIGGER trg_sync_profile_email_verified AFTER INSERT OR UPDATE OF email_confirmed_at ON auth.users FOR EACH ROW EXECUTE FUNCTION public.sync_profile_email_verified();

-- Storage buckets
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types) values
  ('exam-images', 'exam-images', false, 10485760,
   array['image/png', 'image/jpeg', 'image/jpg', 'image/gif', 'image/webp']),
  ('questions', 'questions', false, null, null),
  ('temp_pdfs', 'temp_pdfs', false, null, null)
on conflict (id) do nothing;

-- Storage policies
create policy "Allow authenticated users to upload PDFs" on storage.objects for insert to authenticated with check (((bucket_id = 'temp_pdfs'::text) AND (lower(storage.extension(name)) = '.pdf'::text)));
create policy "Allow authenticated users to upload attachments" on storage.objects for insert to authenticated with check ((bucket_id = 'question_attachments'::text));
create policy "Allow authenticated users to upload exam images 1cmuz8m_0" on storage.objects for insert to authenticated with check (((bucket_id = 'exam-images'::text) AND ( SELECT public.is_admin() AS is_admin)));
create policy "Allow authenticated users to upload images" on storage.objects for insert to authenticated with check (((bucket_id = 'question_images'::text) AND ((lower(storage.extension(name)) = '.jpg'::text) OR (lower(storage.extension(name)) = '.jpeg'::text) OR (lower(storage.extension(name)) = '.png'::text))));
create policy "Allow public to read question attachments" on storage.objects for select to public using ((bucket_id = 'question_attachments'::text));
create policy "Allow public to read question images" on storage.objects for select to public using ((bucket_id = 'question_images'::text));
create policy "Allow users to delete their own PDFs" on storage.objects for delete to authenticated using (((bucket_id = 'temp_pdfs'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy "Allow users to read their own PDFs" on storage.objects for select to authenticated using (((bucket_id = 'temp_pdfs'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy "Allow users to upload their own PDFs" on storage.objects for insert to authenticated with check (((bucket_id = 'temp_pdfs'::text) AND ((storage.foldername(name))[1] = (auth.uid())::text)));
create policy "Unser can see images 1cmuz8m_0" on storage.objects for select to authenticated using (((bucket_id = 'exam-images'::text) AND ((owner_id = (( SELECT auth.uid() AS uid))::text) OR (EXISTS ( SELECT 1
   FROM public.questions q
  WHERE (q.image_key = objects.name))))));
create policy "Users can delete their own temp PDFs" on storage.objects for delete to authenticated using (((bucket_id = 'temp_pdfs'::text) AND (auth.uid() = owner)));
create policy "Users can read their own temp PDFs" on storage.objects for select to authenticated using (((bucket_id = 'temp_pdfs'::text) AND (auth.uid() = owner)));

-- Grants, stated in full for every table, view and function: revoke first, so
-- the default privileges above leave nothing behind.
revoke all on table public."ai_answer_comments" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_answer_comments" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_answer_comments" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_answer_comments" to service_role;
revoke all on table public."ai_commentary_batch_jobs" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_batch_jobs" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_batch_jobs" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_batch_jobs" to service_role;
revoke all on table public."ai_commentary_job_queue" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_job_queue" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_job_queue" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_job_queue" to service_role;
revoke all on table public."ai_commentary_pipeline_status" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_pipeline_status" to service_role;
revoke all on table public."ai_commentary_priority" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_priority" to service_role;
revoke all on table public."ai_commentary_priority_open" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_priority_open" to service_role;
revoke all on table public."ai_commentary_settings" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_settings" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_settings" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_settings" to service_role;
revoke all on table public."ai_commentary_state" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_state" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_state" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_state" to service_role;
revoke all on table public."ai_commentary_summaries" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_summaries" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_summaries" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_commentary_summaries" to service_role;
revoke all on table public."ai_private_credits_ledger" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_private_credits_ledger" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_private_credits_ledger" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_private_credits_ledger" to service_role;
revoke all on table public."ai_private_quota_ledger" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_private_quota_ledger" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_private_quota_ledger" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."ai_private_quota_ledger" to service_role;
revoke all on table public."campaigns" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."campaigns" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."campaigns" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."campaigns" to service_role;
revoke all on table public."contract_cancellations" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."contract_cancellations" to service_role;
revoke all on table public."disposable_email_blocklist" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."disposable_email_blocklist" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."disposable_email_blocklist" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."disposable_email_blocklist" to service_role;
revoke all on table public."job_progress" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."job_progress" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."job_progress" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."job_progress" to service_role;
revoke all on table public."profiles" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."profiles" to service_role;
grant select on table public."profiles" to anon;
grant select on table public."profiles" to authenticated;
revoke all on table public."question_comments" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."question_comments" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."question_comments" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."question_comments" to service_role;
revoke all on table public."questions" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."questions" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."questions" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."questions" to service_role;
revoke all on table public."session_question_progress" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."session_question_progress" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."session_question_progress" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."session_question_progress" to service_role;
revoke all on table public."subject_jobs" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."subject_jobs" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."subject_jobs" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."subject_jobs" to service_role;
revoke all on table public."subscribers" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."subscribers" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."subscribers" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."subscribers" to service_role;
revoke all on table public."training_sessions" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."training_sessions" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."training_sessions" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."training_sessions" to service_role;
revoke all on table public."universities" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."universities" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."universities" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."universities" to service_role;
revoke all on table public."university_moderators" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."university_moderators" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."university_moderators" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."university_moderators" to service_role;
revoke all on table public."upcoming_exam_questions" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."upcoming_exam_questions" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."upcoming_exam_questions" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."upcoming_exam_questions" to service_role;
revoke all on table public."upcoming_exams" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."upcoming_exams" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."upcoming_exams" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."upcoming_exams" to service_role;
revoke all on table public."user_ai_comment_usage" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."user_ai_comment_usage" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."user_ai_comment_usage" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."user_ai_comment_usage" to service_role;
revoke all on table public."user_ignored_questions" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."user_ignored_questions" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."user_ignored_questions" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."user_ignored_questions" to service_role;
revoke all on table public."user_preferences" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."user_preferences" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."user_preferences" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."user_preferences" to service_role;
revoke all on table public."user_private_ai_quota" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."user_private_ai_quota" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."user_private_ai_quota" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."user_private_ai_quota" to service_role;
revoke all on table public."user_progress" from public, anon, authenticated, service_role;
grant insert, select, update, delete, truncate, references, trigger on table public."user_progress" to anon;
grant insert, select, update, delete, truncate, references, trigger on table public."user_progress" to authenticated;
grant insert, select, update, delete, truncate, references, trigger on table public."user_progress" to service_role;
grant update ("marketing_consent") on table public."profiles" to authenticated;
grant update ("marketing_consent_at") on table public."profiles" to authenticated;
grant update ("username") on table public."profiles" to authenticated;
revoke all on function public.ai_commentary_claim_next_batch(integer,text,integer) from public, anon, authenticated, service_role;
grant execute on function public.ai_commentary_claim_next_batch(integer,text,integer) to service_role;
revoke all on function public.ai_private_credits_remaining(uuid) from public, anon, authenticated, service_role;
grant execute on function public.ai_private_credits_remaining(uuid) to authenticated;
grant execute on function public.ai_private_credits_remaining(uuid) to service_role;
revoke all on function public.ai_private_full_used_30d(uuid) from public, anon, authenticated, service_role;
grant execute on function public.ai_private_full_used_30d(uuid) to authenticated;
grant execute on function public.ai_private_full_used_30d(uuid) to service_role;
revoke all on function public.ai_question_content_hash(uuid) from public, anon, authenticated, service_role;
grant execute on function public.ai_question_content_hash(uuid) to service_role;
revoke all on function public.check_user_university_match(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.check_user_university_match(uuid,uuid) to service_role;
revoke all on function public.delete_user_account(uuid) from public, anon, authenticated, service_role;
grant execute on function public.delete_user_account(uuid) to service_role;
revoke all on function public.exam_recon_assign_tasks(uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_assign_tasks(uuid,text) to service_role;
revoke all on function public.exam_recon_create_split_canonical(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_create_split_canonical(uuid,uuid) to service_role;
revoke all on function public.exam_recon_find_similar_canonicals(uuid,uuid,real,integer) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_find_similar_canonicals(uuid,uuid,real,integer) to public;
grant execute on function public.exam_recon_find_similar_canonicals(uuid,uuid,real,integer) to anon;
grant execute on function public.exam_recon_find_similar_canonicals(uuid,uuid,real,integer) to authenticated;
grant execute on function public.exam_recon_find_similar_canonicals(uuid,uuid,real,integer) to service_role;
revoke all on function public.exam_recon_is_member(uuid) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_is_member(uuid) to service_role;
revoke all on function public.exam_recon_is_moderator(uuid) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_is_moderator(uuid) to service_role;
revoke all on function public.exam_recon_mark_stale_tasks(uuid,interval) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_mark_stale_tasks(uuid,interval) to service_role;
revoke all on function public.exam_recon_merge_canonicals(uuid,uuid,text) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_merge_canonicals(uuid,uuid,text) to service_role;
revoke all on function public.exam_recon_normalize_text(text) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_normalize_text(text) to public;
grant execute on function public.exam_recon_normalize_text(text) to anon;
grant execute on function public.exam_recon_normalize_text(text) to authenticated;
grant execute on function public.exam_recon_normalize_text(text) to service_role;
revoke all on function public.exam_recon_prompt_hash(text) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_prompt_hash(text) to public;
grant execute on function public.exam_recon_prompt_hash(text) to anon;
grant execute on function public.exam_recon_prompt_hash(text) to authenticated;
grant execute on function public.exam_recon_prompt_hash(text) to service_role;
revoke all on function public.exam_recon_publish_workspace(uuid) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_publish_workspace(uuid) to service_role;
revoke all on function public.exam_recon_resolve_canonical(uuid) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_resolve_canonical(uuid) to public;
grant execute on function public.exam_recon_resolve_canonical(uuid) to anon;
grant execute on function public.exam_recon_resolve_canonical(uuid) to authenticated;
grant execute on function public.exam_recon_resolve_canonical(uuid) to service_role;
revoke all on function public.exam_recon_split_move_slots(uuid,uuid,uuid[],text) from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_split_move_slots(uuid,uuid,uuid[],text) to service_role;
revoke all on function public.exam_recon_sync_canonical_from_draft() from public, anon, authenticated, service_role;
grant execute on function public.exam_recon_sync_canonical_from_draft() to service_role;
revoke all on function public.get_exam_cohort_stats(uuid,uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_exam_cohort_stats(uuid,uuid) to authenticated;
grant execute on function public.get_exam_cohort_stats(uuid,uuid) to service_role;
revoke all on function public.get_question_session_id(uuid) from public, anon, authenticated, service_role;
grant execute on function public.get_question_session_id(uuid) to service_role;
revoke all on function public.guard_question_image_key() from public, anon, authenticated, service_role;
revoke all on function public.guard_question_ownership() from public, anon, authenticated, service_role;
revoke all on function public.handle_new_user() from public, anon, authenticated, service_role;
grant execute on function public.handle_new_user() to service_role;
revoke all on function public.has_role(uuid,public.app_role) from public, anon, authenticated, service_role;
grant execute on function public.has_role(uuid,public.app_role) to service_role;
revoke all on function public.increment_ai_comment_usage(date) from public, anon, authenticated, service_role;
grant execute on function public.increment_ai_comment_usage(date) to authenticated;
grant execute on function public.increment_ai_comment_usage(date) to service_role;
revoke all on function public.is_admin() from public, anon, authenticated, service_role;
grant execute on function public.is_admin() to public;
grant execute on function public.is_admin() to anon;
grant execute on function public.is_admin() to authenticated;
grant execute on function public.is_admin() to service_role;
revoke all on function public.is_premium_user(uuid) from public, anon, authenticated, service_role;
grant execute on function public.is_premium_user(uuid) to service_role;
revoke all on function public.is_verified_in_university(uuid) from public, anon, authenticated, service_role;
grant execute on function public.is_verified_in_university(uuid) to service_role;
revoke all on function public.list_question_exam_names() from public, anon, authenticated, service_role;
grant execute on function public.list_question_exam_names() to authenticated;
grant execute on function public.list_question_exam_names() to service_role;
revoke all on function public.list_question_subjects() from public, anon, authenticated, service_role;
grant execute on function public.list_question_subjects() to authenticated;
grant execute on function public.list_question_subjects() to service_role;
revoke all on function public.public_landing_stats() from public, anon, authenticated, service_role;
grant execute on function public.public_landing_stats() to service_role;
grant execute on function public.public_landing_stats() to anon;
grant execute on function public.public_landing_stats() to authenticated;
revoke all on function public.public_offer_settings() from public, anon, authenticated, service_role;
grant execute on function public.public_offer_settings() to anon;
grant execute on function public.public_offer_settings() to authenticated;
grant execute on function public.public_offer_settings() to service_role;
revoke all on function public.set_ai_commentary_pending_on_university_edit() from public, anon, authenticated, service_role;
grant execute on function public.set_ai_commentary_pending_on_university_edit() to service_role;
revoke all on function public.set_campaigns_updated_at() from public, anon, authenticated, service_role;
grant execute on function public.set_campaigns_updated_at() to service_role;
revoke all on function public.set_updated_at() from public, anon, authenticated, service_role;
grant execute on function public.set_updated_at() to public;
grant execute on function public.set_updated_at() to anon;
grant execute on function public.set_updated_at() to authenticated;
grant execute on function public.set_updated_at() to service_role;
revoke all on function public.sync_profile_email_verified() from public, anon, authenticated, service_role;
grant execute on function public.sync_profile_email_verified() to service_role;
grant execute on function public.sync_profile_email_verified() to supabase_admin;
revoke all on function public.update_question_answer_stats() from public, anon, authenticated, service_role;
grant execute on function public.update_question_answer_stats() to service_role;
revoke all on function public.update_question_comments_updated_at() from public, anon, authenticated, service_role;
grant execute on function public.update_question_comments_updated_at() to public;
grant execute on function public.update_question_comments_updated_at() to anon;
grant execute on function public.update_question_comments_updated_at() to authenticated;
grant execute on function public.update_question_comments_updated_at() to service_role;
revoke all on function public.update_updated_at_column() from public, anon, authenticated, service_role;
grant execute on function public.update_updated_at_column() to public;
grant execute on function public.update_updated_at_column() to anon;
grant execute on function public.update_updated_at_column() to authenticated;
grant execute on function public.update_updated_at_column() to service_role;
