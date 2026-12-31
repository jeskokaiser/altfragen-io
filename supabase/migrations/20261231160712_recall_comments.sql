-- Writing down an exam together: comments on a card, to discuss which answer is right.
--
-- Not a kind of entry: there the same text again is a confirmation, so a second "Stimmt" would
-- vanish, and an author could not take a text back that somebody else has confirmed. What
-- everybody in the room reads says nothing about who wrote a comment. That is only in
-- recall_comment_authors, where everybody reads no rows but their own.
-- See "Writing down an exam together: comments" in docs/modernisation.md.

set local lock_timeout = '3s';

create table public.recall_comments (
  id uuid not null,
  room_id uuid not null,
  card_id uuid not null,
  body text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint recall_comments_pkey primary key (id),
  constraint recall_comments_card_fkey foreign key (room_id, card_id)
    references public.recall_cards (room_id, id) on delete cascade,
  constraint recall_comments_body_check check (length(body) between 1 and 1000)
);
create index recall_comments_card_idx on public.recall_comments (room_id, card_id);
comment on table public.recall_comments is
  'What people say about a card, sent to everybody in the room by Realtime. Never add who wrote it.';
comment on column public.recall_comments.id is 'Made by the client, so that sending a comment twice adds it once.';
comment on column public.recall_comments.card_id is
  'The card it was written on. Never changes: it goes with that card when cards are put together or taken apart, see api.load_recall_comments.';
comment on column public.recall_comments.body is
  'Never changed, but emptied when its author takes it back or an admin hides it. The row stays, because Realtime reports a deleted one to everybody without asking the rules.';
comment on column public.recall_comments.updated_at is 'The newest state of a comment has the latest time.';

create table public.recall_comment_authors (
  comment_id uuid not null,
  user_id uuid not null,
  constraint recall_comment_authors_pkey primary key (comment_id),
  constraint recall_comment_authors_comment_id_fkey foreign key (comment_id)
    references public.recall_comments (id) on delete cascade,
  constraint recall_comment_authors_user_id_fkey foreign key (user_id)
    references public.profiles (id) on delete cascade
);
create index recall_comment_authors_user_id_idx on public.recall_comment_authors (user_id);
-- ANALYZE keeps no statistics by person, here and in the two older tables that name persons.
alter table public.recall_comment_authors alter column user_id set statistics 0;
alter table public.recall_confirmations alter column user_id set statistics 0;
alter table public.recall_votes alter column user_id set statistics 0;
comment on table public.recall_comment_authors is
  'Who wrote a comment. Everybody reads only their own rows, an admin as well. Never publish it. Goes with the account, the comment stays.';

create table public.recall_hidden_comments (
  comment_id uuid not null,
  body text not null,
  hidden_at timestamptz not null default now(),
  constraint recall_hidden_comments_pkey primary key (comment_id),
  constraint recall_hidden_comments_comment_id_fkey foreign key (comment_id)
    references public.recall_comments (id) on delete cascade
);
comment on table public.recall_hidden_comments is
  'Comments an admin of the university has hidden, for the admins to read and to show again. Never publish it.';
comment on column public.recall_hidden_comments.body is
  'What the comment said, which is empty meanwhile. Deleted for good once its author takes it back.';

alter table public.recall_comments enable row level security;
alter table public.recall_comment_authors enable row level security;
alter table public.recall_hidden_comments enable row level security;

-- Each of these asks another table with its own rule: only rooms of the own university.
create policy recall_comments_select on public.recall_comments
  for select to authenticated using (room_id in (select r.id from public.recall_rooms as r));
create policy recall_comment_authors_select on public.recall_comment_authors
  for select to authenticated using (user_id = (select auth.uid()));
create policy recall_hidden_comments_select on public.recall_hidden_comments
  for select to authenticated using (
    (select p.is_admin from public.profiles as p where p.id = (select auth.uid()))
    and (select k.id from public.recall_comments as k where k.id = comment_id) is not null
  );

revoke all on table public.recall_comments, public.recall_comment_authors, public.recall_hidden_comments
  from public, anon, authenticated, service_role;
grant select on table public.recall_comments, public.recall_comment_authors, public.recall_hidden_comments
  to authenticated;

-- SECURITY DEFINER as the other functions of the rooms, because no API role may write these
-- tables. RLS does not apply in there, so each one checks the caller.

create function private.add_recall_comment(p_id uuid, p_card_id uuid, p_body text)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_room_id constant uuid := (select c.room_id from public.recall_cards as c where c.id = p_card_id);
  v_body text;
  v_on_card integer;
  v_in_room integer;
  v_paid_until timestamptz;
begin
  perform private.check_recall_room(v_room_id);
  -- As in add_recall_entry, without the characters that turn the direction of writing.
  v_body := btrim(
    translate(p_body, E'\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069', ''),
    E' \t\r\n' || chr(160)
  );
  if p_id is null or not coalesce(length(v_body) <= 1000 and v_body ~ '[[:alnum:]]', false) then
    raise exception 'add_recall_comment: needs an id, and a text of up to 1000 characters that says something'
      using errcode = '22023';
  end if;
  -- One after the other for each person, or many at the same moment would get past the limits.
  perform pg_advisory_xact_lock(hashtextextended('recall_comments/' || v_user_id, 0));
  -- Sent before. If it has been taken back or hidden meanwhile, it stays that way.
  if exists (
    select 1 from public.recall_comments as k
    join public.recall_comment_authors as a on a.comment_id = k.id
    where k.id = p_id and k.card_id = p_card_id and a.user_id = v_user_id and (k.body is null or k.body = v_body)
  ) then
    return;
  end if;
  -- What somebody has taken back counts as well.
  select count(*) filter (where k.card_id = p_card_id), count(*) into v_on_card, v_in_room
  from public.recall_comment_authors as a
  join public.recall_comments as k on k.id = a.comment_id
  where a.user_id = v_user_id and k.room_id = v_room_id;
  if v_on_card >= 20 or v_in_room >= 300 then
    raise exception 'add_recall_comment: no more than 20 comments of one person on a card, and 300 in a room'
      using errcode = '22023';
  end if;

  insert into public.recall_comments (id, room_id, card_id, body)
  values (p_id, v_room_id, p_card_id, v_body)
  on conflict (id) do nothing;
  if not found then
    raise exception 'add_recall_comment: this id belongs to another comment' using errcode = '23505';
  end if;
  insert into public.recall_comment_authors (comment_id, user_id) values (p_id, v_user_id);

  -- The same account as in pace_recall_changes, but a comment is long and nobody writes one
  -- with a click. So 24 at once, then one every ten seconds.
  insert into private.recall_pace as p (user_id, paid_until)
  values (v_user_id, now() + interval '10 seconds')
  on conflict (user_id) do update set paid_until = greatest(p.paid_until, now()) + interval '10 seconds'
  returning p.paid_until into v_paid_until;
  if v_paid_until > now() + interval '4 minutes' then
    raise exception 'recall: too many changes of one person' using errcode = 'PT429';
  end if;
end;
$function$;

create function private.take_back_recall_comment(p_comment_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- In a closed room as well, after a change of the university, and while it is hidden.
  if not exists (
    select 1 from public.recall_comment_authors as a where a.comment_id = p_comment_id and a.user_id = auth.uid()
  ) then
    raise exception 'take_back_recall_comment: not a comment of this user' using errcode = '42501';
  end if;
  -- Not while an admin hides it or shows it again.
  perform 1 from public.recall_comments as k where k.id = p_comment_id for no key update;
  delete from public.recall_hidden_comments as h where h.comment_id = p_comment_id;
  update public.recall_comments as k set body = null, updated_at = clock_timestamp()
  where k.id = p_comment_id and k.body is not null;
end;
$function$;

create function private.hide_recall_comment(p_comment_id uuid, p_hide boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- In a closed room as well.
  if not exists (
    select 1 from public.recall_comments as k
    join public.recall_rooms as r on r.id = k.room_id
    join public.profiles as p on p.university_id = r.university_id
    where k.id = p_comment_id and p.id = auth.uid() and p.is_admin and p.is_email_verified
  ) then
    raise exception 'hide_recall_comment: only for an admin of the university, and a comment in one of its rooms'
      using errcode = '42501';
  end if;
  if p_hide is null then
    raise exception 'hide_recall_comment: needs true or false' using errcode = '22023';
  end if;
  perform 1 from public.recall_comments as k where k.id = p_comment_id for no key update;

  -- Hidden already, shown already, or taken back meanwhile: then there is nothing to do.
  if p_hide then
    insert into public.recall_hidden_comments (comment_id, body)
    select k.id, k.body from public.recall_comments as k where k.id = p_comment_id and k.body is not null;
    update public.recall_comments as k set body = null, updated_at = clock_timestamp()
    where k.id = p_comment_id and k.body is not null;
  else
    with shown as (
      delete from public.recall_hidden_comments as h where h.comment_id = p_comment_id
      returning h.comment_id, h.body
    )
    update public.recall_comments as k set body = shown.body, updated_at = clock_timestamp()
    from shown where k.id = shown.comment_id;
  end if;
end;
$function$;

create function api.add_recall_comment(p_id uuid, p_card_id uuid, p_body text)
returns void language sql set search_path = ''
as $function$ select private.add_recall_comment(p_id, p_card_id, p_body); $function$;
comment on function api.add_recall_comment(uuid, uuid, text) is
  'Adds a comment to a card in an open room. The client makes the id: sending the same comment again changes nothing. Nobody is told who wrote it.';

create function api.take_back_recall_comment(p_comment_id uuid)
returns void language sql set search_path = ''
as $function$ select private.take_back_recall_comment(p_comment_id); $function$;
comment on function api.take_back_recall_comment(uuid) is
  'Deletes the text of an own comment for good, also in a closed room and while an admin has hidden it.';

create function api.hide_recall_comment(p_comment_id uuid, p_hide boolean)
returns void language sql set search_path = ''
as $function$ select private.hide_recall_comment(p_comment_id, p_hide); $function$;
comment on function api.hide_recall_comment(uuid, boolean) is
  'Hides a comment from everybody but the admins of the university, or shows it again: only for such an admin, also in a closed room.';

-- With the rights of the caller: every table is asked with its own rule.
create function api.load_recall_comments(p_card_id uuid)
returns table (id uuid, card_id uuid, body text, is_own boolean, created_at timestamptz, updated_at timestamptz)
language sql
stable
set search_path = ''
as $function$
  -- Up and down from this card, whichever of those put together it is.
  with recursive together as (
    select c.id, c.merged_into from public.recall_cards as c where c.id = p_card_id
    union
    select c.id, c.merged_into
    from together as t join public.recall_cards as c on c.id = t.merged_into or c.merged_into = t.id
  )
  select k.id, k.card_id, k.body,
    exists (
      select 1 from public.recall_comment_authors as a where a.comment_id = k.id and a.user_id = (select auth.uid())
    ),
    k.created_at, k.updated_at
  from public.recall_comments as k
  -- Not joined: Postgres would expect many cards and read the comments of all rooms.
  where k.room_id = (select c.room_id from public.recall_cards as c where c.id = p_card_id)
    and k.card_id = any (array(select t.id from together as t))
  order by k.created_at, k.id;
$function$;
comment on function api.load_recall_comments(uuid) is
  'The comments on a card and on all cards put together with it, the oldest first. One without a body has been taken back or hidden.';

revoke execute on function
  private.add_recall_comment(uuid, uuid, text),
  private.take_back_recall_comment(uuid),
  private.hide_recall_comment(uuid, boolean),
  api.add_recall_comment(uuid, uuid, text),
  api.take_back_recall_comment(uuid),
  api.hide_recall_comment(uuid, boolean),
  api.load_recall_comments(uuid)
  from public, anon, authenticated, service_role;
grant execute on function
  private.add_recall_comment(uuid, uuid, text),
  private.take_back_recall_comment(uuid),
  private.hide_recall_comment(uuid, boolean),
  api.add_recall_comment(uuid, uuid, text),
  api.take_back_recall_comment(uuid),
  api.hide_recall_comment(uuid, boolean),
  api.load_recall_comments(uuid)
  to authenticated;

comment on column private.recall_pace.paid_until is
  'Every text, confirmation and vote moves it on by two seconds, a comment by ten, from now at the earliest. So does every text that changes its card when cards are put together, and every change when they are taken apart.';

alter publication supabase_realtime add table public.recall_comments;
