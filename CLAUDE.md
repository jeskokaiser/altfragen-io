# Altfragen.io

Exam-prep app for German medical students: upload past exam questions, train
against them, get AI commentary on the answers. React SPA on Supabase.

Cursor reads this file too (`AGENTS.md` is a symlink to it). Keep it accurate --
when a convention here stops matching the code, fix one or the other, and say
which in the commit message.

This file is the conventions. `docs/modernisation.md` is the plan: what has been
cleaned up, what is next, and why. Read it before starting a larger change, and
update it when you finish one.
`docs/architecture.md` is the map of the whole system across this repository
and the backend. `docs/design-system.md` is how the UI looks: tokens, type,
building blocks, accessibility rules.

## Commands

```bash
npm ci               # install (not npm install -- see Lock file below)
npm run dev          # vite dev server on :8080
npm run test         # vitest; specs live next to the code as *.test.ts
npm run test:e2e     # playwright, e2e/*.spec.ts; once: npx playwright install chromium
npm run test:testproject  # playwright against the test project, by hand: supabase/README.md
npm run verify       # the whole gate: typecheck, test, lint, colours, format, build, e2e
```

Run `npm run verify` before proposing a change. It is the same gate as
`.github/workflows/ci.yml`, so a green run locally means a green run in CI.
`npm run format` fixes formatting, `npm run lint:fix` the autofixable lint.

## Stack

Vite 7, React 18, TypeScript, Tailwind + shadcn/ui, React Router 6,
TanStack Query, Supabase (Postgres, Auth, Storage, Edge Functions), Stripe.

## Layout

```
src/pages/          route components (one per screen)
src/components/     feature folders: training/, exams/, admin/, questions/, ...
src/components/ui/  vendored shadcn primitives -- keep close to upstream
src/components/ds/  design-system building blocks (Page, Callout, StatTile, states)
src/services/       where database access belongs (see Rules)
src/hooks/          data + UI hooks, mostly TanStack Query wrappers
src/contexts/       Auth, Subscription, Theme, UserPreferences
src/types/          hand-written domain types
src/integrations/supabase/types.ts   GENERATED -- never hand-edit
supabase/functions/ Deno Edge Functions (Stripe, PDF ingest, AI batches)
supabase/migrations/ the database schema; see supabase/README.md
```

Routes are split: public ones in `src/App.tsx`, everything behind auth in
`src/components/layout/MainLayout.tsx`.

## Rules

**Database access goes through `src/services/`.** No file outside it queries
a table or calls a database function (`supabase.rpc`) any more; keep it that
way (count as `docs/modernisation.md` says -- queries once hid behind aliases
such as `const sb: any = supabase`). Storage and Edge Function calls are not
database access and may stay where they are.

Rows coming out of `questions` are mapped to the domain type by
`src/services/questionRowMapper.ts`. Use it rather than writing the snake_case
to camelCase translation again -- it used to be copied by hand at ten call
sites, each with its own subset of fields and its own defaults.

**A read can be cut off silently.** The API returns at most 20,000 rows per
response and drops the rest without an error; one university has more
questions than that. A read that can grow that large goes through
`fetchAllRows` (`src/services/fetchAllRows.ts`), which pages past the cap --
or asks for less: a distinct list belongs in a database function returning
one array, as `list_question_subjects()` does.

**A `SECURITY DEFINER` function bypasses RLS.** Grant `EXECUTE` only to the
roles that call it: the service role for what Edge Functions and the AI
pipeline call, nobody for trigger functions (a trigger fires without it). A
new function in `public` is executable by `anon` and `authenticated` by
default, so its migration must revoke that. If the client calls it with a
user as a parameter, it checks that user against `auth.uid()` --
`ai_private_credits_remaining` shows the pattern. Prefer `SECURITY INVOKER`,
as `list_question_subjects()` is, when RLS already allows what the function
reads. A function the browser calls goes into the schema `api`, with the caller's
rights; what needs more goes into `private`, which is never exposed.
`api.save_answer` shows the pattern.

**The schema lives in `supabase/migrations/`.** Apply a change as a named
migration, after a rolled-back trial, and commit the same SQL as
`<version>_<name>.sql` with the version the live history shows. Never edit an
applied file. `supabase/README.md` has the steps, how to build the database
locally, and how to check that the live schema and the files still match.

**`src/integrations/supabase/types.ts` is generated.** Regenerate it after any
schema change, for the schemas `public` and `api` -- via the Supabase MCP server's
`generate_typescript_types`, or `npx supabase gen types typescript --project-id
ynzxzhpivcmkpipanltd --schema public,api`. It had
drifted for months once: the app compiled, and the drift surfaced as `as any`
casts and columns silently read as `undefined` at runtime. If a column looks
absent from the types, regenerate before reaching for a cast.

**Don't add `as any` to silence the compiler.** It is how the drift above stayed
invisible. Fix the type, or regenerate. An existing cast commented "until the
types include ..." is usually stale -- the types were regenerated -- so check
before keeping one. And removing an annotation is not the same as typing: with
`noImplicitAny` off, a parameter that cannot be inferred silently stays `any`.

**Never hand-edit `package-lock.json`.** Change dependencies with `npm install`.

**API keys.** The browser client uses the publishable key (`sb_publishable_...`),
not the legacy anon JWT. Edge Functions read their outbound key through
`supabase/functions/_shared/supabaseKeys.ts`, which prefers the new
`SUPABASE_SECRET_KEYS` / `SUPABASE_PUBLISHABLE_KEYS` bundles and falls back to
the legacy `SUPABASE_SERVICE_ROLE_KEY` / `SUPABASE_ANON_KEY`. Use those helpers
rather than reading the environment directly.

That covers outbound keys only. Who may _call_ a function is still the
platform's `verify_jwt` gate, which understands legacy JWTs only, so callers
(cron jobs, database webhooks, the client) must keep sending a legacy key until
each function authorizes requests itself. Disabling the legacy keys is
therefore a separate piece of work, not a flip of a switch.

**`stripe-webhook` deploys with `verify_jwt = false`**, set in
`supabase/config.toml`. Stripe sends no JWT; the function checks Stripe's
signature instead. The MCP server's `deploy_edge_function` ignores
`config.toml` and defaults to `true`, so pass `verify_jwt: false` explicitly.
A deploy that missed it blocked every webhook for five weeks in 2026: two
lifetime purchases went ungranted and eight cancellations kept premium. After
any deploy of it, an unsigned `POST` must answer 400 ("No stripe-signature
header"), not 401.

**`dispatch-next-ai-commentary-batch` and `reconcile-stuck-ai-commentary-jobs`
also deploy with `verify_jwt = false`** (`config.toml`): pg_cron sends no JWT.
They check `x-cron-secret` against the `CRON_SECRET` secret instead and refuse
every call while it is unset. The worker calls (`assign-subjects`,
`reassign-subjects` to the subject worker) send `AI_COMMENTARY_BACKEND_TOKEN`;
the uploads (`process-pdf`, `check-pdf-status`, `OCRUpload.tsx`) send the
user's access token. Contract C1-C4 in `docs/cross-repo-plan.md`.

## The lint ratchet

`npm run lint` passes with zero errors and caps warnings at a fixed number
(`--max-warnings` in `package.json`). That number is the count of pre-existing
violations still to be cleaned up, listed as `RATCHET` in `eslint.config.js`.

So: a new violation pushes the count over the cap and fails CI. Cleaning up
old ones lets the cap be lowered -- **lower it in the same commit as the
cleanup**, otherwise the slack invites new violations. When a RATCHET rule
reaches zero, move it to `ENFORCED` (`"error"`) so it can never come back.

`no-unused-vars` has already made that trip: it is an error everywhere, with no
exceptions. Still in RATCHET: `no-explicit-any` (97) and `ban-ts-comment` (8),
plus `react-hooks/exhaustive-deps` and `react-refresh/only-export-components`,
which warn by design.

## Lock file

npm only. `bun.lockb` was removed -- the two lock files had drifted apart and
`npm ci` refused to install. A text lock file also produces reviewable diffs
and merge conflicts an agent can resolve, which the binary one does not.

## Domain

**Question visibility** is `private | university | public`. `university_id` is
set only when visibility is `university`, and cleared otherwise -- the two
fields must stay consistent, or a question ends up shared with no one, or with
the wrong university. Change visibility through `updateQuestion`, which sets
`university_id` with it. For writes with a user's own token the database
enforces the rule: they share only with the university in their own profile or publicly, both only
with a university and a confirmed email there. The insert policy on `questions`
checks new rows, the trigger `guard_question_ownership` checks changes -- edit
the two together. The trigger also refuses anyone but the owner, and nobody
changes a question's owner through the API. The delete policy lets an owner
delete a question only while it is private. One shared with a university is for
an admin of that university to delete, a public one for nobody. It looks at the
visibility of that moment only, so the trigger also refuses to make a shared
question private again. Only the service role and SQL can.

**Question images** live in the private bucket `exam-images`. Its read policy
asks `questions` through `image_key` and `solution_image_key`, so a change to the read policy of
`questions` changes who sees images too. A client may set either only to an image it can already
read (trigger `guard_question_image_key`): upload first, then update the question.
`solution_image_key` is a second image, never shown before the answer; an only image is in
`image_key`, whenever it is shown. Files
called `recall-...` belong to a card of an exam written down together, see below.

**Uploads** will be jobs: `uploads` has one row per file, the private bucket `uploads` the
file. Nothing uses them yet, see "Uploads become jobs" in `docs/modernisation.md`. Only the
functions write there, and SQL cannot delete a file.

**Universities** come from the user's profile (`AuthContext` exposes
`universityId`). Shared questions and public comments are scoped to it.
`ProfileService` and `UniversityService` own the two tables. A university is
matched to a sign-up by an **exact** email domain; a suffix match was tried once
and put people into universities they did not belong to.

**Questions** are `src/types/Question.ts`. Note the DB uses snake_case
(`option_a`, `exam_year`) while the domain type is camelCase (`optionA`) --
services do the mapping. `question_case` is an **integer** case-group number,
not a string. A shared question can have no owner (`user_id` null): its account was
deleted, or people wrote it down together after an exam. `.neq('user_id', ...)` leaves
such a question out.

**Question sets** ("Fragensatz") and subjects are free text on the question so far:
`exam_name` and `subject`. `question_sets` and `question_set_subjects` will hold them per
university. The lists of Hamburg are in there, but nothing uses the two yet: do not read or
change them before the steps in `docs/modernisation.md` ("Question sets and subjects get
tables").

**Training sessions** (`training_sessions`, `session_question_progress`) back
the `/training/session/*` routes via `TrainingSessionService`. A one-off run
and a saved session share the same runner, but not the same table: a one-off run
records into `user_progress`, a session into `session_question_progress`. Reading
a user's progress therefore means merging both, which is what
`UserProgressService` is for -- including the choice of which row wins when a
question has both (`ProgressPreference`, see `docs/modernisation.md`).
`answer_attempts` and `question_difficulty_ratings` will replace the two.
Older answers are copied, and triggers mirror what still goes into the old tables.
A session saves its answers through `saveSessionAnswer`
(`src/services/answerOutbox.ts`), which sends them to `api.save_answer` until they
are stored; that function keeps the old row right as well. Its place and its end
take the same way (`saveSessionState`, to `api.save_session_state`). The dialog never
loads the questions to choose from: `src/services/sessionSelection.ts` counts and picks them
in the database (`api.pick_session_questions`). It creates the session through
`api.create_session`, with an id it makes itself. A session loads its questions
five at a time through `useSessionQuestions`, with everything the screen shows for
them; a query the screen makes per question belongs in there. Everything still reads
the old tables: do not read the new ones yet, see "Answers move to one table" in
`docs/modernisation.md`.

**Writing down an exam together** (`recall_rooms`, `recall_cards`, `recall_entries`, `recall_comments`; the
page is `/recall/:roomId`; an exam on the dashboard links to it, see `roomsForExam`) is written to only through the
functions in `api`, by `src/services/recallRooms.ts`. A room changes while somebody types
in it, so what is typed lives in `useRecallDraft`, not in a component. Everybody in the
university reads these four, so nothing in them may say who wrote it: persons are only in
`recall_confirmations`, `recall_votes` and `recall_comment_authors`, which never go to Realtime or to other users.
`recall_entries` and `recall_comments` are the two tables Realtime publishes: every change of them goes to everybody
in the room (`useRecallLive`), so the database limits how fast one person writes there.
A text is taken back by emptying it, never by deleting the row. One that an admin hides is
empty as well and moves to `recall_hidden_texts` (a comment to `recall_hidden_comments`), which only admins read.
Comments are shown on their card (`RecallComments.tsx`), not in training yet. A new column for a
text or a person needs `set statistics 0` before the first row is written.
Two cards about the same question can be put together: a text is shown on `shown_on`, not on
its `card_id`, and not at all when it has a `same_as`. `src/utils/recallCards.ts` does so for
the page. An image is an entry too (`question_image`, `solution_image`), whose `body` names its
file. It is added and deleted only through `src/services/recallImages.ts`, and drawn anew before
that (`drawAnew`), because everybody could read who sent it in what a camera writes into the file. See
"Writing down an exam together: images" in `docs/modernisation.md`.

**AI commentary** is a batch pipeline, not a request/response call: questions
are queued (`ai_commentary_job_queue`), dispatched to providers in batches
(`dispatch-next-ai-commentary-batch`), and a reconciler
(`reconcile-stuck-ai-commentary-jobs`) recovers jobs that hang. Results land in
`ai_answer_comments` / `ai_commentary_summaries`. Multiple models per question.
Both are readable exactly when their question is: their policies ask
`questions`, so a change to its read policy changes who reads commentary too.

**Monetisation** is Stripe: subscription, lifetime, and consumable AI credits,
with `stripe-webhook` as the source of truth for entitlements. The browser reads
its own `subscribers` row through `SubscriptionService`, by `user_id` -- RLS
allows nothing else -- so a row the webhook has not linked to a user is
invisible to that user, however it was paid for. Free users get a
limited AI-comment allowance (`usePremiumFeatures`, `user_ai_comment_usage`),
counted by the database function `increment_ai_comment_usage` -- never by
reading the count and writing it back. The allowance is checked in the browser
only; see `docs/modernisation.md` before relying on it.
The limits themselves -- free sessions, free daily comments, whether the
lifetime offer is showing -- are one admin-edited row, `ai_commentary_settings`.
Read it through `useAICommentarySettings`, which shares one cached query and
one set of fallbacks; do not read the row directly.

**There are no push notifications.** IMPPulse was removed in full: the page,
the service worker handlers, four Edge Functions, and the `push_subscriptions`
and `broadcast_logs` tables.

## Landmines

- **Thin test coverage.** There are specs for the Stripe entitlement decisions
  (`stripe-webhook/entitlements.ts`), `utils/cohortScoring.ts`, and the
  services that own `user_progress`, `profiles`, `universities`,
  `ai_commentary_settings`, `user_preferences` and `user_ai_comment_usage`,
  the read of `subscribers`, the exam and session reads behind the
  statistics pages, the exam cohort comparison, the AI credit reads, and the
  choice of questions for a session -- those through the
  Supabase double in
  `src/test/supabaseDouble.ts`. Browser tests in `e2e/` cover login, creating a session, a training
  session up to its analytics page, answers and the place in a session sent again
  after a lost connection,
  continuing a session, writing down an exam together, the uploads and the checkout; they run against `e2e/fakeSupabase.ts`,
  which has no RLS, fakes Edge Functions and Stripe, and never reaches live
  data. The access rules have specs in `e2e/testproject/`, which run by hand
  against the test project, not in CI; a new table or function in `public` needs a
  line in `every-rule.spec.ts` there, or the typecheck fails. The rest of React
  and Stripe itself are uncovered. Say what a change was actually verified against
  rather than assuming a green run means correct -- "How a slice is verified" in
  `docs/modernisation.md` lists the checks the migration slices have used.
- **Some files are very large**: `ExamCohortComparisonSection.tsx` (~1200
  lines), `QuestionDisplayWithAI.tsx` (~1100), `admin/CampaignManagement.tsx`
  (~890), `pages/Auth.tsx` (~880), `pages/ExamAnalytics.tsx` (~660).
  Splitting them is welcome as its own change, not smuggled into a feature.
- **`console.*` is used for logging throughout** (244 calls). Don't add more;
  a real logger is a pending cleanup.
- **Safari can upload a picked file as an empty body** (26.5 and later, WebKit
  bug 319985). Pass every file through `readIntoMemory`
  (`src/utils/readIntoMemory.ts`) before sending it.
- **Edge Functions are Deno**, not Node -- different globals, URL imports, and
  they deploy separately from the frontend.

## Conventions

**Colours come from tokens.** Write `bg-success-subtle`, `text-danger-strong`,
`bg-primary`, never `bg-green-100` or `bg-[#0b8363]`; `npm run check:colors`
fails otherwise. Text in warning or premium colour uses the `-strong` step.
Details and the building blocks in `docs/design-system.md`.

German UI strings, English code and comments. Commit messages: imperative
subject, and a body explaining _why_ when the reason isn't obvious from the
diff. Keep changes reviewable -- one concern per commit.
