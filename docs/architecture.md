# Architecture

How Altfragen.io fits together across its two repositories. This page is the
map; details live in the documents it links to. Written 2026-10-31.

## Parts

| Part                                              | Runs on                                                              | Repository                         | Deploys                                                        |
| ------------------------------------------------- | -------------------------------------------------------------------- | ---------------------------------- | -------------------------------------------------------------- |
| React SPA (`src/`)                                | Netlify, `altfragen.io`                                              | this one                           | automatically from `main`                                      |
| Edge Functions (`supabase/functions/`)            | Supabase (Deno)                                                      | this one                           | by hand: `supabase functions deploy <name>` or the MCP server  |
| Postgres, Auth, Storage, Realtime, pg_cron, Vault | Supabase project `ynzxzhpivcmkpipanltd`                              | this one, `supabase/migrations/`   | as named migrations via the MCP server (`supabase/README.md`)  |
| Parser, OCR, subject worker, AI backend           | Hetzner VPS behind Caddy, `api.altfragen.io` (proxied by Cloudflare) | `jeskokaiser/altfragen-io-backend` | by hand on the VPS: `git pull`, `docker compose up -d --build` |
| Prometheus and Grafana                            | same VPS, `metrics.altfragen.io`                                     | backend                            | as above                                                       |

External services: Stripe (payments), OpenAI, Google Gemini, Anthropic
Claude, Mistral and Perplexity (AI commentary), Mistral OCR, OpenAI (subject
assignment), GlitchTip (error reports).

Merging is not deploying: each row deploys on its own, and only the owner
deploys the backend and the Edge Functions.

## Flows

**PDF/DOCX upload.** The browser calls `process-pdf`, which forwards the file
and the user's token to `POST /parser/upload`. `check-pdf-status` polls
`GET /parser/status/{task_id}`. The parser writes `questions` and images to the
`exam-images` bucket. Images of a card (see "Writing down an exam together") are in the same
bucket and come from the browser.

**OCR upload.** The browser calls `POST /ocr-service/process` directly with the
user's token. The OCR service sends the file to Mistral OCR and inserts the
questions.

Both will become jobs: the file goes into the private bucket `uploads`, a row in `uploads`
says what has become of it, and the services come for it. The database has it, nothing uses
it yet. See "Uploads become jobs" in `docs/modernisation.md`.

**Subjects.** `assign-subjects` (the user's own questions) and
`reassign-subjects` (admins) create `subject_jobs` rows and call the subject
worker, which also polls every 60 s and writes `questions.subject`. The list of
subjects comes with each job. It will move to `question_sets` and
`question_set_subjects`, which hold the lists of one university but are unused so far.

**AI commentary** is a batch pipeline:

1. Questions wait in `ai_commentary_job_queue`. `ai_commentary_claim_next_batch`
   picks them: first the ranked list in `ai_commentary_priority` (reopening
   entries that already have comments; an entry is done once
   `ai_commentary_state.last_full_processed_at >= requested_at`, and dropped
   after 3 claims), then university questions, then premium users' private
   ones. `select * from ai_commentary_pipeline_status` shows what is open.
2. pg_cron calls `dispatch-next-ai-commentary-batch`, which leases jobs and
   posts them to `POST /ai/process-batch`. A question new to the queue is
   inserted on one run and claimed on the next. Jobs still under lease are
   skipped before the batch limit, so held jobs cannot block the queue; with
   the feature off, the backend hands claimed jobs back to `pending`.
3. The AI backend submits provider batches (OpenAI, Gemini, Claude, Mistral)
   or calls Perplexity's Agent API directly (with web search; its sources
   land in `ai_answer_comments.perplexity_sources`).
4. pg_cron calls `POST /ai/consume` every 7 minutes; results land in
   `ai_answer_comments` and `ai_commentary_summaries`.
5. `reconcile-stuck-ai-commentary-jobs` returns jobs whose lease expired.

**Writing down an exam together** (in the making). An admin of a university
creates a room for an exam (`recall_rooms`) in the admin panel, and the exam on the dashboard leads to it. Its members add cards and images, confirm each other's
texts, vote for the right answer and put together what is there twice on `/recall/:roomId`, all through `api.*_recall_*`. Supabase Realtime tells everybody in the room of every
change to `recall_entries` and `recall_comments`, the only use of it. Comments on a card (`api.*_recall_comment`) are on the same page, not in training yet. An admin can hide a text (`recall_hidden_texts`) or a comment (`recall_hidden_comments`). Once an hour pg_cron makes
questions of the university of the cards whose wording is confirmed (`private.take_over_recall_cards`). See "Writing down an
exam together" in `docs/modernisation.md`.

**Error reports.** `src/lib/errorReporting.ts` sends uncaught errors, render
errors (`ErrorBoundary.tsx`) and failed queries of the SPA to GlitchTip,
through Sentry's browser SDK, which GlitchTip speaks. `cleanEvent` keeps out
what the privacy policy does not name: sending more means changing
`Privacy.tsx` first. Errors a component catches itself are reported only where
it calls `reportError`, as saving an answer does; Edge Functions and the
backend do not report yet. It is configured in Netlify, for the production
context only: `VITE_GLITCHTIP_DSN` (without it nothing is sent), and for
readable stack traces `SENTRY_URL`, `SENTRY_ORG`, `SENTRY_PROJECT` and the
secret `SENTRY_AUTH_TOKEN` (without it no source maps are uploaded).

**Payments.** `create-checkout` (monthly, semester), `create-lifetime-checkout`
and `create-ai-credits-checkout` open Stripe Checkout; `customer-portal` opens
the Stripe portal. Stripe reports back to `stripe-webhook`, the source of truth
for entitlements in `subscribers`. It must deploy with `verify_jwt = false`.

**Cancellation (§ 312k BGB).** The footer's "Verträge hier kündigen" opens
`/kuendigen`, which needs no login. `submit-cancellation` stores the request in
`contract_cancellations` and mails a confirmation through Brevo
(`BREVO_API_KEY`) plus a copy to premium@altfragen.io. It never cancels in
Stripe; the operator does that by hand.

**Sign-up.** `validate-email` rejects disposable addresses. The university
comes from an exact match of the email domain.

**Account deletion.** The browser calls `delete-account`, which checks the
user, cancels their Stripe subscriptions (the customer stays) and calls the
database function `delete_user_account`. That removes the account and private
questions in one transaction and strips the owner from shared questions, and from
what was written, confirmed and voted for in a room (`recall_*`). The
function then removes the files the database function returned from Storage.

## Who calls whom, and with what

The interface between the app and the backend — headers, tokens, job
statuses, storage — is the contract in
[`docs/cross-repo-plan.md`](cross-repo-plan.md) (C1–C7), copied unchanged into
the backend as `docs/app-contract.md`. Neither side changes it alone.

## Where documentation lives

| Topic                                                     | Document                                                                           |
| --------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| App conventions, domain rules, landmines                  | `CLAUDE.md` (this repo)                                                            |
| App cleanup: done and still open                          | `docs/modernisation.md`                                                            |
| App/backend contract and phased plan                      | `docs/cross-repo-plan.md`                                                          |
| Backend services, CI, VPS facts                           | `CLAUDE.md` in the backend repo                                                    |
| Backend security review and host audit (2026-10)          | `docs/security-review-2026-10.md`, `docs/vps-audit-2026-10.md` in the backend repo |
| Company matters: legal, tax, providers, pricing decisions | the owner's private notes, not these repositories                                  |
