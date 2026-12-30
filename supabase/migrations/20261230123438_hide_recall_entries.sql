-- Writing down an exam together: an admin of the university can hide a text, and show it
-- again. Its author cannot take a text back any more once somebody else has confirmed it.
--
-- Hiding empties the text in `recall_entries`, as taking back does, so nobody finds it
-- there any more and a live view hears of it. The text itself moves to a table that only
-- the admins of the university read. See "Writing down an exam together" in
-- docs/modernisation.md.

set local lock_timeout = '3s';

create table public.recall_hidden_texts (
  entry_id uuid not null,
  body text not null,
  text_key text not null generated always as (md5(private.recall_text_key(body))) stored,
  hidden_at timestamptz not null default now(),
  constraint recall_hidden_texts_pkey primary key (entry_id),
  constraint recall_hidden_texts_entry_id_fkey foreign key (entry_id)
    references public.recall_entries (id) on delete cascade
);
comment on table public.recall_hidden_texts is
  'Texts an admin of the university has hidden, for the admins to read and to show again. Never publish it.';
comment on column public.recall_hidden_texts.body is
  'What the entry said, which is empty meanwhile. Deleted for good once nobody stands behind the entry any more.';
comment on column public.recall_hidden_texts.text_key is
  'So that the same text cannot be added to the card again. Stored, because comparing can take long and the card is locked meanwhile.';
comment on column public.recall_entries.body is
  'Never changed, but emptied once nobody confirms it or votes for it any more: that is how a text is taken back. Empty as well while it is in recall_hidden_texts.';
comment on function private.recall_text_key(text) is
  'Two texts with the same key are the same text. Too strict only shows one twice, too loose would lose one: signs that can carry a meaning (< > + - / %) stay. Whoever changes it rebuilds the index recall_entries_same_text_key and recall_hidden_texts.text_key (set body = body) in the same migration. Check the length first: normalize() takes quadratic time.';

alter table public.recall_hidden_texts enable row level security;

-- Asks `recall_entries` with its own rule: only rooms of the own university.
create policy recall_hidden_texts_select on public.recall_hidden_texts
  for select to authenticated using (
    (select p.is_admin from public.profiles as p where p.id = (select auth.uid()))
    and exists (select 1 from public.recall_entries as e where e.id = entry_id)
  );

revoke all on table public.recall_hidden_texts from public, anon, authenticated, service_role;
grant select on table public.recall_hidden_texts to authenticated;

create function private.hide_recall_entry(p_entry_id uuid, p_hide boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_card_id uuid;
  v_body text;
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
  perform 1 from public.recall_cards as c where c.id = v_card_id for no key update;

  -- Hidden already, shown already, or taken back meanwhile: then there is nothing to do.
  if p_hide then
    insert into public.recall_hidden_texts (entry_id, body)
    select e.id, e.body from public.recall_entries as e where e.id = p_entry_id and e.body is not null;
    update public.recall_entries as e set body = null, updated_at = clock_timestamp()
    where e.id = p_entry_id and e.body is not null;
  else
    delete from public.recall_hidden_texts as h where h.entry_id = p_entry_id returning h.body into v_body;
    update public.recall_entries as e set body = v_body, updated_at = clock_timestamp()
    where e.id = p_entry_id and v_body is not null;
  end if;
end;
$function$;

create or replace function private.count_recall_entry(p_card_id uuid, p_entry_id uuid)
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
  -- A hidden text that everybody has taken back is gone for good, as any other.
  delete from public.recall_hidden_texts as h using public.recall_entries as e
  where h.entry_id = p_entry_id and e.id = h.entry_id and e.confirmed_by + e.votes = 0;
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
  select e.id into v_entry_id from public.recall_entries as e
  where e.card_id = p_card_id and e.kind = p_kind and md5(private.recall_text_key(e.body)) = v_key;
  v_is_new := not found;
  if v_is_new then
    -- Typed again it stays hidden. So there is never a second one when it is shown again.
    if exists (
      select 1 from public.recall_hidden_texts as h
      join public.recall_entries as e on e.id = h.entry_id
      where e.card_id = p_card_id and e.kind = p_kind and h.text_key = v_key
    ) then
      raise exception 'add_recall_entry: an admin has hidden this text' using errcode = '23505';
    end if;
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

create function api.hide_recall_entry(p_entry_id uuid, p_hide boolean)
returns void language sql set search_path = ''
as $function$ select private.hide_recall_entry(p_entry_id, p_hide); $function$;
comment on function api.hide_recall_entry(uuid, boolean) is
  'Hides a text from everybody but the admins of the university, or shows it again: only for such an admin, also in a closed room. The same text cannot be added to the card meanwhile.';

revoke execute on function
  private.hide_recall_entry(uuid, boolean),
  api.hide_recall_entry(uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function
  private.hide_recall_entry(uuid, boolean),
  api.hide_recall_entry(uuid, boolean)
  to authenticated;
