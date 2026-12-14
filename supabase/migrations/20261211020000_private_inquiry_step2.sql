-- Private inquiries, step 2 refresh (2026-12-11): "Rough timing" is replaced by two questions, which continent
-- (or "Open to anywhere") and whether the trip is for 2027. Additive: the old `timing` column stays for rows that
-- have it and is no longer written.

alter table public.private_inquiries
  add column continent text check (continent is null or continent in ('North America', 'Europe', 'South America', 'Africa', 'Asia', 'Oceania')),
  add column open_to_anywhere boolean not null default false,
  add column is_2027 text check (is_2027 is null or is_2027 in ('yes', 'no', 'unsure')),
  add constraint private_inquiries_one_place check (not (open_to_anywhere and continent is not null));

-- Step 2, new shape. Only with the token from step 1, and only once. Exactly one of "a continent" or "open to
-- anywhere" must be given. The intent tier is still decided here: 4+ locked in = A, 2–3 committed = B, just me = C.
drop function public.private_inquiry_complete(uuid, uuid, text, text, text, text);
create function public.private_inquiry_complete(p_id uuid, p_token uuid, p_continent text, p_open_to_anywhere boolean, p_is_2027 text, p_group_size text, p_committed text, p_note text default '')
  returns jsonb language plpgsql security definer set search_path = public as $$
declare r public.private_inquiries;
begin
  update public.private_inquiries
     set continent = case when coalesce(p_open_to_anywhere, false) then null else p_continent end,
         open_to_anywhere = coalesce(p_open_to_anywhere, false),
         is_2027 = p_is_2027, group_size = p_group_size, committed = p_committed, note = left(btrim(coalesce(p_note, '')), 300),
         completion_status = 'complete', completed_at = now(),
         intent_tier = case p_committed when '4+ locked in' then 'A' when '2–3 committed' then 'B' else 'C' end
   where id = p_id and edit_token = p_token and completion_status = 'partial'
     and (coalesce(p_open_to_anywhere, false) or p_continent is not null)
     and p_is_2027 is not null and p_group_size is not null and p_committed is not null
  returning * into r;
  if r.id is null then
    raise exception 'This inquiry cannot be completed.' using errcode = '42501';
  end if;
  return jsonb_build_object('id', r.id, 'first_name', r.first_name, 'email', r.email, 'destination', r.destination, 'continent', r.continent,
    'open_to_anywhere', r.open_to_anywhere, 'is_2027', r.is_2027, 'group_size', r.group_size, 'committed', r.committed, 'note', r.note,
    'intent_tier', r.intent_tier, 'source', r.source, 'created_at', r.created_at);
end $$;
revoke all on function public.private_inquiry_complete(uuid, uuid, text, boolean, text, text, text, text) from public;
grant execute on function public.private_inquiry_complete(uuid, uuid, text, boolean, text, text, text, text) to anon, authenticated;
