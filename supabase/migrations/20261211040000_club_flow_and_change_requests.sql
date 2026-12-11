-- Club Courtside flow and change requests (2026-12-11). Additive.
--
-- 1. The private inquiry is now one short form (where, first name, email) that stands on its own, followed by
--    OPTIONAL extra details (2027?, group size, how many are ready, a note). The continent question is gone; its
--    columns stay for rows that have them and are no longer written.
-- 2. The 48-hour follow-up goes to every inquiry still marked New, with or without the extra details, and the job
--    is told which it is so it can write the right note. For one without details it also gets the token that
--    lets that person add them from the email's link.
-- 3. change_requests: the admins' "Request a Change" log.

drop function public.private_inquiry_complete(uuid, uuid, text, boolean, text, text, text, text);
create function public.private_inquiry_complete(p_id uuid, p_token uuid, p_is_2027 text, p_group_size text, p_committed text, p_note text default '')
  returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.private_inquiries;
begin
  update public.private_inquiries
     set is_2027 = p_is_2027, group_size = p_group_size, committed = p_committed, note = left(btrim(coalesce(p_note, '')), 300),
         completion_status = 'complete', completed_at = now(),
         intent_tier = case p_committed when '4+ locked in' then 'A' when '2–3 committed' then 'B' else 'C' end
   where id = p_id and edit_token = p_token and completion_status = 'partial'
     and p_is_2027 is not null and p_group_size is not null and p_committed is not null
  returning * into r;
  if r.id is null then
    raise exception 'This inquiry cannot be completed.' using errcode = '42501';
  end if;
  return jsonb_build_object('id', r.id, 'first_name', r.first_name, 'email', r.email, 'destination', r.destination, 'is_2027', r.is_2027,
    'group_size', r.group_size, 'committed', r.committed, 'note', r.note, 'intent_tier', r.intent_tier, 'source', r.source, 'created_at', r.created_at);
end $$;
revoke all on function public.private_inquiry_complete(uuid, uuid, text, text, text, text) from public;
grant execute on function public.private_inquiry_complete(uuid, uuid, text, text, text, text) to anon, authenticated;

-- Due: sent in at least 48 hours ago (and within the last 21 days), still 'new' (nobody marked it Contacted), not
-- already followed up. has_details says which note to write; the token is included only when there are no details.
create or replace function public.private_followups_due(p_token text) returns jsonb
  language plpgsql security definer set search_path = public as $$
begin
  if not public.server_token_ok(p_token) then raise exception 'not allowed' using errcode = '42501'; end if;
  return coalesce((select jsonb_agg(jsonb_build_object('id', id, 'first_name', first_name, 'email', email, 'destination', destination,
      'has_details', completion_status = 'complete', 'token', case when completion_status = 'partial' then edit_token end) order by created_at)
    from public.private_inquiries
    where status = 'new' and followup_sent_at is null
      and created_at <= now() - interval '48 hours' and created_at > now() - interval '21 days'), '[]'::jsonb);
end $$;

-- ── Change requests ("Request a Change", admins only) ────────────────────────────────────────────────────
create table public.change_requests (
  id uuid primary key default gen_random_uuid(),
  category text not null check (category in ('Copy / Page Content', 'Photos / Media', 'Feature / Layout', 'Other')),
  context text not null default '' check (char_length(context) <= 200),      -- the page or trip it is about
  trip_id uuid references public.trips (id) on delete set null,
  description text not null check (char_length(btrim(description)) between 1 and 4000),
  priority text not null default 'Whenever' check (priority in ('Whenever', 'This week', 'Urgent')),
  screenshot_url text check (screenshot_url is null or (char_length(screenshot_url) <= 500 and screenshot_url ~ '^https://' and screenshot_url !~ '[[:space:]"''<>]')),
  screenshot_path text,
  status text not null default 'new' check (status in ('new', 'in_progress', 'done')),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_by_email text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index change_requests_recent on public.change_requests (created_at desc);
-- Who asked is taken from the sign-in, not from what the browser sends.
create function public.change_requests_stamp() returns trigger
  language plpgsql security definer set search_path = public as $$
begin
  new.created_by := auth.uid();
  new.created_by_email := (select email from public.profiles where id = auth.uid());
  new.status := 'new';
  return new;
end $$;
revoke all on function public.change_requests_stamp() from public, anon, authenticated;
create trigger change_requests_stamp before insert on public.change_requests for each row execute function public.change_requests_stamp();
create trigger change_requests_touch before update on public.change_requests for each row execute function public.touch_row();
alter table public.change_requests enable row level security;
revoke all on public.change_requests from anon, authenticated;
grant select, delete on public.change_requests to authenticated;
grant insert (category, context, trip_id, description, priority, screenshot_url, screenshot_path) on public.change_requests to authenticated;
grant update (status) on public.change_requests to authenticated;
create policy change_requests_admin on public.change_requests for all to authenticated
  using ((select public.is_admin())) with check ((select public.is_admin()));
