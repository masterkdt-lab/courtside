-- Run after the people below exist in auth.users (they are created without a password and choose one from a link).
-- Everyone not listed stays 'guest'. Safe to run again.
update public.profiles set role = 'admin' where lower(email) in ('kc@nextwave.bet', 'jk@nextwave.bet');
update public.profiles set role = 'host'  where lower(email) in ('team@courtsidetravel.co');
select email, role from public.profiles order by role, email;
