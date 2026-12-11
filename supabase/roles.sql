-- Run after the three people have been invited (Authentication → Users → Invite user) and appear in
-- auth.users. Replace the addresses, then run. Everyone not listed stays 'guest'.
update public.profiles set role = 'admin' where lower(email) in ('KASEY_EMAIL', 'JEFF_EMAIL');
update public.profiles set role = 'host'  where lower(email) in ('KATIE_EMAIL');
select email, role from public.profiles order by role, email;
