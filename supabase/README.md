# Database and Edge Functions

| Path                     | What it is                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------ |
| `migrations/`            | The schema: a baseline of the live database (2026-12-28), then one file per change.        |
| `seed.sql`               | Artificial accounts, questions and answers, for a local database or the test project.      |
| `cron.sql`               | The live pg_cron jobs. Not a migration: they call the live system. Never run it elsewhere. |
| `schema-fingerprint.sql` | Read-only query that shows whether two databases have the same schema.                     |
| `compare-answers.sql`    | Read-only query that shows whether the old and the new answer tables agree.                |
| `check-recall-cards.sql` | Checks how a card written down after an exam becomes a question, and more. Rolls back.     |
| `check-uploads.sql`      | Checks what the services do with uploads as jobs. Rolls back.                              |
| `functions/`             | Edge Functions (Deno). They deploy one by one, see `docs/architecture.md`.                 |
| `config.toml`            | `verify_jwt` per function, and the Postgres version for a local database.                  |

## Build the database from the repository

Needs Docker. This starts a Supabase database on your machine, applies
everything in `migrations/` and then runs `seed.sql`:

```bash
npx supabase@3 db start
npx supabase@3 db reset   # again from scratch
```

It has no secrets and calls nothing: its one cron job stays inside the database
(`Take over recall cards`). Its only rows are the artificial ones from `seed.sql`.

## Artificial data

`seed.sql` creates two universities with their question sets, three accounts with 300 questions and their
answers, sessions, comments and AI commentary, and three accounts without any: an
admin, a member with an unconfirmed address, somebody without a university. It
refuses to run on a database that already has users, questions, universities or
files. Its header says who the accounts are and who must not see what.

The accounts have no password, because this repository is public. To log in as
them, set one yourself, in the SQL editor of the test project or on your local
database, and never commit it:

```sql
update auth.users
set encrypted_password = extensions.crypt('<your password>', extensions.gen_salt('bf'))
where email like '%.test';
```

The **test project** is a separate Supabase project with the same schema and
these rows. To bring it up to date, apply the new files from `migrations/` and
compare fingerprints. Fingerprints do not cover rows: when `seed.sql` has
changed, make sure the address is the test project's, empty it (accounts, the
tables in `public`, files) and run the file again. Never copy live rows, files,
accounts or cron jobs into it. `delete_test_uploads_20261228` stops where there
are questions but not the ones it is about: leave it out there.

## Browser tests against the test project

`e2e/testproject/` runs the real app and direct API calls as the accounts
of `seed.sql`. `access.spec.ts` checks who can read and write what, `app.spec.ts`
the way from login to a finished session and a CSV upload, `uploads.spec.ts` what
users may do with uploads as jobs, `mirror.spec.ts` that
answers also reach the new answer tables, `save-answer.spec.ts` the function that
will save them, `load-session-questions.spec.ts` the one that loads the questions
of a session, `create-and-end-session.spec.ts` those that create one and end it,
`pick-session-questions.spec.ts` those that choose its questions,
`recall-rooms.spec.ts` those for writing down an exam together, and its page,
`recall-merge.spec.ts` putting two of its cards together, `recall-images.spec.ts` images
on a card, `recall-comments.spec.ts` comments on one. CI does not run them, because they need a password:

1. Set a random password for the accounts, as above. The API has to expose
   the schema `api` as well, which the test project does since 2026-12-29
   (`alter role authenticator set pgrst.db_schemas = 'public, graphql_public, api'`,
   which wins over the dashboard).
2. Take the address and the publishable key from the dashboard of the **test**
   project and run

   ```bash
   export TESTPROJECT_URL=https://<project>.supabase.co
   export TESTPROJECT_PUBLISHABLE_KEY=sb_publishable_...
   export TESTPROJECT_PASSWORD=...
   npm run test:testproject
   ```

3. Remove the password and the logins again:

   ```sql
   update auth.users set encrypted_password = null where email like '%.test';
   delete from auth.sessions
   where user_id in (select id from auth.users where email like '%.test');
   ```

   and, in the test project only, the questions the tests have shared, their
   uploads and their rooms. A shared question stays shared, so its owner cannot
   delete it, and nobody can delete an upload or a room:

   ```sql
   delete from public.questions where filename like 'e2e-%' or exam_name like 'e2e-%';
   delete from public.uploads where filename like 'e2e-%';
   delete from public.recall_rooms where exam_name like 'e2e-%';
   delete from private.recall_pace;
   ```

   The files of those rooms stay: delete the ones called `recall-...` from the bucket
   `exam-images` in the dashboard now and then. The last line is for running one of the
   four specs named `recall-` again within a few minutes: `recall-rooms.spec.ts` ends with
   Dora writing as fast as she may.

The tests refuse the live project's address, and a build that contains it does
not start. They remove what they add, except for the questions they have shared and their rooms
(step 3) and what no account may delete: the uploads of `uploads.spec.ts` (step 3) and
the one file they have, rows in `user_preferences`, rows in
`user_ai_comment_usage` and `user_private_ai_quota` dated 2000-01-01, and the
images `e2e-rules.png` and `e2e-access.png`. A few `updated_at` times of the seed move as well.
Behind an HTTPS proxy Node also needs `NODE_USE_ENV_PROXY=1`, for Realtime as well.

`access.spec.ts` and `every-rule.spec.ts` name rows of the seed. Whoever changes
`seed.sql` or an access rule updates them in the same commit.

`every-rule.spec.ts` goes through every table, view, function in `public` and
bucket: what may be read, and who may add, change and delete. Its lists `TABLES` and
`FUNCTIONS` say who may do what. A new table or function fails the typecheck, in
CI as well, until it has a line there; the functions in `api` have specs of their
own instead. Whoever changes a rule should see a test fail with the rule opened
on purpose. A rule for changing or deleting that is too wide stays unnoticed where
people read only their own rows: the API finds a row only by reading it.

## Change the schema

1. Apply the change to the test project and run the browser tests there (see
   above). Then try it on the live database and apply it as `CLAUDE.md` and "How
   a slice is verified" in `docs/modernisation.md` describe.
2. Commit the exact SQL that was applied as `migrations/<version>_<name>.sql`.
   The version is the one `list_migrations` shows after applying, so the file
   and the live history name the same migration.
3. Build the database locally and compare fingerprints with the live one (see
   below). Regenerate `types.ts`.

Never edit a migration that is already applied, the baseline included; write a
new one.

When a new migration copies old rows into the schema `backup`, leave out whose they are
(`user_id`, `created_by`) and what a user typed for themselves: deleting an account does
not reach those copies. The two that copied whole rows hold only the owner's own tests.

**Never point `supabase db push`, `db reset` or `migration repair` at the live
project** (`--linked`, `--remote`, `--db-url`): a reset empties the database. Its
migration history lists 27
versions from before the baseline that have no file here. The baseline carries
the version of the last one and is therefore already "applied" there.

Cron jobs are the exception. Apply them the same way, but record them in
`cron.sql` only: a file in `migrations/` that calls `cron.schedule()` would make
every other database built from here call the live system. `copy_old_answers` may
do it: its job stays inside the database, removes itself when it is done, and is
not scheduled where there is nothing to copy. So may `take_over_recall_cards`, whose
job stays inside the database as well.

## Check for drift

Run `schema-fingerprint.sql` as `postgres` on both databases: on the live one
through the MCP server's `execute_sql`, locally with

```bash
psql postgresql://postgres:postgres@127.0.0.1:54322/postgres -f supabase/schema-fingerprint.sql
```

Every line must be equal. A line that differs means somebody changed the live
schema without a file here, or the other way round. The query covers the objects
in `public` with their grants and default privileges, the tables and functions in
`private`, the functions in `api`, the triggers on `auth.users`, the storage buckets and
the storage policies, and the tables Realtime publishes. It
leaves out two storage policies for a role no client uses, which are not in the
baseline either, and does not look at cron jobs, extensions, Vault,
other publications, role settings or other schemas.
