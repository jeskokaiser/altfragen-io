-- Writing down an exam together: the live view, and a brake for it.
--
-- Realtime sends every change of `recall_entries` to those in the room from now on, so
-- one person who confirms and takes back in turn would send any number of messages to
-- everybody. Nothing in that table says who wrote a text. Persons are in
-- recall_confirmations and recall_votes, which stay unpublished, as does
-- recall_hidden_texts. See "Writing down an exam together" in docs/modernisation.md.

set local lock_timeout = '3s';

create table private.recall_pace (
  user_id uuid not null,
  paid_until timestamptz not null,
  constraint recall_pace_pkey primary key (user_id),
  constraint recall_pace_user_id_fkey foreign key (user_id)
    references public.profiles (id) on delete cascade
);
comment on table private.recall_pace is
  'How fast somebody writes in the rooms, one row per person for all rooms, see private.pace_recall_changes.';
comment on column private.recall_pace.paid_until is
  'Every text, confirmation and vote moves it on by two seconds, from now at the earliest.';
alter table private.recall_pace enable row level security;
revoke all on table private.recall_pace from public, anon, authenticated, service_role;

create function private.pace_recall_changes()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_paid_until timestamptz;
begin
  -- Taking back is always possible. It needs something to take back, which has counted.
  -- Hiding changes no number, and SQL by hand has no user.
  if v_user_id is null
    or (tg_op = 'UPDATE' and new.confirmed_by + new.votes <= old.confirmed_by + old.votes)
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
  if v_paid_until > now() + interval '4 minutes' then
    -- The API answers 429. The change is undone and does not count.
    raise exception 'recall: too many changes of one person' using errcode = 'PT429';
  end if;
  return null;
end;
$function$;
comment on function private.pace_recall_changes() is
  'Limits how fast one person adds, confirms and votes, because Realtime sends every change of recall_entries to everybody in the room.';
revoke execute on function private.pace_recall_changes() from public, anon, authenticated, service_role;

create trigger recall_entries_pace after insert or update on public.recall_entries
  for each row execute function private.pace_recall_changes();

alter publication supabase_realtime add table public.recall_entries;
