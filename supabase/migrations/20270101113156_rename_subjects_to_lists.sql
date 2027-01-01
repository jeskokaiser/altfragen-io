-- The subjects of questions shared with Hamburg get the names of the lists in
-- question_set_subjects, where the old name can only mean one of them: "Anästhesie" is
-- "Anästhesiologie und Intensivmedizin", "Kardiologie" in B2 is "Innere - Kardio", as the owner
-- decided. So the same subject is once in the filter, and the questions can be linked to the
-- lists. What could be several subjects, or none, keeps its name.
--
-- Four question sets become part of a module only later (C2 MC, WS24 D2 Klausur and two of G3).
-- Their subjects change now: exams name them together with the module.
--
-- Two triggers fire for every question. Neither queues it for new AI commentary: that takes
-- changed content, and the subject does not count as such.
--
-- The old names are in backup.question_subjects_20270101. new_subject is what this migration
-- writes, so that going back can leave alone what somebody has changed since.

set local lock_timeout = '3s';

create table backup.question_subjects_20270101 (
  question_id uuid not null primary key,
  exam_name text not null,
  old_subject text not null,
  new_subject text not null
);
comment on table backup.question_subjects_20270101 is
  'Subjects of questions before they got the names of the lists on 2027-01-01. Can go once the questions are linked and nobody wants the old names back.';
revoke all on table backup.question_subjects_20270101 from public, anon, authenticated, service_role;

do $rename$
declare
  v_university uuid;
  v_wrong text;
  v_count integer;
begin
  select u.id into v_university
  from public.universities as u
  where u.email_domain = 'stud.uke.uni-hamburg.de';
  -- A database built from the migrations does not have it.
  if v_university is null then
    return;
  end if;

  with c (exam_name, set_name, old_subject, new_subject, n) as (values
    ('B1', 'B1', 'Anästhesiologie-Intensivmedizin', 'Anästhesiologie und Intensivmedizin', 43),
    ('B1', 'B1', 'MedSoz', 'Medizinische Soziologie', 1),
    ('B2', 'B2', 'Kardiologie', 'Innere - Kardio', 703),
    ('B2', 'B2', 'Pulmonologie', 'Innere - Pneumo', 183),
    ('B2', 'B2', 'Psychologie', 'Medizinische Psychologie', 45),
    ('B2', 'B2', 'MedSoz', 'Medizinische Soziologie', 2),
    ('B3', 'B3', 'Anästhesie', 'Anästhesiologie und Intensivmedizin', 397),
    ('B3', 'B3', 'Patho', 'Pathologie', 65),
    ('B3', 'B3', 'Radio', 'Radiologie', 51),
    ('C1', 'C1', 'Mikrobiologie/Virologie/Hygiene', 'Mikrobiologie', 112),
    ('C2', 'C2', 'Mikrobio', 'Mikrobiologie', 424),
    ('C2 MC', 'C2', 'Pharma', 'Pharmakologie', 140),
    ('C3', 'C3', 'Infektiologie', 'Innere - Infektio', 375),
    ('C3', 'C3', 'Hämatologie', 'Innere - Hämato', 132),
    ('D2', 'D2', 'Pädiatrie', 'Kinder- und Jugendmedizin', 7),
    ('D2', 'D2', 'Päd', 'Kinder- und Jugendmedizin', 6),
    ('D2', 'D2', 'Kinder und Jugendmedizin', 'Kinder- und Jugendmedizin', 4),
    ('D2', 'D2', E'Kinder und \nJugendmedizin', 'Kinder- und Jugendmedizin', 1),
    ('D2', 'D2', 'Päditrie', 'Kinder- und Jugendmedizin', 1),
    ('D2', 'D2', 'KuJPsy', 'Kinder- und Jugendpsychiatrie', 4),
    ('D2', 'D2', 'KJP', 'Kinder- und Jugendpsychiatrie', 1),
    ('D2', 'D2', 'Kinder und Jugendpsychatrie', 'Kinder- und Jugendpsychiatrie', 1),
    ('D2', 'D2', 'KiChr', 'Kinderchirurgie', 1),
    ('D2', 'D2', 'Kinderchirugie', 'Kinderchirurgie', 1),
    ('D2', 'D2', 'Gynäkologie', 'Gynäkologie und Geburtshilfe', 4),
    ('D2', 'D2', 'Geburtshilfe', 'Gynäkologie und Geburtshilfe', 3),
    ('D2', 'D2', 'Geb', 'Gynäkologie und Geburtshilfe', 1),
    ('D2', 'D2', 'GH', 'Gynäkologie und Geburtshilfe', 1),
    ('D2', 'D2', 'Gyn/GH', 'Gynäkologie und Geburtshilfe', 1),
    ('D2', 'D2', 'MedSoz', 'Medizinische Soziologie', 2),
    ('D2', 'D2', 'Med Soz im', 'Medizinische Soziologie', 1),
    ('D2', 'D2', 'Patho', 'Pathologie', 1),
    ('WS24 D2 Klausur', 'D2', 'Päd', 'Kinder- und Jugendmedizin', 7),
    ('WS24 D2 Klausur', 'D2', 'Pädiatrie', 'Kinder- und Jugendmedizin', 6),
    ('WS24 D2 Klausur', 'D2', 'KuJPsy', 'Kinder- und Jugendpsychiatrie', 2),
    ('WS24 D2 Klausur', 'D2', 'KJP', 'Kinder- und Jugendpsychiatrie', 1),
    ('WS24 D2 Klausur', 'D2', 'Gynäkologie', 'Gynäkologie und Geburtshilfe', 5),
    ('WS24 D2 Klausur', 'D2', 'Gyn', 'Gynäkologie und Geburtshilfe', 4),
    ('WS24 D2 Klausur', 'D2', 'Geburt', 'Gynäkologie und Geburtshilfe', 1),
    ('WS24 D2 Klausur', 'D2', 'MedSoz', 'Medizinische Soziologie', 2),
    ('D3', 'D3', 'Kinderheilkunde', 'Kinder- und Jugendmedizin', 175),
    ('D3', 'D3', 'Pädiatrie', 'Kinder- und Jugendmedizin', 5),
    ('D3', 'D3', 'Klinische Pharmakologie', 'Pharmakologie', 11),
    ('E2', 'E2', 'Endokrinologie', 'Innere - Endo', 272),
    ('E2', 'E2', 'Gastroenterologie', 'Innere - Gastro', 256),
    ('E2', 'E2', 'Pneumologie', 'Innere - Pneumo', 27),
    ('E2', 'E2', 'Onkologie', 'Innere - Onko', 15),
    ('E2', 'E2', 'Pharma', 'Pharmakologie', 1),
    ('E3', 'E3', 'Gastroenterologie', 'Innere - Gastro', 234),
    ('E3', 'E3', 'Onkologie', 'Innere - Onko', 176),
    ('E3', 'E3', 'Endokrinologie', 'Innere - Endo', 46),
    ('E3', 'E3', 'Pneumologie', 'Innere - Pneumo', 4),
    ('F1', 'F1', 'Psychatrie', 'Psychiatrie', 1),
    ('F2', 'F2', 'Strahlenmedizin', 'Strahlentherapie', 65),
    ('F2', 'F2', 'Hals-Nasen-Ohren-Heilkunde', 'HNO', 4),
    ('F3', 'F3', 'Psychatrie', 'Psychiatrie', 1),
    ('F3', 'F3', 'Physio', 'Physiologie', 1),
    ('G2', 'G2', 'Derma', 'Dermatologie', 2),
    ('G2', 'G2', 'MedSoz', 'Medizinische Soziologie', 1),
    ('G2', 'G2', 'Naturheilkunde', 'Naturheilverfahren', 1),
    ('G2', 'G2', 'Reha', 'Rehabilitation', 1),
    ('G3 WS 25/26', 'G3', 'Pharma', 'Pharmakologie', 2),
    ('G3 WS 25/26', 'G3', 'AllgMed', 'Allgemeinmedizin', 1)
  ),
  saved as (
    insert into backup.question_subjects_20270101 (question_id, exam_name, old_subject, new_subject)
    select q.id, q.exam_name, q.subject, x.name
    from c
    join public.question_sets as s on s.university_id = v_university and s.name = c.set_name
    join public.question_set_subjects as x on x.question_set_id = s.id and x.name = c.new_subject
    join public.questions as q on q.university_id = v_university and q.visibility = 'university'
      and q.exam_name = c.exam_name and q.subject = c.old_subject
    -- Nobody changes them until the commit.
    order by q.id
    for no key update of q
    returning exam_name, old_subject
  )
  select string_agg(format('%s %s: %s instead of %s', c.exam_name, c.old_subject, coalesce(f.n, 0), c.n), ', ')
  into v_wrong
  from c
  left join (select exam_name, old_subject, count(*) as n from saved group by 1, 2) as f using (exam_name, old_subject)
  where f.n is distinct from c.n;
  -- Somebody has worked on them since this was planned, or a list has changed.
  if v_wrong is not null then
    raise exception 'not the questions this was planned for: %', v_wrong;
  end if;

  update public.questions as q
  set subject = b.new_subject
  from backup.question_subjects_20270101 as b
  where b.question_id = q.id;
  get diagnostics v_count = row_count;
  if v_count <> 4044 then
    raise exception 'expected to change 4044 questions, changed %', v_count;
  end if;
end;
$rename$;
