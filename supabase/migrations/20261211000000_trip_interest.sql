-- trip_interest: "Keep me posted" sign-ups from the Coming Soon cards (the modal in public/cms/trips.js).
-- Additive, and separate from the Google Sheet waitlist, which is not touched.
-- Anyone may add a row for a published trip; only admins can read or delete them. A visitor can never read this
-- table back, so one visitor cannot learn whether another's address is on it.

create table public.trip_interest (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid references public.trips (id) on delete set null,  -- kept (as null) if the trip is later deleted
  trip_title text not null check (char_length(btrim(trip_title)) between 1 and 80),
  name text not null check (char_length(btrim(name)) between 1 and 80 and name !~ '[<>]'),
  email text not null check (char_length(email) <= 254 and email ~ '^[^@[:space:]<>]+@[^@[:space:]<>]+\.[^@[:space:]<>]+$'),
  created_at timestamptz not null default now()
);
create index trip_interest_trip on public.trip_interest (trip_id, created_at desc);
create index trip_interest_recent on public.trip_interest (created_at desc);

-- Before each insert: tidy the values, quietly skip a repeat (same trip, same address) and stop a flood.
-- security definer because the visitor who inserts has no right to read the table this looks at.
create function public.trip_interest_guard() returns trigger
  language plpgsql security definer set search_path = public as $$
begin
  new.email := lower(btrim(new.email));
  new.name := btrim(new.name);
  new.trip_title := btrim(new.trip_title);
  if exists (select 1 from public.trip_interest where trip_id is not distinct from new.trip_id and email = new.email) then
    return null; -- already on the list: answer as if saved, store nothing, reveal nothing
  end if;
  if (select count(*) from public.trip_interest where created_at > now() - interval '1 hour') >= 300 then
    raise exception 'Too many sign-ups right now. Please try again later.' using errcode = '53400';
  end if;
  return new;
end $$;
create trigger trip_interest_guard before insert on public.trip_interest
  for each row execute function public.trip_interest_guard();
revoke all on function public.trip_interest_guard() from public, anon, authenticated;

-- Privileges: visitors may insert these four columns and nothing else (id and created_at are the database's).
revoke all on public.trip_interest from anon, authenticated;
grant insert (trip_id, trip_title, name, email) on public.trip_interest to anon, authenticated;
grant select, delete on public.trip_interest to authenticated;

alter table public.trip_interest enable row level security;

-- INSERT: anyone, but only for a trip that exists and is published (the sub-select runs under the visitor's own
-- rights, so drafts do not count).
create policy trip_interest_insert_public on public.trip_interest for insert to anon, authenticated
  with check (trip_id is not null and exists (select 1 from public.trips t where t.id = trip_id));
-- SELECT / DELETE: admins only. No UPDATE for anyone.
create policy trip_interest_select_admin on public.trip_interest for select to authenticated
  using ((select public.is_admin()));
create policy trip_interest_delete_admin on public.trip_interest for delete to authenticated
  using ((select public.is_admin()));
