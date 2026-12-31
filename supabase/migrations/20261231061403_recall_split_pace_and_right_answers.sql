-- Writing down an exam together: what is left to settle before the first room opens.
--
-- Taking cards apart counts for the pace of a person and is never refused, no more than ten
-- cards come together, and with more than five answers the right one is not left out of the
-- question. See "Writing down an exam together" in docs/modernisation.md.

set local lock_timeout = '3s';

-- As `body`: next to a long text it would be stored elsewhere, and Realtime leaves out what is.
alter table public.recall_entries alter column text_key set storage main;

comment on column private.recall_pace.paid_until is
  'Every text, confirmation and vote moves it on by two seconds, from now at the earliest. So does every text that changes its card when cards are put together, and every change when they are taken apart.';

create or replace function private.pace_recall_changes()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  -- Only split_recall_card says so, while it works.
  v_is_split constant boolean := current_setting('private.recall_card_is_split', true) is not distinct from 'on';
  v_paid_until timestamptz;
begin
  -- Taking back is always possible. It needs something to take back, which has counted.
  -- Hiding changes no number, and SQL by hand has no user. Taking cards apart counts with
  -- every change: a card takes along those put to it, so the same texts can move many times.
  if v_user_id is null
    or (tg_op = 'UPDATE' and not v_is_split and new.confirmed_by + new.votes <= old.confirmed_by + old.votes)
  then
    return null;
  end if;
  -- 120 at once, then one every two seconds. If all of it is taken back again as well,
  -- that is 36,000 messages in a room of 150 people, then 9,000 a minute. Realtime
  -- allows 150,000 a minute.
  insert into private.recall_pace as p (user_id, paid_until)
  values (v_user_id, now() + interval '2 seconds')
  on conflict (user_id) do update set paid_until = greatest(p.paid_until, now()) + interval '2 seconds'
  returning p.paid_until into v_paid_until;
  -- Taking apart is not refused: anybody can undo what does not belong together. Whoever does
  -- much of it waits before they add, confirm, vote or put cards together again.
  if v_paid_until > now() + interval '4 minutes' and not v_is_split then
    -- The API answers 429. The change is undone and does not count.
    raise exception 'recall: too many changes of one person' using errcode = 'PT429';
  end if;
  return null;
end;
$function$;

create or replace function private.merge_recall_cards(p_card_id uuid, p_into_card_id uuid)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_room_id constant uuid := (select c.room_id from public.recall_cards as c where c.id = p_card_id);
  v_card_id uuid;
  v_shown_on uuid;
  v_price interval;
  v_paid_until timestamptz;
begin
  perform private.lock_recall_room(v_room_id);
  if not exists (
    select 1 from public.recall_cards as c where c.id = p_into_card_id and c.room_id = v_room_id
  ) then
    raise exception 'merge_recall_cards: both cards have to be in the same room' using errcode = '22023';
  end if;
  v_card_id := private.recall_shown_on(p_card_id);
  v_shown_on := private.recall_shown_on(p_into_card_id);
  -- Together already: sent twice, or somebody else was faster, maybe the other way round.
  if v_card_id = v_shown_on then
    return null;
  end if;
  if not private.recall_texts_fit(array[v_card_id, v_shown_on]) then
    raise exception 'merge_recall_cards: too many texts to put these cards together' using errcode = '22023';
  end if;
  -- Taken off one by one, the cards of a long chain move the same texts again and again.
  if (
    select count(*) from unnest(array[v_card_id, v_shown_on]) as t (id), private.recall_cards_together(t.id)
  ) > 10 then
    raise exception 'merge_recall_cards: no more than 10 cards can be put together' using errcode = '22023';
  end if;
  update public.recall_cards as c set merged_into = p_into_card_id where c.id = v_card_id;

  -- Realtime tells everybody of each entry that changes its place, so each counts for the
  -- pace of this person, as in pace_recall_changes. Before the work, or somebody could have
  -- it done again and again for nothing. A card without any text counts as well: when it is
  -- taken off, everybody is told of the other one, and somebody else may do that.
  select greatest(count(*), 1) * interval '2 seconds' into v_price
  from private.recall_places(v_shown_on) as p join public.recall_entries as e on e.id = p.entry_id
  where (e.shown_on, e.same_as) is distinct from (v_shown_on, p.same_as);
  insert into private.recall_pace as p (user_id, paid_until)
  values (auth.uid(), now() + v_price)
  on conflict (user_id) do update set paid_until = greatest(p.paid_until, now()) + v_price
  returning p.paid_until into v_paid_until;
  if v_paid_until > now() + interval '4 minutes' then
    raise exception 'recall: too many changes of one person' using errcode = 'PT429';
  end if;

  perform private.place_recall_entries(v_shown_on);
  return v_card_id;
end;
$function$;

create or replace function private.split_recall_card(p_card_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_shown_on uuid;
begin
  perform private.lock_recall_room((select c.room_id from public.recall_cards as c where c.id = p_card_id));
  v_shown_on := private.recall_shown_on(p_card_id);
  update public.recall_cards as c set merged_into = null where c.id = p_card_id and c.merged_into is not null;
  if found then
    -- Every change counts for the pace of this person, and none is refused.
    perform set_config('private.recall_card_is_split', 'on', true);
    perform private.place_recall_entries(p_card_id);
    perform private.place_recall_entries(v_shown_on);
    -- Both cards wait anew before they become a question, see recall_card_as_question. On the
    -- one taken off all texts have just changed, on the other one maybe none: one is enough.
    update public.recall_entries as e set updated_at = clock_timestamp()
    where e.id = (select x.id from public.recall_entries as x where x.shown_on = v_shown_on and x.body is not null limit 1);
    perform set_config('private.recall_card_is_split', 'off', true);
  end if;
end;
$function$;

create or replace function private.recall_card_as_question(p_card_id uuid)
returns table (wording text, options text[], solution text, exam_number integer)
language sql
stable
set search_path = ''
as $function$
  with texts as (
    -- What a page shows on the card, see recall_entries.shown_on.
    select e.id, e.kind, e.body, e.confirmed_by, e.votes, e.created_at
    from public.recall_entries as e
    where e.shown_on = p_card_id and e.same_as is null and e.body is not null
  ),
  all_answers as (
    select t.id, t.body, t.votes > 0 and t.votes = max(t.votes) over () as is_right,
      -- Two people stand behind it: two confirm it, two vote for it, or one confirms it and
      -- another one votes for it. Deleted accounts are one person here, nobody can tell more.
      greatest(t.confirmed_by, t.votes) > 1 or (
        select count(*) from (
          select c.user_id from public.recall_entries as s
          join public.recall_confirmations as c on c.entry_id = s.id
          where s.shown_on = p_card_id and (s.id = t.id or s.same_as = t.id) and c.confirmed
          union
          select v.user_id from public.recall_entries as s
          join public.recall_votes as v on v.card_id = s.card_id and v.entry_id = s.id
          where s.shown_on = p_card_id and (s.id = t.id or s.same_as = t.id)
        ) as people
      ) > 1 as is_backed
    from texts as t where t.kind = 'answer'
  ),
  answers as (
    select a.body, a.is_right,
      -- By their random id. What people remember first is often the right answer, and in the
      -- order of writing that would be A too often.
      chr(64 + (row_number() over (order by a.id))::integer) as letter
    from all_answers as a
    -- More than five: one is there in two wordings, or belongs to another question. If that
    -- leaves exactly five with somebody else behind them, it is those, unless one with the
    -- most votes would be missing. Otherwise people have to sort it out on the card.
    where (select count(*) from all_answers) <= 5
      or a.is_backed and (
        select count(*) filter (where o.is_backed) = 5 and bool_and(o.is_backed or not o.is_right)
        from all_answers as o
      )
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
    -- have been put together: people can still fill the gap, or take them apart, which starts
    -- the time anew for both.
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
  'The question a card becomes, or no row while it is not ready: in an open room, the wording confirmed by somebody else, at least two answers but no more than five that count, none left out that has the most votes, and unchanged for a day, or for a week if there are fewer than five answers, no clear solution, or cards put to it.';

create or replace function private.take_over_recall_cards()
returns integer
language plpgsql
set search_path = ''
as $function$
declare
  v_card_id uuid;
  v_question_id uuid;
  v_taken integer := 0;
  v_error text;
begin
  for v_card_id in
    select d.id from (
      select c.id from public.recall_cards as c
      -- Not one that has been put to another: it shows no text itself.
      where c.taken_over_at is null and c.merged_into is null
        and exists (select 1 from private.recall_card_as_question(c.id))
      -- Whoever writes on one of them waits until the end of the run. The others come an hour
      -- later. Drawn, so that some that fail every time do not keep others from their turn.
      order by random() limit 100
    ) as d
    -- Two runs at once lock them in the same order, or each would wait for the other.
    order by d.id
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
      v_error := format('card %s failed: %s (%s)', v_card_id, sqlerrm, sqlstate);
      raise warning 'take_over_recall_cards: %', v_error;
    end;
  end loop;
  -- Nothing is undone by this, and pg_cron shows the run as failed.
  if v_taken = 0 and v_error is not null then
    raise exception 'take_over_recall_cards: nothing taken over, the last %', v_error;
  end if;
  return v_taken;
end;
$function$;
comment on function private.take_over_recall_cards() is
  'Makes a question of every card that is ready, up to 100 at once, and returns how many. Fails if there are some and none of them works. A pg_cron job calls it every hour.';
