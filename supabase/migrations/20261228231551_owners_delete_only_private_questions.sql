-- An owner deletes only private questions. Shared ones stay: other people have
-- answered them, and their answers would go with the question. As before, an
-- admin deletes questions shared with their own university.

set local lock_timeout = '3s';

alter policy "Enable delete for users and admins" on public.questions
  using (
    (visibility = 'private' and user_id = (select auth.uid()))
    or (
      visibility = 'university'
      and exists (
        select 1
        from public.profiles
        where profiles.id = (select auth.uid())
          and profiles.is_admin = true
          and profiles.is_email_verified = true
          and profiles.university_id = questions.university_id
      )
    )
  );
