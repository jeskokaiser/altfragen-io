-- Deletes the room the owner made on 2026-12-30 to try the feature, at his request: the
-- app cannot delete a room. Only his own two accounts have written in it. Everything in
-- it is copied to backup.recall_test_room_20261230 first.

set local lock_timeout = '3s';

create table backup.recall_test_room_20261230 (
  id bigint generated always as identity primary key,
  table_name text not null,
  row_data jsonb not null
);
comment on table backup.recall_test_room_20261230 is
  'Rows of the test room deleted on 2026-12-30. Can go once nobody wants them back.';
revoke all on table backup.recall_test_room_20261230 from public, anon, authenticated, service_role;

do $delete$
declare
  v_room_id constant uuid := '4c4a5444-4c66-43ed-9618-9f68f141f860';
  v_found text;
  v_deleted integer;
begin
  -- Locked first, so that nobody writes in the room until the commit.
  perform 1 from public.recall_rooms as r where r.id = v_room_id for update;
  -- A database built from the migrations does not have it.
  if not found then
    return;
  end if;
  perform 1 from public.recall_cards as c where c.room_id = v_room_id for update;

  insert into backup.recall_test_room_20261230 (table_name, row_data)
  select 'recall_rooms', to_jsonb(r) from public.recall_rooms as r where r.id = v_room_id
  union all
  select 'recall_cards', to_jsonb(c) from public.recall_cards as c where c.room_id = v_room_id
  union all
  select 'recall_entries', to_jsonb(e) from public.recall_entries as e where e.room_id = v_room_id
  union all
  select 'recall_confirmations', to_jsonb(c) from public.recall_confirmations as c
    join public.recall_entries as e on e.id = c.entry_id where e.room_id = v_room_id
  union all
  select 'recall_votes', to_jsonb(v) from public.recall_votes as v
    join public.recall_entries as e on e.id = v.entry_id where e.room_id = v_room_id;

  -- More than this, and somebody has written in it since the owner was done.
  select string_agg(b.table_name || ' ' || b.n, ', ' order by b.table_name) into v_found
  from (select t.table_name, count(*) as n from backup.recall_test_room_20261230 as t group by t.table_name) as b;
  if v_found is distinct from
    'recall_cards 2, recall_confirmations 18, recall_entries 12, recall_rooms 1, recall_votes 2'
  then
    raise exception 'not the room as the owner left it: %', v_found;
  end if;

  -- The rest goes with it.
  delete from public.recall_rooms as r where r.id = v_room_id;
  get diagnostics v_deleted = row_count;
  if v_deleted <> 1 then
    raise exception 'expected to delete 1 room, deleted %', v_deleted;
  end if;
end;
$delete$;
