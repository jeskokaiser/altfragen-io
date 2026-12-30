-- The scheduled jobs of the live database. NOT a migration, and not to be run on
-- any other project: all but the statistics job call the live Edge Functions
-- or the live backend. To change a job, change it here and apply that one
-- statement; cron.schedule() replaces the job of the same name.
--
-- The jobs read their secrets from Vault by name.
--
-- Not in here: `Take over recall cards`. It calls nothing outside the database, so its
-- migration schedules it.

-- Left as a comment: its key is not in this file, and running it as it stands
-- would replace the working job with a broken one. The source of `auth-reminder`
-- is not in the repository yet either.
-- select cron.schedule('Auth Reminder', '0 6,8,10,12,14,16,18 * * *', $job$
-- select
--   net.http_post(
--       url:='https://ynzxzhpivcmkpipanltd.supabase.co/functions/v1/auth-reminder',
--       headers:=jsonb_build_object('Authorization', 'Bearer <KEY>', 'Content-Type', 'application/json'),
--       timeout_milliseconds:=5000
--   );
-- $job$);

select cron.schedule('Update statistics', '0 0 * * *', $job$
-- Direct update without functions (runs entirely server-side)
WITH
  -- Get first answers from legacy user_progress table
  legacy_first_answers AS (
    SELECT DISTINCT ON (up.user_id, up.question_id)
      up.question_id,
      up.user_id,
      LOWER(up.user_answer) as answer,
      up.created_at
    FROM user_progress up
    WHERE up.user_answer IS NOT NULL
      AND up.user_answer != ''
      AND LOWER(up.user_answer) IN ('a', 'b', 'c', 'd', 'e')
    ORDER BY up.user_id, up.question_id, up.created_at ASC
  ),

  -- Get first answers from new session_question_progress table
  session_first_answers AS (
    SELECT DISTINCT ON (sqp.user_id, sqp.question_id)
      sqp.question_id,
      sqp.user_id,
      LOWER(sqp.last_answer) as answer,
      sqp.created_at
    FROM session_question_progress sqp
    WHERE sqp.last_answer IS NOT NULL
      AND sqp.last_answer != ''
      AND LOWER(sqp.last_answer) IN ('a', 'b', 'c', 'd', 'e')
    ORDER BY sqp.user_id, sqp.question_id, sqp.created_at ASC
  ),

  -- Combine both sources, taking the earliest answer per user per question
  combined_first_answers AS (
    SELECT
      question_id,
      user_id,
      answer,
      created_at
    FROM (
      SELECT
        question_id,
        user_id,
        answer,
        created_at,
        ROW_NUMBER() OVER (
          PARTITION BY user_id, question_id
          ORDER BY created_at ASC
        ) as rn
      FROM (
        SELECT * FROM legacy_first_answers
        UNION ALL
        SELECT * FROM session_first_answers
      ) combined
    ) ranked
    WHERE rn = 1
  ),

  -- Count answers per question
  answer_counts AS (
    SELECT
      question_id,
      answer,
      COUNT(*) as count
    FROM combined_first_answers
    GROUP BY question_id, answer
  ),

  -- Calculate totals per question
  question_totals AS (
    SELECT
      question_id,
      SUM(count) as total_count
    FROM answer_counts
    GROUP BY question_id
  ),

  -- Build the distribution JSON
  stats_json AS (
    SELECT
      qt.question_id,
      qt.total_count as sample_size,
      jsonb_build_object(
        'a', COALESCE(
          ROUND((ac_a.count::NUMERIC / qt.total_count * 100)::NUMERIC, 1),
          0
        ),
        'b', COALESCE(
          ROUND((ac_b.count::NUMERIC / qt.total_count * 100)::NUMERIC, 1),
          0
        ),
        'c', COALESCE(
          ROUND((ac_c.count::NUMERIC / qt.total_count * 100)::NUMERIC, 1),
          0
        ),
        'd', COALESCE(
          ROUND((ac_d.count::NUMERIC / qt.total_count * 100)::NUMERIC, 1),
          0
        ),
        'e', COALESCE(
          ROUND((ac_e.count::NUMERIC / qt.total_count * 100)::NUMERIC, 1),
          0
        ),
        'total', qt.total_count
      ) as distribution
    FROM question_totals qt
    LEFT JOIN answer_counts ac_a ON qt.question_id = ac_a.question_id AND ac_a.answer = 'a'
    LEFT JOIN answer_counts ac_b ON qt.question_id = ac_b.question_id AND ac_b.answer = 'b'
    LEFT JOIN answer_counts ac_c ON qt.question_id = ac_c.question_id AND ac_c.answer = 'c'
    LEFT JOIN answer_counts ac_d ON qt.question_id = ac_d.question_id AND ac_d.answer = 'd'
    LEFT JOIN answer_counts ac_e ON qt.question_id = ac_e.question_id AND ac_e.answer = 'e'
    WHERE qt.total_count >= 5
  )

-- THE UPDATE - this writes directly to database
UPDATE questions q
SET
  first_answer_stats = s.distribution,
  first_answer_stats_updated_at = NOW(),
  first_answer_sample_size = s.sample_size
FROM stats_json s
WHERE q.id = s.question_id;
$job$);

select cron.schedule('Process AI Comments', '*/10 * * * *', $job$
select net.http_post(url := 'https://ynzxzhpivcmkpipanltd.supabase.co/functions/v1/dispatch-next-ai-commentary-batch',
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'), '')),
  body := '{"batch_size": 50, "lease_seconds": 86400, "worker_id": "cron-10min-v2"}', timeout_milliseconds := 1000);
$job$);

select cron.schedule('AI comments comsume', '*/7 * * * *', $job$
select net.http_post(url := 'https://api.altfragen.io/ai/consume',
  headers := jsonb_build_object('Authorization', 'Bearer ' || coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'ai_commentary_backend_token'), '')),
  timeout_milliseconds := 1000);
$job$);

select cron.schedule('Reconcile stuck AI commentary jobs', '15,45 * * * *', $job$
select net.http_post(url := 'https://ynzxzhpivcmkpipanltd.supabase.co/functions/v1/reconcile-stuck-ai-commentary-jobs',
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', coalesce((select decrypted_secret from vault.decrypted_secrets where name = 'cron_secret'), '')),
  body := '{"limit": 200, "max_attempts": 3}', timeout_milliseconds := 5000);
$job$);
