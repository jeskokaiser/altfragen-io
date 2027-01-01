-- The owner went through the lists of subjects that fill_question_sets added and decided:
-- - B2 has "Innere - Kardio" and "Innere - Pneumo" instead of Kardiologie, Pneumologie and
--   Innere Medizin, which overlapped.
-- - Pharmakologie and Klinische Pharmakologie in D3 are one subject.
-- - Gefäßmedizin (B2) is Gefäßchirurgie, Strahlenmedizin (F2) is Strahlentherapie and
--   Mikrobiologie/Virologie/Hygiene (C1) is Mikrobiologie, as in the other sets.
--
-- Nothing reads the lists yet and no question changes: `questions.subject` keeps the old names
-- until the questions are linked. The old rows are in backup.question_set_subjects_20270101.

set local lock_timeout = '3s';

create table backup.question_set_subjects_20270101 (
  id uuid primary key,
  question_set_id uuid not null,
  set_name text not null,
  name text not null,
  new_name text
);
comment on table backup.question_set_subjects_20270101 is
  'Subjects of question sets before the owner''s changes of 2027-01-01; without a new_name the row was deleted. Can go once the questions are linked.';
revoke all on table backup.question_set_subjects_20270101 from public, anon, authenticated, service_role;

do $change$
declare
  v_university uuid;
  v_count integer;
begin
  select u.id into v_university
  from public.universities as u
  where u.email_domain = 'stud.uke.uni-hamburg.de';
  -- A database built from the migrations does not have it.
  if v_university is null then
    return;
  end if;

  insert into backup.question_set_subjects_20270101 (id, question_set_id, set_name, name, new_name)
  select x.id, x.question_set_id, s.name, x.name, c.new_name
  from (values
    ('B2', 'Kardiologie', 'Innere - Kardio'),
    ('B2', 'Pneumologie', 'Innere - Pneumo'),
    ('B2', 'Innere Medizin', null),
    ('B2', 'Gefäßmedizin', 'Gefäßchirurgie'),
    ('C1', 'Mikrobiologie/Virologie/Hygiene', 'Mikrobiologie'),
    ('D3', 'Klinische Pharmakologie', null),
    ('F2', 'Strahlenmedizin', 'Strahlentherapie')
  ) as c (set_name, old_name, new_name)
  join public.question_sets as s on s.university_id = v_university and s.name = c.set_name
  join public.question_set_subjects as x on x.question_set_id = s.id and x.name = c.old_name;
  get diagnostics v_count = row_count;
  if v_count <> 7 then
    raise exception 'expected 7 subjects with the old names, found %', v_count;
  end if;
  -- Klinische Pharmakologie goes only because this one stays.
  if not exists (
    select 1
    from public.question_sets as s
    join public.question_set_subjects as x on x.question_set_id = s.id
    where s.university_id = v_university and s.name = 'D3' and x.name = 'Pharmakologie'
  ) then
    raise exception 'D3 has no Pharmakologie';
  end if;

  update public.question_set_subjects as x
  set name = b.new_name
  from backup.question_set_subjects_20270101 as b
  where b.id = x.id and b.name = x.name and b.new_name is not null;
  get diagnostics v_count = row_count;
  if v_count <> 5 then
    raise exception 'expected to rename 5 subjects, renamed %', v_count;
  end if;

  delete from public.question_set_subjects as x
  using backup.question_set_subjects_20270101 as b
  where b.id = x.id and b.name = x.name and b.new_name is null;
  get diagnostics v_count = row_count;
  if v_count <> 2 then
    raise exception 'expected to delete 2 subjects, deleted %', v_count;
  end if;
end;
$change$;
