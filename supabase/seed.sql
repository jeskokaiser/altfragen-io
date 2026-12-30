-- Artificial data for a local database or the test project: three accounts with
-- 300 questions, answers and sessions, three without any. NEVER for the live project. `supabase db
-- reset` runs this file by itself after the migrations.
--
-- Everything here is made up. Contents are the same on every run, except that
-- dates move with the day it runs and rows nobody refers to get random ids. The accounts have no password, see README.md.
--
--   anna@uni-a.test   University A, free     owns most questions
--   ben@uni-a.test    University A, premium
--   cleo@uni-b.test   University B, free     must not see what University A shares
--   dora@uni-a.test   University A, admin
--   emil@uni-a.test   University A, but the email address is not confirmed
--   finn@ohne-uni.test                       belongs to no university

-- One block, so a refusal leaves nothing behind however the file is run.
do $seed$
declare
  uni_a constant uuid := '00000000-0000-4000-a000-00000000000a';
  uni_b constant uuid := '00000000-0000-4000-a000-00000000000b';
  anna constant uuid := '00000000-0000-4000-b000-000000000001';
  ben constant uuid := '00000000-0000-4000-b000-000000000002';
  cleo constant uuid := '00000000-0000-4000-b000-000000000003';
  dora constant uuid := '00000000-0000-4000-b000-000000000004';
  emil constant uuid := '00000000-0000-4000-b000-000000000005';
  finn constant uuid := '00000000-0000-4000-b000-000000000006';
begin
  -- The live database is never empty, so it refuses here.
  if exists (select 1 from auth.users)
     or exists (select 1 from public.questions)
     or exists (select 1 from public.universities)
     or exists (select 1 from storage.objects) then
    raise exception 'seed.sql only runs on an empty database';
  end if;

  insert into public.universities (id, name, email_domain) values
    (uni_a, 'Testuniversität A', 'uni-a.test'),
    (uni_b, 'Testuniversität B', 'uni-b.test');

  -- The trigger on auth.users creates the profiles, university included. The
  -- empty strings are what the login service writes; it fails on null.
  insert into auth.users (instance_id, id, aud, role, email, email_confirmed_at,
      confirmation_token, recovery_token, email_change_token_new, email_change,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
  select '00000000-0000-0000-0000-000000000000', id, 'authenticated', 'authenticated', email, now(),
    '', '', '', '',
    '{"provider": "email", "providers": ["email"]}', '{}', now() - interval '600 days', now()
  from (values (anna, 'anna@uni-a.test'), (ben, 'ben@uni-a.test'), (cleo, 'cleo@uni-b.test'),
    (dora, 'dora@uni-a.test'), (emil, 'emil@uni-a.test'), (finn, 'finn@ohne-uni.test')) as account (id, email);

  insert into auth.identities (provider_id, user_id, identity_data, provider, created_at, updated_at)
  select id, id, jsonb_build_object('sub', id, 'email', email, 'email_verified', true), 'email', now(), now()
  from auth.users;

  update public.profiles set username = split_part(email, '@', 1), is_admin = id = dora;
  -- In the profile only: the login itself would refuse an unconfirmed address.
  update public.profiles set is_email_verified = false where id = emil;

  insert into public.subscribers (user_id, email, subscribed, subscription_tier, subscription_end)
  values (ben, 'ben@uni-a.test', true, 'Monthly', now() + interval '1 year');

  -- Generation is off: nothing here may cost money.
  insert into public.ai_commentary_settings
    (feature_enabled, auto_trigger_enabled, free_ai_daily_limit, max_free_sessions, lifetime_status)
  values (false, false, 50, 10, false);

  -- 1-150 shared in University A, 151-180 in University B, 181-200 public,
  -- 201-260 private (Anna), 261-290 private (Ben), 291-300 private (Cleo).
  insert into public.questions (id, user_id, visibility, university_id, question,
      option_a, option_b, option_c, option_d, option_e, correct_answer, comment, subject, difficulty,
      filename, exam_name, exam_semester, exam_year, question_exam_number, question_case, case_text,
      image_key, ai_commentary_status, created_at)
  select
    format('00000000-0000-4000-c000-%s', lpad(n::text, 12, '0'))::uuid,
    case when n <= 120 or n between 181 and 260 then anna when n <= 150 or n between 261 and 290 then ben else cleo end,
    case when n <= 180 then 'university' when n <= 200 then 'public' else 'private' end,
    case when n <= 150 then uni_a when n <= 180 then uni_b end,
    format('Testfrage %s: Welche Aussage zu %s trifft zu?', n, subject),
    format('Aussage A zu Frage %s', n),
    format('Aussage B zu Frage %s', n),
    format('Aussage C zu Frage %s', n),
    -- Some questions have only three or four answers.
    case when n % 25 = 0 then '' else format('Aussage D zu Frage %s', n) end,
    case when n % 10 = 0 or n % 25 = 0 then '' else format('Aussage E zu Frage %s', n) end,
    -- Uploads keep what the source said, which is not always one capital letter.
    case n % 20 when 3 then 'b' when 7 then 'C?' when 11 then 'A/B' when 19 then ''
      else substr('ABC', n % 3 + 1, 1) end,
    case when n % 4 = 0 then format('Hinweis zu Frage %s', n) end,
    subject,
    n % 5 + 1,
    exam || '.csv',
    exam,
    case when exam_no % 2 = 0 then 'WS' else 'SS' end,
    (2022 + exam_no % 5)::text,
    (n - 1) % 30 + 1,
    -- Questions 1-3 of each exam belong to one case.
    case when (n - 1) % 30 < 3 then 1 end,
    case when (n - 1) % 30 < 3 then format('Fallbeschreibung zu %s.', exam) end,
    case n when 120 then 'testbild-uni-a.png' when 205 then 'testbild-anna.png' end,
    -- 201-205 are private, so there is commentary that only Anna may read.
    case when n <= 60 or n between 201 and 205 then 'completed' else 'pending' end,
    now() - (500 - n) * interval '1 day'
  from generate_series(1, 300) as n
  cross join lateral (select (n - 1) / 30 as exam_no) as e
  cross join lateral (select format('Testklausur %s', exam_no + 1) as exam,
    (array['Anatomie', 'Physiologie', 'Biochemie', 'Pathologie', 'Pharmakologie', 'Innere Medizin'])[n % 6 + 1] as subject) as names;

  -- Each university's question sets, with the subjects their questions have. The last
  -- digits of the id are the number in the name.
  insert into public.question_sets (id, university_id, name)
  select distinct format('00000000-0000-4000-a100-%s', lpad(substring(exam_name from '\d+$'), 12, '0'))::uuid,
    university_id, exam_name
  from public.questions where visibility = 'university';
  insert into public.question_set_subjects (question_set_id, name)
  select distinct s.id, q.subject
  from public.question_sets as s
  join public.questions as q on q.university_id = s.university_id and q.exam_name = s.name;

  -- Rows without files behind them: enough for the access rules. No question uses the last image.
  insert into storage.objects (bucket_id, name)
  values ('exam-images', 'testbild-uni-a.png'), ('exam-images', 'testbild-anna.png'), ('exam-images', 'testbild-ohne-frage.png'),
    ('questions', 'testupload.pdf');

  insert into public.ai_answer_comments (question_id, processing_status,
      chatgpt_chosen_answer, chatgpt_general_comment, chatgpt_comment_a, chatgpt_comment_b, chatgpt_comment_c, chatgpt_comment_d, chatgpt_comment_e,
      claude_chosen_answer, claude_new_general_comment, claude_new_comment_a, claude_new_comment_b, claude_new_comment_c, claude_new_comment_d, claude_new_comment_e)
  select id, 'completed',
    'A', 'Künstlicher Kommentar 1.', 'Zu A.', 'Zu B.', 'Zu C.', 'Zu D.', 'Zu E.',
    'B', 'Künstlicher Kommentar 2.', 'Zu A.', 'Zu B.', 'Zu C.', 'Zu D.', 'Zu E.'
  from public.questions
  where ai_commentary_status = 'completed' and right(id::text, 12)::int not between 4 and 6;

  -- Question 4 has every model there ever was, 5 only the three old ones, 6 those
  -- and a new one that failed. The app shows the old ones only without a new one.
  insert into public.ai_answer_comments
  select (jsonb_populate_record(null::public.ai_answer_comments, texts || more || jsonb_build_object(
    'id', gen_random_uuid(), 'question_id', format('00000000-0000-4000-c000-%s', lpad(n::text, 12, '0')),
    'processing_status', 'completed', 'created_at', now(), 'updated_at', now()))).*
  from (values
    (4, '.', '{"perplexity_sources": [{"id": 1, "title": "Künstliche Quelle", "url": "https://example.org"}]}'::jsonb),
    (5, '^(openai|claude|gemini)_(general_)?comment', '{}'),
    (6, '^(openai|claude|gemini)_(general_)?comment', '{"perplexity_general_comment": "Fehler: künstlich"}')
  ) as kind (n, pattern, more)
  cross join lateral (
    select jsonb_object_agg(attname, case when attname like '%chosen_answer' then 'A' else 'Zu ' || attname end) as texts
    from pg_attribute
    where attrelid = 'public.ai_answer_comments'::regclass and attnum > 0 and not attisdropped
      and atttypid = 'text'::regtype and attname ~ pattern
  ) as filled;

  insert into public.ai_commentary_summaries (question_id, summary_general_comment, summary_comment_a, summary_comment_b,
      summary_comment_c, summary_comment_d, summary_comment_e, model_agreement_analysis)
  select id, 'Künstliche Zusammenfassung.', 'Zu A.', 'Zu B.', 'Zu C.', 'Zu D.', 'Zu E.', 'Die Modelle sind sich uneinig.'
  from public.questions where ai_commentary_status = 'completed';

  -- One-off runs. Everybody answers what they can see and nobody everything.
  insert into public.user_progress (user_id, question_id, user_answer, is_correct, attempts_count, user_difficulty, created_at, updated_at)
  select u, q.id, answer, answer <> 'solution_viewed' and lower(answer) = lower(left(q.correct_answer, 1)),
    n % 3 + 1, case when n % 6 = 0 then n % 5 + 1 end,
    answered_at, answered_at + case when n % 3 > 0 then interval '1 minute' else interval '0' end
  from (select *, right(id::text, 12)::int as n from public.questions) as q
  cross join unnest(array[anna, ben, cleo]) with ordinality as account (u, u_no)
  cross join lateral (select
    case when n % 17 = 0 then 'solution_viewed'
      when (n + u_no) % 5 < 3 and q.correct_answer <> '' then upper(left(q.correct_answer, 1))
      else substr('ABC', (n + u_no::int) % 3 + 1, 1) end as answer,
    now() - (n * 37 % 100 + 1) * interval '1 day' as answered_at) as a
  where (q.user_id = u or q.visibility = 'public' or q.university_id = case when u = cleo then uni_b else uni_a end)
    and (n + u_no) % 3 <> 0;

  -- Rated, but never answered.
  insert into public.user_progress (user_id, question_id, user_difficulty, attempts_count)
  values (cleo, '00000000-0000-4000-c000-000000000153', 4, 0);

  -- Sessions: one finished, one half way, one untouched, per account. Many of
  -- their questions also have a row above, sometimes older, sometimes newer.
  -- Which one counts depends on the reader, see UserProgressService.ts.
  insert into public.training_sessions (id, user_id, title, filter_settings, question_ids, current_index, total_questions, status, created_at, updated_at)
  select format('00000000-0000-4000-d000-%s', lpad((u_no * 10 + s_no)::text, 12, '0'))::uuid, u,
    (array['Abgeschlossene Session', 'Angefangene Session', 'Neue Session'])[s_no],
    '{"subject": "all", "difficulty": "all", "questionCount": 20, "isRandomSelection": false}',
    ids, (array[19, 10, 0])[s_no], 20, (array['completed', 'active', 'active'])[s_no],
    now() - s_no * interval '30 days', now() - s_no * interval '30 days'
  from unnest(array[anna, ben, cleo]) with ordinality as account (u, u_no)
  cross join generate_series(1, 3) as s_no
  cross join lateral (
    select array_agg(id order by id) as ids from (
      select id from public.questions
      where university_id = case when u = cleo then uni_b else uni_a end
      order by id offset (s_no - 1) * 5 limit 20
    ) as picked
  ) as questions;

  insert into public.session_question_progress (session_id, user_id, question_id, initial_answer, last_answer, is_correct,
      attempts_count, viewed_solution, created_at, updated_at)
  -- Some old rows never got their initial answer.
  select s.id, s.user_id, q.id, case when pos > 1 then first_answer end, last_answer,
    -- As recordAttempt does: a second answer never counts as correct.
    last_answer in (first_answer, 'solution_viewed') and lower(first_answer) = lower(left(q.correct_answer, 1)),
    case when first_answer = last_answer then 1 else 2 end, last_answer = 'solution_viewed',
    s.created_at, s.created_at + case when first_answer = last_answer then interval '0' else interval '1 minute' end
  from public.training_sessions as s
  cross join unnest(s.question_ids) with ordinality as picked (question_id, pos)
  join public.questions as q on q.id = picked.question_id
  cross join lateral (select substr('ABC', pos::int % 3 + 1, 1) as first_answer) as f
  cross join lateral (select
    case when pos % 7 = 0 then 'solution_viewed' when pos % 5 = 0 then 'A' else first_answer end as last_answer) as l
  where pos <= case s.status when 'completed' then 20 else s.current_index end;

  -- The triggers mirror_answer have put these answers and ratings into the tables
  -- that will replace the two above as well.

  insert into public.question_comments (id, question_id, user_id, content, is_private, parent_id) values
    ('00000000-0000-4000-e000-000000000001', '00000000-0000-4000-c000-000000000001', anna, 'Öffentlicher Kommentar von Anna.', false, null),
    ('00000000-0000-4000-e000-000000000002', '00000000-0000-4000-c000-000000000001', ben, 'Antwort von Ben.', false, '00000000-0000-4000-e000-000000000001'),
    ('00000000-0000-4000-e000-000000000003', '00000000-0000-4000-c000-000000000001', anna, 'Private Notiz von Anna.', true, null),
    ('00000000-0000-4000-e000-000000000004', '00000000-0000-4000-c000-000000000151', cleo, 'Öffentlicher Kommentar von Cleo.', false, null);

  insert into public.user_ignored_questions (user_id, question_id)
  select anna, id from public.questions where exam_name = 'Testklausur 1' order by id limit 3;

  insert into public.upcoming_exams (id, title, due_date, subject, created_by, university_id, exam_name) values
    ('00000000-0000-4000-f000-000000000001', 'Klausur Anatomie', now() + interval '30 days', 'Anatomie', anna, uni_a, 'Testklausur 1'),
    ('00000000-0000-4000-f000-000000000002', 'Klausur Pathologie', now() + interval '45 days', 'Pathologie', cleo, uni_b, 'Testklausur 6');

  insert into public.upcoming_exam_questions (exam_id, question_id, source)
  select e.id, q.id, 'personal'
  from public.upcoming_exams as e join public.questions as q on q.exam_name = e.exam_name and q.user_id = e.created_by;

  insert into public.university_moderators (university_id, user_id) values (uni_a, anna), (uni_b, cleo);

  -- Only the first is readable. It starts in years, so the app does not show it either.
  insert into public.campaigns (title, description, active, start_date, end_date) values
    ('Künftige Kampagne', 'Künstlich.', true, now() + interval '10 years', null),
    ('Abgeschaltete Kampagne', 'Künstlich.', false, now() + interval '10 years', null),
    ('Abgelaufene Kampagne', 'Künstlich.', true, now() - interval '2 days', now() - interval '1 day');

  -- What only the server reads. An empty table would hide a rule that is open.
  insert into public.ai_private_credits_ledger (user_id, credits_delta, source, ref) values (cleo, 5, 'seed', 'seed');
  insert into public.ai_private_quota_ledger (user_id, question_id, kind)
  values (ben, '00000000-0000-4000-c000-000000000261', 'full');
  insert into public.ai_commentary_state (question_id) values ('00000000-0000-4000-c000-000000000001');
  insert into public.ai_commentary_job_queue (question_id, status) values ('00000000-0000-4000-c000-000000000001', 'completed');
  insert into public.ai_commentary_batch_jobs (provider, batch_id, status, question_ids)
  values ('openai', 'seed', 'completed', array['00000000-0000-4000-c000-000000000001']::uuid[]);
  insert into public.subject_jobs (id, type, status, user_id)
  values ('00000000-0000-4000-9000-000000000001', 'assign', 'completed', anna);
  insert into public.job_progress (id, status, message, created_at, updated_at) values ('seed', 'completed', 'Künstlich.', now(), now());
  insert into public.disposable_email_blocklist (domains) values ('["wegwerf.test"]');
end;
$seed$;
