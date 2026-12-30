-- Checks private.take_over_recall_cards(): which cards become a question, and what it looks
-- like. No page and no API call reaches that function, and it waits for days, so the browser
-- tests cannot do it. Run it as `postgres` on a local database or the test project, after
-- every change to it. It always ends with an error, which takes back everything it did:
-- "ROLLED BACK. <n> checks, wrong: none".
do $check$
declare
  c_room constant uuid := gen_random_uuid();
  c_closed constant uuid := gen_random_uuid();
  v_university_id uuid;
  v_admin uuid;
  v_one uuid;
  v_two uuid;
  v_stranger uuid;
  v_cards jsonb[] := '{}';
  v_card jsonb;
  v_expected integer;
  v_card_id uuid;
  v_other_id uuid;
  v_third_id uuid;
  v_entry_id uuid;
  v_question public.questions;
  v_before bigint;
  v_got text;
  v_checks integer := 0;
  v_wrong text[] := '{}';
begin
  set local lock_timeout = '3s';
  -- Any admin with two other members of the same university, and somebody of another one.
  select a.university_id, a.id, m.ids[1], m.ids[2] into v_university_id, v_admin, v_one, v_two
  from public.profiles as a
  cross join lateral (
    select array(
      select p.id from public.profiles as p
      where p.university_id = a.university_id and p.is_email_verified and not coalesce(p.is_admin, false)
      order by p.id limit 2
    ) as ids
  ) as m
  where a.is_admin and a.is_email_verified and cardinality(m.ids) = 2
  order by a.id limit 1;
  select p.id into v_stranger from public.profiles as p
  where p.university_id <> v_university_id and p.is_email_verified order by p.id limit 1;
  if v_admin is null or v_stranger is null then
    raise exception 'needs an admin, two members of the same university and one of another';
  end if;
  -- What was there before must not count below.
  perform private.take_over_recall_cards();

  insert into public.recall_rooms (id, university_id, exam_name, exam_semester, exam_year, opens_at) values
    (c_room, v_university_id, 'check take over', 'WS', '2026', now() - interval '60 days'),
    (c_closed, v_university_id, 'check take over closed', 'WS', '2026', now() + interval '1 day');

  -- One card each: how long ago the last change was, its texts as [kind, body, confirmed by,
  -- votes], and the question it becomes: wording, answers, the right ones, number. Without
  -- "becomes" it stays in the room.
  for v_card in select * from jsonb_array_elements($json$[
    {"name": "complete", "age": "25 hours", "texts": [["topic", "T", 3, 0], ["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 1], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["answer", null, 0, 0], ["number", "17", 1, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["b"], 17]},
    {"name": "complete, changed today", "age": "23 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 1], ["answer", "d", 1, 0], ["answer", "e", 1, 0]]},
    {"name": "wording not confirmed", "age": "30 days", "texts": [["question", "Q", 1, 0], ["topic", "T", 9, 0],
      ["answer", "a", 5, 0], ["answer", "b", 5, 3], ["answer", "c", 5, 1], ["answer", "d", 5, 0], ["answer", "e", 5, 0]]},
    {"name": "no wording", "age": "30 days", "texts": [["topic", "T", 9, 0], ["answer", "a", 5, 0], ["answer", "b", 5, 3]]},
    {"name": "two answers, nobody voted", "age": "8 days", "texts": [["question", "Q", 2, 0], ["answer", "a", 1, 0], ["answer", "b", 1, 0]],
      "becomes": ["Q", ["a", "b"], [], null]},
    {"name": "two answers, too early", "age": "6 days", "texts": [["question", "Q", 2, 0], ["answer", "a", 1, 0], ["answer", "b", 1, 2]]},
    {"name": "one answer", "age": "30 days", "texts": [["question", "Q", 2, 0], ["answer", "a", 4, 4]]},
    {"name": "no answer", "age": "30 days", "texts": [["question", "Q", 2, 0]]},
    {"name": "a tie, too early", "age": "6 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 2], ["answer", "b", 1, 2], ["answer", "c", 1, 1], ["answer", "d", 1, 0], ["answer", "e", 1, 0]]},
    {"name": "a tie", "age": "8 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 2], ["answer", "b", 1, 2], ["answer", "c", 1, 1], ["answer", "d", 1, 0], ["answer", "e", 1, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["a", "b"], null]},
    {"name": "six answers, one not confirmed", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "x", 1, 1], ["answer", "c", 2, 3], ["answer", "d", 2, 0], ["answer", "e", 2, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["c"], null]},
    {"name": "seven answers, one not confirmed but voted for", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "c", 1, 3], ["answer", "x", 1, 0], ["answer", "y", 1, 1], ["answer", "d", 2, 0], ["answer", "e", 2, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["c"], null]},
    {"name": "six answers, all confirmed", "age": "30 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "c", 2, 3], ["answer", "d", 2, 0], ["answer", "e", 2, 0], ["answer", "f", 2, 0]]},
    {"name": "six answers, four confirmed", "age": "30 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "c", 2, 3], ["answer", "d", 2, 0], ["answer", "e", 1, 0], ["answer", "f", 1, 0]]},
    {"name": "six answers, none confirmed", "age": "30 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 0], ["answer", "c", 1, 1], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["answer", "f", 1, 0]]},
    {"name": "two wordings and numbers", "age": "8 days", "texts": [["question", "Q1", 2, 0], ["question", "Q2", 3, 0], ["number", "4", 1, 0], ["number", "5", 2, 0],
      ["answer", "a", 1, 1], ["answer", "b", 1, 0]],
      "becomes": ["Q2", ["a", "b"], ["a"], 5]},
    {"name": "a text taken back", "age": "8 days", "texts": [["question", "Q", 2, 0], ["question", null, 0, 0],
      ["answer", "a", 1, 1], ["answer", "b", 1, 0], ["answer", null, 0, 0]],
      "becomes": ["Q", ["a", "b"], ["a"], null]},
    {"name": "the wording is hidden", "age": "30 days", "texts": [["question", null, 5, 0], ["answer", "a", 1, 1], ["answer", "b", 1, 0]]},
    {"name": "refused by the table, which keeps no other", "age": "30 days", "texts": [["question", "refuse", 2, 0], ["answer", "a", 1, 1], ["answer", "b", 1, 0]]},
    {"name": "in a closed room", "closed": true, "age": "30 days", "texts": [["question", "Q", 2, 0], ["answer", "a", 1, 1], ["answer", "b", 1, 0]]}
  ]$json$)
  loop
    v_card_id := gen_random_uuid();
    insert into public.recall_cards (id, room_id)
    values (v_card_id, case when v_card ? 'closed' then c_closed else c_room end);
    insert into public.recall_entries (room_id, card_id, shown_on, kind, body, text_key, confirmed_by, votes, created_at, updated_at)
    select c.room_id, c.id, c.id, t.text->>0, t.text->>1, md5(private.recall_text_key(t.text->>1)), (t.text->>2)::integer, (t.text->>3)::integer,
      now() - interval '50 days' + t.nr * interval '1 second',
      -- Only the last change counts, whichever text it was.
      now() - case when t.nr = 1 then (v_card->>'age')::interval else interval '40 days' end
    from public.recall_cards as c, jsonb_array_elements(v_card->'texts') with ordinality as t (text, nr) where c.id = v_card_id;
    v_cards := v_cards || (v_card || jsonb_build_object('card_id', v_card_id));
  end loop;

  create function pg_temp.refuse() returns trigger language plpgsql as $$ begin raise exception 'refused'; end $$;
  create trigger check_recall_cards before insert on public.questions
    for each row when (new.question = 'refuse') execute function pg_temp.refuse();
  select count(*) into v_before from public.questions;
  select count(*) into v_expected from unnest(v_cards) as w where w ? 'becomes';
  v_checks := v_checks + 1;
  if private.take_over_recall_cards() <> v_expected then
    v_wrong := v_wrong || 'how many it says'::text;
  end if;
  v_checks := v_checks + 1;
  if (select count(*) from public.questions) - v_before <> v_expected then
    v_wrong := v_wrong || 'how many there are'::text;
  end if;

  for v_card in select w || jsonb_build_object('question_id', c.question_id, 'is_taken', c.taken_over_at is not null)
    from unnest(v_cards) as w join public.recall_cards as c on c.id = (w->>'card_id')::uuid
  loop
    v_checks := v_checks + 1;
    select * into v_question from public.questions as q where q.id = (v_card->>'question_id')::uuid;
    if not v_card ? 'becomes' then
      if (v_card->>'is_taken')::boolean or v_question.id is not null then
        v_wrong := v_wrong || format('%s: became a question', v_card->>'name');
      end if;
      continue;
    end if;
    -- The letters are drawn, so the answers are compared without their order.
    select jsonb_build_array(
      v_question.question,
      (select jsonb_agg(o order by o) from unnest(array[v_question.option_a, v_question.option_b, v_question.option_c, v_question.option_d, v_question.option_e]) as o where o <> ''),
      (select coalesce(jsonb_agg(o.body order by o.body), '[]') from regexp_split_to_table(rtrim(v_question.correct_answer, '?'), '/') as l (letter)
        join (values ('A', v_question.option_a), ('B', v_question.option_b), ('C', v_question.option_c), ('D', v_question.option_d), ('E', v_question.option_e)) as o (letter, body) using (letter)),
      v_question.question_exam_number
    )::text into v_got;
    if v_got::jsonb is distinct from v_card->'becomes' or not (v_card->>'is_taken')::boolean then
      v_wrong := v_wrong || format('%s: %s', v_card->>'name', coalesce(v_got, 'no question'));
    end if;
    -- In the order of their random ids, so that nothing shows which one was written first.
    if not v_card->>'name' ~ 'one not confirmed' and concat(v_question.option_a, v_question.option_b, v_question.option_c, v_question.option_d, v_question.option_e)
      <> (select string_agg(e.body, '' order by e.id) from public.recall_entries as e where e.card_id = (v_card->>'card_id')::uuid and e.kind = 'answer')
    then
      v_wrong := v_wrong || format('%s: the order of the answers', v_card->>'name');
    end if;
    if (v_question.correct_answer ~ '^[A-E]$') is distinct from (jsonb_array_length(v_card->'becomes'->2) = 1)
      or (v_question.correct_answer ~ '^[A-E](/[A-E])+\?$') is distinct from (jsonb_array_length(v_card->'becomes'->2) > 1)
      or v_question.is_unclear is distinct from (jsonb_array_length(v_card->'becomes'->2) <> 1)
      or (v_question.marked_unclear_at is not null) is distinct from v_question.is_unclear
      -- No gap between the answers.
      or concat(v_question.option_a <> '', v_question.option_b <> '', v_question.option_c <> '', v_question.option_d <> '', v_question.option_e <> '') !~ '^t+f*$'
      or (v_question.visibility, v_question.university_id, v_question.exam_name, v_question.exam_semester, v_question.exam_year, v_question.ai_commentary_status)
        is distinct from ('university', v_university_id, 'check take over', 'WS', '2026', 'pending')
      or v_question.user_id is not null
    then
      v_wrong := v_wrong || format('%s: %s', v_card->>'name', to_jsonb(v_question));
    end if;
  end loop;

  -- Again, and after a question has been deleted: nothing comes back.
  v_card_id := (v_cards[1]->>'card_id')::uuid;
  delete from public.questions as q using public.recall_cards as c where c.id = v_card_id and q.id = c.question_id;
  v_checks := v_checks + 2;
  if private.take_over_recall_cards() <> 0 then
    v_wrong := v_wrong || 'taken twice'::text;
  end if;
  if not exists (
    select 1 from public.recall_cards as c where c.id = v_card_id and c.question_id is null and c.taken_over_at is not null
  ) then
    v_wrong := v_wrong || 'a deleted question'::text;
  end if;

  -- With what people do: two cards about one question are put together, and the question has
  -- the texts of both, each of them once.
  v_card_id := gen_random_uuid();
  v_other_id := gen_random_uuid();
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
  perform api.add_recall_card(v_card_id, c_room, 'Aorta');
  v_entry_id := api.add_recall_entry(v_card_id, 'question', 'Was ist die Aorta?');
  perform api.add_recall_entry(v_card_id, 'answer', 'Arterie');
  perform api.add_recall_entry(v_card_id, 'answer', 'Vene');
  perform set_config('request.jwt.claims', json_build_object('sub', v_two, 'role', 'authenticated')::text, true);
  perform api.confirm_recall_entry(v_entry_id, true);
  perform api.add_recall_card(v_other_id, c_room, 'Hauptschlagader');
  perform api.vote_recall_entry(api.add_recall_entry(v_other_id, 'answer', 'arterie!'), true);
  perform api.add_recall_entry(v_other_id, 'answer', 'Nerv');
  perform api.add_recall_entry(v_other_id, 'answer', 'Muskel');
  perform api.add_recall_entry(v_other_id, 'answer', 'Sehne');
  perform api.add_recall_entry(v_other_id, 'number', '12');
  perform api.merge_recall_cards(v_other_id, v_card_id);
  reset role;
  -- Complete, but somebody may still take them apart: that takes a week.
  update public.recall_entries as e set updated_at = now() - interval '6 days' where e.shown_on = v_card_id;
  v_checks := v_checks + 3;
  if private.take_over_recall_cards() <> 0 then
    v_wrong := v_wrong || 'cards put together: too early'::text;
  end if;
  update public.recall_entries as e set updated_at = now() - interval '8 days' where e.shown_on = v_card_id;
  if private.take_over_recall_cards() <> 1 then
    v_wrong := v_wrong || 'cards put together: how many'::text;
  end if;
  select q.* into v_question from public.questions as q join public.recall_cards as c on c.question_id = q.id where c.id = v_card_id;
  select concat_ws(' | ', v_question.question, v_question.question_exam_number,
    (select string_agg(lower(rtrim(o, '!')), ',' order by lower(o)) from unnest(array[v_question.option_a, v_question.option_b, v_question.option_c, v_question.option_d, v_question.option_e]) as o where o <> ''),
    case v_question.correct_answer when 'A' then v_question.option_a when 'B' then v_question.option_b when 'C' then v_question.option_c when 'D' then v_question.option_d when 'E' then v_question.option_e end) into v_got;
  if v_got is distinct from 'Was ist die Aorta? | 12 | arterie,muskel,nerv,sehne,vene | Arterie'
    or (select c.question_id from public.recall_cards as c where c.id = v_other_id) is distinct from v_question.id
  then
    v_wrong := v_wrong || format('cards put together: %s', v_got);
  end if;

  -- One of the two is taken off and put to another card. Its text is part of a question, so
  -- it makes no second one, neither there nor by itself.
  v_third_id := gen_random_uuid();
  set local role authenticated;
  perform api.split_recall_card(v_other_id);
  perform api.add_recall_card(v_third_id, c_room, 'Gefäß');
  v_entry_id := api.add_recall_entry(v_third_id, 'question', 'Welches Gefäß?');
  perform api.add_recall_entry(v_third_id, 'answer', 'Arterie');
  perform api.add_recall_entry(v_third_id, 'answer', 'Vene');
  perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
  perform api.confirm_recall_entry(v_entry_id, true);
  v_entry_id := api.add_recall_entry(v_other_id, 'answer', 'Lymphe');
  perform api.merge_recall_cards(v_other_id, v_third_id);
  -- Taken back while the cards are together, so it stays on the other one.
  perform api.confirm_recall_entry(v_entry_id, false);
  reset role;
  update public.recall_entries as e set updated_at = now() - interval '8 days' where e.shown_on in (v_other_id, v_third_id);
  v_checks := v_checks + 3;
  if private.take_over_recall_cards() <> 0 then
    v_wrong := v_wrong || 'a text of a question makes another one'::text;
  end if;
  -- Without it the other card is one of its own.
  set local role authenticated;
  perform api.split_recall_card(v_other_id);
  reset role;
  update public.recall_entries as e set updated_at = now() - interval '8 days' where e.shown_on in (v_other_id, v_third_id);
  if private.take_over_recall_cards() <> 1 then
    v_wrong := v_wrong || 'taken apart: how many'::text;
  end if;
  if not exists (
    select 1 from public.recall_cards as c join public.questions as q on q.id = c.question_id
    where c.id = v_third_id and q.question = 'Welches Gefäß?' and q.option_c = ''
  ) then
    v_wrong := v_wrong || 'taken apart: not a question of its own'::text;
  end if;

  -- Who sees it, and that nobody can start it.
  set local role authenticated;
  v_checks := v_checks + 3;
  if (select count(*) from public.recall_cards as c join public.questions as q on q.id = c.question_id where c.id = v_card_id) <> 1 then
    v_wrong := v_wrong || 'a member does not see it'::text;
  end if;
  begin
    update public.recall_cards set taken_over_at = now() where id = v_other_id;
    v_wrong := v_wrong || 'a member changes a card'::text;
  exception when insufficient_privilege then null;
  end;
  perform set_config('request.jwt.claims', json_build_object('sub', v_stranger, 'role', 'authenticated')::text, true);
  if exists (select 1 from public.recall_cards as c where c.id = v_card_id) or exists (select 1 from public.questions as q where q.id = v_question.id) then
    v_wrong := v_wrong || 'another university sees it'::text;
  end if;
  reset role;
  for v_got in select r.name || ' ' || f.name from unnest(array['anon', 'authenticated', 'service_role']) as r (name),
    unnest(array['private.take_over_recall_cards()', 'private.recall_card_as_question(uuid)', 'private.recall_cards_together(uuid)']) as f (name)
  loop
    v_checks := v_checks + 1;
    if has_function_privilege(split_part(v_got, ' ', 1), split_part(v_got, ' ', 2), 'execute') then
      v_wrong := v_wrong || format('may be called: %s', v_got);
    end if;
  end loop;

  raise exception 'ROLLED BACK. % checks, wrong: %', v_checks, coalesce(nullif(array_to_string(v_wrong, E'\n'), ''), 'none');
end;
$check$;
