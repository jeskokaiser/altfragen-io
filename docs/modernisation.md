# Modernisation

Where the cleanup of this codebase stands, and what is left. The repository had
gone untouched for months and was generated largely by Lovable; the work below
is about making it verifiable first and tidy second.

`CLAUDE.md` holds the conventions that result from this. This file holds the
plan, so a new session can pick up without re-deriving it.

## Done

**The toolchain runs and CI gates it.** `npm ci` used to fail outright (two
drifted lock files), `npm run lint` crashed on the first file it read
(incompatible typescript-eslint), and there was no typecheck script and no CI at
all. All four now work, and `.github/workflows/ci.yml` runs install, typecheck,
lint, format check and build on every pull request.

**The generated Supabase types match the database again.** They had drifted for
months. The app still compiled, because Vite strips types without checking them;
the drift surfaced instead as `as any` casts and as columns silently read as
`undefined`. Two real bugs fell out of the regeneration — an integer column
written as a string from the admin editor, and case text that was mapped but
never selected.

**Dead code removed.** The collaboration feature (~2900 lines) was backed by
three tables that no longer exist. IMPPulse (~1600 lines) was removed at the
author's request; its broadcast sender had never worked, posting an unencrypted
payload under an `aes128gcm` header and never signing it. `no-unused-vars` went
from 173 violations to zero and is now an error.

**Security.** `npm audit` went from 21 findings (1 critical, 16 high) to 2
moderate. The critical one came from the `supabase` CLI sitting in
`dependencies`, which pulled node-tar into the production tree.

**API keys.** The browser uses the publishable key; Edge Functions read their
outbound key through `supabase/functions/_shared/supabaseKeys.ts`. Deployed and
tested.

**One question row mapper** instead of ten hand-written copies.

**`user_progress` has a service.** `UserProgressService` owns the table and the
merge with `session_question_progress` that every read of it needs. Seven files
used to do that merge by hand, and they did not agree: `TrainingConfig` read
`user_progress` alone, so the 545k question/user pairs that only ever appeared
in a saved session were invisible to its „Nur neue Fragen“ and „Nur falsche
Fragen“ filters. That is fixed; the disagreement that is not is under Not
started.

**`profiles` and `universities` have services.** `ProfileService` and
`UniversityService` own them. Five files queried the two tables directly — the
auth context, the auth page, the admin role hook, the subject reassignment
panel and the dashboard. The same email-verification update was written out
twice, in the context and the page, and had to be kept in step by hand.

The services throw on a database error rather than returning a fallback: what
a failure means differs per screen — a missing admin flag means "not an
admin", a missing profile on sign-in means the session is unusable — so the
caller decides, and the German message a user sees stays next to the screen
that shows it.

Not done here: `AuthContext` still reads the profile and then the university
name in two round trips, though `profiles_university_id_fkey` would let
PostgREST embed them in one. It is the root of auth state and the embed cannot
be tested from this repo, so it stays a separate change.

**`ai_commentary_settings` has a service.** It is a single row of app-wide
limits, and four screens read it themselves, each with its own fallback for an
empty column. Two of them disagreed about the same column: the session list
fell back to 10 free sessions, the exam list to 5 (after starting at 10). The
fallbacks now live once, in `DEFAULT_AI_COMMENTARY_SETTINGS`, and the screens
share one cached query through `useAICommentarySettings`.

Two behaviour notes. An empty daily limit used `||`, so a limit of 0 — "no free
AI comments" — silently became 50; it is `??` now and 0 means 0. The database
holds 30, so nothing changes today. And the defaults are not the configured
values: a failed read gives 10 sessions (stricter than the configured 20) but
50 daily comments (looser than the configured 30). Both are what the screens
used before; making the comment default fail closed is a product decision.

**`user_preferences` has a service.** `UserPreferencesService` owns the row
that remembers a user's settings between visits: keyboard bindings, AI models,
archived datasets, the statistics date range. The context read and wrote it
through twelve `as any` casts on the jsonb columns (see below). The service
maps them with type guards instead, and was checked against every combination
of stored values in production — 146 — to map each exactly as the context did.
A branch went with the casts: a migration from an old
`show_enhanced_ai_versions` flag, reading a column that no longer exists, so it
could not have run. The defaults live once; the keyboard settings page kept its
own copy for its reset button.

Moving the insert surfaced a bug that the API logs confirm. A new user's first
visit starts three or four preference loads at once (see `AuthContext` under
Not started), each finds no row, and each inserted the defaults: the unique
`user_id` let the first through and failed the rest with 409, and every failure
showed „Einstellungen konnten nicht geladen werden“. The logs show it on each of
the three first visits of the two weeks before the fix. The insert is
`ON CONFLICT (user_id) DO NOTHING` now, checked against the database under the
`authenticated` role.

**`subscribers` is read through a service.** `SubscriptionService` holds the
browser's one query of the table, the premium check in `SubscriptionContext`.
The context asked for its row by `user_id` _or_ `email`, which reads like a
fallback for a paid-for row the webhook has not linked to a user yet. It never
was one: RLS lets a user read only rows with their own `user_id`, so the email
could not find anything the id did not. The service asks by `user_id` alone and
says why; linking the row is the webhook's job, and today every subscribed row
is linked. The checkout and customer-portal calls stay in the context: they
call Edge Functions, not the database.

**`user_ai_comment_usage` has a service.** `AICommentUsageService` owns the
daily count of AI comments a free user has opened, which `useAICommentUsage`
checks against the limit. The hook read and wrote the table itself, with the
UTC day worked out in two places; the service has `usageDate` once, and
documents what it means: the free allowance starts over at midnight UTC — 01:00
or 02:00 in Germany — not at local midnight.

The count is raised in the database now, by `increment_ai_comment_usage`: one
`INSERT … ON CONFLICT DO UPDATE SET usage_count = usage_count + 1` that returns
the new count. The hook used to read the count and write count + 1, so two tabs
could both write the same number and lose a view. The function is
`SECURITY INVOKER`, so the table's RLS still applies, takes the user from the
session, and can be called by `authenticated` only. It was applied as the
named migration `increment_ai_comment_usage`.

**The analytics pages read through services.** `ExamAnalytics` and
`TrainingSessionAnalytics` read `training_sessions` and
`session_question_progress` through `TrainingSessionService` now, and every
`upcoming_exams` query outside the service — the analytics page, the exam-name
selector dialog, the dashboard and the OCR upload — went into
`UpcomingExamService`. The "latest result per exam question" had been written
out twice, in the page and in `getExamStatsForUser`, batching and dedup
included; it is `fetchLatestResults` now, and the exam link inside the
`filter_settings` jsonb is read in one place, `examIdOf`.

The sessions of an exam are filtered in the database
(`filter_settings->>source`, `->>examId`) instead of loading all of a user's
sessions and filtering them in the browser; over the 9,448 sessions in
production the two predicates pick the same 9,441. `ExamAnalytics` still reads
all progress rows of an exam's sessions in one request, up to 5,465 for one
user today. That is within the API's row cap — responses of 20,000 rows appear
in the logs, so the cap is not the default 1,000 — but it is the first read to
watch if exams grow.

Two defects fell out. The page and the selector dialog both cached under
`['exam', examId]`, one the whole row, the other only `exam_name`; with a
five-minute `staleTime` whichever read first decided what the other got, so the
statistics page could show no title and "Invalid Date". Both go through
`useUpcomingExam` now. And the OCR upload's "linked to exam" toast compared the
whole `exam_name` column, so it missed the 93 exams linked to several names and
failed in the 49 cases of one user giving the same name to more than one
exam, telling them to create an exam they had.

**Per-user database functions check who is asking.**
`ai_private_full_used_30d`, `ai_private_credits_remaining` and
`get_exam_cohort_stats` take the user as a parameter and run as
`SECURITY DEFINER`, so RLS does not apply. They answered for any user, to
anyone holding the publishable key, signed in or not — AI credit balance,
quota use, and answered and correct counts on an exam. Each now raises
`42501` unless the parameter is the caller (`auth.uid()`) or the caller is
the service role, and `anon` lost `EXECUTE` (migration
`guard_per_user_functions`). The service role has to stay allowed:
`ai_commentary_claim_next_batch` asks about every premium user, called by the
dispatcher with the secret key, which the API gateway turns into a
`service_role` token. Verified in a rolled-back transaction under each role
before applying, and again on the live database: answers about oneself
unchanged (a non-zero credit balance and a full cohort result compared
value for value), answers about anyone else and every signed-out call
refused, the claim function still running under the service role. The
dispatcher's cron job (`Process AI Comments`) has been inactive since
1 June, so that path is proven only in the database, not by a live run.

**No `SECURITY DEFINER` function is open to the API any more without
need.** 21 more of them bypassed RLS and were executable by anyone holding
the publishable key, signed in or not: the AI batch claim, which claims and
requeues jobs; `update_question_answer_stats`, which recomputes statistics
over every answer; functions answering about any user or question
(`is_premium_user`, `has_role`, `check_user_university_match`,
`ai_question_content_hash`, ...); the exam reconstruction's nine (dead, see
Not started); and four trigger functions. None is called through the API —
no code calls them, and seven days of API logs show no call — so `EXECUTE`
went to the service role only, and to nobody for the trigger functions
(migration `restrict_security_definer_functions`). Their real callers run
inside the database and need no caller's `EXECUTE`: the claim calls its
helpers as their owner, and a trigger fires whatever the firing role may
execute. Verified in rolled-back transactions — every signed-out and
signed-in call refused, the service role's calls and the claim still
working, and editing a shared question as its owner, with no `EXECUTE` on the
trigger function, still set its AI status to `pending` — and by production
data: the auth service has never had `EXECUTE` on
`sync_profile_email_verified`, and all 7 email confirmations of the last 30
days reached the profile. The security advisor now lists no function
callable signed out, and only the three guarded ones above signed in.

Default privileges still grant `EXECUTE` on every new function in `public` to
`anon` and `authenticated`, so a new function is open until its migration
revokes it (CLAUDE.md says so). Changing the defaults instead would close
that for good, at the cost of a grant for every function the client calls.

**The database enforces who may read and change what.** The review of
2026-10-04 found gaps in what the server enforces. These are closed:

- **Profiles** (migration `restrict_profile_writes`). A user can no longer pick
  a university, mark themselves verified, or delete and re-create their
  profile: `authenticated` may update `username`, `marketing_consent` and
  `marketing_consent_at`, and nothing else. The update policy no longer reads
  `profiles` in its own check, which had made every update fail with "infinite
  recursion detected in policy", so saving a username works.
- **Shared questions** (migrations `guard_question_ownership`,
  `owners_delete_only_private_questions` and `shared_questions_stay_shared`).
  Members still edit the content of questions shared with their university. The
  owner deletes a question only while it is private; one shared with a university
  is for admins of that university to delete, a public one for nobody while it is
  public. Only the owner changes who a question is shared with, never back to
  private -- it could be deleted then, with everybody's answers -- and nobody
  changes its owner. A policy cannot compare the old row with the new one, so a
  trigger does.
- **Where a question is shared** (migration
  `share_questions_only_with_own_university`). A signed-in user creates private
  questions without a university, questions for the university in their own
  profile, or public ones without a university; the last two need a university
  and a confirmed email in the profile. The insert policy checks new rows,
  `guard_question_ownership` checks a change of `visibility` or
  `university_id`. Rows from before that break the rule stay editable as long
  as those two columns do not change.
- **AI commentary** (migration `ai_commentary_read_follows_question`).
  `ai_answer_comments` and `ai_commentary_summaries` are readable exactly when
  their question is, so commentary on a private question is for its owner only.
  The policies ask `questions` and so inherit its read policy: changing that
  one changes who reads commentary as well.
- **Question images** (migration `exam_images_read_follows_question`). An image
  in the `exam-images` bucket is readable exactly when a question that shows it
  is; its uploader can read it too, because the admin editor uploads before the
  question points to the file. Uploading from the browser is for admins, and the
  bucket takes PNG, JPEG, GIF and WebP up to 10 MB — that limit holds for the
  parser as well, which still saves the question when an image is refused. Since `image_key` now decides who reads an image, the trigger
  `guard_question_image_key` lets a client set it only to an image it can
  already read. The same holds for `solution_image_key`, the second image of a question. The images of a card people write down together after an exam are in
  the same bucket, with rules of their own, see "Writing down an exam together: images".
- **Uploaded PDFs.** The `questions` bucket is private and empty. OCR hands PDFs
  on by a short-lived signed URL and deletes them afterwards.

Each migration was tried in a rolled-back transaction first and checked again on
the live version, always with calls that must be refused. The commentary check
ran as owner, member, member of another university, unverified user, admin,
signed-out visitor and service role, and compared every row the signed-in ones
can read with a predicate written separately. The image check compared counts
the same way, and ran list, sign and upload through the Storage API of the test
project.

**Edge Functions check who calls them** (contract C1–C4 in
`docs/cross-repo-plan.md`). `process-pdf`, `check-pdf-status`,
`assign-subjects` and `reassign-subjects` take the user from the verified
token, and `reassign-subjects` is for admins only;
`dispatch-next-ai-commentary-batch` and `reconcile-stuck-ai-commentary-jobs`
refuse a call without the cron secret. The backend's routes behind them
require a token as well (C1/C2, step 3): the parser and OCR take the user from it
and the university from `profiles`, the AI routes and the subject worker compare
a shared one in constant time.

**The schema is in the repository.** Until 2026-12-28 the database was the only
place that knew it. `supabase/migrations/` starts with a baseline of the live
schema — tables, policies, grants, functions, triggers, buckets — and gets one
file per change from there; the cron jobs are in `supabase/cron.sql`. Verified
by building an empty local Supabase from the file and comparing it with the live
database through `supabase/schema-fingerprint.sql`: all twelve kinds of object
had the same count and the same hash. The baseline records what is there, dead
parts included: the exam reconstruction's functions, for one, name tables that
no longer exist.

**Answers move to one table, steps 1 to 3 of 4, and the functions of the training.** `answer_attempts`
will replace `user_progress` and `session_question_progress`, and
`question_difficulty_ratings` the rating that sits in `user_progress` today
(migration `create_answer_attempts`). Since 2026-12-28 triggers mirror what the
old path writes into them (migration `mirror_answers`), and the older rows have
been copied (migration `copy_old_answers`). Nothing reads them yet, and no API
role may write except through `api.save_answer`, which the training calls (see
"The training saves through it" below). One row is one answer; its id
comes from the client, so an answer sent twice after a network error is stored
once. `is_correct` is the outcome as `recordAttempt` works it out — a second
answer does not count — and cannot be recomputed from the letter.
`attempts_count` is more than 1 only for an old row that stands for several
attempts: sum it, do not count rows. The schema `api` is where the functions go
that the browser will call instead of tables. It is exposed since 2026-12-29
(Supabase dashboard, Project Settings, Data API, Exposed schemas); `private` must
never be.

How an old row maps, in the trigger as in the copy:

- One attempt becomes one row with the old id, `created_at`, the **last** answer
  and the result. Not the initial answer: some old rows have none.
- More than one becomes two rows. The first has the old id, `created_at`, the
  initial answer where it is known, and no result. The last has the id
  `md5(id || ':last')::uuid`, `updated_at`, the last answer, the result and
  `attempts_count - 1`.
- `solution_viewed` becomes a column instead of an answer.
- A row without an answer is only a rating. An answer after it makes the old path
  write `attempts_count` 2, so it becomes two rows, the first with neither answer
  nor result. Sums stay equal, but a "first attempt" must leave such rows out.
- `user_progress` allows null in `attempts_count` and `updated_at`: read them as
  1 and as `created_at`.

The mirror, the triggers `mirror_answer` on the two old tables:

- An error in it does not make the old write fail. It becomes a warning
  `answer mirror: …` in the Postgres logs, and a lock is waited for one second at
  most (only a `statement_timeout` still ends both). One value the new tables
  refuse, say a rating of 9, keeps that row's answer out as well. So a row can
  be missing or out of date, and without a warning when its id is already taken by
  other answers: the comparison has to look for all of that.
- It knows more than the copy. An update first stores what the old row said
  before, so the first attempt keeps its answer and result, and a rating does not
  move `answered_at`. Such rows differ from the mapping above for the better.
- It skips accounts without a profile, and it does not follow a DELETE or a
  changed `question_id`. Deleting a session, question or account takes the new
  rows along by itself; whoever merges duplicate questions changes both tables.
- After it has been switched off for a while, the copy does not heal what became
  out of date. That takes a repair.
- A lock on the new tables or on `profiles` now holds up answers. Change those
  tables with a short `lock_timeout` and build indexes `concurrently`.

Saving, `api.save_answer` (migrations `save_answer`, `save_answer_brings_old_row`
and `late_answer_keeps_its_time`), for sessions only: one-off runs have no entry
in the app any more.

- It runs with the caller's rights, so the read policy of `questions` decides
  which question may be answered. The writing half is
  `private.store_answer`, `SECURITY DEFINER` in a schema that must never be
  exposed: it trusts its caller on whether the letter is right.
- The client makes `p_id` once per click and sends the same one again until it
  gets a reply. A known id with the same answer returns the stored result; with
  another answer it is refused (`23505`). `42501` means that session, question or
  login do not fit, `22023` a malformed call, `23503` an account without a
  profile, which the old path still saves for, `23514` an old row whose answer is
  no letter, which only a hand-made call leaves behind. Sending those again does not help;
  after a network error, a timeout (`57014`, `55P03`) or a deadlock (`40P01`) it
  does.
- `p_answered_at` is the time of the click, by the device's clock. An answer that
  arrives after a later one takes its place in the order, and the later one no
  longer counts as the first. Two times are wrong for certain, before the session
  began and in the future: such answers count in the order they arrive. The
  client cannot tell, so it sends the answers to a question one after the other.
- A known id is looked up only after session and question have been checked. If
  the question has become unreadable since, a repeated call gets `42501` although
  the answer is stored.
- The rule is that of `recordAttempt`: only the first answer in a session can be
  right, viewing the solution keeps what was. The server compares the first
  character of `correct_answer`, as the app does. One difference: a letter after
  the viewed solution never counts, where the old path left it to the client.
- What came before is read from `answer_attempts`. So it first brings in the old
  row, with the mapping above, in case the mirror has missed it or its latest
  state. That ends with the first `app` row of the question: from then on the old
  row counts those answers too. What the mirror misses after that is not repaired.
- On a question answered on both paths, server times (old path) meet device times.
  An answer never goes in before a `legacy` one: it counts in the order it
  arrives, even if the click was in fact earlier.
- One gap is left. While the very first answer of the old path is still being
  written, `save_answer` cannot see it and takes its own for the first. That
  takes two tabs answering the same question at the same moment.
- In the same transaction it brings the row in `session_question_progress` up to
  date. That is why every statistic stays right and the app can go back to the
  old path at any time. This part goes with the old table.
- The mirror looks away while it does (setting `private.answer_is_stored`). An
  old tab that goes on with such a question adds one row per answer instead of
  the mapping above.
- `updated_at` of that row is the time of the newest answer, not of its arrival
  (migration `late_answer_keeps_its_time`), so an answer sent again days later does
  not pass for newer than one given in another session since. For this the trigger
  `trg_sqp_updated` looks away as well; every other update still gets the time of
  the write. That goes for accounts without a profile too, whose answers take the
  old path: their late answers still count from their arrival.
- The price: a device clock that is behind now makes later answers too early by as
  much, not only the first one, but never earlier than the session. They can lose
  against an answer in another session or be missing from today's count.
- To go back, restore the trigger first: the older function under this trigger
  would not move `updated_at` at all.
- Every query on `answer_attempts` names the user, not only the session. Since
  `save_answer_brings_old_row` the policies `sqp_insert` and `sqp_update` also
  keep rows of others out of a session; there were none before. No test can set
  such a row up any more, so keep the `user_id` conditions when you change this.
- Once there are rows with `source = 'app'`, never bring back an older version of
  `mirror_session_question_progress`, and leave their questions out when you
  repair with `store_legacy_answer`: both would count those answers twice.

Loading, `api.load_session_questions` (migration `load_session_questions`), up
to ten questions of a session at a time, each with everything the training screen
read one by one before: the question, AI comments, the answer in this session,
the user's rating, whether they ignore it, comments.

- It only reads, with the caller's rights, so the policies decide as they do for
  the tables. Not in it: signed addresses of images, which SQL cannot make, and
  `ai_commentary_summaries`, which the app loads and never shows.
- `position` is the place in `question_ids`, counted from 0. Without `p_from` it
  begins at `current_index`. A question that is gone or no longer readable keeps
  its position and comes as `question: null`; the client skips it. The old
  runner left it out, so everything behind it moved up, and stored its
  `current_index` in that shorter list. So the few open sessions with such a gap
  go on a little earlier than they were left, and once a client stores the new
  positions, going back to the old runner lands too far along in such a session.
- The names are those of the columns, so `mapQuestionRowWithStats`,
  `withoutErrorText` and `toAISources` still apply. The three old models come only
  where no new one has a general comment, the rule of `AIAnswerCommentaryService`.
  A column added for another model has to be added here as well.
- Users write their sessions themselves, so nothing in the row can be trusted to
  keep a package small: `question_ids` even takes a nested list.
- `session_answer` and `user_progress` come from the old tables. The old path and
  `save_answer` both keep the session's row right, and accounts without a profile
  have their answers only there. Replace both before the old tables go.
- A package is a snapshot. What the user does afterwards, the client has to lay
  over it.
- `42501` means no login or not the caller's session, `22023` a malformed call. An
  expired token does not get that far, the API refuses it with 401.
  Sending it again is always safe.

Creating and ending, `api.create_session` and `api.save_session_state` (migration
`create_and_end_session`). Both run with the caller's rights and leave the rows
that `TrainingSessionService` leaves today.

- The client makes `p_id` once per click and keeps it with the finished list of
  questions until it gets a reply: every new selection is shuffled again, and a
  known id with other questions is refused (`23505`). Sent again unchanged it
  succeeds and changes nothing, however far the session has got by then. Title and
  filters are not compared.
- Creating returns nothing: the client goes on with its own id. It must not send
  the call again once the session has been deleted, which would bring it back empty.
- New limits, refused with `22023`: 500 characters of title, 10,000 questions,
  20,000 bytes of filters. Before the switch neither the title nor the free number of
  questions (`QuestionCountSelect.tsx`) had one.
- The questions are not checked, only that they are different ones. One that has
  become unreadable must not stop the whole session; loading and answering check
  each of them.
- `save_session_state` stores the position, on every step, and with a status also
  that the session is `paused` or `completed`. The last call carries both, so it
  makes up for a step that got lost. `save_answer` does not move the position:
  skipping and going back move without an answer, and an answer sent again would
  throw the session back.
- What arrives last wins, so the client sends these calls one after the other. A
  newer one may replace a waiting one of the same session, but has to take over its
  status, or the end is lost. As today, going on with a paused session
  leaves it `paused`, and quitting a completed one makes it `paused` again.
- Every call moves `updated_at`, which sorts the lists.
- `42501` means no login or not the caller's session, `22023` a malformed call or
  a position the session does not have. As with `save_answer`, sending those again
  does not help.

Choosing, `api.load_session_choices` and `api.pick_session_questions` (migration
`pick_session_questions`), so that the dialog no longer loads every question. The app
calls them through `src/services/sessionSelection.ts`.

- `load_session_choices` says per question set how many questions, which subjects and
  which years there are. One call when the dialog opens is enough: "all sets" is the sum
  and the union. An empty name stands for questions without a set. Do not offer it as a
  choice: `pick_session_questions` would not find them.
- `pick_session_questions` returns how many questions fit (`total`) and up to `p_count`
  of them in order. With the default 0 it only counts, so the number in the dialog and the
  session come from the same condition.
- Without `p_exam_names` both look at what the dialog offers: the user's own questions,
  those of the university and, for users who have a university, the public ones. With
  names they look at every readable question of these sets, as an exam does.
- They run with the caller's rights and rely on the read policy of `questions`. Never
  make them `SECURITY DEFINER`: with names they check nothing else.
- Null means no filter, an empty list fits nothing. The form's empty list of subjects
  means all, so the client has to send null.
- What is the form's business stays in the client (`src/utils/sessionFilters.ts`). Random
  selection ignores subject, year, semester and "only wrong"; `p_not_answered_since` is
  midnight UTC. The two filters for the year become one list: those `years` of the choice
  whose `parseInt` lies in the range ("2023/24" counts as 2023), or only the single year if
  one is chosen. With neither in use there is no list, which lets in the questions without
  a year.
- Progress is merged as in `fetchMergedQuestionProgress`: the newest answer in a session,
  and only without one the row in `user_progress`. A question that has only been rated is
  not "new", as today. That the newest answer counts, wherever it was given, comes with
  the new tables: in the old ones a rating looks like a newer answer. Then replace this
  part, the client does not notice.
- The user's own difficulty always goes before that of the question. Shared questions
  whose owner has deleted their account are offered. Somebody without a university who
  picks a set gets public questions of the same name as well, which the choice has not
  counted.
- `enable_nestloop` is off inside `pick_session_questions`. The planner expects a handful
  of questions where there are thousands, and would compare each with every ignored one.
- The order is random, so a repeated call picks other questions. Keep the ids until the
  session is confirmed, as the dialog does.

The copy, a pg_cron job that has removed itself:

- It read both old tables in the order of user and question, about 1,000 rows
  every two seconds, each batch in a transaction of its own that gives way before
  the mirror would. What the mirror had written stayed (`p_overwrite` false).
- `backup.answer_copy_progress` says how far it came and how many rows belong to
  accounts without a profile. Those are left out, by the owner's decision.
- With several attempts, the time of the last answer in `user_progress` may really
  be that of a rating.
- After 20 failures in a row it pauses itself without an alarm; `last_error` says
  why. It goes on where it stopped after `cron.alter_job(jobid, active := true)`.
- To run it again once it has finished, replace the row in that table by a fresh
  one (`insert ... default values`) and run the last statement of the migration.

`supabase/compare-answers.sql` compares old and new in both directions, contents
included. Right after the copy it found no difference at all. These have to be zero, or a repair is due: `missing`, `id_taken`,
`outcome_differs`, `ratings_missing`, `ratings_differ` and `without_answer` (old
rows with attempts but no answer, which the mapping skips without a word). These
may be above zero, but have to be explained:

- `extra`, `ratings_extra`: the old row was deleted through the API, or the rating
  taken back.
- `first_differs`: the first answer is not the one the old row still names. Where
  the old row names none, as in all of `user_progress`, nothing is counted.
- `time_differs`: something other than an answer, usually a rating, moved the old
  `updated_at`.

Questions that `api.save_answer` has written are compared separately
(`app_questions`). `app_not_in_old` has to be zero. The other three,
`app_attempts_differ`, `app_outcome_differs` and `app_answer_differs`, may be above
zero only where an old tab and the new path answered the same question at the
same moment (the old path reads the count and then writes it back), or where the
mirror gave up on an old tab's answer after the first `app` row. That one leaves
an `answer mirror: …` warning in the logs, and the answer is really missing.

**The training saves through it.** `TrainingSessionRunner.tsx` hands every answer
to `src/services/answerOutbox.ts`, the client of `api.save_answer`. It is the
first of three steps onto the four functions. The statistics keep reading the old
tables, which `save_answer` keeps right, so going back is a revert.

- An answer stays in memory and in `localStorage` (`unsaved_answer_<user>_<id>`)
  until the database has confirmed it, and the next visit sends what is left. One
  account never sends the answers of another; they wait for its next login.
- One at a time, in order. No reply, an expired login, another account logged in
  from another tab, or a gateway error ends the round, any other error of the database holds back only later answers to the same
  question. The next round starts after 2 to 60 seconds, with a new answer, or
  when the network or the tab comes back.
- `42501`, `22023`, `23505` and `23514` are given up, with a message to the user.
  `23503`, an account without a profile, goes through `recordAttempt`, which has
  no other caller left.
- From the second failure in a row a notice says that answers are not saved yet.
- Going back to a question shows what was answered in this visit instead of
  reading it again.
- Leaving the session waits up to three seconds for its end and the last answer,
  because the analysis counts what is in the database. It shows no question
  meanwhile: a second click on the last one would make a right answer wrong.

**The training loads through packages.** The second step:
`src/hooks/useSessionQuestions.ts` calls `api.load_session_questions` through
`src/services/sessionQuestions.ts`. Going back is a revert here as well, except for
the positions named below.

- Packages of five at fixed places (0-4, 5-9, ...): the one with the current
  question and its neighbours, so 5 to 9 questions on either side are ready when the
  connection drops. Each is loaded once per visit and never reused by the next one, which has
  to see the newer answers.
- What comes with a question goes into the queries the training screen already
  uses (`src/lib/questionQueryKeys.ts`) and counts as fresh for 30 minutes there.
  After that, or without a package, the screen reads it one by one as before. So
  a comment, a rating or an ignored question of this visit changes only the query,
  never the package.
- The question appears together with its stored answer. Answers on their way and
  those of this visit are laid over it.
- A question that is gone is skipped, in the direction the user is going, and the
  number in the heading jumps. The stored position now counts the gone ones, as the
  database function does.
- A package that fails is tried three times, then with every step, when the network
  or the window comes back, and by a button when its question is the current one.
  Until then the user can go back to the last question or leave.
- While a question loads, the display is gone. Whatever it still waited for must not
  move the session or count as an answer (`questionChanged`).
- A question whose package is there costs two requests, the answer and the position,
  plus the address of an image, and for free users the count of AI comments.

**The training stores its place and its end through `api.save_session_state`.** The
first half of the third step. Both go through the outbox of the answers and are sent
again until the database has confirmed them. Going back is a revert.

- One state per session waits, the newest. A step without a status takes over that
  of the one it replaces. Calls go out one after the other, so an older one no longer
  overtakes a newer one, unless it was given up after 15 seconds and still arrives.
- It waits in memory only, not in `localStorage`. If the tab closes before it is out,
  the session goes on where the database last had it, with every answer still there.
  A state sent days later could throw back a session that has gone on on another
  device (an open tab can still do that), and the privacy policy names only answers
  as kept there.
- It waits behind the answers given before it. Leaving gives all of them three
  seconds, then they go on in the background as long as the tab is open.
- Leaving stores the position along with the status, as the function wants it. So a
  tab that was left open further back takes the session back there when it is left.
- After a failure, of an answer as well, a step waits for the attempt that is already
  due, up to a minute. Only an answer, leaving the session, or the network or the tab
  coming back makes one at once.
- Its failures say nothing to the user: the notice speaks of answers, and appears
  only while one waits. A refused state is reported and given up.
- `useTrainingSession` lays a waiting state over what it reads, so the analysis and
  the next visit know it before the database does. The lists do not: they catch up
  when it has been stored.
- The function returns nothing, which the API answers with 204. Any other success is
  not its reply. An empty 404 looks the same through the client library.

**The dialog creates sessions through `api.create_session`.** The second half of the
third step, and the last insert into `training_sessions`. Deleting a session, ratings
and the answers of accounts without a profile still write directly. Going back is a
revert.

- It does not go through the outbox: the user waits for the session, and nothing of
  it is worth keeping once the dialog is closed.
- One click tries three times, each request at most 15 seconds, with a pause while the
  tab is hidden. What the database refuses (`22…`, `23…`, `42…`) is not tried again.
- If that fails, the next click sends the same session, with its id and questions, as
  long as title and filters are the same. So a session whose reply got lost does not
  appear twice. After a change, or when the dialog has been closed, it is a new one,
  and the lost one may stand next to it.
- Closing the dialog while the session is on its way does not stop it, but it is no
  longer opened: it appears in the list. If its reply got lost and the user deletes it
  there before the next try, it comes back, empty.
- The title takes 500 characters, the free number of questions 9,999, which is what
  "all" has always meant. Filters have no limit in the dialog: they are far below.
- The function takes the user from the login, so `isLoggedIn` asks first whether
  another tab has changed it.

**The dialog chooses questions in the database.** Neither it nor the dashboard nor the
sessions page loads the questions any more; the dashboard used to stay a skeleton until
all of them had arrived. Going back is a revert.

- The dialog loads the choice whenever it opens. What an earlier visit has loaded is
  shown meanwhile, and the form keeps what the user has set when more years arrive. For an
  exam the dashboard loads it first, to say so if there is no question, and the dialog
  takes it over from the cache.
- The number at the bottom is a query of its own per set of filters. A reply that comes
  late belongs to other filters, so it no longer replaces the newer number.
- Choosing goes to the network now. One click tries three times before it creates the
  session. Without a connection each of these calls fails after its tries instead of
  waiting for one.
- What users notice: "Neue Session" filters by their own difficulty, as an exam did
  already, and questions without a year are in it as long as nobody filters by year.
- `filterQuestions` and `prioritizeQuestions` (`questionFilters.ts`) are left for the
  one-off training alone, which no link leads to any more.

What is left to respect:

- **Compare again** right before the switch. An account that gets a profile only
  now is missing its older answers, and an answer the mirror gave up on is out of
  date.
- **Repair.** The same function with `p_overwrite` true, but only for rows whose
  answer, result or number of attempts differs. On a row that is right it would
  replace the time of the answer by that of a later rating. Ratings need their own
  `on conflict do update`.
- **Newest row.** With equal `answered_at` the session's row wins, as in
  `ProgressPreference` today, then the higher `id`.
- **Switch.** `user_progress` blocks deleting a question somebody has answered
  outside a session, a private one included. Here the answers go with the
  question. For private questions that is intended. An owner can
  neither delete a shared one nor make it private first. An admin of the
  university still deletes one shared there, now with everybody's answers: check
  before the switch that this is wanted. The block ends with the old table. `ai_commentary_summaries` blocks in the same way, and that one stays
  until its foreign key cascades too.

**Uploads become jobs: the database.** Today an upload lives in one request (OCR) or in
the memory of the parser: whoever closes the tab never learns what was saved, a restart
loses what was being read, and a second try saves everything twice. `uploads` has one row
per file, and the private bucket `uploads` keeps the file until it has been read. The
database can do it; the app and the services do not use it yet.

1. The browser announces the upload with `api.create_upload`, with an id of its choice and
   the hash of the file, and gets back the id that counts. Under that one it puts the file
   into the bucket. The file being there is what makes it ready: the browser has nothing
   else to say and may be closed.
2. A reader, that is the `parser` or the `ocr` service, asks `claim_upload` for the next
   one, says from time to time how far it is (`report_upload`), and ends with
   `finish_upload`, which saves the questions, or with `fail_upload`.
3. The app reads the row: how far it is, which questions came out (`question_ids`), what was
   skipped (`skipped`), or why it failed (`error`).

- Nothing is saved twice. The questions and the end of the upload are one transaction, and
  a reader names the attempt it is. One that comes back after its time (`lease_until`) and
  finds the upload with another reader saves nothing. An answer that got lost can be asked
  for again.
- The same file of the same person is the same upload, also under a new id: whoever closed
  the tab may not know that it worked. One that waits takes over what has been typed now,
  one that is being read stays as it is, and one that is done comes back as long as one of its
  questions is still there. `p_again` reads it once more. Sending the same id again changes
  nothing at all: whoever corrects the details before the file is read needs a new id. Telling single questions that are
  already there from new ones is a check of its own, still to come.
- A reader that dies says nothing, so the upload is handed out again once its time is up,
  three times in all. For a passing failure a reader does the same: it just lets go.
  `fail_upload` is for files that cannot be read however often one tries; its text is shown
  to the user.
- A file that has not arrived after an hour counts as lost: the tab was closed too early.
  The next `claim_upload` closes such an upload, so the services have to be running for that.
- One upload at a time per person and reader, and the next turn goes to whoever has had none
  yet, then to whoever had one the longest ago: nobody stands behind a hundred files of
  somebody else. Calls of `claim_upload` for the same reader wait for each other, so two at the
  same moment do not give one person two. An upload whose reader was not heard of in time goes
  before those of the same person that wait: that reader may still come back.
- `claim_upload` may be asked every few seconds: with 3,000 files waiting it takes about 10 ms,
  where it took more than 2 seconds before. Each of its two queries reads the names of the
  files once. Asked for each upload whether its file is there, the planner went through all
  files every time, as long as it had no statistics about the new bucket. Nor does it wait for
  a locked row, which could be a deadlock with an account that is being deleted.
- The questions of an upload get a `created_at` in the order of the document, a microsecond
  apart, the last one that of the saving. A list with the newest first shows them from the end.
- Users read their own rows and write through `api.create_upload` only. It asks for the
  same as the insert policy on `questions` (a university and a confirmed address for sharing)
  and for premium for `ocr`. 300 uploads a day bound what one person can put into storage.
  The bucket takes PDF, DOCX, PNG and JPEG up to 50 MB, one file per waiting upload, and
  nobody but the services reads, replaces or deletes it.
- The functions of the readers are for the service role only. `reader` and `status` have no
  constraint, because one cannot be loosened without a `DROP`.
- Deleting an account deletes its uploads, and `delete_user_account` names their files for
  removal, as they belong to the user. A result that comes in at the same moment is lost.
- What the services have to do beyond calling the functions:
  - Check premium again and count the pages of the day before spending money (OCR).
  - Report from beside the work, not after it, or the upload is handed out a second time. A
    report that does not name the pages keeps the progress.
  - Clean the questions before they send them (no `\u0000`, numbers that fit an `integer`)
    and put what is unusable into `skipped`. One bad question refuses the whole list, and it
    would do so three times.
  - Give the questions of an upload the same ids in every attempt, because the images are
    stored under them. If `finish_upload` answers `23505`, ask once more: the first call was
    still on its way. `PT409` means the same as `false`, somebody else has it now. So does
    `23503`: the account has just been deleted.
  - Take an error of `claim_upload` for "nothing now" and ask again. If one call hangs, the
    others for the same reader fail after 8 seconds, the `statement_timeout` of the API
    (`57014`).
  - Be done within two hours. After that `report_upload` says `false`.
  - Delete the file after the end, and now and then what `list_upload_leftovers` names, also
    when nothing is uploaded: a file can still arrive late. SQL cannot delete files. It also
    keeps `claim_upload` quick, which reads the names of all files that are there.
  - Never use `filename` as a path. It is what the user's file is called.
- What the app has to do: set the type of a DOCX, which browsers do not always know, or the
  bucket refuses the file; take "already exists" for a success; use a new id after a failed
  upload; show the questions in the order of `question_ids`; and say so when a file is there
  already, because details typed anew count only as long as it waits. The privacy policy has
  to name what is kept (`Privacy.tsx`).
- Rows stay until the account is deleted, with the name of the file and how the skipped
  questions began. A way to remove one, or a time limit, comes with the list in the app.
- Still to come, each a step of its own: the services read uploads, next to the old routes;
  the app sends its files this way and shows the list of uploads; the old routes and the Edge
  Functions `process-pdf` and `check-pdf-status` go. The contract for it is C7 in
  `docs/cross-repo-plan.md`.
- Tested in `e2e/testproject/uploads.spec.ts`, with the real storage: what users may do. In
  `supabase/check-uploads.sql`: the functions of the readers, that nobody but the services may
  call them, and 3,000 files waiting. By hand, on a local database: what a user gets for the
  same file while it is read, when it is done and with `p_again`; that the bucket refuses a
  file once a reader has taken the upload; the limit per day; 24 calls of `claim_upload` at
  the same moment; 12 readers at work while files are announced and accounts deleted; a
  result that comes twice at the same moment (`23505`) or too late (`PT409`).

**Writing down an exam together: the database.** After an exam, everybody who sat it
writes down together what they remember. This is the first step of a new feature: six
tables and the functions that write to them. Without a room nobody sees anything. A room (`recall_rooms`) is for one exam of a university, a card
(`recall_cards`) for one question of it. An entry (`recall_entries`) is one text on a
card: what the question was about, its wording, an answer, or its number.

- Nobody overwrites the text of somebody else. People add, confirm
  (`recall_confirmations`) and vote for the right answer (`recall_votes`). Different
  texts stand side by side.
- The same text again is a confirmation. `private.recall_text_key` decides what the same
  text is: capitals, spaces and the marks around words do not matter, signs that can
  carry a meaning do (`> 5`, `1,5`, `Na+`, `I-II`, `T1a-T1c`). When in doubt it says
  different: a text shown twice does less harm than one that is lost. So "CD45RA-B-Zelle"
  and "CD45RA B-Zelle" are two texts.
- Not every range is told from a list. `T1-T3`, `T1a-T1c`, `T1a-c`, `A-C` and `I-II` are;
  "April-Juni", "Tis-T1c" and "Typ 1a-Typ 1c" still are the same as with a comma.
- Comparing takes about 1 ms, for a text made for it 150. So the right to write and the
  length are checked before, and ANALYZE keeps no statistics on the index column
  (`set statistics 0`). Whoever changes the function rebuilds the index on it in the same
  migration (`reindex`). Once there are rooms, that migration first locks the table
  (`access exclusive`) and puts texts together that have become the same, or it fails.
  It also writes the stored keys anew: `recall_entries.text_key`, and those of the hidden
  texts (`update public.recall_hidden_texts set body = body`).
- A text keeps no characters that turn the direction of writing: with them it could look
  like another one than is stored.
- Rooms, cards and entries say nothing about who wrote them. Persons are only in
  confirmations and votes, and those who write comments in a table of their own (see
  "comments" below). Everybody reads no rows there but their own.
- Realtime sends every change of `recall_entries` to those in the room, and asks its read
  policy for each of them (`supabase_realtime`, "Postgres Changes"). Apart from it only
  `recall_comments` is published. Never publish confirmations, votes, hidden texts, or who wrote a comment.
  Realtime ignores column lists and row filters of a publication.
- One person can add, confirm and vote 120 times at once, then every two seconds
  (`private.pace_recall_changes`, a trigger on `recall_entries`). Otherwise confirming and
  taking back in turn would send any number of messages to everybody. More is refused with
  `PT429`, which the API answers as 429. Taking back always works, hiding does not count.
  Putting cards together counts as well, and so does taking them apart, which is never refused.
- To switch the live view off without a `DROP`:
  `alter publication supabase_realtime set (publish = 'delete')`, and the trigger with
  `alter table public.recall_entries disable trigger recall_entries_pace`. An open page
  then believes it is still live and asks every minute only.
- ANALYZE keeps no samples of what people write: `body` and `text_key` have
  `set statistics 0` in all four tables that hold texts (migration
  `recall_texts_without_statistics`). It would store the most common ones next to the
  tables, where taking a text back or hiding it does not reach them, and what has been
  sampled once stays there: so never set it back once there are texts. No query got
  slower without it, also not with 18,000 texts in six rooms: they find a text by its card,
  its room or its id, and an image by the index on its name. A new column for a text needs
  the same before the first one is written. `supabase/check-recall-cards.sql` looks at the
  columns with these two names, and at `user_id`, in every table called `recall_...`.
- The numbers next to an entry are counted anew with every write, while the card is
  locked. So they stay right when many people click at once, and one row carries
  everything a live view has to show.
- Taking back empties a text and leaves its row: Realtime reports a deleted row to
  everybody without asking the rules, and says nothing of one that has become invisible.
  A text stays as long as anybody confirms it or votes for it. A page shows only entries
  with a `body`.
- An admin of the university hides a text and shows it again (`api.hide_recall_entry`),
  also in a closed room. That empties it as well, so nobody reads it in `recall_entries`
  any more, whatever page asks. The text moves to `recall_hidden_texts`, which only those
  admins read. Its confirmations and votes stay, and with the last one that is taken back
  the hidden text is deleted for good. The functions allow that; the page does not show a
  hidden text to those who stand behind it, so it has no button for it yet.
- Meanwhile the same text is refused on that card (`23505`). Otherwise the next one to type
  it would bring it back, and there would be two once it is shown again.
- `recall_entries` keeps its default replica identity: with `full`, Realtime would send the
  text to everybody at the moment it is hidden. Never publish `recall_hidden_texts`.
- A confirmation that is taken back stays as a row with `confirmed` false. So its author
  remains the author, and the limit of 2,000 texts per person and room cannot be walked
  around by adding and taking back.
- Members write in an open room only, through the functions in `api`. `opens_at` is when
  the last group has finished. An admin of the university creates the room, and closes it
  again by moving that time. Taking back works in a closed room, too.
- An account that is deleted leaves its texts and the numbers, without the person.
- The privacy policy has to name what a room stores before the first one opens.
- Checked by hand only: the limit of 2,000 texts, deleting an account that has written in
  a room, and the statistics setting of the index, which `schema-fingerprint.sql` does not
  show either.

**Writing down an exam together: cards become questions.** Once an hour pg_cron calls
`private.take_over_recall_cards`. It makes a shared question of the university of every card
that is ready (`private.recall_card_as_question`), in the question set, semester and year of
the room. Nobody has to approve it. A card whose wording nobody else has confirmed stays in the
room.

- Ready means: somebody else has confirmed the wording, there are at least two answers, and
  nobody has changed the card for a day. It takes a week with fewer than five answers or
  without one clear solution, because people can still fill the gap, and when cards have been
  put together, because they can still take them apart. The answers, the solution and
  the images need nobody else behind them.
- With more than five answers, one is there in two wordings or belongs to another question.
  The card is ready if exactly five of them have two people behind them: two confirm it, two
  vote for it, or one confirms it and another one votes for it. Otherwise it waits until people
  have sorted it out, and also if an answer with the most votes would be left out. A
  confirmation and a vote of deleted accounts count as one person, because nobody can tell.
- Cards that are taken apart wait anew, the one that stays behind as well: maybe nothing else
  on it has changed, so `private.split_recall_card` moves `updated_at` of one of its texts.
- It happens once, and the question is a copy. By then people have answered it, and its
  answers have letters that commentary and statistics refer to. So what is written on the card
  later does not reach the question, a question that is deleted does not come back, and a
  room that gets another name takes no question along. Every member can change the question
  itself, as any shared one.
- The question has no owner (`user_id` is null): the owner would be there for the whole
  university to read, and nobody shall learn who wrote what. The answers are sorted by their
  random ids for the same reason, and because what people remember first is often the right
  one, which would always be A.
- As many votes for B as for D give the solution "B/D?", as some uploads write it, and
  training counts the first one. Without any vote the solution is empty, and training counts
  every answer as wrong. Both are marked with `is_unclear`, which no page shows yet. The
  subject stays empty as well.
- Cards that have been put together are one question, and all of them count as taken over.
  Taken apart later, none becomes a second one: otherwise somebody could make any number of
  questions of one text by putting it to one card after the other. The price is that a card
  put to the wrong one for a week never becomes a question of its own. A card with one put to
  it that is a question already waits until that one is taken off. Two that became questions
  before somebody put them together stay two.
- A closed room is left alone, so closing it is how an admin stops this. All of it stops with
  `select cron.unschedule('Take over recall cards')`. A card that fails is a warning in the
  database log ("take_over_recall_cards") and does not keep the others. If every card of a run
  fails, the run fails, and `cron.job_run_details` says so.
- One run takes over up to 100 cards, because whoever writes on one of them waits until the
  run is through. Which ones is drawn, so that cards that always fail do not keep the others
  from their turn.
- A new question gets AI commentary, as any other shared one.
- A text that is taken back or hidden after that stays in the question, so whoever hides one
  has to look there, too. The page says so, see below.
- `supabase/check-recall-cards.sql` checks what the functions do. No API call reaches those
  of this step, so it is SQL and runs by hand. Writing, merging and splitting at the same moment was
  tried on a local database.

**Writing down an exam together: the page.** `/recall/:roomId` lists the questions of a
room, those with gaps first, and `/recall/:roomId/:cardId` shows one of them. A new
question starts with a keyword only, so that everybody sees at once that somebody is on
it. Reading is in `src/services/recallRooms.ts`, what a card is called and what it lacks
in `src/utils/recallCards.ts`.

- The numbers on the screen always come from the database. After a click the page reads
  the card again instead of counting itself.
- Every write is sent up to three times. That is safe because the same call twice counts
  once, and because the writes to one card wait for each other: a vote that is tried again
  must not arrive after the next one. A new card keeps its id as long as the keyword is
  the same, also when somebody presses the button again.
- A room changes while somebody types in it: another one is faster, the room closes, the
  only keyword is taken back. So what is typed is kept outside the components
  (`src/lib/recallDrafts.ts`), and a field somebody has typed in stays until the text
  is stored. It survives loading the page anew and ends with logging out or closing the
  tab: it is in `sessionStorage`, as the privacy policy says in section 8.
- Every text keeps the place it had when the question was opened, and new ones follow
  (`useSteadyOrder`): nobody shall hit another one than they have read. Answers begin in the
  order in which they were written, other texts with the most confirmed one. An empty field
  stays as well while the focus is in it.
- An admin finds "Ausblenden" at every text but an own one that can simply be deleted, and
  below the list of the room what is hidden (`RecallHiddenTexts.tsx`).
- Cards that have become questions stand at the end of the list, without what is missing on
  them, and lead to the question (`RecallAsQuestion.tsx`). Otherwise people would go on writing
  where nobody reads it any more. They still can, because votes and texts are also how they agree
  with each other. The page reads that from `recall_cards` (`loadTakenOverCards`), which
  Realtime does not send, so it asks once a minute. It tells cards that are shown as one by their
  texts (`questionsOf`), not by `merged_into`: that would be read at another time. So a card that
  was put to another one and has no text left is not noticed there. The first time
  it waits for the answer, or cards would move under a finger, but not longer than one try.
- `/question/:questionId` shows one question with its solution and images (`src/pages/Question.tsx`),
  and whoever may change it can do so there. Nothing else opens a single question: the search
  shows no images and first reads all it can filter by, and a session would count an answer.
- An admin who hides a text or an image of such a card is told that it can still be in the
  question, and one who moves the time of an open room into the future that nothing is taken over
  while it is closed.
- Images have a section of their own on a card (`RecallImages.tsx`, `src/services/recallImages.ts`).
  A picked one is drawn anew in the browser (`src/utils/drawAnew.ts`): at most 1,600 pixels, always a
  JPEG, and nothing of what the camera had written into the file. The preview shows exactly what
  will be sent. It is kept like what is typed, but in memory only. A question it has been put
  together with shows it as well, ready to be added.
- After every try to send the file the page asks whether the image is shown, instead of sending
  the file again on its own: the reply may have got lost. A call that shows the image waits for the
  other writes to the card, the file itself does not, or a slow connection would hold up every click.
  Without an answer for a minute it gives up. The next try gets another id then, because the first
  file may still arrive.
- Whoever takes an image back also asks the storage to delete the file, each time: only the
  storage knows whether they were the last one. What fails then is made up for when somebody
  who had confirmed it opens a room again. That also deletes what they have sent and never shown, an
  hour later, because until then it may be on its way in another tab.
- Comments have a section of their own on a card (`RecallComments.tsx`), oldest first, with
  "Von dir" at the own ones and nothing at the others. Whoever wrote one deletes it there, an
  admin hides it and finds it below the list of the room. They come with the same read as the
  texts, so that nothing below them moves when they arrive.
- The field for a comment asks people to name an answer in words, because letters are drawn
  only when the card becomes a question. The page checks nothing: "B?" is sent as it is.
- The id of a comment is kept with the draft (`sentAs`), as that of a new question: sent again
  after a lost reply it stays the same comment, and with another text it is another one. One
  that was begun on a card that has been put to this one since is offered in the field right
  away, but only when the page opens, and goes with that card.
- A question whose texts are all gone still shows its comments, to take back or to hide, but
  no field for more. The list of the room does not lead there any more.
- What others do is sent to the page (`watchRecallRoom`, `useRecallLive`): one channel
  for the room, for texts and comments, which stays while somebody moves between the list and a question. Nothing
  is sent twice, so the page reads the room anew whenever the channel stands. That is
  when the database says so (`system`), seconds after `SUBSCRIBED`.
- What was sent lies over what was read, and per text the later `updated_at` counts
  (`currentTexts`). So the reads bring the empty texts, too: a text that is missing in
  one would come back from an older message.
- A message does not say who has done something. On a card it waits until an own write and
  the read after it are through, or the own click would first look like that of somebody
  else.
- Cards that have been put together are one question (`shown_on`, see below), and a text
  that is on several of them stands there once. What the user has done with it on any of
  them counts (`ownTexts`). The list needs only the messages for that, a card has to read
  again: they do not bring the texts of a card that this one has been put to, nor what the
  user has done with those that come (`hasMoved`). Until then it shows what it had.
- A comment that is sent says on which card it was written, not which one shows it. The page
  takes it for the open card if it knows that card from its texts or comments
  (`commentsOnCard`). One on a card that has neither comes with the next read, and so do those
  of a card that is put to this one at the very moment the two are read.
- The address stays the one of the card that was opened, and so does what is written there:
  it goes with that card when they are taken apart. So nobody who is typing is sent
  elsewhere, and old links work. `loadRecallCard` finds out which card shows the texts. The
  list leads to that one only, so what somebody has typed for one of the others is offered
  there ("Weiterschreiben"). It never appears in a field by itself: somebody may be typing.
  Only a begun comment is in its field at once when the page opens.
- A read tells when it was asked for, and counts more than a message from before. Otherwise
  a text that has left a card while the connection was gone would never go away: the read
  of the card does not bring it any more.
- When the connection is lost the page opens a new channel after 5 to 10 seconds. The
  library (realtime-js 2.11.10) connects again but does not join again, and its
  `removeChannel` forgets all other channels as well.
- Without the live view the page asks again: every 10 seconds for one card, every 30 for
  the list of a room. With it once a minute, in case a message got lost.
- An admin creates a room in the admin panel (`RecallRoomPanel.tsx`), closes it again by
  moving its time, and copies its link. Nobody can delete one, so everything about it can
  be changed.
- Whoever types a keyword for a new question is shown up to three that are there already and
  could be the same ("Meinst du diese?", `SimilarRecallCards.tsx`, tested in
  `e2e/recall-similar.spec.ts`). It is an offer and holds nobody up. What is typed stays
  when they go there, until they go on to the next question from there. The page has all
  texts of the room, so it looks itself (`src/utils/similarRecallCards.ts`) and asks the
  database nothing. It knows compounds, typing errors and Latin spellings, but no synonyms:
  "Myokardinfarkt" does not find "Herzinfarkt".
- The list marks questions that are maybe there twice ("Vielleicht doppelt",
  `cardsWithDouble`): the keywords of one are all in those of the other, unless their
  wordings are about something else, or the wordings are nearly the same. It is stricter
  than "Meinst du diese?", because everybody sees it: only the very same words count, and
  nobody has to wait for it when somebody writes. After somebody has taken two apart
  they can be marked again: nothing stores that they are not the same.
- A question can be put together with any other one (`MergeRecallCards.tsx`, below all of
  its texts, and at the top for those who come from the marked list), and what has been put
  to it can be taken off there (`RecallTogether.tsx`). To look for the other one takes all
  texts of the room, so a card reads them only when somebody asks for it.
- An exam on the dashboard leads to its room from the day the room opens
  (`RecallRoomLink.tsx`). They belong together when the exam is linked to the question set
  of the room and its date is in the same semester (`src/utils/recallRooms.ts`): April to
  September is summer, the rest winter. The name alone would match the exams of years ago.
- The link of a room survives the login, signing up, a new password and the first visit.
  It travels as `next` in the address of the login page and in the links of the mails
  (`src/lib/returnPath.ts`, tested in `e2e/recall-link.spec.ts`), so it also works when a
  mail opens in another browser. Anybody can write into that address, so nothing is followed
  but the form of a room's link. The introduction for new users waits until they leave the
  room. Links to other pages still end
  elsewhere today.
- `e2e/recall-room.spec.ts` covers the page in CI, `e2e/recall-live.spec.ts` the live view
  against a stand-in for Realtime, `e2e/recall-hide.spec.ts` what an admin
  hides, `e2e/recall-merge.spec.ts` two questions that are put together,
  `e2e/recall-images.spec.ts` images, `e2e/recall-comments.spec.ts` comments,
  `e2e/recall-question.spec.ts` cards that have become questions,
  `e2e/recall-way-in.spec.ts` the way to it, and `recall-rooms.spec.ts` in
  `e2e/testproject/` has two accounts write in the same room of a real database, with the
  real Realtime.

**Writing down an exam together: putting two cards together.** Two people sometimes start
a card for the same question. `api.merge_recall_cards` puts one to the other, and
`api.split_recall_card` takes it off again. How the page does it is above.

- Nothing moves. A card remembers which one it was put to (`recall_cards.merged_into`), and
  every text, confirmation and vote stays with the card it was made on. What a page shows is
  worked out from that anew: `recall_entries.shown_on` is the card a text is shown on,
  `same_as` the entry that already shows the same text. So taking apart brings back what was
  there, together with what has been written on that card since. A text typed again meanwhile
  counts for the entry that shows it.
- A page therefore asks for `shown_on`, not `card_id`, and leaves out what has a `same_as`.
  One that did not would go on showing two cards, a text typed on one that is already on the
  other would not appear, and one hidden on one card only would still be there on the other.
- `confirmed_by` and `votes` of an entry include those of the entries that are the same as it,
  everybody once. Taking back takes back on every card. Whoever had voted for different
  answers on two cards counts for both until the next vote.
- What an admin has hidden on one card is hidden on all, and hiding takes in every card the
  text is on. So nobody brings it back by putting a card to it. If it was hidden on one card
  only, the row of the other one still has it: the page leaves it out, and it is there again
  when the cards are taken apart.
- A card that has been put to another can take further ones along. Each can be taken off
  again, in any order. Putting two together that already are does nothing, so it does not
  matter who is faster, or whether a call is sent twice. Only a call that is sent again
  after somebody else has undone it puts them together again.
- All who write share an advisory lock on the room, and whoever puts cards together or takes
  them apart has it alone (`private.lock_recall_cards`, `private.lock_recall_room`). It is
  not a lock on the row of the room: many writers would share that one and overtake whoever
  waits for it, an admin who closes the room included.
- That has to be quick, so the key that decides whether two texts are the same is stored with
  the text (`recall_entries.text_key`), and cards are put together only up to 100 texts and
  20,000 characters (`private.recall_texts_fit`), and up to 10 cards. What is typed later on a card that
  has been put to another stays with the card that shows it once the first two are reached.
- Like `body`, `text_key` is `storage main`. Next to a long text Postgres would store it
  elsewhere, and Realtime leaves out what is stored elsewhere and has not changed.
- `text_key` is empty whenever `body` is. With it, anybody could try out what a hidden text
  says. Whoever changes `recall_text_key` writes it anew, as the hidden texts.
- `recall_entries_text_key` does what `recall_entries_same_text_key` was for. That one works
  the key out again whenever a text changes its card, up to 0.15 s for a text made for it.
  It can go as soon as the owner drops it.
- Realtime tells of every text that changes its card. So each of them counts for the pace of
  the one who puts cards together (`private.recall_pace`), before the work is done: about
  ten cards at once. A text that has been taken back never comes back, so it does not move
  either, and its `shown_on` stays as it was. A card without any text left counts as one, or
  two people could put it to another card and take it off without end.
- Taking apart counts with every change it makes, but is never refused for it: as long as the
  room is open, anybody can undo what does not belong together. `private.split_recall_card` says so to the trigger with a
  setting that ends with the transaction (`private.recall_card_is_split`). Whoever does much of
  it waits before they add, confirm or vote again: for a pair of cards hardly ever, for the worst
  chain there can be about half an hour.
- The limit of 10 cards is there because the cards of a long chain, taken off one by one, move
  the same texts again and again.
- Any member can do both while the room is open. Nothing records who it was.
- An account that is deleted has no id left to count it once: with confirmations of the same
  text on two cards it counts as two from the next change on.
- `shown_on` has no foreign key: a second one between the two tables would make the API
  refuse to embed one in the other. `same_as` has none either, the functions work both out.
- Tested in `e2e/testproject/recall-merge.spec.ts`, the pace of taking apart and the limit of
  10 cards in `supabase/check-recall-cards.sql`. By hand, on a local database: many people at
  once, and random walks of 32,000 steps, each state compared with a second model of the rules.

**Writing down an exam together: images.** People can add images to a card. Of each they say
whether it belongs to the question (`question_image`) or explains the right answer and is for
after it (`solution_image`). How the page does it is above, in the section on the page.

- An image is an entry like any text, and its `body` names the file. So it is confirmed, taken
  back, hidden, put together with its card and sent to a live view by what was there already.
- `api.add_recall_image` is called twice. The first call announces the image: a row without a
  `body`, which no page shows. Then the client uploads the file as `recall-<id of the entry>`,
  and the second call shows it. It answers whether the image is shown, so a client that does not
  know how far it got calls it again.
- Announced first, because the storage asks the rules before it takes the file: only the one who
  has announced an image uploads it. So nobody can store more files than they may announce, 60 per
  person and room. A card shows up to 10.
- The files are in `exam-images`, where questions have theirs. SQL cannot copy a file, so a card can
  only become a question with its image if the file is there from the start.
- The second call takes the owner off the file. So the file does not say who that was, and it stays
  when the account is deleted. One that was never shown goes with the account.
- A file with an owner is seen by nobody (`recall_images_no_owner`, which holds whatever the other
  rules say). The storage gives a file an owner whenever it takes one. So nobody gets a link to an
  image before it is shown, and an upload that ends after that and replaces what others have
  confirmed makes the image go away for everybody, the one who sent it included.
- Whoever reads the entry downloads the file, and an admin what is hidden. Nobody gets a signed link:
  it would work for everybody who has it, and after the image is hidden. The rule asks what the
  storage is about to do (`storage.allow_any_operation`). A download comes as
  `object.get_authenticated_info` first, from the network in front of the storage. It asks in a
  `(select ...)`, once per query: the app lists the whole bucket to show the image of a question.
- Nor can anybody put an image on a question of their own: `guard_question_image_key` finds only
  what its caller may see outside of a download, and that is nothing.
- Once everybody has taken an image back it is gone for good, and its id is used up: somebody could
  still look at the old one and confirm the new one. Whoever is the last deletes the file. SQL
  cannot, so the page has to. The storage refuses while somebody stands behind the image, hidden or
  not, or once a question has it.
- An image that is only announced makes its card wait anew before it becomes a question, as every new
  text does.
- Files nobody needs any more are left when the page does not get to delete them. The next visit of
  somebody who had confirmed the image does (`removeLeftRecallImages`), but maybe there is none. To find them:
  `select o.name from storage.objects as o where o.bucket_id = 'exam-images' and o.name like 'recall-%'
and o.created_at < now() - interval '1 day'
and not exists (select 1 from public.questions as q where o.name in (q.image_key, q.solution_image_key))
and not exists (select 1 from public.recall_entries as e where o.name = 'recall-' || e.id and e.confirmed_by > 0)`.
- To switch it off without a `DROP`:
  `revoke execute on function api.add_recall_image(uuid, uuid, text) from authenticated` and
  `alter policy recall_images_insert on storage.objects with check (false)`.
- The read rule asks `recall_entries`, `recall_confirmations` and `recall_hidden_texts`, and Postgres
  checks the right to read them for every read of a file. So `authenticated` has to keep `SELECT` on them,
  or no image of any question loads any more.
- For the page: draw the image anew before sending it, smaller and without what a camera writes into
  a file (place, device), or it says who sent it. Nor send any `metadata` with it: everybody can read
  that. Load it with `download()`: `QuestionImage` asks for a link. Send it with `cacheControl: '0'`, or
  whoever has loaded it can get it again for up to an hour, even if it is hidden meanwhile. What `RecallHiddenTexts.tsx` lists can be an
  image then. Never send a file twice at the same moment, and offer to take back an image whose file
  does not load.
- **When the card becomes a question** (migrations `recall_images_on_questions` and
  `recall_images_without_confirmation`), it takes along at most one image of each kind
  (`private.recall_card_images`): the most confirmed one, and of those the one announced first. Nobody else has to
  have confirmed it, as with the solution. So one person decides about an image, and an admin
  who hides it before the card is taken over keeps it off the question. An image whose file is gone or
  has been replaced is left out. If there is no other one of its kind, the card waits a week instead
  of a day, because it is taken over only once.
- For that a question has room for a second image, `solution_image_key`. It is never shown before the
  answer. A question with only one has it in `image_key`, as always, with `show_image_after_answer` true
  if it explains the answer. When somebody takes the first of two off, the app moves the second one there
  (`withoutImages`). So the filter for questions with an image, which knows only `image_key`, stays
  right. The admin editor shows the first one only; the second can be taken off in the training screen.
- The rules that ask which question has an image ask for both fields: who may read a file, what a
  question may take (`guard_question_image_key`), what may be deleted. The AI pipeline does not: it sees
  no images, and a new second one must not have a question commented on again.
- Once a shared question has such an image, members can copy its key to a question of their own. So
  whoever is about to delete a file asks for all questions, not only for those the caller may read
  (`private.question_has_image`), and `delete_user_account` keeps a file that a card shows or an admin
  has hidden there. It takes the owner off no file called `recall-...`: one that has been replaced would
  be there to see again.
- Once it is on a question, taking the image back or hiding it on the card no longer reaches it there, as
  with a text. One person is enough to put one there, which the privacy policy says as well (section 3). Taken
  off the question it can still be on a copy somebody has made, and no admin can delete the file. To
  remove one for good, delete it from `exam-images` in the dashboard and empty the field on every
  question that has it.
- An id sent for two cards at the same moment belongs to the card that was first, and an image cannot
  be shown any more once the account of its author is deleted. Both were tried by hand with two
  connections, as was that the first one goes wrong without the check.
- Putting cards together can bring more than 10 images on one. What bounds that are the 100 texts.
- The rules name operations of the storage. If one is called differently one day, images of a card stop
  loading, those of questions do not. So run the spec below after a change of the storage.
- Tested in `e2e/testproject/recall-images.spec.ts` with the real storage, the limits, the rule for
  deleting and what is left of a deleted account in `supabase/check-recall-cards.sql`. By hand, on a local
  database: a file that is deleted at the very moment its image is shown, and the time a list of the
  bucket takes with 3,000 of these files.

**Writing down an exam together: comments.** People can comment on a card, to discuss which
answer is right (migration `recall_comments`). How the page does it is above, in the section
on the page. Training does not show them yet.

- A comment is not a kind of entry, as an image is. There the same text again is a confirmation, so
  "B!" as a reply to "B?" would vanish, and an author could not take a text back that somebody else
  has confirmed. A long discussion would also keep cards from being put together.
- Nobody learns who wrote a comment, neither on the card nor later in training.
  `recall_comments` goes to everybody in the room and says nothing about it. The author is in
  `recall_comment_authors`, where everybody reads only their own rows, an admin as well. Never publish
  that table or `recall_hidden_comments`, and never add a person to the first one: Realtime ignores
  column lists.
- `user_id` has `set statistics 0` in `recall_comment_authors`, `recall_confirmations` and `recall_votes`, so
  that nothing about a person is kept outside the rows themselves. A new table that names persons in a
  room needs the same from the start. So do the texts, see "the database" above.
- The client makes the id (`api.add_recall_comment`), so a comment sent twice is there once. Sent again
  after it was taken back or hidden, it stays that way.
- Its author takes a comment back at any time (`api.take_back_recall_comment`), also in a closed room
  and while it is hidden. That empties the text and leaves the row, for the reason given above for texts.
- An admin of the university hides a comment and shows it again (`api.hide_recall_comment`). Unlike with a
  text, the same words can be written again.
- When cards are put together nothing moves: a comment stays with the card it was written on, and
  `api.load_recall_comments` brings those of all cards that belong together, whichever of them is asked
  for. It runs with the rights of the caller. Comments therefore do not count for how many texts two cards
  may have, and a card that only has comments tells nobody when it is put to another one: others see
  them with the next read.
- A comment does not make a card wait anew before it becomes a question, or one a day would keep it in
  the room for good. A discussion that changes minds changes votes, and those do. Comments are still
  possible after that, as long as the room is open.
- A comment has up to 1,000 characters and at least one letter or digit: "?!" or only an emoji is refused
  (`22023`), and the page says so. One person writes up to 20 on a card and 300 in a room, those
  taken back included, 24 at once and then one every ten seconds. It is the same account as for texts
  (`private.recall_pace`).
- An account that is deleted leaves its comments, without the person. Then only an admin can hide them.
- One person can write as if they were several, and an admin can hide a comment but not see or stop
  who writes. That is the price of the decision that nobody learns who it was.
- To switch comments off without a `DROP`:
  `revoke execute on function api.add_recall_comment(uuid, uuid, text) from authenticated` stops writing, and
  `alter policy recall_comments_select on public.recall_comments using (false)` stops reading and the live
  messages. Taking back goes on. Not with the publication: that would switch off the live view of the texts.
- **To do before the first room opens:** the privacy policy has to name comments, section 3 and 9: they
  can be read in training later, admins still read what they have hidden, who wrote one is stored until the
  account is deleted, and the comment stays after that. The owner decides on the wording.
- A comment is tied to its card: sent again for another one, the same id is refused (`23505`). `body` can
  be null, which the generated types do not say. A table that has just been published can take a moment
  until Realtime sends from it, so the page reads anew when the channel stands and once a minute, as for
  texts.
- For training: join `recall_cards.question_id` to `recall_comments`, and do not copy them. So what is
  taken back or hidden is gone there as well. Show them only after the answer. A card that was put to one that
  is a question already has no `question_id` of its own. One that was taken off after it had become a
  question together with the other keeps its `question_id`, so decide then whether its comments belong there.
- Tested in `e2e/testproject/recall-comments.spec.ts` with the real Realtime, the brake, the limits and
  a card that becomes a question in `supabase/check-recall-cards.sql`.

**Question sets and subjects get tables.** A question set is free text in
`questions.exam_name`, a subject free text in `questions.subject`, and an exam names its
sets with commas between them (`upcoming_exams.exam_name`). So one set ended up under
several names, and the list of subjects is typed in anew for every job. `question_sets`
has one row per set of a university, `question_set_subjects` one per subject of a set.
Nothing reads them yet: the text columns stay what counts.

- Only for questions shared with a university. Private ones keep their free names, and
  public ones belong to no university.
- Semester and year belong into the columns of the question, not into the name of a set.
- A name is there once per university, a subject once per set, whatever the capitals. The
  same subject in two sets is two rows.
- Those who may read the questions shared with a university read its sets: its members with
  a confirmed address. Nobody writes through the API, and the service role has no rights
  yet. The step that needs one grants it.
- The tables refuse only what can never be right, because loosening a constraint later
  takes a `DROP`. What else a name must not have belongs into the function that will save
  it: a comma above all, as long as exams list their sets with commas, and line breaks.
- Done: the lists of Hamburg (`fill_question_sets`), the owner's own plus a few subjects that
  were missing although many questions of the set have them. The owner then put several of them
  together (`change_question_set_subjects`) and had the fields of internal medicine named alike
  (`name_fields_of_internal_medicine`).
- A subject has the same name in every set, because the subject filter goes across sets and
  compares names exactly. The fields of internal medicine start with "Innere - ", with a plain
  hyphen: a model that answers with a dash or the long name has to be matched to it. "Innere
  Medizin" stays beside them in E3 and alone in B3, and Geriatrie (G3) is not counted among them.
- Done: a question whose subject was only called differently has the name from the list of its set
  (`rename_subjects_to_lists`, 4,044 questions). Clear without asking were abbreviations ("Patho"),
  typing errors ("Psychatrie"), other names for the same subject ("Anästhesie", "Pädiatrie"), and
  "Psychologie" in B2, whose list has only Medizinische Psychologie.
- The owner decided the following, which holds for new uploads as well. No question of B2 had
  "Pneumologie" or "Gefäßmedizin":
  - B2: "Kardiologie" is "Innere - Kardio", "Pulmonologie" and "Pneumologie" are "Innere - Pneumo",
    "Gefäßmedizin" is "Gefäßchirurgie". "Innere Medizin" can be either of the first two, so the
    model decides question by question.
  - C1: "Mikrobiologie/Virologie/Hygiene" is "Mikrobiologie".
  - C3: "Hämatologie" is "Innere - Hämato", "Infektiologie" is "Innere - Infektio".
  - D3: "Kinderheilkunde" is "Kinder- und Jugendmedizin", "Klinische Pharmakologie" is
    "Pharmakologie".
  - E2 and E3: "Endokrinologie" is "Innere - Endo", "Gastroenterologie" is "Innere - Gastro",
    "Onkologie" is "Innere - Onko" and "Pneumologie" is "Innere - Pneumo".
  - F2: "Strahlenmedizin" is "Strahlentherapie".
- `C2 MC`, `WS24 D2 Klausur` and `G3 WS 25/26` become part of a module only later, but have the names
  of its list already: exams name them together with the module, and the filter compares names.
  In the other set of G3, `G3 WS25/26` without the space, every subject is "G3", so nothing changed
  there, although the comment in the migration counts it in.
- A new subject costs no AI commentary as long as no question is `pending`, and none of these was: see
  the clear cases of question sets below.
- What is left goes to the model: questions without a subject, and about a hundred whose subject
  could be several of the list ("KuJ" in D2), is not in it ("Orthopädie" in E2) or is none ("G3"). Private
  questions keep their names.
- Going back works from `backup.question_subjects_20270101`: put `old_subject` back where the
  question still has `new_subject`. The copy can go once the questions are linked.
- Subjects are still free text, so an upload, a job of the subject worker or somebody's edit can
  bring an old name again. Whoever links the questions counts first.
- No subject has a comma in its name: the subject worker hands the list to the model with commas
  in between.
- A list is data, not schema: changing one is a migration with an `INSERT`, `UPDATE` or `DELETE`. Once
  questions are linked, taking a subject out of a list means deciding where its questions go.
  The names before the two changes are in `backup.question_set_subjects_20270101`, which can go
  once the questions are linked.
- Still to come, each a step of its own: linking the questions, choosing instead of typing in
  the upload, the subject worker reading the list, exams linked by id.
- For linking the questions: every member of a university may change its shared questions,
  so a new column on `questions` is open to the API at once. Composite foreign keys
  (university and set, set and subject) keep a link from pointing to another university or
  to a subject of another set, but check nothing while one of the two columns is null: a
  private or public question needs a check of its own that it has no set. The parser, OCR,
  the subject worker and the uploads keep writing text, so text and link can drift apart
  unless a trigger keeps them together.
- Names of sets come from questions shared with the university only. Those of private
  questions are for nobody else to see.

**The API row cap is handled where it bites.** The API returns at most 20,000
rows per response and cuts the rest off without an error. That had been
losing data: the dashboard's question list read each of its three sets in one
request, newest first, so one university's 1,003 users lost up to 3,600 of its
23,600 shared questions, and one user 981 of their own — from the dashboard
and from training built on it. The logs showed 5 responses of exactly 20,000
rows in a day. `fetchAllRows` (`src/services/fetchAllRows.ts`) reads past the
cap: its first request asks for everything with `{ count: 'exact' }`, and if
the total says rows are missing, the response length is the cap and the rest
loads in parallel pages of that size. A read under the cap still costs one
request. Any read that can grow past 20,000 rows should go through it —
or, better, ask for less: the subject picker needs 121 names, not 24,333
rows, and gets them from `list_question_subjects()`, a `SECURITY INVOKER`
function that returns one array, which no row cap applies to.

**Question sets: the clear cases of a module under another name are merged.** Some uploads had put
the semester or the kind of exam into the name of the set ("WS25 D2 Klausur"). Whoever
trained D2 did not see those questions unless the exam named every such set. The migration
`merge_question_set_names` gave the clear cases the name of their module; semester and year
were in `exam_semester` and `exam_year` already.

- Exams link sets by name, so whoever renames one changes `upcoming_exams.exam_name` in the
  same transaction, or the exams lose their questions. The same goes for
  `recall_rooms.exam_name`, or the exam no longer leads to its room; there were no rooms yet.
  One university has a set and semester only once there, whatever the capitals.
- `subject_jobs.exam_name` is a record once a job is done. One that still waits looks for its
  questions by that name, so none may be open.
- An exam that names the module now has more questions, so its share of answered ones drops.
- Renaming costs no AI commentary as long as no question is `pending`:
  `ai_commentary_claim_next_batch` takes only those, and neither the trigger on `questions`
  nor the function itself makes one `pending` because of its name or its `updated_at`.
- Going back works from `backup.question_set_names_20261230`, and only in reverse order: a
  later migration that changes the same exams has to be undone first.
- Names are still free text, so an upload can bring such a name again until sets are chosen
  from a list.
- Still to come: the sets that hold the same questions a second time, first the duplicates,
  then the name; and the questions shared without any set.

**There are tests.** vitest runs from `npm run test`, inside `npm run verify`
and in CI. 228 specs cover the places where a mistake is both plausible and
invisible: the Stripe entitlement decisions, the user progress merge and
answer recording, the cohort scoring, the profile and university reads, the
AI commentary settings, the user preferences mapping, the subscription read,
the AI comment allowance and credit reads, the exam and session reads behind
the statistics pages, the exam cohort comparison, the dashboard's question
list, and the paging past the API row cap.
The entitlement decisions had to be lifted out of `stripe-webhook/index.ts`
first — the function is Deno and imports Stripe over URL, so nothing in it is
reachable from a Node runner. They now live in
`stripe-webhook/entitlements.ts`, which imports nothing; the extraction was
checked against the old logic over all 14,580 input combinations before the
specs were written.

Specs sit next to the code. They import from `vitest` explicitly rather than
enabling globals, so the eslint config needs no exception for them. A service
spec drives the Supabase query builder through the double in
`src/test/supabaseDouble.ts`, which records the payload each call would have
sent, so writes are asserted rather than the mock.

**Deleting an account deletes it.** The browser used to delete rows itself and
then call `auth.admin.deleteUser`, which needs the service key and always
failed: the user saw an error and kept a login without a profile, 35 of them by
2026-11-06. `delete-account` now authenticates the caller and cancels the Stripe
subscription, and `delete_user_account` removes everything in one transaction.

## Data access into services

No file outside `src/services/` queries a table or calls a database function
any more — slices 7 and 8 finished that. Scattered queries were the root
cause of the type drift above: each grew its own casts and its own row
mapping. What is left outside the services are calls of Storage and Edge
Functions, which are not database access.

Count them with a pattern that sees through casts and aliases, across line
breaks:

```bash
rg -lU '\(?\b(supabase|sb)( as any\))?\s*\.from\(' src -g '!src/services/**'
```

`supabase.from(` alone misses `(supabase as any).from(`. The pattern used
until slice 6 caught that, but not `const sb: any = supabase; sb.from(…)`, and
two files queried only that way: `OCRUpload` and `ExamQuestionSelectorDialog`.
The earlier figure of 9 was therefore 11. Before trusting the count, check
that no other alias has appeared: `rg '=\s*supabase\s*;' src`. Database
functions: `rg -lU '\.rpc\b' src -g '!src/services/**' -g '!src/test/**'`.

Suggested slices, roughly in order of value:

1. ~~**`user_progress`**~~ — done, see above.
2. ~~**`profiles` / `universities`**~~ — done, see above.
3. ~~**`ai_commentary_settings`**~~ — done, see above.
4. ~~**Contexts**~~ — `UserPreferencesContext` and `SubscriptionContext`,
   done, see above.
5. ~~**`user_ai_comment_usage`**~~ — done, see above.
6. ~~**The analytics pages**~~ — done, see above.
7. **`questions` from components** — in parts.
   - ~~An exam's questions and exam names~~ — done: `Dashboard` and
     `ExamAnalytics` read an exam's questions through
     `fetchQuestionsForExamNames` (with `questionRowMapper`, checked against
     the two hand-written mappings over all 135 stored value shapes: only
     fields neither path reads differ), and `ExamQuestionSelectorDialog`'s
     three tabs through `listExamNameCounts`, one paged read instead of one
     read plus a count per name.
   - ~~`useSubjects`~~ — done: it read the subject of every visible question,
     sorted by subject, so the large university's members lost 24 of their
     121 subjects past the cap. `list_question_subjects()` returns them as
     one array (applied as a named migration; the SQL is in the commit).
   - ~~`ArchivedDatasets`~~ — removed with the whole dataset archive, at the
     owner's decision. The feature was dead end to end: no link to the page,
     no way to archive anywhere in the app, and all 6 archive entries (5
     users) were exam names while the page compared file names, so it showed
     nothing to anyone. The `archived_datasets` column stays, unread.
   - ~~The question editors~~ — done. `EditQuestionModal` saves through
     `updateQuestion`; doing so showed it changed `visibility` without
     `university_id`, which left one production question shared with no
     one. `updateQuestion` now writes the two together. `QuestionEditorPanel`
     lists exam names through `list_question_exam_names()`, the sibling of
     the subjects function (its admin sees 24,059 named questions).
   - ~~The uploads~~ — done. `PDFUpload` and `BatchPDFUpload` read the saved
     questions through `fetchQuestionsByFilename` and save the review through
     `updateQuestion`; the payload was compared with the old one over 1,458
     combinations of values. Exam-name suggestions are
     `suggestExamNames`.
8. ~~**Database functions from components**~~ — done. The AI credit
   overview in `Dashboard` reads through `AICreditsService`, the exam cohort
   comparison through `ExamCohortService`, without the stale
   `(supabase.rpc as any)`. Its typed mapping was compared with the old one
   over 110 value shapes, including the two the function returns in
   production (123 complete results and 17 rows of nulls, asking for each of
   the 140 exams with a university and linked questions as its creator). Typing it showed that the cohort median line
   never appeared: the mapping read `score_median`, which the function does
   not return; the line is gone. The camelCase fallbacks and the parsing of
   histograms sent as strings were dead too — the function returns neither.
   `utils/cohortScoring.ts` has drifted from the function it copies
   (`COHORT_N_REF` 3000 there, 2000 in the database), harmlessly, as nothing
   calls it; it should go, or be brought in line, as its own change.

`no-explicit-any` was expected to fall as this proceeds. It mostly does not:
slices 1 and 2 left it at 161, because those casts sit in the components
around the queries. Slice 3 moved it to 157, because there the casts sat on
the queries themselves — left over from before the types were regenerated,
each commented "may not be in generated types yet". Where a cast guards a
query, moving the query removes it; elsewhere the casts are a separate job.

The same leftover had widened a whole service: `UpcomingExamService` cast its
client to `any` "until Supabase types include upcoming_exams", long after
they did, which switched type checking off for 13 queries. Typing it, and
moving the last `upcoming_exams` query out of `TrainingSessionsList`, took
`no-explicit-any` to 149. One callback there stays `any` on purpose, with a
comment saying why: removing the annotation would have hidden it, not typed it.

`UserPreferencesContext` took it to 137. Its twelve casts sat on the jsonb
columns. On the reads they stood in for a check: the columns come back as
`Json`, and the casts passed them on as bindings, a date range and a model list
without looking — and one read a column that no longer exists. On the writes,
three were needed only because `KeyboardBindings` and `StatisticsDateRange`
were interfaces, which have no index signature and so are not assignable to
`Json`; as type aliases they are. The other four were not needed at all.

Slice 6 took it to 114. Of the 23, 15 were callbacks over session and progress
rows annotated `any`; some were needed because the queries ran inside
`Promise.allSettled` with a `Promise.resolve` fallback, where the row type did
not survive the union — that includes the one in `UpcomingExamService` kept
`any` on purpose, and the construction that forced it is gone. Four were casts
on the `filter_settings` jsonb, now `examIdOf`, and four were
`const sb: any = supabase`.

The first part of slice 7 took it to 104: the hand-written row mappings'
`(q: any)`, the exam-name dialog's `sb` aliases and callbacks, and the `any[]`
the dashboard's question list was collected into. The rest took it to 100:
`updateQuestion`'s payload is `TablesUpdate<'questions'>` instead of `any`.
Slice 8 took it to 99: the cast on the cohort call.

## Not started

A full review on 2026-10-04 added most of what follows. Five reviews ran in
parallel — Edge Functions, browser security, data flows, performance (all
four on Sonnet), and a sweep for dead code and Lovable leftovers (on Haiku) —
while the database was checked directly: every RLS policy, storage, grants,
the advisors, `pg_stat_statements`. Their claims were spot-checked before going
in here; one did not hold and was dropped (`tailwindcss-animate` is in use).
"Verified" below means shown on the live database, with counts only; the rest
is from reading the code, with file and line. The backend behind
`api.altfragen.io` — parser, OCR, subject worker and AI backend on a Hetzner
VPS, in a repository of its own — was reviewed the same day by a separate
agent (read-only, at its commit `6dbdeb0`); its findings are merged below and
marked _backend review_. Not reviewed: settings that live only in dashboards —
Supabase Auth ("Confirm email", the redirect allow-list), Netlify headers,
`verify_jwt` per function — and the VPS host itself (its `.env`, firewall,
what actually runs).

The order is the suggested order of work. How to split it across agents in
this repository and the backend's, and the contract between the two, is in
`docs/cross-repo-plan.md`.

### 1. Security

~~**Anyone can make themselves a member of any university**~~, ~~**members can
delete or take over shared questions**~~, ~~**AI commentary on private questions
is readable by every signed-in user**~~, ~~**Edge Functions that act for whoever
calls them**~~ — done, see "The database enforces who may read and change what"
and "Edge Functions check who calls them" above.

~~**The backend's own endpoints are open as well**~~ — done, see above. Left in
the subject worker: `available_subjects[0]` is written whenever the model's
answer is invalid.

**No Content-Security-Policy.** ~~Lovable's editor script ran on every page~~ —
done, it is gone from `index.html`. There is still no Content-Security-Policy
and no `frame-ancestors`, so the app can be framed; add `public/_headers`.

**Storage.** (verified)

- ~~The `questions` bucket is public and keeps every uploaded PDF~~ — done, see
  above.
- ~~`exam-images` is open to every signed-in user~~ — done, see above.
- Policies grant public read and any upload on `question_attachments` and
  `question_images`, buckets that do not exist — they would apply the moment
  one is created. Drop them.

**Stripe webhook.** It returns 200 after swallowing failed writes — the
credit ledger (`stripe-webhook/index.ts:540-546`), the `subscribers` upsert,
`is_premium` — so Stripe never retries and a paid purchase can go missing. It
grants on `checkout.session.completed` without checking `payment_status`, and
handles no refund or dispute. Subscription events are applied from the payload
alone, so a late `active` after `deleted` re-grants access. The billing portal
finds the Stripe customer by e-mail (`customer-portal:45`); if "Confirm email"
is off in Supabase Auth, an unverified sign-up with someone else's address
opens their portal — check the setting.

**The VPS** (_backend review_).

- **Exposed ports:** Prometheus (port 9090, no authentication, lifecycle API
  on), Grafana (port 3000; the password defaults to `admin` if it was never
  set) and OCR (port 8002) listen on all interfaces. Docker bypasses ufw.
- **Memory:** request bodies are read whole into memory with no size limit at
  Caddy or in the parser, and the containers have no memory limits. One huge
  upload can exhaust the host, and there is no restart policy to bring it
  back.
- **Dependencies:** the parser pins FastAPI and Starlette versions with known
  denial-of-service CVEs (`pip-audit`: 51 advisories in 7 packages).
- **Containers:** all services get every secret and run as root, with their
  source mounted writable.
- **Fixes:** bind the ports to localhost, limit the body size and memory,
  restart unless stopped, upgrade, give each service its own env file, then
  rotate keys.

**Smaller.** A role `Hetzner VPS` has `BYPASSRLS`; nothing on the VPS logs in
with it, but the parser's `SUPABASE_KEY` probably carries it as its role
(inferred — decode the key's payload on the host), which would let that key
bypass RLS everywhere, not only on `exam-images`. The disposable-address
check runs only in the browser and fails open (`Auth.tsx:179-210`). Edge
Functions return raw error messages and log e-mail addresses. Admin-set
campaign URLs are opened without a scheme check (`CampaignBanner.tsx:93`).
Legacy anon JWTs are in the git history; they are public by design, but they
still pass the platform's `verify_jwt` gate until the legacy keys go.

### 2. Behaviour that is broken or loses data

**Marketing consent is missing from older profiles.** ~~Every profile update
failed~~ — done, see above. While it did, the consent ticked at sign-up reached
only the sign-up metadata, without a timestamp. Backfill it from there.

~~**Answers in saved sessions can be lost.**~~ — done: they go through
`api.save_answer`, are sent again until they are stored, and the user sees when
that fails. See "The training saves through it" above.

**The session runner loses questions.** `fetchQuestionDetails`
(`DatabaseService.ts:322-360`) wraps query builders in `Promise.allSettled`;
they never reject, so the 30% failure rule is dead and a failed batch drops up
to 300 questions with a log line. The runner indexes `question_ids` but
renders the loaded list, so after a gap it shows the wrong question and the
session never reaches `completed`. ~~Its load effect also refetches on every
`updated_at` change and resets the index from a stale value, so quick clicks
on "Weiter" can jump back~~ — done: a step writes the index into the cached
session instead of reading it back, and the questions load again only when the
session's list changes; a question missing from it is retried on its own.

**Rating a question's difficulty counts as answering it.** It inserts a
`user_progress` row with `attempts_count: 0` (`UserProgressService.ts:424`),
and the "new only" filters and dashboard counts treat any row as an answer.
The one-off training flow that used to write `user_progress` is unreachable
(`Training.tsx:27` reads a `localStorage` key nothing writes), so these rating
rows are now that table's only new writes.

**Uploads mix old and new.** After processing, the batch and OCR uploads
re-read "all my questions with this file name" (`BatchPDFUpload.tsx:142-146`),
so a re-upload of the same file shows old and new rows. Saving the review stores
only what was changed in it (`src/services/questionReview.ts`), so it no longer
writes over the older rows, over their `visibility`, or over the subjects an AI job
has assigned meanwhile. A shared re-upload does not share earlier private rows, which
the review does not say. Uploads as jobs solve it: each knows its own questions.

**Search pages are wrong.** The same range is applied to each of three scope
queries and the results concatenated (`QuestionSearchService.ts:190-219`): a
page holds up to three pages' worth, the total is overstated, sorts have no
`id` tie-breaker, a failed scope vanishes silently, and its row mapping is a
hand copy without the case fields.

**Failures that look like data.** A failed progress read becomes "never
answered" (`UserProgressService.ts:141-146`), so a "new only" session includes
answered questions. A failed profile read leaves `universityId` null, so the
user silently sees only their own questions (`AuthContext.tsx:117`). A failed
subscription read downgrades a paying user to free, and the previous user's
entitlement survives a sign-out until the next read lands
(`SubscriptionContext.tsx:78-82,242-246`).

**Smaller.**

- Deleting an exam deletes its sessions and the exam in separate requests.
- Exams link to several exam names joined with `', '`, so a name containing a
  comma splits. Linking them by id solves it, see "Question sets and subjects get
  tables".
- Two quick preference changes overwrite each other
  (`UserPreferencesContext.tsx:50-62`).
- Saving a private note duplicates older notes into it
  (`CommentsSection.tsx:51-89`).
- An admin cannot switch a campaign off, let it end in the past, or save one that
  is off: the read rule of `campaigns` shows only running ones, and the database
  refuses a change the admin could not read afterwards (`CampaignService.ts`). It
  needs a read rule for admins.
- "Ignore" on a question already marked unclear un-marks it.
- Exam analytics shows "NaN%" for an exam without questions.
- Exam days count as overdue from 02:00, because `due_date` is parsed as UTC
  midnight; "today" on the dashboard is UTC as well.
- Other authors' comments show as "Unbekannt", because their `profiles` rows
  are not readable.
- `/training/sessions` loads the whole dashboard data set for a dialog that
  never opens.

**Enforce visibility and `university_id` for every writer.** The insert policy
and `guard_question_ownership` hold signed-in users to the rule. A check
constraint — `(visibility = 'university') = (university_id is not null)` —
would keep the two columns in step for every other writer too. One question violates it today
(shared, without a university, from before the editor fix); it has to be
repaired before the constraint can be added.

**`getFilterOptions` runs into the row cap.** `QuestionSearchService` builds
the search filters' subject and exam-name lists from full reads of the
`subject` and `exam_name` columns, unordered, in one request each — twelve
reads, ~96k rows for the large university to produce ~120 names. Past 20,000
rows options go missing at random. `list_question_subjects()` covers the
subjects as they are visible under RLS; the per-scope lists here want the same
treatment, or `listExamNameCounts`'s paged read.

**Decide which progress row wins.** Answers live in two tables: `user_progress`
(one row per question, written by one-off runs) and `session_question_progress`
(one row per session and question, written by saved sessions). A question can
have rows in both, and the codebase carries two rules for which one counts —
the session row always, or the most recent row. `ProgressPreference` in
`UserProgressService` now holds both, so the disagreement sits in one place
instead of five — but it is still a disagreement: of the 31.7k questions with
rows in both tables, 15.1k have a newer `user_progress` row, and the training
filters report the older session result for them. Picking one rule changes
numbers users see, so it wants a deliberate decision, not a refactor. The
rating rows above belong in the same decision.

**The AI commentary pipeline restarted on 2026-11-08.** `Process AI Comments`
is active again. Before it, the 341 queue jobs and 409 questions stuck in
`processing` since June were reset to `pending` (no provider batch was open),
which also frees the quota they held. A ranked priority list,
`ai_commentary_priority`, now goes first: 1,761 university questions without
any comment, then 4,826 of the 5,000 most answered university questions (12
months, January and February 2026 counted double; questions with an image
left out), re-commented with the new models. `feature_enabled` is on again
too: it gates generation in the backend only (the app never reads it and shows
whatever comments exist), and the backend accepts a claimed batch and skips it
while the flag is off, leaving the jobs leased. Progress:
`ai_commentary_pipeline_status`. Still open from the list below: backend
failure paths that leave questions `processing` (a priority entry stuck there
shows as `in_arbeit` and is never retried). The reconciler has had a cron job
since 2026-11-11 and checks status and lease on its updates. The state before the restart (2026-10-03, counts only):

- The dispatcher's cron job, `Process AI Comments` (every 10 minutes, calls
  `dispatch-next-ai-commentary-batch`), is inactive. Its last run, the last AI
  comment written and the last batch were all on 1 June; the last entry in the
  private quota ledger is from 19 May.
- 48,961 questions are `pending`, 402 `processing`, 1,418 `failed`, 28,405
  `completed`. The job queue holds 142 pending and 341 processing jobs, all
  untouched since 1 June, and 1,187 failed ones.
- **Stuck jobs eat users' quota.** `ai_private_full_used_30d` counts a private
  question's `processing` full job as used, with no time limit. 313 such jobs,
  from 12 December to 16 May, all with expired leases, count against 9 users
  for as long as they stay stuck. Recovering them is the reconciler's job
  (`reconcile-stuck-ai-commentary-jobs`), but no cron job called it then.
- **Why jobs get stuck** (_backend review_; the link to the 313 is
  inferred): the backend answers `/process-batch` with 202 before doing any
  work. So the dispatcher's rollback on a non-2xx reply only ever catches
  authentication errors, and rolling back on a timeout would be unsafe,
  because the batch may still run. Once questions are `processing`, nothing
  resets them when a provider submit throws, a batch ends `expired`, `FAILED`
  or `TIMEOUT_EXCEEDED`, or a model answers with an error. Every failure path
  in the backend has to reset the job, the quota count should count only
  live leases, and a one-off update has to release today's stuck rows.
- A second cron job, `AI comments comsume` (every 7 minutes), is active: it
  posts to `https://api.altfragen.io/ai/consume`, with a token since 2026-11-08
  and with a 1-second timeout, and gets 200 or 202. It polls open provider
  batches and writes their results: comments, statuses and quota
  (_backend review_). It answers 202 at once, so the timeout is harmless. It
  must keep running while any batch is open.
- `ai_commentary_batch_jobs.status` mixes the providers' own vocabularies
  (`completed`, `failed`, `FAILED`, `JOB_STATE_FAILED`, `SUCCESS`,
  `TIMEOUT_EXCEEDED`, `expired`), so a status check against one of them misses
  the rest. The backend stores whatever state the provider reports. `SUCCESS`
  comes from code before November 2025, which marked successful Mistral
  batches that way without reading their results.
- **Other backend findings** (_backend review_):
  - Any error text containing `429`, `quota` or `billing` switches
    `feature_enabled` off for everyone. The flag is on today, so that is not
    why the pipeline stopped; the cron job is.
  - Comments and quota ledger rows are written read-then-write, so
    overlapping runs duplicate them. Unique keys are needed on
    `ai_answer_comments(question_id)` and the ledger.
  - The backend never writes `ai_commentary_summaries`. Its 19k rows come
    from elsewhere or from the past.
- `ai_commentary_claim_next_batch` is executable by the service role only
  (see Done).

**Decide whether the free AI-comment allowance should be enforced.** Today it
is a courtesy gate in the browser. The count is correct now, but its owner may
still write it — RLS lets a user insert and update their own usage rows — and
the comments it gates are readable by everyone who can read the question. Enforcing
the limit would mean revoking those writes, leaving
`increment_ai_comment_usage` as the only way to count, and serving the comments
through something that checks the count. That changes what free users get, so
it is a product decision before it is a technical one.

### 3. Scaling

~~**The dashboard downloads every visible question and uses none of them.**~~ — done:
the dialog of a new session was the only one to need them, and it asks the database
(see "Answers move to one table").

**Questions are fetched by id, with every column, millions of times.** The
heaviest query in the database is `select questions.*` by id: 3.3 million
calls, ~7.5 hours of database time since the statistics were reset. It
matches `fetchQuestionDetails` (sessions, analytics) and the per-question
reads in training. Narrow the columns, page the session runner (the current
question ± a few), and stop re-downloading for the analytics page.

~~**Progress lookups scale with the question pool, not with the user.**~~ — done with
the same switch: only the one-off training still asks for progress in batches of 300 ids.

**One 1.4 MB bundle for every page.** No route is lazy-loaded
(`App.tsx`, `MainLayout.tsx`): 1,397 kB raw, 398 kB gzip, admin pages
included, for a visitor of the landing page. With lazy routes the entry chunk
measured 105 kB gzip. Add a reload on `vite:preloadError`, since
`_redirects` answers a missing chunk with HTML.

**Smaller.**

- **Dashboard statistics:** four of its ten reads duplicate others, are
  unpaged, and are counted in the browser. One counting function would do.
- **Exam analytics:** `includes` and `find` sit inside loops
  (`ExamAnalytics.tsx:143,169`), about 2.7 s at 5,000 questions.
- **Training:** ~~each question costs about ten requests~~, two since the
  questions come in packages. A storage `list` search per image is left.
- **Service worker:** it caches every bundle forever under one name, network
  first, so it grows by ~1.4 MB per deploy and never speeds anything up.
- **Startup:** `AuthContext` adds a network `getUser()` and `useAuthGuard` a
  fixed 100 ms before the app renders. The context values are not memoized.
- **Images:** the landing poster is a 505 kB PNG.

**Stop `AuthContext` announcing the same user over and over.** It sets `user`
from `getSession()` and again on every auth event, each time as a new object,
so every effect keyed on `user` reruns for a user who has not changed. On a new
user's first visit that came to seven `profiles` reads, five reads of each
progress table, four preference loads and four `subscribers` reads within one
minute. The preference insert has been made safe against it (see Done);
the redundant reads remain. Keying the effects on `user?.id`, or having the
context keep its `user` while the id is unchanged, would end them — but this
is the root of auth state, so it wants its own change and a careful look at
what `USER_UPDATED` must still refresh.

### 4. Lovable leftovers and maintainability

**Lovable artefacts.** The `lovable-tagger` dev plugin (`vite.config.ts:4,13`).
~~The `gptengineer.js` script and references to missing images~~ — gone.

**Dead code.**

- **Unreachable:** `PDFUpload.tsx` (no tab opens it, and it would send
  the file as `pdf` where `process-pdf` reads `file`), and the one-off
  training flow (`Training.tsx`, `recordAnswerAttempt`).
- **Not called:** `AIAnswerCommentaryService.triggerProcessing` (it invokes a
  function that does not exist), `getProcessingStats`,
  `updateQuestionVisibility`, and the Edge Function
  `ai-comment-credits-status`, which has no caller.
- **Always refused:** `ProfileService.setEmailVerified`, called from
  `AuthContext` and `Auth.tsx`. The database keeps `is_email_verified`; both
  callers only log the error.
- **Legacy writes:** the webhook still writes the legacy
  `user_private_ai_quota` counter.

**Unused dependencies.**

- No imports at all: `@radix-ui/react-toast`, `baseline-browser-mapping` and
  `caniuse-lite` (tooling, listed under `dependencies`), and `@types/papaparse`
  (also under `dependencies`).
- Reachable only from 14 unused `components/ui` files: `recharts`, `vaul`,
  `input-otp`, `next-themes`, `react-resizable-panels`.

**Remove the exam reconstruction's leftovers.** Thirteen `exam_recon_*`
functions remain in `public`, nine of them `SECURITY DEFINER`, but the tables
they work on exist in no schema, so every call fails. Nobody can call them any
more (see Done); dropping them, and anything else of that feature still in
the database, is a cleanup of its own. Twelve indexes have never been used
(performance advisor); review them at the same time.

**TypeScript is not strict.** `strict`, `strictNullChecks` and `noImplicitAny`
are off (`tsconfig.app.json:18-21`, `tsconfig.json:9-14`). Most defects in
section 2 are of the kind `strictNullChecks` reports — a field read from a
response that may be null, an error that is never looked at. Turn it on per
directory, services first, with the same ratchet as lint.

**No safety nets.** ~~No error boundary~~ — done: a render error shows an error
page and is reported (`components/layout/ErrorBoundary.tsx`), one boundary around
the pages of each layout and one around the whole app. ~~No global query error
handler~~ — done, failed queries are reported (`App.tsx`), but the user still sees
only what each page shows. Unknown routes silently redirect to the dashboard. About
20 components still fetch in `useEffect` instead of TanStack Query.

**Edge Functions on old foundations.** `supabase-js@2.7.1`, `std@0.168.0` and
an `xhr` polyfill in `assign-subjects`, `reassign-subjects` and `process-pdf`;
`// @ts-nocheck` on the dispatcher and the reconciler.

**Split the large files.** `ExamCohortComparisonSection.tsx` (~1200 lines),
`QuestionDisplayWithAI.tsx` (~1100), `pages/Auth.tsx` (~880),
`admin/CampaignManagement.tsx` (~890), `pages/ExamAnalytics.tsx` (~660), and
three upload components (`PDFUpload`, `BatchPDFUpload`, `OCRUpload`, ~1,800
lines together) that each do the same thing their own way. Safer now that CI
exists, but still its own change rather than part of a feature.

**More tests.** The harness exists and the riskiest logic is covered (see
Done). The browser specs in `e2e/` are the yardstick for the rebuild: they were
green against the version live on 2026-12-28 (but for the OCR file limit, which
was not live yet) and must stay green while the parts behind them are replaced.

- `training.spec.ts`: login → training session → answer, including what is
  stored for a wrong-then-right and a right-at-once answer and for a viewed
  solution; answers sent again after
  a lost connection; continuing after a reload, after "Unterbrechen" and from another device.
- `upload.spec.ts` and `ocr-upload.spec.ts`: CSV, batch documents with polling
  and review, OCR. The single-PDF upload (`PDFUpload.tsx`) has no tab that leads
  to it, so it has no spec.
- `checkout.spec.ts`: both plans, the lifetime offer, the customer portal,
  coming back before the webhook has arrived, and the model names on the page.
- `error-page.spec.ts`: a page, and the app around the pages, failing to render.

Their Supabase, Edge Functions, parser and Stripe are faked
(`e2e/fakeSupabase.ts`), so RLS, the schema and the functions themselves are not
covered by them. `e2e/testproject/` covers RLS and the schema: the app and direct
API calls as six accounts, against the test project. `every-rule.spec.ts` there has
a test for every table, view, function in `public` and bucket. It needs a password
and therefore runs by hand, not in CI (`supabase/README.md`). Run it after every
migration there, before the migration goes live, and after every change to a
service that reads or writes tables. Still uncovered: one-off runs, an account
without a profile saving on the old path (`recordAttempt`) in a browser, and the
webhook's persistence half — the entitlement decisions are tested, what they get
written into is not.

**A real logger.** 244 `console.*` calls; some log e-mail addresses and user
objects (`Auth.tsx:193,318`).

**Finish the API key migration.** The outbound half is done. Who may _call_ an
Edge Function is still the platform's `verify_jwt` gate, which understands
legacy JWTs only, so the legacy keys cannot be disabled yet. Doing so means
`verify_jwt = false` plus per-function authorization — Supabase's
`@supabase/server` SDK is built for this. It touches the checkout and webhook
endpoints, so tests should come first. The functions that check their caller
already (see Done) are the first part of it.

## How the lint ratchet works

Because it governs every change from here: `npm run lint` allows zero errors and
caps warnings at a fixed number in `package.json`. Cleaning violations up lets
the cap come down — **lower it in the same commit**, or the slack invites new
ones. A rule that reaches zero moves from `RATCHET` to `ENFORCED` in
`eslint.config.js` and becomes an error. `no-unused-vars` has already made that
trip.

## How a slice is verified

A green `npm run verify` shows that the code compiles and the specs pass. It
does not show that a move kept behaviour, or that the specs would notice if it
had not. Every slice so far was checked in the ways below, and its PR said which
applied — keep that bar.

- **Specs that can fail.** Once a service's specs pass, break the service on
  purpose, one plausible mistake at a time — `??` turned into `||`, a filter
  dropped, a column left out of a write — and run the specs again. Each
  mistake must fail them; one that passes means a spec is missing. Restore the
  file after each. Watch for mutations that pass by coincidence: a spec that
  uses today's date cannot tell a passed-in `date` from `usageDate()`.
- **Types that are real.** With `noImplicitAny` off, a value can be `any`
  without anything saying so, and a green typecheck proves little. Put a probe
  where a type should hold — read a column that does not exist, assign a
  result to the wrong type — run `npm run typecheck`, see it fail, and remove
  the probe.
- **Parity against production data.** When a move rewrites mapping logic, copy
  the old logic verbatim into a throwaway spec and compare old and new over
  every distinct combination of stored values: a `select distinct` over the
  columns involved, not the rows themselves. Neither the spec nor the data is
  committed.
- **Evidence before a claim.** When a change fixes something users see, show
  that it happens: the API logs (`query_logs` on `edge_logs`, by path, method
  and status) show requests and failures per user to the millisecond. Report
  counts and patterns, never the personal data around them.
- **Database changes tried before they ship.** Run a new function or policy
  first inside a `DO` block that switches to the `authenticated` role
  (`set local role authenticated`, claims via
  `set_config('request.jwt.claims', …)`), includes a control that must be
  refused, and ends in `raise exception` so that everything rolls back. Only
  then, and only with the owner's go-ahead, apply it as a named migration
  (`apply_migration`), regenerate `types.ts`, and repeat the check against the
  deployed version. Commit the SQL as a file in `supabase/migrations/`
  (`supabase/README.md`). A frontend that calls a new function must not reach
  `main` before the function exists: the merge deploys it.
- **Say what was not covered.** The browser tests in `e2e/` cover the paths
  listed under "More tests"; any other change to a component, hook or context is
  verified by reading it unless it adds a spec there. Write that in the PR rather
  than let a green run imply more.
