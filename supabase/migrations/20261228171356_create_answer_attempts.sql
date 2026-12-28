-- Step 1 of the new answer storage: the structure, still empty. Nothing reads
-- or writes it yet; answers keep going to `user_progress` and
-- `session_question_progress`. See "Answers move to one table" in
-- docs/modernisation.md.

set local lock_timeout = '3s';

create schema api;
comment on schema api is
  'What the browser may call: functions only, no tables. A new function is executable by PUBLIC until its migration revokes that.';
grant usage on schema api to authenticated;

create table public.answer_attempts (
  id uuid not null,
  user_id uuid not null,
  question_id uuid not null,
  session_id uuid,
  answered_at timestamptz not null default now(),
  recorded_at timestamptz not null default now(),
  attempts_count integer not null default 1,
  is_correct boolean,
  solution_viewed boolean not null default false,
  answer text,
  source text not null default 'app',
  constraint answer_attempts_pkey primary key (id),
  constraint answer_attempts_user_id_fkey foreign key (user_id)
    references public.profiles (id) on delete cascade,
  constraint answer_attempts_question_id_fkey foreign key (question_id)
    references public.questions (id) on delete cascade,
  constraint answer_attempts_session_id_fkey foreign key (session_id)
    references public.training_sessions (id) on delete cascade,
  constraint answer_attempts_answer_check check (answer in ('A', 'B', 'C', 'D', 'E')),
  constraint answer_attempts_source_check check (source in ('app', 'legacy')),
  constraint answer_attempts_count_check check (attempts_count >= 1),
  constraint answer_attempts_one_kind_check check (answer is null or not solution_viewed),
  constraint answer_attempts_app_complete_check check (
    source = 'legacy'
    or (attempts_count = 1 and is_correct is not null and (answer is not null or solution_viewed))
  )
);
comment on table public.answer_attempts is
  'One row per answer. The newest row (answered_at) of a user and question counts. Will replace user_progress and session_question_progress.';
comment on column public.answer_attempts.id is
  'Made by the client, so that sending an answer twice stores it once.';
comment on column public.answer_attempts.session_id is 'Null for an answer outside a session.';
comment on column public.answer_attempts.answered_at is 'When the user answered; orders the attempts.';
comment on column public.answer_attempts.recorded_at is 'When this row reached the database.';
comment on column public.answer_attempts.attempts_count is
  'Attempts this row stands for: 1, or more for a legacy row whose earlier attempts were overwritten. Sum it, do not count rows.';
comment on column public.answer_attempts.is_correct is
  'Whether the question counts as correct after this attempt, not whether the letter matches: a second answer does not count. Null: unknown (legacy only).';
comment on column public.answer_attempts.answer is
  'Null when the solution was viewed instead, or when a legacy row did not keep the letter.';
comment on column public.answer_attempts.source is
  'app: written for this table. legacy: taken over from user_progress or session_question_progress.';

create index answer_attempts_user_question_idx on public.answer_attempts
  (user_id, question_id, answered_at desc) include (is_correct, attempts_count);
create index answer_attempts_user_answered_idx on public.answer_attempts (user_id, answered_at);
create index answer_attempts_session_question_idx on public.answer_attempts
  (session_id, question_id, answered_at) where session_id is not null;
create index answer_attempts_question_user_idx on public.answer_attempts
  (question_id, user_id, answered_at desc) include (is_correct);

create table public.question_difficulty_ratings (
  user_id uuid not null,
  question_id uuid not null,
  updated_at timestamptz not null default now(),
  difficulty smallint not null,
  constraint question_difficulty_ratings_pkey primary key (user_id, question_id),
  constraint question_difficulty_ratings_user_id_fkey foreign key (user_id)
    references public.profiles (id) on delete cascade,
  constraint question_difficulty_ratings_question_id_fkey foreign key (question_id)
    references public.questions (id) on delete cascade,
  constraint question_difficulty_ratings_difficulty_check check (difficulty between 1 and 5)
);
comment on table public.question_difficulty_ratings is
  'How hard a user finds a question, 1 to 5. A rating is not an answer. Will replace user_progress.user_difficulty.';
create index question_difficulty_ratings_question_idx
  on public.question_difficulty_ratings (question_id);

alter table public.answer_attempts enable row level security;
alter table public.question_difficulty_ratings enable row level security;

create policy answer_attempts_select on public.answer_attempts
  for select to authenticated using (user_id = (select auth.uid()));
create policy question_difficulty_ratings_select on public.question_difficulty_ratings
  for select to authenticated using (user_id = (select auth.uid()));

-- `public` hands every new table to the API roles. Writing comes with the
-- function that saves an answer, not before.
revoke all on table public.answer_attempts, public.question_difficulty_ratings
  from public, anon, authenticated, service_role;
grant select on table public.answer_attempts, public.question_difficulty_ratings
  to authenticated, service_role;
