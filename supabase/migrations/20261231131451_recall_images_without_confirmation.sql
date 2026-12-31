-- Writing down an exam together: an image goes along to the question even if nobody else has
-- confirmed it. Only the wording still needs somebody else. See "Writing down an exam
-- together: images" in docs/modernisation.md.

set local lock_timeout = '3s';

create or replace function private.recall_card_images(p_card_id uuid)
returns table (question_image text, solution_image text)
language sql
stable
rows 1
set search_path = ''
as $function$
  with images as (
    -- Of each kind the one the page shows first: the most confirmed one.
    select distinct on (e.kind) e.kind, e.body
    from public.recall_entries as e
    where e.shown_on = p_card_id and e.same_as is null and e.body is not null
      and e.kind in ('question_image', 'solution_image')
      -- A file that is gone, or has an owner again, nobody can see: recall_images_no_owner.
      and exists (
        select 1 from storage.objects as o
        where o.bucket_id = 'exam-images' and o.name = e.body and o.owner_id is null
      )
    order by e.kind, e.confirmed_by desc, e.created_at, e.id
  )
  select
    (select i.body from images as i where i.kind = 'question_image'),
    (select i.body from images as i where i.kind = 'solution_image');
$function$;
comment on function private.recall_card_images(uuid) is
  'The images a card takes along when it becomes a question, at most one of each kind: the most confirmed one, even if that is only the one who added it. The others stay in the room.';
comment on function private.recall_card_as_question(uuid) is
  'The question a card becomes, or no row while it is not ready: in an open room, the wording confirmed by somebody else, at least two answers but no more than five that count, none left out that has the most votes, and unchanged for a day, or for a week if there are fewer than five answers, no clear solution, an image whose file is gone, or cards put to it. For its images see recall_card_images.';
