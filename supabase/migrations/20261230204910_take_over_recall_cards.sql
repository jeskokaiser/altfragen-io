-- Writing down an exam together: what several people remember of a question becomes a
-- question of the university by itself, in the question set, semester and year of the room.
--
-- It happens once and copies the card as it is then. The question has no owner, so nobody
-- learns who wrote it. What is not confirmed stays in the room. See "Writing down an exam
-- together" in docs/modernisation.md.

set local lock_timeout = '3s';

alter table public.recall_cards
  add column taken_over_at timestamptz,
  add column question_id uuid,
  add constraint recall_cards_question_id_fkey foreign key (question_id)
    references public.questions (id) on delete set null,
  add constraint recall_cards_question_id_check check (question_id is null or taken_over_at is not null);
create index recall_cards_question_id_idx on public.recall_cards (question_id);
comment on column public.recall_cards.taken_over_at is
  'When it became a question of the university, by itself or together with the cards it was put together with. That happens once: what is written on it later does not reach the question, and taken apart it does not become another one.';
comment on column public.recall_cards.question_id is
  'The question it became. Null again once that is deleted, and it does not come back.';

-- A card and all that have been put to it, also by way of another one.
create function private.recall_cards_together(p_card_id uuid)
returns setof uuid
language sql
stable
rows 2
set search_path = ''
as $function$
  with recursive together as (
    select p_card_id as id
    union
    select c.id from together join public.recall_cards as c on c.merged_into = together.id
  )
  select together.id from together;
$function$;

create function private.recall_card_as_question(p_card_id uuid)
returns table (wording text, options text[], solution text, exam_number integer)
language sql
stable
set search_path = ''
as $function$
  with texts as (
    -- What a page shows on the card, see recall_entries.shown_on.
    select e.id, e.kind, e.body, e.confirmed_by, e.votes, e.created_at,
      greatest(e.confirmed_by, e.votes) > 1 as is_backed
    from public.recall_entries as e
    where e.shown_on = p_card_id and e.same_as is null and e.body is not null
  ),
  answers as (
    select a.body, a.is_right,
      -- By their random id. What people remember first is often the right answer, and in the
      -- order of writing that would be A too often.
      chr(64 + (row_number() over (order by a.id))::integer) as letter
    from (
      select t.id, t.body, t.is_backed, count(*) over () as of_all,
        count(*) filter (where t.is_backed) over () as backed,
        t.votes > 0 and t.votes = max(t.votes) over () as is_right
      from texts as t where t.kind = 'answer'
    ) as a
    -- More than five: one is there in two wordings, or belongs to another question. If that
    -- leaves exactly five with somebody else behind them, it is those. Otherwise people have
    -- to sort it out on the card.
    where a.of_all <= 5 or (a.is_backed and a.backed = 5)
  ),
  choice as (
    select array_agg(a.body order by a.letter) as options,
      coalesce(string_agg(a.letter, '/' order by a.letter) filter (where a.is_right), '') as letters
    from answers as a
  )
  select q.body, o.options,
    -- "B/D?" if as many people say B as D, as some uploads write it.
    o.letters || case when length(o.letters) > 1 then '?' else '' end,
    (
      select t.body::integer from texts as t where t.kind = 'number'
      order by t.confirmed_by desc, t.created_at, t.id limit 1
    )
  from public.recall_cards as c
  join public.recall_rooms as r on r.id = c.room_id
  cross join choice as o
  cross join (
    -- The one the page shows first.
    select t.body, t.confirmed_by from texts as t where t.kind = 'question'
    order by t.confirmed_by desc, t.created_at, t.id limit 1
  ) as q
  where c.id = p_card_id
    -- An admin closes a room by moving this, and stops it that way.
    and r.opens_at <= now()
    and q.confirmed_by > 1
    and cardinality(o.options) > 1
    -- Nobody has changed anything for a day. For a week if something is missing, or if cards
    -- have been put together: people can still fill the gap, or take them apart.
    and (select max(e.updated_at) from public.recall_entries as e where e.shown_on = p_card_id)
      < now() - case
        when cardinality(o.options) = 5 and length(o.letters) = 1
          and not exists (select 1 from public.recall_cards as t where t.merged_into = p_card_id)
        then interval '1 day' else interval '7 days' end
    -- Neither the card nor one that has been put to it is a question already.
    and not exists (
      select 1 from public.recall_cards as t
      where t.id in (select private.recall_cards_together(p_card_id)) and t.taken_over_at is not null
    );
$function$;
comment on function private.recall_card_as_question(uuid) is
  'The question a card becomes, or no row while it is not ready: in an open room, the wording confirmed by somebody else, at least two answers but no more than five that count, and unchanged for a day, or for a week if there are fewer than five answers, no clear solution, or cards put to it.';

create function private.take_over_recall_cards()
returns integer
language plpgsql
set search_path = ''
as $function$
declare
  v_card_id uuid;
  v_question_id uuid;
  v_taken integer := 0;
begin
  for v_card_id in
    select c.id from public.recall_cards as c
    -- Not one that has been put to another: it shows no text itself.
    where c.taken_over_at is null and c.merged_into is null
      and exists (select 1 from private.recall_card_as_question(c.id))
  loop
    -- One that fails does not keep the others.
    begin
      perform private.lock_recall_cards(v_card_id);
      -- Everything is read again after the wait: somebody may have changed the card.
      insert into public.questions (
        visibility, university_id, exam_name, exam_semester, exam_year, question_exam_number, question,
        option_a, option_b, option_c, option_d, option_e,
        correct_answer, is_unclear, marked_unclear_at, subject, comment, filename
      )
      select 'university', r.university_id, r.exam_name, r.exam_semester, r.exam_year, q.exam_number, q.wording,
        q.options[1], q.options[2], coalesce(q.options[3], ''), coalesce(q.options[4], ''), coalesce(q.options[5], ''),
        q.solution, length(q.solution) <> 1, case when length(q.solution) <> 1 then now() end,
        '', '', 'Gedächtnisprotokoll'
      from public.recall_cards as c
      join public.recall_rooms as r on r.id = c.room_id
      cross join private.recall_card_as_question(c.id) as q
      where c.id = v_card_id
      returning id into v_question_id;
      if found then
        -- All of them, or somebody could make more questions of one text: put it to another
        -- card, wait, take it off, and so on.
        update public.recall_cards as c set taken_over_at = now(), question_id = v_question_id
        where c.id in (select private.recall_cards_together(v_card_id));
        v_taken := v_taken + 1;
      end if;
    exception when others then
      raise warning 'take_over_recall_cards: card % failed: % (%)', v_card_id, sqlerrm, sqlstate;
    end;
  end loop;
  return v_taken;
end;
$function$;
comment on function private.take_over_recall_cards() is
  'Makes a question of every card that is ready and returns how many. A pg_cron job calls it every hour.';

revoke execute on function
  private.recall_cards_together(uuid),
  private.recall_card_as_question(uuid),
  private.take_over_recall_cards()
  from public, anon, authenticated, service_role;

-- It stays inside this database, so it does no harm in one built from these files.
select cron.schedule('Take over recall cards', '25 * * * *', 'select private.take_over_recall_cards()');
