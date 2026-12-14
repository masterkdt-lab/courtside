-- Run in the Supabase SQL editor after the people below exist in auth.users.
-- Inviting someone creates their profile as 'guest' (handle_new_user). This script only
-- raises roles; it does not create accounts. Everyone not listed stays 'guest'. Safe to run again.
update public.profiles set role = 'admin' where lower(email) in (
  'kc@nextwave.bet',
  'jk@nextwave.bet',
  'katie.dellich@gmail.com',
  'masterkdt@gmail.com'
);
update public.profiles set role = 'host'  where lower(email) in ('team@courtsidetravel.co');
select email, role from public.profiles order by role, email;
