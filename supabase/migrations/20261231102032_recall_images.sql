-- Writing down an exam together: images on a card, each to be shown with the question or
-- only after the answer.
--
-- An image is an entry like any text: its `body` names the file. So people confirm it, take
-- it back, hide it, put it together with the card, and a live view hears of it, all through
-- what is there already. The files are in `exam-images`, where a question looks for its own.
-- See "Writing down an exam together" in docs/modernisation.md.

set local lock_timeout = '3s';

comment on column public.recall_entries.kind is
  'topic: what the question was about. question: its wording. answer: one option, without a letter. number: its place in the exam, only a hint. question_image: an image that belongs to the question. solution_image: one that explains the right answer, to be shown after it. The functions that add an entry know the list.';
comment on column public.recall_entries.body is
  'Never changed, but emptied once nobody confirms it or votes for it any more: that is how a text is taken back. Empty as well while it is in recall_hidden_texts, and before the file of an image is there. Of an image: the name of its file in exam-images.';

-- The rule of the files asks for it.
create index recall_entries_image_idx on public.recall_entries (body)
  where kind in ('question_image', 'solution_image');

create function private.add_recall_image(p_id uuid, p_card_id uuid, p_kind text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user_id constant uuid := auth.uid();
  v_name constant text := 'recall-' || p_id;
  v_entry public.recall_entries;
  v_room_id uuid;
  v_shown_on uuid;
begin
  if p_id is null or p_kind is null or p_kind not in ('question_image', 'solution_image') then
    raise exception 'add_recall_image: needs an id, and question_image or solution_image' using errcode = '22023';
  end if;
  -- Announced before, it stays with its card.
  p_card_id := coalesce((select e.card_id from public.recall_entries as e where e.id = p_id), p_card_id);
  v_room_id := private.lock_recall_card(p_card_id);
  v_shown_on := private.recall_shown_on(p_card_id);

  select e.* into v_entry from public.recall_entries as e where e.id = p_id;
  if v_entry.id is not null and (v_entry.kind <> p_kind or not exists (
    select 1 from public.recall_confirmations as c
    where c.entry_id = p_id and c.user_id = v_user_id and c.is_author
  )) then
    raise exception 'add_recall_image: this id belongs to something else' using errcode = '23505';
  end if;
  if v_entry.body is not null then
    return true;
  end if;
  -- Shown before. An id is good for one image: somebody could still look at the first one
  -- and confirm the second.
  if v_entry.updated_at > v_entry.created_at then
    raise exception 'add_recall_image: this image has been taken back, or an admin has hidden it' using errcode = '23505';
  end if;

  if (
    select count(*) from public.recall_entries as e
    where e.shown_on = v_shown_on and e.kind in ('question_image', 'solution_image') and e.body is not null
  ) >= 10 then
    raise exception 'add_recall_image: no more than 10 images on a card' using errcode = '22023';
  end if;
  if v_entry.id is null then
    -- A file can have 10 MB. As with texts, what somebody has taken back counts as well.
    if (
      select count(*) from public.recall_confirmations as c
      join public.recall_entries as e on e.id = c.entry_id
      where c.user_id = v_user_id and c.is_author and e.room_id = v_room_id
        and e.kind in ('question_image', 'solution_image')
    ) >= 60 then
      raise exception 'add_recall_image: too many images of one person in this room' using errcode = '22023';
    end if;
    insert into public.recall_entries (id, room_id, card_id, shown_on, kind, confirmed_by)
    values (
      p_id, v_room_id,
      -- As in add_recall_entry.
      case when private.recall_texts_fit(array[v_shown_on]) then p_card_id else v_shown_on end,
      v_shown_on, p_kind, 0
    );
    insert into public.recall_confirmations (entry_id, user_id, is_author, confirmed)
    values (p_id, v_user_id, true, false);
  end if;

  -- From here on nothing at the file says whose it is, everybody in the room sees it (see the
  -- rules below), and deleting the account leaves it.
  update storage.objects as o set owner = null, owner_id = null
  where o.bucket_id = 'exam-images' and o.name = v_name and o.owner_id = v_user_id::text;
  if not found then
    return false;
  end if;
  -- It would stay there when it is taken back or hidden.
  if exists (select 1 from public.questions as q where q.image_key = v_name) then
    raise exception 'add_recall_image: a question has this image already' using errcode = '23505';
  end if;
  update public.recall_confirmations as c set confirmed = true where c.entry_id = p_id and c.user_id = v_user_id;
  update public.recall_entries as e
  set body = v_name, text_key = md5(private.recall_text_key(v_name)), shown_on = v_shown_on,
    confirmed_by = 1, updated_at = clock_timestamp()
  where e.id = p_id;
  return true;
end;
$function$;

create function api.add_recall_image(p_id uuid, p_card_id uuid, p_kind text)
returns boolean language sql set search_path = ''
as $function$ select private.add_recall_image(p_id, p_card_id, p_kind); $function$;
comment on function api.add_recall_image(uuid, uuid, text) is
  'Adds an image to a card, to be shown with the question (question_image) or after the answer (solution_image). The client makes the id and calls this twice: false means that the file is to be uploaded now, to exam-images as recall-<id>, true that everybody sees it. Each call may be sent again.';

revoke execute on function
  private.add_recall_image(uuid, uuid, text),
  api.add_recall_image(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function
  private.add_recall_image(uuid, uuid, text),
  api.add_recall_image(uuid, uuid, text)
  to authenticated;

-- One file for each image, from the one who has announced it, until it is shown.
create policy recall_images_insert on storage.objects
  for insert to authenticated with check (
    bucket_id = 'exam-images' and name like 'recall-%' and exists (
      select 1 from public.recall_confirmations as c
      join public.recall_entries as e on e.id = c.entry_id
      where 'recall-' || c.entry_id = objects.name and c.user_id = (select auth.uid()) and c.is_author
        and e.kind in ('question_image', 'solution_image') and e.updated_at = e.created_at
    )
  );
-- Those who see the entry see the file, and an admin what is hidden: these tables are asked
-- with their own rules. Only with the own login: a signed link would go on working after the
-- image is hidden, for everybody who has it. Storage deletes only what one may see. What it is
-- about to do is asked once per query: to show the image of a question, the app has it go
-- through the whole bucket.
create policy recall_images_select on storage.objects
  for select to authenticated using (
    bucket_id = 'exam-images' and name like 'recall-%' and (
      (select storage.allow_any_operation(array['object.get_authenticated', 'object.get_authenticated_info'])) and (
        exists (
          select 1 from public.recall_entries as e
          where e.kind in ('question_image', 'solution_image') and e.body = objects.name
        )
        or exists (
          select 1 from public.recall_hidden_texts as h
          where 'recall-' || h.entry_id = objects.name and h.body = objects.name
        )
      )
      or (select storage.allow_any_operation(array['object.delete', 'object.delete_many'])) and exists (
        select 1 from public.recall_confirmations as c
        where 'recall-' || c.entry_id = objects.name and c.user_id = (select auth.uid())
      )
    )
  );
-- And nobody sees a file that has an owner, whatever the other rules say: not the owner, who
-- could get a link to it before it is shown, and not on a question. An upload that was allowed
-- before the image is shown can end after that and replace what others have confirmed. Then
-- the file has an owner again, and is gone for everybody.
create policy recall_images_no_owner on storage.objects as restrictive
  for select to authenticated using (
    bucket_id is distinct from 'exam-images' or name not like 'recall-%' or owner_id is null
    or (select storage.allow_any_operation(array['object.delete', 'object.delete_many']))
  );
-- SQL cannot delete a file. So whoever takes an image back as the last one does it, unless a
-- question shows it.
create policy recall_images_delete on storage.objects
  for delete to authenticated using (
    bucket_id = 'exam-images' and name like 'recall-%' and exists (
      select 1 from public.recall_confirmations as c
      join public.recall_entries as e on e.id = c.entry_id
      where 'recall-' || c.entry_id = objects.name and c.user_id = (select auth.uid()) and e.confirmed_by = 0
        -- Without an owner before it is shown: it is being shown at this moment.
        and (objects.owner_id is not null or e.updated_at > e.created_at)
    )
    and not exists (select 1 from public.questions as q where q.image_key = objects.name)
  );
