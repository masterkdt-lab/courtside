-- Trip requests and the roster (2026-12-11). Additive. The two-step "Request your place" modal on a Studio trip
-- page saves into trip_interest (the trip's sign-up list), and Studio tracks a deposit status per guest.
-- Also: the 48-hour follow-up now knows whether a private inquiry was for 2027.

alter table public.trip_interest
  add column edit_token uuid not null default gen_random_uuid(),
  add column completion_status text not null default 'complete' check (completion_status in ('partial', 'complete')),
  add column party text check (party is null or party in ('Just me', 'With a partner', 'With a group')),
  add column players text check (players is null or players in ('1', '2', '3–4', '5+')),
  add column note text not null default '' check (char_length(note) <= 300),
  add column deposit_status text not null default 'none' check (deposit_status in ('none', 'requested', 'paid')),
  add column updated_at timestamptz not null default now();
create trigger trip_interest_touch before update on public.trip_interest for each row execute function public.touch_row();

-- Admins may change one thing on a sign-up: its deposit status. (Visitors still cannot read or change the table.)
grant update (deposit_status) on public.trip_interest to authenticated;
create policy trip_interest_update_admin on public.trip_interest for update to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));

-- Step 1 of "Request your place": first name and email for a live trip, saved at once as a partial request.
-- Someone already on this trip's list (an earlier "keep me posted", or a request they are redoing) keeps their one
-- row: it becomes a request again and gets a fresh token. Returns the id and token step 2 needs.
create function public.trip_request_start(p_trip_id uuid, p_name text, p_email text)
  returns jsonb language plpgsql security definer set search_path = public as $$
declare t public.trips; r public.trip_interest; v_email text := lower(btrim(p_email));
begin
  select * into t from public.trips where id = p_trip_id and status = 'published' and stage = 'live';
  if t.id is null then raise exception 'This trip is not taking requests.' using errcode = '42501'; end if;
  if (select count(*) from public.trip_interest where created_at > now() - interval '1 hour') >= 300 then
    raise exception 'Too many sign-ups right now. Please try again later.' using errcode = '53400';
  end if;
  update public.trip_interest
     set kind = 'request', name = btrim(p_name), completion_status = 'partial', edit_token = gen_random_uuid(), party = null, players = null
   where trip_id = t.id and email = v_email
  returning * into r;
  if r.id is null then
    insert into public.trip_interest (trip_id, trip_title, name, email, kind, completion_status)
    values (t.id, left(t.title, 80), btrim(p_name), v_email, 'request', 'partial')
    returning * into r;
  end if;
  return jsonb_build_object('id', r.id, 'token', r.edit_token);
end $$;

-- Step 2: who is coming, how many players, an optional note. Only with the token from step 1, and only once.
create function public.trip_request_complete(p_id uuid, p_token uuid, p_party text, p_players text, p_note text default '')
  returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.trip_interest; t public.trips;
begin
  update public.trip_interest
     set party = p_party, players = p_players, note = left(btrim(coalesce(p_note, '')), 300), completion_status = 'complete'
   where id = p_id and edit_token = p_token and kind = 'request' and completion_status = 'partial'
     and p_party is not null and p_players is not null
  returning * into r;
  if r.id is null then raise exception 'This request cannot be completed.' using errcode = '42501'; end if;
  select * into t from public.trips where id = r.trip_id;
  return jsonb_build_object('id', r.id, 'name', r.name, 'email', r.email, 'party', r.party, 'players', r.players, 'note', r.note,
    'trip_title', coalesce(t.title, r.trip_title), 'trip_slug', t.slug, 'dates_text', t.dates_text, 'created_at', r.created_at);
end $$;
revoke all on function public.trip_request_start(uuid, text, text), public.trip_request_complete(uuid, uuid, text, text, text) from public;
grant execute on function public.trip_request_start(uuid, text, text), public.trip_request_complete(uuid, uuid, text, text, text) to anon, authenticated;

-- The follow-up job also learns whether the inquiry was for 2027, so its note does not assume a year.
create or replace function public.private_followups_due(p_token text) returns jsonb
  language plpgsql security definer set search_path = public as $$
begin
  if not public.server_token_ok(p_token) then raise exception 'not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'first_name', first_name, 'email', email, 'destination', destination, 'is_2027', is_2027) order by completed_at)
    from public.private_inquiries
    where completion_status = 'complete' and status = 'new' and followup_sent_at is null
      and completed_at <= now() - interval '48 hours' and completed_at > now() - interval '21 days'), '[]'::jsonb);
end $$;
