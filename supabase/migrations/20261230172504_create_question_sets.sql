-- Question sets ("Fragensatz" in the app) and the subjects ("Fach") each of them has get
-- tables of their own, per university: the structure, still empty. Nothing reads or
-- writes it yet. `questions.exam_name`, `questions.subject` and `upcoming_exams.exam_name`
-- stay what the app and the backend use. See "Question sets and subjects get tables" in
-- docs/modernisation.md.
--
-- A constraint cannot be loosened later without a DROP. So the tables hold only what must
-- always be true; other rules for a name belong into the function that will save it.

set local lock_timeout = '3s';

create table public.question_sets (
  id uuid not null default gen_random_uuid(),
  university_id uuid not null,
  name text not null,
  constraint question_sets_pkey primary key (id),
  constraint question_sets_university_id_fkey foreign key (university_id)
    references public.universities (id),
  constraint question_sets_name_check check (name = btrim(name) and length(name) between 1 and 200)
);
create unique index question_sets_one_per_name_key
  on public.question_sets (university_id, lower(name));
comment on table public.question_sets is
  'The question sets of a university, such as a module. For questions shared with it: the name of a private set stays free text in questions.exam_name.';
comment on column public.question_sets.name is
  'As in questions.exam_name, which stays. Without a comma: upcoming_exams.exam_name separates several names with it.';

create table public.question_set_subjects (
  id uuid not null default gen_random_uuid(),
  question_set_id uuid not null,
  name text not null,
  constraint question_set_subjects_pkey primary key (id),
  constraint question_set_subjects_question_set_id_fkey foreign key (question_set_id)
    references public.question_sets (id) on delete cascade,
  constraint question_set_subjects_name_check check (name = btrim(name) and length(name) between 1 and 200)
);
create unique index question_set_subjects_one_per_name_key
  on public.question_set_subjects (question_set_id, lower(name));
comment on table public.question_set_subjects is
  'The subjects a question of this set can have, one row each. The same subject in another set is another row.';
comment on column public.question_set_subjects.name is 'As in questions.subject, which stays.';

alter table public.question_sets enable row level security;
alter table public.question_set_subjects enable row level security;

-- Who may read the questions shared with a university may read its sets.
create policy question_sets_select on public.question_sets
  for select to authenticated using (
    university_id = (
      select p.university_id from public.profiles as p where p.id = (select auth.uid()) and p.is_email_verified
    )
  );
-- This one asks `question_sets`, with its own rule.
create policy question_set_subjects_select on public.question_set_subjects
  for select to authenticated using (question_set_id in (select s.id from public.question_sets as s));

-- `public` hands every new table to the API roles. Writing comes with the functions that
-- need it, and the service role gets its right when the subject worker reads the lists.
revoke all on table public.question_sets, public.question_set_subjects
  from public, anon, authenticated, service_role;
grant select on table public.question_sets, public.question_set_subjects to authenticated;
