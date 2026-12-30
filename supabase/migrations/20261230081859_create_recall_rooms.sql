-- After an exam, everybody who sat it writes down together what they remember. This
-- is the database for it: room, card (one question), entry, confirmation, vote. No
-- page uses it yet, and without a room nobody sees anything.
-- See "Writing down an exam together" in docs/modernisation.md.
--
-- Nobody overwrites the text of somebody else: people add, confirm and vote. Rooms,
-- cards and entries are for every member of the university to read, so nothing in
-- them says who wrote it. That is only in confirmations and votes, where everybody
-- reads no rows but their own. All writing goes through the functions below.

set local lock_timeout = '3s';

create table public.recall_rooms (
  id uuid not null,
  university_id uuid not null,
  exam_name text not null,
  exam_semester text not null,
  exam_year text not null,
  opens_at timestamptz not null,
  created_at timestamptz not null default now(),
  constraint recall_rooms_pkey primary key (id),
  constraint recall_rooms_university_id_fkey foreign key (university_id)
    references public.universities (id),
  constraint recall_rooms_exam_name_check check (exam_name = btrim(exam_name) and length(exam_name) between 1 and 200),
  constraint recall_rooms_exam_semester_check check (exam_semester in ('WS', 'SS')),
  constraint recall_rooms_exam_year_check check (exam_year ~ '^20[0-9]{2}$')
);
create unique index recall_rooms_one_per_exam_key
  on public.recall_rooms (university_id, lower(exam_name), exam_semester, exam_year);
comment on table public.recall_rooms is
  'Where the members of a university write down together what they remember of one exam. An admin of the university creates it.';
comment on column public.recall_rooms.exam_name is
  'Question set, semester and year are written as in `questions`: the winter term 2026/27 is WS and 2026.';
comment on column public.recall_rooms.opens_at is
  'When the last group has finished the exam. Nobody writes before.';

create table public.recall_cards (
  id uuid not null,
  room_id uuid not null,
  created_at timestamptz not null default now(),
  constraint recall_cards_pkey primary key (id),
  constraint recall_cards_room_id_key unique (room_id, id),
  constraint recall_cards_room_id_fkey foreign key (room_id)
    references public.recall_rooms (id) on delete cascade
);
comment on table public.recall_cards is
  'One question of the exam. All it says is in its entries; one without any text left is not shown.';
comment on column public.recall_cards.id is 'Made by the client, so that sending a card twice creates it once.';

create table public.recall_entries (
  id uuid not null default gen_random_uuid(),
  room_id uuid not null,
  card_id uuid not null,
  kind text not null,
  -- Not out of line: Realtime leaves such a text out when only the numbers next to it change.
  body text storage main,
  confirmed_by integer not null default 1,
  votes integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recall_entries_pkey primary key (id),
  constraint recall_entries_card_id_key unique (card_id, id),
  constraint recall_entries_card_fkey foreign key (room_id, card_id)
    references public.recall_cards (room_id, id) on delete cascade,
  constraint recall_entries_votes_check check (votes = 0 or kind = 'answer'),
  constraint recall_entries_backed_check check (body is null or confirmed_by + votes > 0)
);
comment on table public.recall_entries is
  'One text somebody remembers. Two different texts of a kind stand side by side; the same text again is a confirmation.';
comment on column public.recall_entries.kind is
  'topic: what the question was about. question: its wording. answer: one option, without a letter. number: its place in the exam, only a hint. The function that adds an entry knows the list.';
comment on column public.recall_entries.body is
  'Never changed, but emptied once nobody confirms it or votes for it any more: that is how a text is taken back.';
comment on column public.recall_entries.confirmed_by is
  'How many people say it was there, the one who typed it included. From 2 on somebody else has confirmed it.';
comment on column public.recall_entries.votes is 'How many people take this answer for the right one.';
comment on column public.recall_entries.updated_at is 'The newest state of an entry has the latest time.';

create table public.recall_confirmations (
  id uuid not null default gen_random_uuid(),
  entry_id uuid not null,
  user_id uuid,
  is_author boolean not null,
  confirmed boolean not null default true,
  created_at timestamptz not null default now(),
  constraint recall_confirmations_pkey primary key (id),
  constraint recall_confirmations_one_each_key unique (entry_id, user_id),
  constraint recall_confirmations_entry_id_fkey foreign key (entry_id)
    references public.recall_entries (id) on delete cascade,
  constraint recall_confirmations_user_id_fkey foreign key (user_id)
    references public.profiles (id) on delete set null
);
create index recall_confirmations_user_id_idx on public.recall_confirmations (user_id);
comment on table public.recall_confirmations is
  'Who says that a text was there, or has said so. Never publish it: nobody may learn who wrote what.';
comment on column public.recall_confirmations.user_id is 'Null once the account is deleted. The confirmation still counts.';
comment on column public.recall_confirmations.is_author is 'Whether this person typed the text first.';
comment on column public.recall_confirmations.confirmed is
  'False once it has been taken back. The row stays: its author remains the author, and the limit per person counts it.';

create table public.recall_votes (
  id uuid not null default gen_random_uuid(),
  card_id uuid not null,
  entry_id uuid not null,
  user_id uuid,
  voted_at timestamptz not null default now(),
  constraint recall_votes_pkey primary key (id),
  constraint recall_votes_one_each_key unique (card_id, user_id),
  constraint recall_votes_entry_fkey foreign key (card_id, entry_id)
    references public.recall_entries (card_id, id) on delete cascade,
  constraint recall_votes_user_id_fkey foreign key (user_id)
    references public.profiles (id) on delete set null
);
create index recall_votes_entry_idx on public.recall_votes (card_id, entry_id);
create index recall_votes_user_id_idx on public.recall_votes (user_id);
comment on table public.recall_votes is
  'Which answer somebody takes for the right one, one per card. Never publish it, as recall_confirmations.';
comment on column public.recall_votes.user_id is 'Null once the account is deleted. The vote still counts.';

alter table public.recall_rooms enable row level security;
alter table public.recall_cards enable row level security;
alter table public.recall_entries enable row level security;
alter table public.recall_confirmations enable row level security;
alter table public.recall_votes enable row level security;

create policy recall_rooms_select on public.recall_rooms
  for select to authenticated using (
    university_id = (
      select p.university_id from public.profiles as p where p.id = (select auth.uid()) and p.is_email_verified
    )
  );
-- These two ask `recall_rooms`, with its own rule.
create policy recall_cards_select on public.recall_cards
  for select to authenticated using (room_id in (select r.id from public.recall_rooms as r));
create policy recall_entries_select on public.recall_entries
  for select to authenticated using (room_id in (select r.id from public.recall_rooms as r));
create policy recall_confirmations_select on public.recall_confirmations
  for select to authenticated using (user_id = (select auth.uid()));
create policy recall_votes_select on public.recall_votes
  for select to authenticated using (user_id = (select auth.uid()));

-- `public` hands every new table to the API roles. The service role gets nothing
-- either, as long as nothing needs it.
revoke all on table public.recall_rooms, public.recall_cards, public.recall_entries,
  public.recall_confirmations, public.recall_votes from public, anon, authenticated, service_role;
grant select on table public.recall_rooms, public.recall_cards, public.recall_entries,
  public.recall_confirmations, public.recall_votes to authenticated;

create function private.recall_text_key(p_text text)
returns text
language plpgsql
immutable
parallel safe
set search_path = ''
as $function$
declare
  -- One letter or a Roman number, like IV or IIb. Two of them run together make a
  -- third, so what stands between them stays: I-II, "I, II", "I II" and III differ.
  c_code constant text := '(?:[[:alpha:]]|[ivx]+[a-d]?)';
  v_text text := lower(normalize(p_text, NFC));
begin
  -- Without invisible characters, and with one kind of dash, quote, micro and space.
  v_text := regexp_replace(v_text, '[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]', '', 'g');
  v_text := regexp_replace(v_text, '[\u2010-\u2015\u2212]', '-', 'g');
  v_text := regexp_replace(v_text, '[\u2018-\u201b\u2032]', '''', 'g');
  v_text := regexp_replace(v_text, '[\u201c-\u201f\u2033\u00ab\u00bb]', '"', 'g');
  v_text := replace(v_text, chr(181), chr(956));
  -- Marks around words count as a space. Not a point before a digit (.5), a colon
  -- between two (1:10), or a quote after one (5'-Ende).
  v_text := regexp_replace(v_text, '\.(?![0-9])|(?<![0-9]):|:(?![0-9])|(?<![0-9])[''"]|[!?()\[\]{}\u2026]', ' ', 'g');
  v_text := regexp_replace(v_text, '[\s\u00a0\u2000-\u200a\u202f]+', ' ', 'g');
  -- What stands between two codes, or between a code and a number, gets a sign of its own.
  v_text := regexp_replace(v_text, '(?<=[0-9]|\m' || c_code || ') ?[,;] ?(?=' || c_code || '\M)|(?<=\m' || c_code || ') ?[,;] ?(?=[0-9])', '|', 'g');
  v_text := regexp_replace(v_text, '(?<=\m' || c_code || ') ?- ?(?=' || c_code || '\M)', '|-|', 'g');
  v_text := regexp_replace(v_text, '(?<=\m' || c_code || ') (?=' || c_code || '\M)', '||', 'g');
  -- All other commas (not 1,5) and hyphens within words count as a space, and spaces
  -- count only between two digits.
  v_text := regexp_replace(v_text, ',(?![0-9])|;|(?<=[[:alpha:]])-(?=[[:alpha:]])', ' ', 'g');
  return regexp_replace(regexp_replace(v_text, ' +', ' ', 'g'), '(?<![0-9]) | (?![0-9])', '', 'g');
end;
$function$;
comment on function private.recall_text_key(text) is
  'Two texts with the same key are the same text. Too strict only shows one twice, too loose would lose one: signs that can carry a meaning (< > + - / %) stay. Whoever changes it rebuilds the index recall_entries_same_text_key in the same migration. Check the length first: normalize() takes quadratic time.';

create unique index recall_entries_same_text_key on public.recall_entries (card_id, kind, md5(private.recall_text_key(body)));
create index recall_entries_room_id_idx on public.recall_entries (room_id, card_id);

-- The functions in `private` are SECURITY DEFINER because no API role may write
-- these tables. RLS does not apply in there, so each one checks the caller. The
-- first three are only for the others: nobody else may call them.

create function private.check_recall_room(p_room_id uuid)
returns void
language plpgsql
set search_path = ''
as $function$
begin
  if not exists (
    select 1 from public.recall_rooms as r
    join public.profiles as p on p.university_id = r.university_id
    where r.id = p_room_id and r.opens_at <= now() and p.id = auth.uid() and p.is_email_verified
  ) then
    raise exception 'recall: nothing of this kind in an open room of this user''s university' using errcode = '42501';
  end if;
end;
$function$;

-- Whoever writes to a card has it to themselves until the commit. So the same text
-- cannot be added twice, and no confirmation or vote is left out of a count.
create function private.lock_recall_card(p_card_id uuid)
returns uuid
language plpgsql
set search_path = ''
as $function$
declare
  v_room_id uuid;
begin
  select c.room_id into v_room_id from public.recall_cards as c where c.id = p_card_id for no key update;
  -- After the wait: the room may have been closed meanwhile.
  perform private.check_recall_room(v_room_id);
  return v_room_id;
end;
$function$;

create function private.count_recall_entry(p_card_id uuid, p_entry_id uuid)
returns void
language sql
set search_path = ''
as $function$
  update public.recall_entries as e
  set confirmed_by = n.confirmed_by, votes = n.votes, updated_at = clock_timestamp(),
    body = case when n.confirmed_by + n.votes > 0 then e.body end
  from (
    select
      (select count(*)::integer from public.recall_confirmations as c
        where c.entry_id = p_entry_id and c.confirmed) as confirmed_by,
      (select count(*)::integer from public.recall_votes as v
        where v.card_id = p_card_id and v.entry_id = p_entry_id) as votes
  ) as n
  where e.id = p_entry_id and (e.confirmed_by, e.votes) is distinct from (n.confirmed_by, n.votes);
$function$;

create function private.save_recall_room(
  p_id uuid, p_exam_name text, p_exam_semester text, p_exam_year text, p_opens_at timestamptz
) returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_university_id uuid;
begin
  -- The lock lets a room that is sent twice at the same moment arrive one by one.
  select p.university_id into v_university_id from public.profiles as p
  where p.id = auth.uid() and p.is_admin and p.is_email_verified
  for no key update;
  if v_university_id is null then
    raise exception 'save_recall_room: only for an admin of a university' using errcode = '42501';
  end if;
  insert into public.recall_rooms as r (id, university_id, exam_name, exam_semester, exam_year, opens_at)
  values (p_id, v_university_id, btrim(p_exam_name), p_exam_semester, p_exam_year, p_opens_at)
  on conflict (id) do update
  set exam_name = excluded.exam_name, exam_semester = excluded.exam_semester, exam_year = excluded.exam_year,
    opens_at = excluded.opens_at
  where r.university_id = excluded.university_id;
  if not found then
    raise exception 'save_recall_room: this id belongs to another room' using errcode = '23505';
  end if;
end;
$function$;

create function private.add_recall_entry(p_card_id uuid, p_kind text, p_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_body constant text := btrim(p_body, E' \t\r\n' || chr(160));
  v_key text;
  v_room_id uuid;
  v_entry_id uuid;
  v_is_new boolean;
begin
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
  select e.id into v_entry_id from public.recall_entries as e
  where e.card_id = p_card_id and e.kind = p_kind and md5(private.recall_text_key(e.body)) = v_key;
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
    insert into public.recall_entries (room_id, card_id, kind, body)
    values (v_room_id, p_card_id, p_kind, v_body)
    returning id into v_entry_id;
  end if;

  insert into public.recall_confirmations (entry_id, user_id, is_author)
  values (v_entry_id, v_user_id, v_is_new)
  on conflict (entry_id, user_id) do update set confirmed = true;
  perform private.count_recall_entry(p_card_id, v_entry_id);
  return v_entry_id;
end;
$function$;

create function private.add_recall_card(p_id uuid, p_room_id uuid, p_topic text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform private.check_recall_room(p_room_id);
  -- Without naming a constraint: two of them have the id, and a card sent twice at
  -- the same moment can meet either. Sent before is fine, the same topic from the
  -- same person counts once.
  insert into public.recall_cards (id, room_id) values (p_id, p_room_id) on conflict do nothing;
  if not found and not exists (
    select 1 from public.recall_cards as c where c.id = p_id and c.room_id = p_room_id
  ) then
    raise exception 'add_recall_card: this id belongs to a card of another room' using errcode = '23505';
  end if;
  perform private.add_recall_entry(p_id, 'topic', p_topic);
end;
$function$;

-- Taking back works in a closed room, too, and touches nothing but the caller's rows.

create function private.confirm_recall_entry(p_entry_id uuid, p_confirm boolean)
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
    perform 1 from public.recall_cards as c where c.id = v_card_id for no key update;
    update public.recall_confirmations as c set confirmed = false where c.entry_id = p_entry_id and c.user_id = v_user_id;
    -- What was not there cannot be the right answer either.
    delete from public.recall_votes as v
    where v.card_id = v_card_id and v.entry_id = p_entry_id and v.user_id = v_user_id;
  else
    raise exception 'confirm_recall_entry: needs true or false' using errcode = '22023';
  end if;
  perform private.count_recall_entry(v_card_id, p_entry_id);
end;
$function$;

create function private.vote_recall_entry(p_entry_id uuid, p_vote boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_card_id constant uuid := (select e.card_id from public.recall_entries as e where e.id = p_entry_id);
  v_before uuid;
begin
  if p_vote then
    perform private.lock_recall_card(v_card_id);
    if not exists (
      select 1 from public.recall_entries as e where e.id = p_entry_id and e.kind = 'answer' and e.body is not null
    ) then
      raise exception 'vote_recall_entry: not an answer, or taken back' using errcode = '22023';
    end if;
    select v.entry_id into v_before from public.recall_votes as v where v.card_id = v_card_id and v.user_id = v_user_id;
    insert into public.recall_votes as v (card_id, entry_id, user_id) values (v_card_id, p_entry_id, v_user_id)
    on conflict (card_id, user_id) do update set entry_id = excluded.entry_id, voted_at = excluded.voted_at
    where v.entry_id <> excluded.entry_id;
    perform private.count_recall_entry(v_card_id, v_before);
  elsif not p_vote then
    perform 1 from public.recall_cards as c where c.id = v_card_id for no key update;
    delete from public.recall_votes as v
    where v.card_id = v_card_id and v.entry_id = p_entry_id and v.user_id = v_user_id;
  else
    raise exception 'vote_recall_entry: needs true or false' using errcode = '22023';
  end if;
  perform private.count_recall_entry(v_card_id, p_entry_id);
end;
$function$;

create function api.save_recall_room(
  p_id uuid, p_exam_name text, p_exam_semester text, p_exam_year text, p_opens_at timestamptz
) returns void language sql set search_path = ''
as $function$ select private.save_recall_room(p_id, p_exam_name, p_exam_semester, p_exam_year, p_opens_at); $function$;
comment on function api.save_recall_room(uuid, text, text, text, timestamptz) is
  'Creates the room for an exam, or changes it: only for an admin, only in the own university, one per exam. Nobody writes in it before it opens.';

create function api.add_recall_card(p_id uuid, p_room_id uuid, p_topic text)
returns void language sql set search_path = ''
as $function$ select private.add_recall_card(p_id, p_room_id, p_topic); $function$;
comment on function api.add_recall_card(uuid, uuid, text) is
  'Adds a question to an open room, to begin with only what it was about. The client makes the id: sending the same card again changes nothing.';

create function api.add_recall_entry(p_card_id uuid, p_kind text, p_body text)
returns uuid language sql set search_path = ''
as $function$ select private.add_recall_entry(p_card_id, p_kind, p_body); $function$;
comment on function api.add_recall_entry(uuid, text, text) is
  'Adds a text to a card (topic, question, answer or number) and returns the id of the entry. If the text is there already, this confirms it.';

create function api.confirm_recall_entry(p_entry_id uuid, p_confirm boolean)
returns void language sql set search_path = ''
as $function$ select private.confirm_recall_entry(p_entry_id, p_confirm); $function$;
comment on function api.confirm_recall_entry(uuid, boolean) is
  'Says that a text was there, or takes that back, a vote for it included. For the author this is how to delete: the text goes unless somebody else stands behind it.';

create function api.vote_recall_entry(p_entry_id uuid, p_vote boolean)
returns void language sql set search_path = ''
as $function$ select private.vote_recall_entry(p_entry_id, p_vote); $function$;
comment on function api.vote_recall_entry(uuid, boolean) is
  'Takes an answer for the right one, or takes that back. One vote per card: a vote for another answer moves it.';

revoke execute on function
  private.recall_text_key(text),
  private.check_recall_room(uuid),
  private.lock_recall_card(uuid),
  private.count_recall_entry(uuid, uuid),
  private.save_recall_room(uuid, text, text, text, timestamptz),
  private.add_recall_card(uuid, uuid, text),
  private.add_recall_entry(uuid, text, text),
  private.confirm_recall_entry(uuid, boolean),
  private.vote_recall_entry(uuid, boolean),
  api.save_recall_room(uuid, text, text, text, timestamptz),
  api.add_recall_card(uuid, uuid, text),
  api.add_recall_entry(uuid, text, text),
  api.confirm_recall_entry(uuid, boolean),
  api.vote_recall_entry(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function
  private.save_recall_room(uuid, text, text, text, timestamptz),
  private.add_recall_card(uuid, uuid, text),
  private.add_recall_entry(uuid, text, text),
  private.confirm_recall_entry(uuid, boolean),
  private.vote_recall_entry(uuid, boolean),
  api.save_recall_room(uuid, text, text, text, timestamptz),
  api.add_recall_card(uuid, uuid, text),
  api.add_recall_entry(uuid, text, text),
  api.confirm_recall_entry(uuid, boolean),
  api.vote_recall_entry(uuid, boolean)
  to authenticated;
