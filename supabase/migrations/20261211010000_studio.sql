-- Courtside Studio (IMPLEMENTATION_PLAN.md section 14): trip stages and ops fields, hosts, trip pages (draft and
-- published), the media library, and private inquiries from the two-step modal. Additive: existing tables keep
-- their columns and rules, and nothing here touches the Google Sheet, Drive or email setup.

-- ── Hosts ────────────────────────────────────────────────────────────────────────────────────────────────
create table public.hosts (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and char_length(slug) <= 60),
  name text not null check (char_length(btrim(name)) between 1 and 80),
  first_name text not null check (char_length(btrim(first_name)) between 1 and 40),
  badge_text text not null default '' check (char_length(badge_text) <= 30),
  headshot_url text not null default '' check (headshot_url = '' or (headshot_url ~ '^(/assets/|https://)' and headshot_url !~ '[[:space:]"''<>]')),
  profile_url text not null default '' check (profile_url = '' or (profile_url ~ '^(/($|[^/\\])|https://)' and profile_url !~ '[[:space:]"''<>]')),
  profile_id uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
insert into public.hosts (slug, name, first_name, badge_text, headshot_url, profile_url)
values ('katie', 'Katie Dellich', 'Katie', 'HOSTED BY KATIE', '/assets/katie.jpg', '/hosts/katie');

-- ── Trips: stage and the public ops fields ───────────────────────────────────────────────────────────────
-- teaser       a card that gauges demand (Coming Soon; opens the interest dialog)
-- in_progress  the same card for visitors while the page is being built in Studio
-- live         a bookable trip: the card links to its page at /trips/<slug>
-- archived     hidden from visitors
create type public.trip_stage as enum ('teaser', 'in_progress', 'live', 'archived');
alter table public.trips
  add column stage public.trip_stage not null default 'teaser',
  add column page_kind text not null default 'template' check (page_kind in ('template', 'custom')), -- custom: a hand-built page (Spain)
  add column host_ref uuid references public.hosts (id) on delete set null,
  add column dates_text text not null default '' check (char_length(dates_text) <= 80),
  add column nights integer check (nights is null or nights between 1 and 60),
  add column price_per_player integer check (price_per_player is null or price_per_player between 0 and 1000000),
  add column fora_estimate integer check (fora_estimate is null or fora_estimate between 0 and 1000000),
  add column max_guests integer check (max_guests is null or max_guests between 1 and 500);

alter table public.trip_internal add column ops_notes text check (ops_notes is null or char_length(ops_notes) <= 4000);

-- The stage drives the card (public/cms/trips.js reads these columns). Template trips get their badge, footer and
-- link from the stage; a custom page (Spain) keeps whatever its row says.
create function public.trips_stage_sync() returns trigger
  language plpgsql set search_path = public as $$
declare host_badge text;
begin
  new.whole_card_link := (new.stage = 'live');
  if new.page_kind = 'template' then
    if new.stage = 'live' then
      select nullif(badge_text, '') into host_badge from public.hosts where id = new.host_ref;
      new.badge := coalesce(host_badge, 'NOW BOOKING');
      new.footer_note := coalesce(nullif(new.dates_text, ''), 'Dates on request');
      new.cta_label := 'Explore the trip ↗';
      new.inquiry_url := '/trips/' || new.slug;
    else
      new.badge := 'COMING SOON';
      new.footer_note := coalesce(nullif(new.dates_text, ''), 'Register your interest');
      new.cta_label := 'Keep me posted ↗';
      new.inquiry_url := '#/waitlist';
    end if;
  end if;
  return new;
end $$;
revoke all on function public.trips_stage_sync() from public, anon, authenticated;

-- What exists today: Spain is live on its own hand-built page; everything else is a teaser.
update public.trips set stage = 'live', page_kind = 'custom', dates_text = 'January 10 – March 6, 2027', nights = 6, price_per_player = 3500, fora_estimate = 1500,
  host_ref = (select id from public.hosts where slug = 'katie') where slug = 'spanish-offseason';
create trigger trips_stage_sync before insert or update on public.trips for each row execute function public.trips_stage_sync();

-- Visitors no longer see archived trips. (Admins still see everything.)
drop policy trips_select_published on public.trips;
create policy trips_select_published on public.trips for select to anon, authenticated
  using ((status = 'published' and stage <> 'archived') or (select public.is_admin()));

alter table public.hosts enable row level security;
revoke all on public.hosts from anon, authenticated;
grant select on public.hosts to anon, authenticated;
grant insert, update, delete on public.hosts to authenticated;
create policy hosts_select_all on public.hosts for select to anon, authenticated using (true);
create policy hosts_write_admin on public.hosts for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));

-- ── Trip pages ───────────────────────────────────────────────────────────────────────────────────────────
-- trip_page_drafts: what the admin is editing in Studio (autosaved). Admins only.
-- trip_pages:       what visitors read at /trips/<slug>. Written when an admin publishes; readable by the public
--                   only while the trip is live. Two tables because row security cannot hide one column of a row.
create table public.trip_page_drafts (
  trip_id uuid primary key references public.trips (id) on delete cascade,
  content jsonb not null default '{}'::jsonb check (jsonb_typeof(content) = 'object' and pg_column_size(content) < 100000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
create table public.trip_pages (
  trip_id uuid primary key references public.trips (id) on delete cascade,
  content jsonb not null check (jsonb_typeof(content) = 'object' and pg_column_size(content) < 100000),
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null
);
create trigger trip_page_drafts_touch before insert or update on public.trip_page_drafts for each row execute function public.touch_row_by();
create trigger trip_pages_touch before insert or update on public.trip_pages for each row execute function public.touch_row_by();
alter table public.trip_page_drafts enable row level security;
alter table public.trip_pages enable row level security;
revoke all on public.trip_page_drafts, public.trip_pages from anon, authenticated;
grant select on public.trip_pages to anon, authenticated;
grant insert, update, delete on public.trip_pages to authenticated;
grant select, insert, update, delete on public.trip_page_drafts to authenticated;
create policy trip_page_drafts_admin on public.trip_page_drafts for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
create policy trip_pages_select_live on public.trip_pages for select to anon, authenticated
  using ((select public.is_admin()) or exists (select 1 from public.trips t where t.id = trip_id and t.stage = 'live' and t.status = 'published'));
create policy trip_pages_write_admin on public.trip_pages for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- ── Media library ("Courtside Library") ──────────────────────────────────────────────────────────────────
create table public.media (
  id uuid primary key default gen_random_uuid(),
  url text not null check (char_length(url) <= 500 and url ~ '^(/assets/|https://)' and url !~ '[[:space:]"''<>]'),
  path text,                                   -- the object in the trip-images bucket; null for site assets
  alt text not null default '' check (char_length(alt) <= 160),
  tags text[] not null default '{}' check (tags <@ array['Tennis', 'Mountains', 'Desert', 'Forest', 'City', 'Coast', 'Dining']),
  created_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null
);
alter table public.media enable row level security;
revoke all on public.media from anon, authenticated;
grant select on public.media to anon, authenticated;
grant insert, update, delete on public.media to authenticated;
create policy media_select_all on public.media for select to anon, authenticated using (true);
create policy media_write_admin on public.media for all to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
insert into public.media (url, alt, tags) values
  ('/assets/hero.webp', 'A tennis player serving on a sunlit clay court', array['Tennis']),
  ('/assets/katie.jpg', 'Katie celebrating on a clay court in Spain', array['Tennis']),
  ('/assets/court.jpg', 'A clay tennis court', array['Tennis']),
  ('/assets/spain.jpg', 'Alicante castle and the Mediterranean', array['Coast', 'City']),
  ('/assets/coast.jpg', 'The Mediterranean coast', array['Coast']),
  ('/assets/mallorca.jpg', 'Coastal landscape in Mallorca', array['Coast', 'City']),
  ('/assets/charleston.jpg', 'Moss-draped trees in Charleston', array['Forest']),
  ('/assets/private-trip.jpg', 'Friends sharing a long outdoor dinner table at dusk', array['Dining']);

-- ── Private inquiries (the two-step "private experience" modal) ──────────────────────────────────────────
-- No visitor can read or write this table directly. Step 1 and step 2 go through the two functions below, which
-- the site's server calls; the row can only be completed by whoever holds the token step 1 returned.
create table public.private_inquiries (
  id uuid primary key default gen_random_uuid(),
  edit_token uuid not null default gen_random_uuid(),
  first_name text not null check (char_length(btrim(first_name)) between 1 and 80 and first_name !~ '[<>]'),
  email text not null check (char_length(email) <= 254 and email ~ '^[^@[:space:]<>]+@[^@[:space:]<>]+\.[^@[:space:]<>]+$'),
  destination text not null check (char_length(btrim(destination)) between 1 and 160),
  timing text check (timing is null or timing in ('Spring 2027', 'Summer 2027', 'Fall 2027', 'Flexible')),
  group_size text check (group_size is null or group_size in ('4–6', '7–10', '11+')),
  committed text check (committed is null or committed in ('Just me so far', '2–3 committed', '4+ locked in')),
  note text not null default '' check (char_length(note) <= 300),
  source text not null default '' check (char_length(source) <= 80),
  completion_status text not null default 'partial' check (completion_status in ('partial', 'complete')),
  intent_tier text check (intent_tier is null or intent_tier in ('A', 'B', 'C')),
  status text not null default 'new' check (status in ('new', 'contacted', 'proposal_sent')),
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  followup_sent_at timestamptz,
  updated_at timestamptz not null default now()
);
create index private_inquiries_recent on public.private_inquiries (created_at desc);
create trigger private_inquiries_touch before update on public.private_inquiries for each row execute function public.touch_row();
alter table public.private_inquiries enable row level security;
revoke all on public.private_inquiries from anon, authenticated;
grant select on public.private_inquiries to authenticated;
grant update (status) on public.private_inquiries to authenticated;   -- the one thing an admin changes
grant delete on public.private_inquiries to authenticated;
create policy private_inquiries_select_admin on public.private_inquiries for select to authenticated using ((select public.is_admin()));
create policy private_inquiries_update_admin on public.private_inquiries for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy private_inquiries_delete_admin on public.private_inquiries for delete to authenticated using ((select public.is_admin()));

-- Step 1: name, email, destination. Saved at once as 'partial' so a visitor who stops here is not lost.
create function public.private_inquiry_start(p_first_name text, p_email text, p_destination text, p_source text default '')
  returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.private_inquiries;
begin
  if (select count(*) from public.private_inquiries where created_at > now() - interval '1 hour') >= 120 then
    raise exception 'Too many inquiries right now. Please try again later.' using errcode = '53400';
  end if;
  insert into public.private_inquiries (first_name, email, destination, source)
  values (btrim(p_first_name), lower(btrim(p_email)), btrim(p_destination), left(coalesce(p_source, ''), 80))
  returning * into r;
  return jsonb_build_object('id', r.id, 'token', r.edit_token);
end $$;

-- Step 2: the three answers and an optional note. Only with the token from step 1, and only once.
-- The intent tier is decided here, by the database: 4+ locked in = A, 2–3 committed = B, just me = C.
create function public.private_inquiry_complete(p_id uuid, p_token uuid, p_timing text, p_group_size text, p_committed text, p_note text default '')
  returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.private_inquiries;
begin
  update public.private_inquiries
     set timing = p_timing, group_size = p_group_size, committed = p_committed, note = left(btrim(coalesce(p_note, '')), 300),
         completion_status = 'complete', completed_at = now(),
         intent_tier = case p_committed when '4+ locked in' then 'A' when '2–3 committed' then 'B' else 'C' end
   where id = p_id and edit_token = p_token and completion_status = 'partial'
     and p_timing is not null and p_group_size is not null and p_committed is not null
  returning * into r;
  if r.id is null then
    raise exception 'This inquiry cannot be completed.' using errcode = '42501';
  end if;
  return jsonb_build_object('id', r.id, 'first_name', r.first_name, 'email', r.email, 'destination', r.destination, 'timing', r.timing,
    'group_size', r.group_size, 'committed', r.committed, 'note', r.note, 'intent_tier', r.intent_tier, 'source', r.source, 'created_at', r.created_at);
end $$;
revoke all on function public.private_inquiry_start(text, text, text, text), public.private_inquiry_complete(uuid, uuid, text, text, text, text) from public;
grant execute on function public.private_inquiry_start(text, text, text, text), public.private_inquiry_complete(uuid, uuid, text, text, text, text) to anon, authenticated;

-- ── The 48-hour follow-up (run by the site's daily job) ──────────────────────────────────────────────────
-- The job has no user. It proves itself with a token whose SHA-256 is stored here; the token itself lives only in
-- the server's environment. With it the job can do exactly two things: list the inquiries that are due, and mark
-- one as sent. Nobody can read this table.
create table public.server_tokens (
  name text primary key,
  token_sha256 text not null check (token_sha256 ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now()
);
alter table public.server_tokens enable row level security;
revoke all on public.server_tokens from anon, authenticated;

create function public.server_token_ok(p_token text) returns boolean
  language sql stable security definer set search_path = public as $$
  select coalesce(char_length(p_token) >= 32, false)
     and exists (select 1 from public.server_tokens where name = 'studio' and token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex'));
$$;
revoke all on function public.server_token_ok(text) from public, anon, authenticated;

-- Due: finished at least 48 hours ago (and within the last 21 days), still 'new' (nobody marked it Contacted),
-- and not already followed up.
create function public.private_followups_due(p_token text) returns jsonb
  language plpgsql security definer set search_path = public as $$
begin
  if not public.server_token_ok(p_token) then raise exception 'not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'first_name', first_name, 'email', email, 'destination', destination) order by completed_at)
    from public.private_inquiries
    where completion_status = 'complete' and status = 'new' and followup_sent_at is null
      and completed_at <= now() - interval '48 hours' and completed_at > now() - interval '21 days'), '[]'::jsonb);
end $$;
create function public.private_followup_sent(p_token text, p_id uuid) returns boolean
  language plpgsql security definer set search_path = public as $$
begin
  if not public.server_token_ok(p_token) then raise exception 'not allowed' using errcode = '42501'; end if;
  update public.private_inquiries set followup_sent_at = now() where id = p_id and followup_sent_at is null and status = 'new';
  return found;
end $$;
revoke all on function public.private_followups_due(text), public.private_followup_sent(text, uuid) from public;
grant execute on function public.private_followups_due(text), public.private_followup_sent(text, uuid) to anon, authenticated;

-- ── trip_interest: let a visitor ask for a place on a live trip too (same table, same rules) ─────────────
alter table public.trip_interest add column kind text not null default 'interest' check (kind in ('interest', 'request'));
grant insert (kind) on public.trip_interest to anon, authenticated;
