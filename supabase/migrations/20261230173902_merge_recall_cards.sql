-- Writing down an exam together: two cards about the same question are put together, and
-- taken apart again.
--
-- Nothing moves and nothing is lost: a card remembers which one it has been put to, and
-- every text, confirmation and vote stays with the card it was made on. What a page shows
-- is worked out from that anew each time, so taking apart brings back what was there. See
-- "Writing down an exam together" in docs/modernisation.md.

set local lock_timeout = '3s';

alter table public.recall_cards
  add column merged_into uuid,
  add constraint recall_cards_merged_into_fkey foreign key (merged_into, room_id)
    references public.recall_cards (id, room_id),
  add constraint recall_cards_merged_into_check check (merged_into <> id);
create index recall_cards_merged_into_idx on public.recall_cards (merged_into, room_id);
comment on column public.recall_cards.merged_into is
  'The card this one has been put to, because both are about the same question. That one can have been put to another in turn. Null: it stands for itself.';

-- All three are worked out by the functions below. No foreign keys: a second one to
-- recall_cards would make the API refuse to embed one of the tables in the other.
alter table public.recall_entries
  add column shown_on uuid,
  add column same_as uuid,
  add column text_key text;
update public.recall_entries set shown_on = card_id, text_key = md5(private.recall_text_key(body))
  where shown_on is null;
alter table public.recall_entries
  alter column shown_on set not null,
  add constraint recall_entries_text_key_check check ((text_key is null) = (body is null));
create index recall_entries_shown_on_idx on public.recall_entries (shown_on);
create index recall_entries_same_as_idx on public.recall_entries (same_as);
-- Takes the place of recall_entries_same_text_key, which works the key out again whenever a
-- text is written anew, up to 0.15 s for one made for that. Only the owner may drop that one.
create unique index recall_entries_text_key on public.recall_entries (card_id, kind, text_key);
comment on column public.recall_entries.card_id is 'The card it was written on. Never changes.';
comment on column public.recall_entries.shown_on is
  'The card a page shows it on: its own, or the one its card has been put to in the end. A text that has been taken back stays where it was.';
comment on column public.recall_entries.same_as is
  'The entry that already shows this text, when cards that have been put together both have it. A page leaves out an entry that has this.';
comment on column public.recall_entries.text_key is
  'What decides whether two texts are the same, see private.recall_text_key. Stored, because working it out can take long and others wait meanwhile. Empty whenever the text is: it would let people guess a hidden one.';
comment on column public.recall_entries.confirmed_by is
  'How many people say it was there, the one who typed it included. From 2 on somebody else has confirmed it. Counts those of the entries that are the same_as this one, too, and everybody once.';
comment on column public.recall_entries.votes is
  'How many people take this answer for the right one, counted as confirmed_by.';
comment on function private.recall_text_key(text) is
  'Two texts with the same key are the same text. Too strict only shows one twice, too loose would lose one: signs that can carry a meaning (< > + - / %) stay. Whoever changes it rebuilds the index recall_entries_same_text_key while there is one, and writes anew recall_entries.text_key and recall_hidden_texts.text_key (set body = body) in the same migration. Check the length first: normalize() takes quadratic time.';

-- Which card the texts of this one are shown on.
create function private.recall_shown_on(p_card_id uuid)
returns uuid
language sql
stable
set search_path = ''
as $function$
  with recursive up as (
    select c.id, c.merged_into from public.recall_cards as c where c.id = p_card_id
    union
    select c.id, c.merged_into from up join public.recall_cards as c on c.id = up.merged_into
  )
  select up.id from up where up.merged_into is null;
$function$;

-- Whoever changes something on a card has it to themselves until the commit, together with
-- all cards it has been put together with. The lock on the room is shared by all who write
-- and keeps out only those who put cards together, see lock_recall_room.
create function private.lock_recall_cards(p_card_id uuid)
returns void
language plpgsql
set search_path = ''
as $function$
begin
  perform pg_advisory_xact_lock_shared(hashtextextended('recall_rooms/' || c.room_id, 0))
  from public.recall_cards as c where c.id = p_card_id;
  perform 1 from public.recall_cards as c where c.id = private.recall_shown_on(p_card_id) for no key update;
end;
$function$;

-- Whoever puts cards together or takes them apart has the whole room to themselves. Not a
-- lock on its row: all who write would share that one and overtake whoever waits for it.
create function private.lock_recall_room(p_room_id uuid)
returns void
language plpgsql
set search_path = ''
as $function$
begin
  -- Before, so that nobody else can stop a room, and after the wait, as in lock_recall_card.
  perform private.check_recall_room(p_room_id);
  perform pg_advisory_xact_lock(hashtextextended('recall_rooms/' || p_room_id, 0));
  perform private.check_recall_room(p_room_id);
end;
$function$;

create or replace function private.lock_recall_card(p_card_id uuid)
returns uuid
language plpgsql
set search_path = ''
as $function$
declare
  v_room_id constant uuid := (select c.room_id from public.recall_cards as c where c.id = p_card_id);
begin
  perform private.lock_recall_cards(p_card_id);
  -- After the wait: the room may have been closed meanwhile.
  perform private.check_recall_room(v_room_id);
  return v_room_id;
end;
$function$;

-- An entry and all others with its text on the cards put together, hidden ones as well. None
-- for one that has been taken back: it does not move with its card, see recall_places.
create function private.recall_same_texts(p_entry_id uuid)
returns setof uuid
language sql
stable
rows 2
set search_path = ''
as $function$
  select x.id from public.recall_entries as e
  join public.recall_entries as x
    on x.shown_on = e.shown_on and coalesce(x.same_as, x.id) = coalesce(e.same_as, e.id)
  where e.id = p_entry_id
    and (e.body is not null or exists (select 1 from public.recall_hidden_texts as h where h.entry_id = e.id));
$function$;

-- p_card_id is the card the text is shown on. Without p_entry_id: all texts of that card.
create or replace function private.count_recall_entry(p_card_id uuid, p_entry_id uuid)
returns void
language sql
set search_path = ''
as $function$
  update public.recall_entries as e
  set confirmed_by = n.confirmed_by, votes = n.votes, updated_at = clock_timestamp(),
    body = case when n.confirmed_by + n.votes > 0 then e.body end,
    text_key = case when n.confirmed_by + n.votes > 0 then e.text_key end
  from (
    -- What stands behind the entry itself, and behind those that leave showing the text to
    -- it. Everybody once: a person on two cards, too. A deleted account counts by its row.
    -- While cards are taken apart, some of those are on the other one already: shown_on.
    select x.id,
      (select count(distinct coalesce(c.user_id, c.id))::integer
        from public.recall_entries as s join public.recall_confirmations as c on c.entry_id = s.id
        where s.shown_on = p_card_id and (s.id = x.id or s.same_as = x.id) and c.confirmed) as confirmed_by,
      (select count(distinct coalesce(v.user_id, v.id))::integer
        from public.recall_entries as s
        join public.recall_votes as v on v.card_id = s.card_id and v.entry_id = s.id
        where s.shown_on = p_card_id and (s.id = x.id or s.same_as = x.id)) as votes
    from public.recall_entries as x
    where x.shown_on = p_card_id
      and (p_entry_id is null or x.id in (select private.recall_same_texts(p_entry_id)))
  ) as n
  where e.id = n.id and (e.confirmed_by, e.votes) is distinct from (n.confirmed_by, n.votes);
  -- A hidden text that everybody has taken back is gone for good, as any other. Everybody on
  -- all cards put together: until then it keeps the text on the others hidden.
  delete from public.recall_hidden_texts as h using public.recall_entries as e
  where e.id = h.entry_id and e.shown_on = p_card_id and e.confirmed_by + e.votes = 0
    and not exists (
      select 1 from public.recall_entries as x where x.id = e.same_as and x.confirmed_by + x.votes > 0
    );
$function$;

create or replace function private.add_recall_entry(p_card_id uuid, p_kind text, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_body text;
  v_key text;
  v_room_id uuid;
  v_shown_on uuid;
  v_entry_id uuid;
  v_is_new boolean;
begin
  -- Nobody else gets as far as working on the text, which takes time. lock_recall_card
  -- asks again: the room may be closed while it waits.
  perform private.check_recall_room((select c.room_id from public.recall_cards as c where c.id = p_card_id));
  -- Without the characters that turn the direction of writing: they could make a text
  -- look like another one. Nothing has checked the length yet, and this is quick for any.
  v_body := btrim(
    translate(p_body, E'\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069', ''),
    E' \t\r\n' || chr(160)
  );
  -- The length first, by itself and before the lock: see recall_text_key.
  if not coalesce(
    case p_kind
      when 'topic' then length(v_body) <= 200
      when 'question' then length(v_body) <= 2000
      when 'answer' then length(v_body) <= 2000
      when 'number' then v_body ~ '^[1-9][0-9]{0,2}$'
    end, false)
  then
    raise exception 'add_recall_entry: needs a topic (200 characters), a question or answer (2000), or a number up to 999'
      using errcode = '22023';
  end if;
  v_key := private.recall_text_key(v_body);
  if v_key = '' then
    raise exception 'add_recall_entry: the text says nothing' using errcode = '22023';
  end if;
  v_key := md5(v_key);

  v_room_id := private.lock_recall_card(p_card_id);
  v_shown_on := private.recall_shown_on(p_card_id);
  -- Typed again it stays hidden. So there is never a second one when it is shown again.
  if exists (
    select 1 from public.recall_hidden_texts as h
    join public.recall_entries as e on e.id = h.entry_id
    where e.shown_on = v_shown_on and e.kind = p_kind and h.text_key = v_key
  ) then
    raise exception 'add_recall_entry: an admin has hidden this text' using errcode = '23505';
  end if;
  select coalesce(e.same_as, e.id) into v_entry_id from public.recall_entries as e
  where e.shown_on = v_shown_on and e.kind = p_kind and e.text_key = v_key
  limit 1;
  v_is_new := not found;
  if v_is_new then
    -- 120 questions with everything there is to say about them are about 1000 texts.
    -- What somebody has taken back counts as well.
    if (
      select count(*) from public.recall_confirmations as c
      join public.recall_entries as e on e.id = c.entry_id
      where c.user_id = v_user_id and c.is_author and e.room_id = v_room_id
    ) >= 2000 then
      raise exception 'add_recall_entry: too many texts of one person in this room' using errcode = '22023';
    end if;
    insert into public.recall_entries (room_id, card_id, shown_on, kind, body, text_key)
    values (
      v_room_id,
      -- What is written on a card that has been put to another goes with it when it is taken
      -- off, unless that would become too much. Nobody is turned away for that.
      case when private.recall_texts_fit(array[v_shown_on]) then p_card_id else v_shown_on end,
      v_shown_on, p_kind, v_body, v_key
    )
    returning id into v_entry_id;
  end if;

  insert into public.recall_confirmations (entry_id, user_id, is_author)
  values (v_entry_id, v_user_id, v_is_new)
  on conflict (entry_id, user_id) do update set confirmed = true;
  perform private.count_recall_entry(v_shown_on, v_entry_id);
  return v_entry_id;
end;
$function$;

create or replace function private.confirm_recall_entry(p_entry_id uuid, p_confirm boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_card_id constant uuid := (select e.card_id from public.recall_entries as e where e.id = p_entry_id);
begin
  if p_confirm then
    perform private.lock_recall_card(v_card_id);
    if not exists (select 1 from public.recall_entries as e where e.id = p_entry_id and e.body is not null) then
      raise exception 'confirm_recall_entry: this text has been taken back' using errcode = '22023';
    end if;
    insert into public.recall_confirmations (entry_id, user_id, is_author) values (p_entry_id, v_user_id, false)
    on conflict (entry_id, user_id) do update set confirmed = true;
  elsif not p_confirm then
    perform private.lock_recall_cards(v_card_id);
    -- On every card the text is on, or it would still count.
    update public.recall_confirmations as c set confirmed = false
    where c.entry_id in (select private.recall_same_texts(p_entry_id)) and c.user_id = v_user_id;
    -- What was not there cannot be the right answer either.
    delete from public.recall_votes as v
    where v.entry_id in (select private.recall_same_texts(p_entry_id)) and v.user_id = v_user_id;
  else
    raise exception 'confirm_recall_entry: needs true or false' using errcode = '22023';
  end if;
  perform private.count_recall_entry(private.recall_shown_on(v_card_id), p_entry_id);
end;
$function$;

create or replace function private.vote_recall_entry(p_entry_id uuid, p_vote boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_card_id constant uuid := (select e.card_id from public.recall_entries as e where e.id = p_entry_id);
begin
  if p_vote then
    perform private.lock_recall_card(v_card_id);
    if not exists (
      select 1 from public.recall_entries as e where e.id = p_entry_id and e.kind = 'answer' and e.body is not null
    ) then
      raise exception 'vote_recall_entry: not an answer, or taken back' using errcode = '22023';
    end if;
    -- One vote for all cards put together. Whoever had voted on two of them before
    -- counts for both answers until then.
    delete from public.recall_votes as v using public.recall_entries as e
    where e.id = v.entry_id and e.shown_on = private.recall_shown_on(v_card_id)
      and v.user_id = v_user_id and v.entry_id <> p_entry_id;
    insert into public.recall_votes (card_id, entry_id, user_id) values (v_card_id, p_entry_id, v_user_id)
    on conflict (card_id, user_id) do nothing;
    perform private.count_recall_entry(private.recall_shown_on(v_card_id), null);
  elsif not p_vote then
    perform private.lock_recall_cards(v_card_id);
    delete from public.recall_votes as v
    where v.entry_id in (select private.recall_same_texts(p_entry_id)) and v.user_id = v_user_id;
    perform private.count_recall_entry(private.recall_shown_on(v_card_id), p_entry_id);
  else
    raise exception 'vote_recall_entry: needs true or false' using errcode = '22023';
  end if;
end;
$function$;

create or replace function private.hide_recall_entry(p_entry_id uuid, p_hide boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_card_id uuid;
begin
  -- In a closed room as well.
  select e.card_id into v_card_id from public.recall_entries as e
  join public.recall_rooms as r on r.id = e.room_id
  join public.profiles as p on p.university_id = r.university_id
  where e.id = p_entry_id and p.id = auth.uid() and p.is_admin and p.is_email_verified;
  if v_card_id is null then
    raise exception 'hide_recall_entry: only for an admin of the university, and a text of one of its rooms'
      using errcode = '42501';
  end if;
  if p_hide is null then
    raise exception 'hide_recall_entry: needs true or false' using errcode = '22023';
  end if;
  perform private.lock_recall_cards(v_card_id);

  -- Hidden already, shown already, or taken back meanwhile: then there is nothing to do.
  -- On every card the text is on, or it would come back when they are taken apart.
  if p_hide then
    insert into public.recall_hidden_texts (entry_id, body)
    select e.id, e.body from public.recall_entries as e
    where e.id in (select private.recall_same_texts(p_entry_id)) and e.body is not null;
    update public.recall_entries as e set body = null, text_key = null, updated_at = clock_timestamp()
    where e.id in (select private.recall_same_texts(p_entry_id)) and e.body is not null;
  else
    with shown as (
      delete from public.recall_hidden_texts as h
      where h.entry_id in (select private.recall_same_texts(p_entry_id))
      returning h.entry_id, h.body, h.text_key
    )
    update public.recall_entries as e set body = shown.body, text_key = shown.text_key, updated_at = clock_timestamp()
    -- What everybody has taken back meanwhile stays empty.
    from shown where e.id = shown.entry_id and e.confirmed_by + e.votes > 0;
  end if;
end;
$function$;

-- Whether so much may move from one card to another at once, while the whole room waits.
-- A question has about ten texts.
create function private.recall_texts_fit(p_shown_on uuid[])
returns boolean
language sql
stable
set search_path = ''
as $function$
  select count(*) <= 100 and coalesce(sum(length(e.body)), 0) <= 20000
  from public.recall_entries as e where e.shown_on = any (p_shown_on) and e.confirmed_by + e.votes > 0;
$function$;

-- What the card shows: everything that has been written on it and on those put to it, and
-- of a text that is on several of them only one entry. Not what has been taken back: that
-- never comes back, so there is no need to tell anybody that it moves.
create function private.recall_places(p_card_id uuid)
returns table (entry_id uuid, same_as uuid)
language sql
stable
set search_path = ''
as $function$
  with recursive together as (
    select p_card_id as id
    union
    select c.id from together join public.recall_cards as c on c.merged_into = together.id
  )
  select e.id, nullif(e.id_shown, e.id)
  from (
    select e.id, first_value(e.id) over (
      partition by e.kind, coalesce(e.text_key, h.text_key)
      -- Hidden on one card is hidden on all. Otherwise the text on the card itself, then the older one.
      order by h.entry_id is null, e.card_id <> p_card_id, e.created_at, e.id
    ) as id_shown
    from public.recall_entries as e
    left join public.recall_hidden_texts as h on h.entry_id = e.id
    where e.card_id in (select together.id from together) and coalesce(e.text_key, h.text_key) is not null
  ) as e;
$function$;

create function private.place_recall_entries(p_card_id uuid)
returns void
language sql
set search_path = ''
as $function$
  update public.recall_entries as e
  set shown_on = p_card_id, same_as = p.same_as, updated_at = clock_timestamp()
  from private.recall_places(p_card_id) as p
  where e.id = p.entry_id and (e.shown_on, e.same_as) is distinct from (p_card_id, p.same_as);
  select private.count_recall_entry(p_card_id, null);
$function$;

create function private.merge_recall_cards(p_card_id uuid, p_into_card_id uuid)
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
  update public.recall_cards as c set merged_into = p_into_card_id where c.id = v_card_id;

  -- Realtime tells everybody of each entry that changes its place, so each counts for the
  -- pace of this person, as in pace_recall_changes. Taking apart changes the same ones back,
  -- for free. Before the work, or somebody could have it done again and again for nothing.
  select count(*) * interval '2 seconds' into v_price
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

create function private.split_recall_card(p_card_id uuid)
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
    perform private.place_recall_entries(p_card_id);
    perform private.place_recall_entries(v_shown_on);
  end if;
end;
$function$;

create function api.merge_recall_cards(p_card_id uuid, p_into_card_id uuid)
returns uuid language sql set search_path = ''
as $function$ select private.merge_recall_cards(p_card_id, p_into_card_id); $function$;
comment on function api.merge_recall_cards(uuid, uuid) is
  'Puts a card to another one about the same question: everything on it is shown there from now on, and a text that is on both once. Returns the card to take off again to undo it (split_recall_card), or null if they were together already.';

create function api.split_recall_card(p_card_id uuid)
returns void language sql set search_path = ''
as $function$ select private.split_recall_card(p_card_id); $function$;
comment on function api.split_recall_card(uuid) is
  'Takes a card off the one it has been put to, with everything that was written on it and on those put to it.';

revoke execute on function
  private.recall_shown_on(uuid),
  private.lock_recall_cards(uuid),
  private.lock_recall_room(uuid),
  private.recall_same_texts(uuid),
  private.recall_texts_fit(uuid[]),
  private.recall_places(uuid),
  private.place_recall_entries(uuid),
  private.merge_recall_cards(uuid, uuid),
  private.split_recall_card(uuid),
  api.merge_recall_cards(uuid, uuid),
  api.split_recall_card(uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  private.merge_recall_cards(uuid, uuid),
  private.split_recall_card(uuid),
  api.merge_recall_cards(uuid, uuid),
  api.split_recall_card(uuid)
  to authenticated;
