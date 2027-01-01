-- The fields of internal medicine are called "Innere - ..." in every set, as the owner decided,
-- and not only in B2 (change_question_set_subjects). So the same field has one name again.
-- Innere Medizin itself keeps its name in B3 and E3.
--
-- Nothing reads the lists yet and no question changes: `questions.subject` keeps the old names
-- until the questions are linked. The old rows join the others in
-- backup.question_set_subjects_20270101.

set local lock_timeout = '3s';

do $rename$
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
    ('C3', 'Hämatologie', 'Innere - Hämato'),
    ('C3', 'Infektiologie', 'Innere - Infektio'),
    ('E2', 'Endokrinologie', 'Innere - Endo'),
    ('E2', 'Gastroenterologie', 'Innere - Gastro'),
    ('E2', 'Onkologie', 'Innere - Onko'),
    ('E2', 'Pneumologie', 'Innere - Pneumo'),
    ('E3', 'Endokrinologie', 'Innere - Endo'),
    ('E3', 'Gastroenterologie', 'Innere - Gastro'),
    ('E3', 'Onkologie', 'Innere - Onko'),
    ('E3', 'Pneumologie', 'Innere - Pneumo')
  ) as c (set_name, old_name, new_name)
  join public.question_sets as s on s.university_id = v_university and s.name = c.set_name
  join public.question_set_subjects as x on x.question_set_id = s.id and x.name = c.old_name;
  get diagnostics v_count = row_count;
  if v_count <> 10 then
    raise exception 'expected 10 subjects with the old names, found %', v_count;
  end if;

  -- What the earlier migration changed has another name by now, so this finds only the new rows.
  update public.question_set_subjects as x
  set name = b.new_name
  from backup.question_set_subjects_20270101 as b
  where b.id = x.id and b.name = x.name and b.new_name is not null;
  get diagnostics v_count = row_count;
  if v_count <> 10 then
    raise exception 'expected to rename 10 subjects, renamed %', v_count;
  end if;
end;
$rename$;
