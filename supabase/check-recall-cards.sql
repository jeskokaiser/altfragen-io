-- Checks private.take_over_recall_cards(): which cards become a question, and what it looks
-- like. No page and no API call reaches that function, and it waits for days, so the browser
-- tests cannot do it. Also how taking cards apart counts for the pace of a person, how many
-- cards can be put together and how many images and comments there can be, which would take the
-- tests too long, who may delete the file of an image, and what is left of images and comments
-- when an account is deleted. Run it as `postgres` on a local database or the test project, after every change to
-- one of them. It always ends with an error, which takes back everything it did:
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
  v_ids uuid[];
  v_limit constant timestamptz := now() + interval '4 minutes';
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
  while private.take_over_recall_cards() > 0 loop
  end loop;

  insert into public.recall_rooms (id, university_id, exam_name, exam_semester, exam_year, opens_at) values
    (c_room, v_university_id, 'check take over', 'WS', '2026', now() - interval '60 days'),
    (c_closed, v_university_id, 'check take over closed', 'WS', '2026', now() + interval '1 day');

  -- The files of the images below. One has been replaced: it has an owner again.
  insert into storage.objects (bucket_id, name, version)
  select 'exam-images', 'check-' || n, 'v1' from generate_series(1, 5) as n;
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('exam-images', 'check-replaced', v_one, v_one::text, 'v1');

  -- One card each: how long ago the last change was, its texts as [kind, body, confirmed by,
  -- votes, the one who votes if it matters], and the question it becomes: wording, answers,
  -- the right ones, number. Without "becomes" it stays in the room.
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
    {"name": "six answers, one of them typed by one person and voted for by another, one not confirmed", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "x", 1, 0], ["answer", "c", 1, 1, "another"], ["answer", "d", 2, 0], ["answer", "e", 2, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["c"], null]},
    {"name": "six answers, one of them typed and voted for by the same person", "age": "30 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "x", 1, 0], ["answer", "c", 1, 1, "the same"], ["answer", "d", 2, 0], ["answer", "e", 2, 0]]},
    {"name": "six answers, one of them typed by a deleted account, one not confirmed", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "x", 1, 0], ["answer", "c", 1, 1, "another, the first one deleted"], ["answer", "d", 2, 0], ["answer", "e", 2, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["c"], null]},
    {"name": "six answers, one of them typed and voted for by deleted accounts", "age": "30 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "x", 1, 0], ["answer", "c", 1, 1, "both deleted"], ["answer", "d", 2, 0], ["answer", "e", 2, 0]]},
    {"name": "six answers, all with somebody else behind them", "age": "30 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "x", 1, 1, "another"], ["answer", "c", 2, 3], ["answer", "d", 2, 0], ["answer", "e", 2, 0]]},
    {"name": "six answers, the right one would be left out", "age": "30 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "x", 1, 1, "the same"], ["answer", "c", 2, 0], ["answer", "d", 2, 0], ["answer", "e", 2, 0]]},
    {"name": "six answers, one of two right ones would be left out", "age": "30 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 2, 0], ["answer", "b", 2, 0], ["answer", "x", 1, 1, "the same"], ["answer", "c", 2, 1], ["answer", "d", 2, 0], ["answer", "e", 2, 0]]},
    {"name": "two wordings and numbers", "age": "8 days", "texts": [["question", "Q1", 2, 0], ["question", "Q2", 3, 0], ["number", "4", 1, 0], ["number", "5", 2, 0],
      ["answer", "a", 1, 1], ["answer", "b", 1, 0]],
      "becomes": ["Q2", ["a", "b"], ["a"], 5]},
    {"name": "a text taken back", "age": "8 days", "texts": [["question", "Q", 2, 0], ["question", null, 0, 0],
      ["answer", "a", 1, 1], ["answer", "b", 1, 0], ["answer", null, 0, 0]],
      "becomes": ["Q", ["a", "b"], ["a"], null]},
    {"name": "the wording is hidden", "age": "30 days", "texts": [["question", null, 5, 0], ["answer", "a", 1, 1], ["answer", "b", 1, 0]]},
    {"name": "refused by the table, which keeps no other", "age": "30 days", "texts": [["question", "refuse", 2, 0], ["answer", "a", 1, 1], ["answer", "b", 1, 0]]},
    {"name": "one image of each kind, others stay behind", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0],
      ["question_image", "check-1", 1, 0], ["question_image", "check-2", 2, 0], ["question_image", "check-3", 2, 0], ["solution_image", "check-4", 2, 0], ["solution_image", "check-5", 3, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["b"], null], "images": ["check-2", false, "check-5"]},
    {"name": "only an image for after the answer", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["solution_image", "check-1", 2, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["b"], null], "images": ["check-1", true, null]},
    {"name": "only an image for the question", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["question_image", "check-1", 2, 0], ["solution_image", null, 0, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["b"], null], "images": ["check-1", false, null]},
    {"name": "images nobody else has confirmed", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["question_image", "check-1", 1, 0], ["question_image", "check-2", 1, 0], ["solution_image", "check-3", 1, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["b"], null], "images": ["check-1", false, "check-3"]},
    {"name": "an image added today to a card that was ready", "age": "23 hours", "texts": [["question_image", "check-1", 1, 0], ["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0]]},
    {"name": "an image that has been replaced, and another one in its place", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["question_image", "check-replaced", 3, 0], ["question_image", "check-1", 1, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["b"], null], "images": ["check-1", false, null]},
    {"name": "an image nobody else has confirmed, the wording neither", "age": "30 days", "texts": [["question", "Q", 1, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["question_image", "check-1", 1, 0]]},
    {"name": "an image taken back or hidden", "age": "25 hours", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["question_image", null, 0, 0], ["solution_image", null, 1, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["b"], null], "images": [null, true, null]},
    {"name": "the image of the question has been replaced, too early", "age": "6 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["question_image", "check-replaced", 3, 0], ["solution_image", "check-2", 1, 0]]},
    {"name": "the image for after the answer has no file, too early", "age": "6 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["question_image", "check-1", 1, 0], ["solution_image", "check-gone", 2, 0]]},
    {"name": "images nobody can see: replaced, and without a file", "age": "8 days", "texts": [["question", "Q", 2, 0],
      ["answer", "a", 1, 0], ["answer", "b", 1, 3], ["answer", "c", 1, 0], ["answer", "d", 1, 0], ["answer", "e", 1, 0], ["question_image", "check-replaced", 3, 0], ["question_image", "check-1", 1, 0], ["solution_image", "check-gone", 2, 0]],
      "becomes": ["Q", ["a", "b", "c", "d", "e"], ["b"], null], "images": ["check-1", false, null]},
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
    with voted as (
      select e.id, e.card_id, t.text->>4 as by from jsonb_array_elements(v_card->'texts') as t (text)
      join public.recall_entries as e on e.card_id = v_card_id and e.kind = t.text->>0 and e.body = t.text->>1
      where jsonb_array_length(t.text) > 4
    ), typed as (
      insert into public.recall_confirmations (entry_id, user_id, is_author, confirmed)
      select w.id, case when w.by not like '%deleted' then v_one end, true, true from voted as w
      -- Taken back, it counts no more.
      union all select w.id, v_two, false, false from voted as w where w.by = 'the same'
    )
    insert into public.recall_votes (card_id, entry_id, user_id)
    select w.card_id, w.id, case when w.by = 'the same' then v_one when w.by like 'another%' then v_two end from voted as w;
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
    v_got := jsonb_build_array(v_question.image_key, v_question.show_image_after_answer, v_question.solution_image_key);
    if v_got::jsonb is distinct from coalesce(v_card->'images', '[null, true, null]') then
      v_wrong := v_wrong || format('%s: images %s', v_card->>'name', v_got);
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

  -- What is left is the one the table refuses. Then the run fails, or nobody would notice.
  v_checks := v_checks + 1;
  begin
    perform private.take_over_recall_cards();
    v_wrong := v_wrong || 'nothing works, and it says nothing'::text;
  exception when raise_exception then
    if sqlerrm not like 'take_over_recall_cards: nothing taken over, the last card % failed: refused (P0001)' then
      v_wrong := v_wrong || format('nothing works: %s', sqlerrm);
    end if;
  end;
  delete from public.recall_entries as e where e.body = 'refuse';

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
    unnest(array['private.take_over_recall_cards()', 'private.recall_card_as_question(uuid)', 'private.recall_card_images(uuid)', 'private.recall_cards_together(uuid)']) as f (name)
  loop
    v_checks := v_checks + 1;
    if has_function_privilege(split_part(v_got, ' ', 1), split_part(v_got, ' ', 2), 'execute') then
      v_wrong := v_wrong || format('may be called: %s', v_got);
    end if;
  end loop;

  -- More than five answers on two cards: one person has typed the right one on both, and
  -- another one votes for it, first on the card that is put to the other. The second time on
  -- that other one, where the first person has taken it back meanwhile.
  for v_expected in 1..2 loop
    v_card_id := gen_random_uuid();
    v_other_id := gen_random_uuid();
    set local role authenticated;
    perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
    perform api.add_recall_card(v_card_id, c_room, 'Niere');
    perform api.add_recall_entry(v_card_id, 'question', 'Was macht die Niere?');
    perform api.add_recall_entry(v_card_id, 'answer', t) from unnest(array['Galle', 'Blut', 'Lymphe', 'Schweiß', 'Speichel']) as t;
    v_entry_id := api.add_recall_entry(v_card_id, 'answer', 'Harn');
    perform api.add_recall_card(v_other_id, c_room, 'Nephron');
    v_third_id := api.add_recall_entry(v_other_id, 'answer', 'harn');
    perform set_config('request.jwt.claims', json_build_object('sub', v_two, 'role', 'authenticated')::text, true);
    perform api.confirm_recall_entry(e.id, true) from public.recall_entries as e
    where e.card_id = v_card_id and (e.kind = 'question' or e.body in ('Galle', 'Blut', 'Lymphe', 'Schweiß'));
    perform api.vote_recall_entry(case v_expected when 1 then v_third_id else v_entry_id end, true);
    if v_expected = 2 then
      perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
      perform api.confirm_recall_entry(v_entry_id, false);
    end if;
    perform api.merge_recall_cards(v_other_id, v_card_id);
    reset role;
    update public.recall_entries as e set updated_at = now() - interval '8 days' where e.shown_on = v_card_id;
    v_checks := v_checks + 1;
    perform private.take_over_recall_cards();
    if not exists (
      select 1 from public.recall_cards as c join public.questions as q on q.id = c.question_id
      where c.id = v_card_id and not 'Speichel' in (q.option_a, q.option_b, q.option_c, q.option_d, q.option_e)
        and 'Harn' = case q.correct_answer when 'A' then q.option_a when 'B' then q.option_b when 'C' then q.option_c when 'D' then q.option_d when 'E' then q.option_e end
    ) then
      v_wrong := v_wrong || format('more than five answers on two cards: %s', v_expected);
    end if;
  end loop;

  -- Taken apart, both cards wait anew: on the one that stays behind nothing else has changed.
  v_card_id := gen_random_uuid();
  v_other_id := gen_random_uuid();
  -- Nobody in particular writes these, so they do not count for anybody's pace.
  perform set_config('request.jwt.claims', '', true);
  insert into public.recall_cards (id, room_id) values (v_card_id, c_room), (v_other_id, c_room);
  insert into public.recall_entries (room_id, card_id, shown_on, kind, body, text_key, confirmed_by, votes)
  select c_room, c.id, c.id, t.kind, t.body, md5(private.recall_text_key(t.body)), 2, t.votes
  from (values (v_card_id, 'Behind'), (v_other_id, 'Off')) as c (id, name)
  cross join lateral (values ('question', c.name, 0), ('answer', c.name || 1, 1), ('answer', c.name || 2, 0), ('answer', c.name || 3, 0),
    ('answer', c.name || 4, 0), ('answer', c.name || 5, 0)) as t (kind, body, votes);
  insert into public.recall_confirmations (entry_id, user_id, is_author)
  select e.id, p.id, p.id = v_one from public.recall_entries as e, unnest(array[v_one, v_two]) as p (id) where e.card_id in (v_card_id, v_other_id);
  insert into public.recall_votes (card_id, entry_id, user_id)
  select e.card_id, e.id, v_one from public.recall_entries as e where e.card_id in (v_card_id, v_other_id) and e.votes = 1;
  perform set_config('request.jwt.claims', json_build_object('sub', v_two, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform api.merge_recall_cards(v_other_id, v_card_id);
  reset role;
  update public.recall_entries as e set updated_at = now() - interval '3 days' where e.shown_on = v_card_id;
  v_checks := v_checks + 4;
  if private.take_over_recall_cards() <> 0 then
    v_wrong := v_wrong || 'twelve texts on two cards'::text;
  end if;
  set local role authenticated;
  perform api.split_recall_card(v_other_id);
  reset role;
  if private.take_over_recall_cards() <> 0 then
    v_wrong := v_wrong || 'taken apart: does not wait anew'::text;
  end if;
  -- One text of the card that stays behind says when, and the others not more than before.
  if (select count(*) from public.recall_entries as e where e.shown_on = v_card_id and e.updated_at > now() - interval '1 day') <> 1 then
    v_wrong := v_wrong || 'taken apart: how many texts have changed'::text;
  end if;
  update public.recall_entries as e set updated_at = e.updated_at - interval '25 hours' where e.shown_on in (v_card_id, v_other_id);
  -- They are apart already, so nobody makes them wait longer.
  set local role authenticated;
  perform api.split_recall_card(v_card_id);
  perform api.split_recall_card(v_other_id);
  reset role;
  if private.take_over_recall_cards() <> 2 then
    v_wrong := v_wrong || 'taken apart: after 25 hours'::text;
  end if;

  -- Not too many at once.
  perform set_config('request.jwt.claims', '', true);
  v_ids := array(select gen_random_uuid() from generate_series(1, 101));
  insert into public.recall_cards (id, room_id) select id, c_room from unnest(v_ids) as id;
  insert into public.recall_entries (room_id, card_id, shown_on, kind, body, text_key, confirmed_by, updated_at)
  select c_room, id, id, t.kind, t.body, md5(t.body), 2, now() - interval '8 days'
  from unnest(v_ids) as id, (values ('question', 'Q'), ('answer', 'a'), ('answer', 'b')) as t (kind, body);
  v_checks := v_checks + 1;
  v_got := concat_ws(', ', private.take_over_recall_cards(), private.take_over_recall_cards(), private.take_over_recall_cards());
  if v_got <> '100, 1, 0' then
    v_wrong := v_wrong || format('one run after the other: %s', v_got);
  end if;
  -- And as many that fail every time do not keep the last one from its turn. It is drawn
  -- nearly always, so ten times without it do not happen by chance.
  v_ids := array(select ('00000000-0000-0000-0000-' || lpad(n::text, 12, '0'))::uuid from generate_series(1, 100) as n)
    || 'ffffffff-ffff-ffff-ffff-ffffffffffff'::uuid;
  insert into public.recall_cards (id, room_id) select id, c_room from unnest(v_ids) as id;
  insert into public.recall_entries (room_id, card_id, shown_on, kind, body, text_key, confirmed_by, updated_at)
  select c_room, c.id, c.id, t.kind, t.body, md5(t.body), 2, now() - interval '8 days'
  from unnest(v_ids) with ordinality as c (id, nr),
    lateral (values ('question', case when c.nr <= 100 then 'refuse' else 'Q' end), ('answer', 'a'), ('answer', 'b')) as t (kind, body);
  v_checks := v_checks + 1;
  for v_expected in 1..10 loop
    begin
      exit when private.take_over_recall_cards() = 1;
    exception when raise_exception then null;
    end;
  end loop;
  if not exists (select 1 from public.recall_cards as c where c.id = v_ids[101] and c.taken_over_at is not null) then
    v_wrong := v_wrong || 'cards that fail keep another one from its turn'::text;
  end if;
  delete from public.recall_entries as e where e.card_id = any (v_ids[1:100]);
  v_ids := array(select gen_random_uuid() from generate_series(1, 101));
  insert into public.recall_cards (id, room_id) select id, c_room from unnest(v_ids) as id;

  -- Three cards with the same text, each by somebody else, and a fourth one that has another
  -- text of the second. That one is taken off, with the third, by a person who may change
  -- nothing more just now.
  v_card_id := gen_random_uuid();
  v_other_id := gen_random_uuid();
  v_third_id := gen_random_uuid();
  set local role authenticated;
  perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
  perform api.add_recall_card(v_card_id, c_room, 'Eins');
  v_entry_id := api.add_recall_entry(v_card_id, 'answer', 'Gleich');
  perform set_config('request.jwt.claims', json_build_object('sub', v_admin, 'role', 'authenticated')::text, true);
  perform api.add_recall_card(v_third_id, c_room, 'Drei');
  perform api.add_recall_entry(v_third_id, 'answer', 'Gleich');
  perform set_config('request.jwt.claims', json_build_object('sub', v_two, 'role', 'authenticated')::text, true);
  perform api.add_recall_card(v_other_id, c_room, 'Zwei');
  perform api.add_recall_entry(v_other_id, 'answer', 'Gleich');
  perform api.add_recall_entry(v_other_id, 'answer', 'Zweimal');
  perform api.add_recall_card(v_ids[101], c_room, 'Vier');
  perform api.add_recall_entry(v_ids[101], 'answer', 'Zweimal');
  reset role;
  -- All of this is one moment, and the older of the two is the one that is shown.
  update public.recall_entries as e set created_at = now() + interval '1 second' where e.card_id = v_ids[101];
  set local role authenticated;
  perform api.merge_recall_cards(v_third_id, v_other_id);
  perform api.merge_recall_cards(v_other_id, v_card_id);
  perform api.merge_recall_cards(v_ids[101], v_card_id);
  reset role;
  update private.recall_pace as p set paid_until = v_limit where p.user_id = v_two;
  set local role authenticated;
  v_checks := v_checks + 5;
  begin
    perform api.split_recall_card(v_other_id);
  exception when sqlstate 'PT429' then
    v_wrong := v_wrong || 'taking apart is refused'::text;
  end;
  select string_agg(e.confirmed_by::text, ',' order by e.shown_on = v_card_id, e.same_as is not null) into v_got
  from public.recall_entries as e where e.card_id in (v_card_id, v_other_id, v_third_id) and e.kind = 'answer' and e.body = 'Gleich';
  if v_got is distinct from '2,1,1' then
    v_wrong := v_wrong || format('taken apart: confirmed by %s', v_got);
  end if;
  reset role;
  -- Every change counts, because each of them is sent to everybody: the five texts that move,
  -- the text of the second card with two people behind it now, and that of the first card with
  -- one. The one on the fourth card, which is shown there itself again. And one that says
  -- since when the first card waits.
  if (select p.paid_until from private.recall_pace as p where p.user_id = v_two) is distinct from v_limit + interval '18 seconds' then
    v_wrong := v_wrong || 'taking apart does not count, or not for as much'::text;
  end if;
  set local role authenticated;
  -- A second time there is nothing to do, and nothing to count.
  perform api.split_recall_card(v_other_id);
  begin
    perform api.confirm_recall_entry(v_entry_id, true);
    v_wrong := v_wrong || 'after taking apart nothing is refused any more'::text;
  exception when sqlstate 'PT429' then null;
  end;
  begin
    -- Without a text that is on both, or its number would be refused as any other.
    perform api.merge_recall_cards(v_ids[100], v_other_id);
    v_wrong := v_wrong || 'putting together is not refused'::text;
  exception when sqlstate 'PT429' then null;
  end;
  reset role;
  v_checks := v_checks + 1;
  if (select p.paid_until from private.recall_pace as p where p.user_id = v_two) is distinct from v_limit + interval '18 seconds' then
    v_wrong := v_wrong || 'nothing happened, but it counts'::text;
  end if;

  -- Twice five cards are one of ten, and then no other one comes to them, nor they to it.
  v_ids := array(select gen_random_uuid() from generate_series(1, 11));
  insert into public.recall_cards (id, room_id) select id, c_room from unnest(v_ids) as id;
  update public.recall_cards as c set merged_into = v_ids[1] where c.id = any (v_ids[2:5]);
  update public.recall_cards as c set merged_into = v_ids[6] where c.id = any (v_ids[7:10]);
  update private.recall_pace as p set paid_until = now() where p.user_id = v_two;
  set local role authenticated;
  v_checks := v_checks + 3;
  if api.merge_recall_cards(v_ids[3], v_ids[8]) is distinct from v_ids[1] then
    v_wrong := v_wrong || 'ten cards'::text;
  end if;
  reset role;
  -- There is no text on them, but it counts: taking them apart tells everybody of the other card.
  v_checks := v_checks + 1;
  if (select p.paid_until from private.recall_pace as p where p.user_id = v_two) is distinct from now() + interval '2 seconds' then
    v_wrong := v_wrong || 'cards without a text are put together for nothing'::text;
  end if;
  set local role authenticated;
  begin
    perform api.merge_recall_cards(v_ids[11], v_ids[3]);
    v_wrong := v_wrong || 'a card comes to ten'::text;
  exception when sqlstate '22023' then null;
  end;
  begin
    perform api.merge_recall_cards(v_ids[3], v_ids[11]);
    v_wrong := v_wrong || 'ten cards come to one'::text;
  exception when sqlstate '22023' then null;
  end;
  reset role;

  -- A comment written just now does not keep a card from becoming a question.
  v_card_id := gen_random_uuid();
  update private.recall_pace as p set paid_until = now() where p.user_id = v_two;
  insert into public.recall_cards (id, room_id) values (v_card_id, c_room);
  perform set_config('request.jwt.claims', json_build_object('sub', v_two, 'role', 'authenticated')::text, true);
  set local role authenticated;
  perform api.add_recall_comment(gen_random_uuid(), v_card_id, 'Eben erst geschrieben');
  reset role;
  perform set_config('request.jwt.claims', '', true);
  insert into public.recall_entries (room_id, card_id, shown_on, kind, body, text_key, confirmed_by, votes, updated_at)
  select c_room, v_card_id, v_card_id, t.kind, t.body, md5(t.body), 2, t.votes, now() - interval '25 hours'
  from (values ('question', 'Q', 0), ('answer', 'a', 1), ('answer', 'b', 0), ('answer', 'c', 0), ('answer', 'd', 0), ('answer', 'e', 0)) as t (kind, body, votes);
  v_checks := v_checks + 1;
  if private.take_over_recall_cards() <> 1 then
    v_wrong := v_wrong || 'a card with a new comment does not become a question'::text;
  end if;
  -- Comments of one person: 24 at once, 20 on a card and 300 in a room, those included that
  -- have been taken back. Each refused call takes back all of its block.
  v_ids := array(select gen_random_uuid() from generate_series(1, 3));
  insert into public.recall_cards (id, room_id) select id, c_room from unnest(v_ids) as id;
  update private.recall_pace as p set paid_until = now() where p.user_id = v_two;
  perform set_config('request.jwt.claims', json_build_object('sub', v_two, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_checks := v_checks + 4;
  v_expected := 0;
  begin
    for v_expected in 1..25 loop
      perform api.add_recall_comment(gen_random_uuid(), v_ids[1 + v_expected / 13], 'Schnell');
    end loop;
    v_wrong := v_wrong || '25 comments at once'::text;
  exception when sqlstate 'PT429' then null;
  end;
  perform api.add_recall_comment(gen_random_uuid(), id, 'Schnell') from unnest(v_ids[1:2]) as id, generate_series(1, 12);
  reset role;
  with taken_back as (
    insert into public.recall_comments (id, room_id, card_id)
    select gen_random_uuid(), c_room, v_ids[2] from generate_series(1, 7) returning id
  )
  insert into public.recall_comment_authors (comment_id, user_id) select t.id, v_two from taken_back as t;
  update private.recall_pace as p set paid_until = now() where p.user_id = v_two;
  set local role authenticated;
  perform api.add_recall_comment(gen_random_uuid(), v_ids[2], 'Der zwanzigste');
  begin
    perform api.add_recall_comment(gen_random_uuid(), v_ids[2], 'Zu viel');
    v_wrong := v_wrong || '21 comments on a card'::text;
  exception when sqlstate '22023' then null;
  end;
  reset role;
  -- One above, 24 and 8 here, and 266 make 299.
  with taken_back as (
    insert into public.recall_comments (id, room_id, card_id)
    select gen_random_uuid(), c_room, v_ids[3] from generate_series(1, 266) returning id
  )
  insert into public.recall_comment_authors (comment_id, user_id) select t.id, v_two from taken_back as t;
  set local role authenticated;
  perform api.add_recall_comment(gen_random_uuid(), v_ids[1], 'Der dreihundertste');
  begin
    perform api.add_recall_comment(gen_random_uuid(), v_ids[1], 'Zu viel');
    v_wrong := v_wrong || '301 comments in a room'::text;
  exception when sqlstate '22023' then null;
  end;
  reset role;
  select count(*) into v_before from public.recall_comments as k where k.body is not null;

  -- Ten images on a card, and sixty of one person, those included that are not shown.
  v_card_id := gen_random_uuid();
  v_other_id := gen_random_uuid();
  -- Nobody's, or they would count for the pace of the one who has written last.
  perform set_config('request.jwt.claims', '', true);
  insert into public.recall_cards (id, room_id) values (v_card_id, c_room), (v_other_id, c_room);
  insert into public.recall_entries (room_id, card_id, shown_on, kind, body, text_key)
  select c_room, v_card_id, v_card_id, 'solution_image', 'image ' || n, 'image ' || n from generate_series(1, 9) as n;
  with announced as (
    insert into public.recall_entries (room_id, card_id, shown_on, kind, confirmed_by)
    select c_room, v_other_id, v_other_id, 'question_image', 0 from generate_series(1, 58) returning id
  )
  insert into public.recall_confirmations (entry_id, user_id, is_author, confirmed)
  select a.id, v_two, true, false from announced as a;
  update private.recall_pace as p set paid_until = now() where p.user_id = v_two;
  perform set_config('request.jwt.claims', json_build_object('sub', v_two, 'role', 'authenticated')::text, true);
  v_ids := array(select gen_random_uuid() from generate_series(1, 2));
  set local role authenticated;
  v_checks := v_checks + 4;
  v_got := api.add_recall_image(v_ids[1], v_card_id, 'question_image');
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('exam-images', 'recall-' || v_ids[1], v_two, v_two::text, 'v1');
  v_got := v_got || api.add_recall_image(v_ids[1], v_card_id, 'question_image');
  begin
    perform api.add_recall_image(v_ids[2], v_card_id, 'question_image');
    v_wrong := v_wrong || 'eleven images on a card'::text;
  exception when sqlstate '22023' then null;
  end;
  v_got := v_got || api.add_recall_image(v_ids[2], v_other_id, 'question_image');
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('exam-images', 'recall-' || v_ids[2], v_two, v_two::text, 'v1');
  if v_got is distinct from 'falsetruefalse' then
    v_wrong := v_wrong || format('images: %s', v_got);
  end if;
  begin
    perform api.add_recall_image(gen_random_uuid(), v_other_id, 'question_image');
    v_wrong := v_wrong || 'more than sixty images of one person'::text;
  exception when sqlstate '22023' then null;
  end;
  reset role;
  -- Whoever takes an image back as the last one deletes its file, but not while a question
  -- shows it, and no other file. Storage does it with these two settings.
  v_third_id := gen_random_uuid();
  perform set_config('storage.allow_delete_query', 'true', true);
  perform set_config('storage.operation', 'storage.object.delete_many', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
  update private.recall_pace as p set paid_until = now() where p.user_id = v_one;
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('exam-images', 'check-recall-cards.png', v_one, v_one::text, 'v1');
  set local role authenticated;
  perform api.add_recall_image(v_third_id, v_other_id, 'solution_image');
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('exam-images', 'recall-' || v_third_id, v_one, v_one::text, 'v1');
  perform api.add_recall_image(v_third_id, v_other_id, 'solution_image');
  v_checks := v_checks + 3;
  delete from storage.objects as o where o.bucket_id = 'exam-images';
  get diagnostics v_expected = row_count;
  if v_expected <> 0 then
    v_wrong := v_wrong || format('%s files deleted that others need', v_expected);
  end if;
  -- Replaced after it was shown, a file has an owner again. Then nobody sees it: not the
  -- owner, and not on a question. The other file of this person has an owner and is seen by them.
  reset role;
  v_checks := v_checks + 1;
  begin
    perform set_config('storage.operation', 'storage.object.get_authenticated', true);
    set local role authenticated;
    v_got := (select count(*) from storage.objects as o where o.name in ('recall-' || v_third_id, 'check-recall-cards.png'))::text;
    reset role;
    update storage.objects as o set owner = v_one, owner_id = v_one::text where o.name = 'recall-' || v_third_id;
    insert into public.questions (visibility, university_id, exam_name, question, option_a, option_b, option_c, option_d, option_e, subject, correct_answer, comment, filename, image_key)
    values ('university', v_university_id, 'check images', 'Q', 'a', 'b', '', '', '', '', 'A', '', 'check images', 'recall-' || v_third_id);
    set local role authenticated;
    v_got := v_got || (select count(*) from storage.objects as o where o.name in ('recall-' || v_third_id, 'check-recall-cards.png'));
    perform set_config('request.jwt.claims', json_build_object('sub', v_two, 'role', 'authenticated')::text, true);
    v_got := v_got || (select count(*) from storage.objects as o where o.name in ('recall-' || v_third_id, 'check-recall-cards.png'));
    raise exception 'undo';
  exception when raise_exception then
    if v_got <> '210' then
      v_wrong := v_wrong || format('seen before and after a file is replaced: %s', v_got);
    end if;
  end;
  set local role authenticated;
  perform api.confirm_recall_entry(v_third_id, false);
  reset role;
  insert into public.questions (visibility, university_id, exam_name, question, option_a, option_b, option_c, option_d, option_e, subject, correct_answer, comment, filename, image_key)
  values ('university', v_university_id, 'check images', 'Q', 'a', 'b', '', '', '', '', 'A', '', 'check images', 'recall-' || v_third_id);
  set local role authenticated;
  delete from storage.objects as o where o.bucket_id = 'exam-images';
  get diagnostics v_expected = row_count;
  if v_expected <> 0 then
    v_wrong := v_wrong || format('%s files deleted, one of them on a question', v_expected);
  end if;
  -- Nor as the second image, on a private question which the one who deletes cannot read.
  reset role;
  v_checks := v_checks + 2;
  update public.questions as q set image_key = null, solution_image_key = 'recall-' || v_third_id,
    visibility = 'private', university_id = null, user_id = v_stranger
  where q.image_key = 'recall-' || v_third_id;
  set local role authenticated;
  delete from storage.objects as o where o.bucket_id = 'exam-images';
  get diagnostics v_expected = row_count;
  if v_expected <> 0 or exists (select 1 from public.questions as q where q.solution_image_key = 'recall-' || v_third_id) then
    v_wrong := v_wrong || format('%s files deleted, one of them on a question of somebody else', v_expected);
  end if;
  reset role;
  delete from public.questions as q where q.solution_image_key = 'recall-' || v_third_id;
  set local role authenticated;
  delete from storage.objects as o where o.bucket_id = 'exam-images';
  get diagnostics v_expected = row_count;
  if v_expected <> 1 then
    v_wrong := v_wrong || format('%s files deleted, not the one taken back', v_expected);
  end if;
  reset role;

  -- Each of these is on a private question of this person as well: an image of a card, one that
  -- an admin has hidden there, and one that a shared question has as its second. They stay. The
  -- last one is on no other question, and goes. One of a card on a shared question that somebody
  -- has replaced keeps its owner, or everybody would see it.
  v_checks := v_checks + 2;
  perform set_config('request.jwt.claims', '', true);
  v_third_id := gen_random_uuid();
  insert into public.recall_entries (id, room_id, card_id, shown_on, kind, confirmed_by)
  values (v_third_id, c_room, v_card_id, v_card_id, 'question_image', 1);
  insert into public.recall_hidden_texts (entry_id, body) values (v_third_id, 'recall-' || v_third_id);
  insert into storage.objects (bucket_id, name, version)
  select 'exam-images', n, 'v1' from unnest(array['recall-' || v_third_id, 'check-shared', 'check-private']) as n;
  insert into storage.objects (bucket_id, name, owner, owner_id, version)
  values ('exam-images', 'recall-check-replaced', v_two, v_two::text, 'v1'), ('exam-images', 'check-own', v_two, v_two::text, 'v1');
  insert into public.questions (user_id, visibility, university_id, exam_name, question, option_a, option_b, option_c, option_d, option_e, subject, correct_answer, comment, filename, image_key, solution_image_key)
  select o.user_id, o.visibility, o.university_id, 'check images', 'Q', 'a', 'b', '', '', '', '', 'A', '', 'check images', o.image, o.solution_image
  from (values
    (v_two, 'private', null, 'recall-' || v_ids[1], 'recall-' || v_third_id),
    (v_two, 'private', null, 'check-shared', 'check-private'),
    (null, 'university', v_university_id, 'recall-check-replaced', 'check-shared'),
    (null, 'university', v_university_id, null, 'check-own')
  ) as o (user_id, visibility, university_id, image, solution_image);
  -- With the account goes the file nobody else has seen. The other one stays, without a name.
  select string_agg(d.object_name, ' ' order by d.object_name = 'recall-' || v_ids[2], d.object_name) into v_got
  from public.delete_user_account(v_two) as d;
  if (select string_agg(o.owner_id, ' ' order by o.name) from storage.objects as o where o.name in ('recall-check-replaced', 'check-own'))
    is distinct from v_two::text
  then
    v_wrong := v_wrong || 'the owner of images of a deleted account'::text;
  end if;
  if v_got is distinct from 'check-private recall-check-replaced recall-' || v_ids[2] or not exists (
    select 1 from public.recall_entries as e join storage.objects as o on e.body = o.name
    where e.id = v_ids[1] and e.confirmed_by = 1 and o.owner is null and o.owner_id is null
  ) then
    v_wrong := v_wrong || format('images of a deleted account: %s', v_got);
  end if;

  -- Nor do comments go with the account, but who wrote them does.
  v_checks := v_checks + 1;
  if (select count(*) from public.recall_comments as k where k.body is not null) <> v_before
    or exists (select 1 from public.recall_comment_authors as a where a.user_id = v_two)
  then
    v_wrong := v_wrong || 'comments of a deleted account'::text;
  end if;

  -- Nobody can put an image on a question, as its first or its second, without seeing it on one.
  perform set_config('storage.operation', 'storage.object.list', true);
  perform set_config('request.jwt.claims', json_build_object('sub', v_one, 'role', 'authenticated')::text, true);
  set local role authenticated;
  v_checks := v_checks + 3;
  begin
    insert into public.questions (user_id, visibility, exam_name, question, option_a, option_b, option_c, option_d, option_e, subject, correct_answer, comment, filename, solution_image_key)
    values (v_one, 'private', 'check images', 'Q', 'a', 'b', '', '', '', '', 'A', '', 'check images', 'recall-' || v_ids[1]);
    v_wrong := v_wrong || 'a new question takes the image of a card'::text;
  exception when insufficient_privilege then null;
  end;
  insert into public.questions (user_id, visibility, exam_name, question, option_a, option_b, option_c, option_d, option_e, subject, correct_answer, comment, filename, solution_image_key)
  values (v_one, 'private', 'check own', 'Q', 'a', 'b', '', '', '', '', 'A', '', 'check images', 'check-own');
  begin
    update public.questions as q set solution_image_key = 'recall-' || v_ids[1] where q.exam_name = 'check own';
    v_wrong := v_wrong || 'a question takes the image of a card'::text;
  exception when insufficient_privilege then null;
  end;
  -- Seen as the second image of a question of the university, and by nobody else.
  v_got := (select count(*) from storage.objects as o where o.name in ('check-own', 'check-private'))::text;
  perform set_config('request.jwt.claims', json_build_object('sub', v_stranger, 'role', 'authenticated')::text, true);
  v_got := v_got || (select count(*) from storage.objects as o where o.name in ('check-own', 'check-private'));
  if v_got <> '10' then
    v_wrong := v_wrong || format('who sees a second image: %s', v_got);
  end if;
  reset role;

  -- Nothing about persons and nothing they have written outside the rows themselves, see
  -- docs/modernisation.md. Any table of a room, so that a new one is noticed as well.
  v_checks := v_checks + 1;
  select string_agg(format('%s.%s', a.attrelid::regclass, a.attname), ' ') into v_got
  from pg_catalog.pg_attribute as a
  join pg_catalog.pg_class as c on c.oid = a.attrelid
  where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'recall\_%'
    and a.attname in ('user_id', 'body', 'text_key') and a.attstattarget is distinct from 0;
  if v_got is not null then
    v_wrong := v_wrong || format('statistics about persons or texts: %s', v_got);
  end if;

  -- Otherwise Realtime leaves them out of long texts.
  v_checks := v_checks + 1;
  if (
    select count(*) from pg_catalog.pg_attribute as a
    where a.attrelid = 'public.recall_entries'::regclass and a.attname in ('body', 'text_key') and a.attstorage = 'm'
  ) <> 2 then
    v_wrong := v_wrong || 'body or text_key are not kept in the row'::text;
  end if;

  raise exception 'ROLLED BACK. % checks, wrong: %', v_checks, coalesce(nullif(array_to_string(v_wrong, E'\n'), ''), 'none');
end;
$check$;
