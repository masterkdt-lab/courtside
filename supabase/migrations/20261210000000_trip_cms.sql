-- Trip CMS (IMPLEMENTATION_PLAN.md): profiles + roles, trips, admin-only trip notes, the trip-images bucket and
-- every Row Level Security policy. Additive: nothing here touches the Google Sheet, Drive or email setup.
-- Safe to run once on a new Supabase project (SQL editor or `supabase db push`).

-- ── Roles ────────────────────────────────────────────────────────────────────────────────────────────────
-- admin   Courtside staff: homepage Edit Mode and internal ops.
-- host    a pro who hosts trips (future host views).
-- captain a private-group organizer (future Captain Trip Hub).
-- guest   everyone else; the default for any new user.
create type public.user_role as enum ('admin', 'host', 'captain', 'guest');
create type public.trip_status as enum ('draft', 'published');

-- ── profiles: one row per auth user ──────────────────────────────────────────────────────────────────────
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text,
  full_name text,
  role public.user_role not null default 'guest',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A profile row appears with every new auth user, always as 'guest'. Roles are raised by SQL only
-- (supabase/assign-roles.sql); no client can write this table.
create function public.handle_new_user() returns trigger
  language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, new.email, coalesce(new.raw_user_meta_data ->> 'full_name', ''))
  on conflict (id) do nothing;
  return new;
end $$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Is the caller an admin? security definer so the policies below can ask without the caller being able to
-- read other people's profiles. Returns false for anonymous callers (auth.uid() is null).
create function public.is_admin() returns boolean
  language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and role = 'admin');
$$;

-- ── trips: the public cards ──────────────────────────────────────────────────────────────────────────────
create table public.trips (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 80),
  title text not null check (char_length(btrim(title)) between 1 and 60),
  location text not null default '' check (char_length(location) <= 60),          -- the eyebrow line
  description text not null default '' check (char_length(description) <= 220),   -- a newline is a line break
  badge text not null default 'COMING SOON' check (char_length(badge) <= 30),      -- the tag over the image
  footer_note text not null default 'Register your interest' check (char_length(footer_note) <= 80),
  cta_label text not null default 'Keep me posted ↗' check (char_length(cta_label) <= 40),
  -- Where the card's link goes: a path on this site, a hash route, or an https address. Never javascript:.
  inquiry_url text not null default '#/waitlist'
    check (char_length(inquiry_url) <= 300 and inquiry_url ~ '^(/($|[^/\\])|#/|https://)' and inquiry_url !~ '[[:space:]"''<>]'),
  whole_card_link boolean not null default false,  -- true: the whole card is the link (the Spain card)
  -- A site asset (/assets/…) or the public address of a file in the trip-images bucket.
  image_url text not null
    check (char_length(image_url) <= 500 and image_url ~ '^(/assets/|https://)' and image_url !~ '[[:space:]"''<>]'),
  image_path text,                                 -- the bucket object behind image_url; null for site assets
  image_alt text not null default '' check (char_length(image_alt) <= 160),
  host_name text check (host_name is null or char_length(host_name) <= 80),
  host_id uuid references public.profiles (id) on delete set null,
  status public.trip_status not null default 'published',
  display_order integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
create index trips_public_order on public.trips (status, display_order, created_at);

-- ── trip_internal: admin-only fields (V2 ops) ────────────────────────────────────────────────────────────
-- fora_url and internal_notes live in their own table, not as columns of trips: Row Level Security filters
-- rows, not columns, so a column on trips would be readable by every visitor who can read the row.
create table public.trip_internal (
  trip_id uuid primary key references public.trips (id) on delete cascade,
  fora_url text check (fora_url is null or (char_length(fora_url) <= 500 and fora_url ~ '^https://')),
  internal_notes text check (internal_notes is null or char_length(internal_notes) <= 4000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);

-- updated_at / updated_by are set by the database, whatever the client sends.
create function public.touch_row() returns trigger
  language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  return new;
end $$;
create function public.touch_row_by() returns trigger
  language plpgsql set search_path = public as $$
begin
  new.updated_at := now();
  new.updated_by := auth.uid();
  return new;
end $$;
create trigger trips_touch before insert or update on public.trips for each row execute function public.touch_row_by();
create trigger trip_internal_touch before insert or update on public.trip_internal for each row execute function public.touch_row_by();
create trigger profiles_touch before update on public.profiles for each row execute function public.touch_row();

-- ── Table privileges: the outer wall; the policies below are the inner one ───────────────────────────────
revoke all on public.profiles, public.trips, public.trip_internal from anon, authenticated;
grant select on public.trips to anon, authenticated;
grant insert, update, delete on public.trips to authenticated;
grant select on public.profiles to authenticated;                       -- no insert/update/delete for any client
grant select, insert, update, delete on public.trip_internal to authenticated;
revoke all on function public.handle_new_user() from public, anon, authenticated;
revoke all on function public.touch_row(), public.touch_row_by() from public, anon, authenticated;
grant execute on function public.is_admin() to anon, authenticated;

-- ── Row Level Security ───────────────────────────────────────────────────────────────────────────────────
alter table public.profiles enable row level security;
alter table public.trips enable row level security;
alter table public.trip_internal enable row level security;

-- profiles: read your own row; admins read all. No write policy exists, so no client can change a role.
create policy profiles_select_own on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.is_admin()));

-- trips: anyone reads published rows; admins read everything and are the only writers.
create policy trips_select_published on public.trips for select to anon, authenticated
  using (status = 'published' or (select public.is_admin()));
create policy trips_insert_admin on public.trips for insert to authenticated
  with check ((select public.is_admin()));
create policy trips_update_admin on public.trips for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy trips_delete_admin on public.trips for delete to authenticated
  using ((select public.is_admin()));

-- trip_internal: admins only, for everything.
create policy trip_internal_admin on public.trip_internal for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- ── Storage: the trip-images bucket ──────────────────────────────────────────────────────────────────────
-- Public bucket: files are readable by their address (that is how the homepage shows them) with no policy.
-- 5 MB and three image types, enforced by Storage itself. Only admins can list, add, replace or remove.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('trip-images', 'trip-images', true, 5242880, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

create policy trip_images_admin_select on storage.objects for select to authenticated
  using (bucket_id = 'trip-images' and (select public.is_admin()));
create policy trip_images_admin_insert on storage.objects for insert to authenticated
  with check (bucket_id = 'trip-images' and (select public.is_admin()));
create policy trip_images_admin_update on storage.objects for update to authenticated
  using (bucket_id = 'trip-images' and (select public.is_admin()))
  with check (bucket_id = 'trip-images' and (select public.is_admin()));
create policy trip_images_admin_delete on storage.objects for delete to authenticated
  using (bucket_id = 'trip-images' and (select public.is_admin()));
