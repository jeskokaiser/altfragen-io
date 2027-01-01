-- The question sets of Hamburg, one per module, with the subjects a question of each can have.
-- The lists are the owner's: those of the jobs that assigned subjects to these sets so far, and
-- for A1, D2 and E1 given for this step. On top of them:
-- - A subject has the same name in every set, and two names for one subject are one here:
--   Kinderheilkunde in D3 is Kinder- und Jugendmedizin.
-- - Subjects that were missing although many questions of the set have them: Physiologie in A2,
--   Kardiologie and Pneumologie in B2, Neurologie in F2.
-- No name has a comma: the subject worker hands a list to the model with commas in between.
--
-- Nothing reads the lists yet and no question changes: `questions.exam_name` and
-- `questions.subject` stay what counts, also where a name differs. See "Question sets and
-- subjects get tables" in docs/modernisation.md.

set local lock_timeout = '3s';

do $fill$
declare
  v_lists constant jsonb := '{
    "A1": [
      "Anatomie", "Medizinische Soziologie", "Medizinische Terminologie", "Physik", "Physiologie",
      "Radiologie"
    ],
    "A2": [
      "Anatomie", "Biometrie", "Klinische Chemie", "MKG-Chirurgie", "Notfallmedizin", "Orthopädie",
      "Pathologie", "Pharmakologie", "Physiologie", "Radiologie", "Rechtsmedizin", "Unfallchirurgie"
    ],
    "B1": [
      "Anästhesiologie und Intensivmedizin", "Anatomie", "Biochemie", "Chemie",
      "Medizinische Psychologie", "Medizinische Soziologie", "Pathologie", "Physiologie", "Radiologie",
      "Rechtsmedizin"
    ],
    "B2": [
      "Allgemeinchirurgie", "Allgemeinmedizin", "Anästhesiologie und Intensivmedizin", "Arbeitsmedizin",
      "Biochemie", "Gefäßmedizin", "Herzchirurgie", "Innere Medizin", "Kardiologie", "Klinische Chemie",
      "Medizinische Psychologie", "Medizinische Soziologie", "Pathologie", "Pharmakologie",
      "Physiologie", "Pneumologie", "Psychosomatik", "Radiologie"
    ],
    "B3": [
      "Allgemeinchirurgie", "Anästhesiologie und Intensivmedizin", "Anatomie", "Biochemie",
      "Gefäßchirurgie", "Herzchirurgie", "Innere Medizin", "Notfallmedizin", "Pathologie",
      "Pharmakologie", "Physiologie", "Radiologie", "Schmerzmedizin"
    ],
    "C1": [
      "Anatomie", "Biochemie", "Biologie", "Chemie", "Mikrobiologie/Virologie/Hygiene", "Pathologie"
    ],
    "C2": [
      "Anatomie", "Biochemie", "Immunologie", "Klinische Chemie", "Mikrobiologie", "Pharmakologie",
      "Transfusionsmedizin"
    ],
    "C3": [
      "Biochemie", "Dermatologie", "Hämatologie", "Immunologie", "Infektiologie", "Informatik",
      "Medizinische Psychologie", "Mikrobiologie", "Pathologie", "Pharmakologie", "Transfusionsmedizin",
      "Umweltmedizin"
    ],
    "D1": [
      "Anatomie", "Biochemie", "Ethik", "Humangenetik", "Medizinische Psychologie", "Pathologie",
      "Physik", "Strahlenbiologie", "Tumorbiologie"
    ],
    "D2": [
      "Anästhesiologie und Intensivmedizin", "Anatomie", "Biochemie", "Gynäkologie und Geburtshilfe",
      "Humangenetik", "Kinder- und Jugendmedizin", "Kinder- und Jugendpsychiatrie", "Kinderchirurgie",
      "Medizinische Psychologie", "Medizinische Soziologie", "Pathologie", "Radiologie",
      "Strahlentherapie"
    ],
    "D3": [
      "Anatomie", "Ethik", "Gynäkologie und Geburtshilfe", "Humangenetik", "Kinder- und Jugendmedizin",
      "Kinder- und Jugendpsychiatrie", "Kinderchirurgie", "Klinische Pharmakologie",
      "Medizinische Psychologie", "Pathologie", "Pharmakologie", "Radiologie", "Rechtsmedizin",
      "Strahlentherapie", "Urologie"
    ],
    "E1": ["Physiologie"],
    "E2": [
      "Allgemeinchirurgie", "Allgemeinmedizin", "Anatomie", "Biochemie", "Endokrinologie",
      "Gastroenterologie", "Gefäßchirurgie", "Klinische Chemie", "Onkologie", "Pathologie",
      "Pharmakologie", "Physiologie", "Pneumologie", "Psychosomatik", "Radiologie", "Urologie"
    ],
    "E3": [
      "Allgemeinchirurgie", "Allgemeinmedizin", "Anatomie", "Biochemie", "Endokrinologie",
      "Gastroenterologie", "Hepatochirurgie", "Innere Medizin", "Klinische Chemie",
      "Medizinische Psychologie", "Naturheilverfahren", "Onkologie", "Pathologie", "Physiologie",
      "Pneumologie", "Psychosomatik", "Radiologie", "Strahlentherapie", "Urologie"
    ],
    "F1": ["Anatomie", "Medizinische Psychologie", "Physiologie", "Psychiatrie", "Psychosomatik"],
    "F2": [
      "Gesundheitsökonomie", "HNO", "Medizinische Psychologie", "Neurochirurgie", "Neurologie",
      "Neuropathologie", "Neuroradiologie", "Pharmakologie", "Physik", "Physiologie", "Psychiatrie",
      "Psychosomatik", "Sexualmedizin", "Strahlenmedizin"
    ],
    "F3": [
      "Anatomie", "Augenheilkunde", "HNO", "Hör-Stimm-Sprachheilkunde", "Neurochirurgie", "Neurologie",
      "Neuropathologie", "Neuroradiologie", "Pharmakologie", "Physiologie", "Psychiatrie",
      "Psychosomatik", "Sexualmedizin"
    ],
    "G2": [
      "Allgemeinmedizin", "Arbeitsmedizin", "Dermatologie", "Ethik", "Medizinische Soziologie",
      "Naturheilverfahren", "Palliativmedizin", "Psychiatrie", "Psychosomatik", "Rechtsmedizin",
      "Rehabilitation", "Umweltmedizin"
    ],
    "G3": [
      "Allgemeinchirurgie", "Allgemeinmedizin", "Arbeitsmedizin", "Geriatrie",
      "Medizinische Soziologie", "Orthopädie", "Osteologie", "Palliativmedizin", "Pharmakologie",
      "Psychiatrie", "Rechtsmedizin", "Rehabilitation", "Sozialmedizin", "Umweltmedizin",
      "Unfallchirurgie"
    ]
  }';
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

  if exists (select 1 from public.question_sets as s where s.university_id = v_university) then
    raise exception 'somebody has begun with these question sets already';
  end if;

  insert into public.question_sets (university_id, name)
  select v_university, l.name
  from jsonb_object_keys(v_lists) as l (name);
  get diagnostics v_count = row_count;
  if v_count <> 19 then
    raise exception 'expected 19 question sets, added %', v_count;
  end if;

  insert into public.question_set_subjects (question_set_id, name)
  select s.id, l.name
  from public.question_sets as s
  cross join lateral jsonb_array_elements_text(v_lists -> s.name) as l (name)
  where s.university_id = v_university;
  get diagnostics v_count = row_count;
  if v_count <> 216 then
    raise exception 'expected 216 subjects, added %', v_count;
  end if;
end;
$fill$;
