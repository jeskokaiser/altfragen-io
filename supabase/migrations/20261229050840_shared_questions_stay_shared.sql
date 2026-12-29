-- A shared question stays shared. An owner deletes only private questions, but
-- could first take a shared one back to private and then delete it, together
-- with the answers of everybody else. The app has always refused to take one
-- back; now the database does. Everything else in the function is unchanged.

set local lock_timeout = '3s';

create or replace function public.guard_question_ownership()
 returns trigger
 language plpgsql
 set search_path to ''
as $function$
declare
  v_university_id uuid;
begin
  if not row_security_active(tg_relid) then
    return new;
  end if;

  if new.id is distinct from old.id or new.user_id is distinct from old.user_id then
    raise exception 'The id and the owner of a question cannot be changed'
      using errcode = '42501';
  end if;

  if old.user_id is distinct from (select auth.uid()) then
    raise exception 'Only the owner can change who a question is shared with'
      using errcode = '42501';
  end if;

  -- Other people have answered it, and a private question can be deleted by its
  -- owner, answers included: see the delete policy on public.questions.
  if old.visibility in ('university', 'public') and new.visibility = 'private' then
    raise exception 'A shared question cannot be made private again'
      using errcode = '42501';
  end if;

  -- The trigger gets here only when visibility or university_id changes, so
  -- older rows that break this rule stay editable. It is the rule of the insert
  -- policy on public.questions: change both together.
  if new.visibility = 'private' and new.university_id is null then
    return new;
  end if;

  -- Stays null without a profile, a university or a confirmed email.
  select p.university_id into v_university_id
  from public.profiles p
  where p.id = (select auth.uid()) and p.is_email_verified;

  if v_university_id is not null
     and ((new.visibility = 'university' and new.university_id = v_university_id)
          or (new.visibility = 'public' and new.university_id is null)) then
    return new;
  end if;

  raise exception 'A question can only be shared with the own university or publicly, and only with a university and a confirmed email in the profile'
    using errcode = '42501';
end;
$function$;
