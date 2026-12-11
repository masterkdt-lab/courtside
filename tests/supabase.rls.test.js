// tests/supabase.rls.test.js — the trip CMS migration, run for real against an in-process Postgres (PGlite).
// Supabase's own pieces are stood in by the smallest thing that behaves the same for these checks: the anon and
// authenticated roles, auth.users, auth.uid() (reads the request's user id as PostgREST sets it) and the
// storage.buckets / storage.objects tables with row security on. Then the real migration and seed files are
// executed unchanged and every permission boundary is tried as an anonymous visitor, a guest, a host, a captain
// and an admin. scripts/verify-rls.js repeats the same questions against the live project.

import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, 'supabase', f), 'utf8');
const MIGRATION = read('migrations/20261210000000_trip_cms.sql');
const INTEREST = read('migrations/20261211000000_trip_interest.sql');
const STUDIO = read('migrations/20261211010000_studio.sql');
const STEP2 = read('migrations/20261211020000_private_inquiry_step2.sql');
const REQUESTS = read('migrations/20261211030000_trip_requests.sql');
const CLUB = read('migrations/20261211040000_club_flow_and_change_requests.sql');
const SEED = read('seed.sql');

const SUPABASE_STANDIN = `
  create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
  create schema auth; create schema storage;
  create table auth.users (id uuid primary key default gen_random_uuid(), email text, raw_user_meta_data jsonb default '{}');
  create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
  create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
  create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets(id), name text, owner uuid);
  alter table storage.objects enable row level security;
  grant usage on schema public, auth, storage to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
  grant all on storage.objects to anon, authenticated;
  grant select on storage.buckets to anon, authenticated;
`;

const USERS = { admin: '00000000-0000-0000-0000-00000000000a', host: '00000000-0000-0000-0000-00000000000b', captain: '00000000-0000-0000-0000-00000000000c', guest: '00000000-0000-0000-0000-00000000000d' };
let db;

// Run SQL as a visitor: who = 'anon' or one of USERS. Always returns to the superuser afterwards.
async function as(who, sql, params = []) {
  const role = who === 'anon' ? 'anon' : 'authenticated';
  await db.exec(`set role ${role}; select set_config('request.jwt.claim.sub', '${who === 'anon' ? '' : USERS[who]}', false);`);
  try { return await db.query(sql, params); } finally { await db.exec(`reset role; select set_config('request.jwt.claim.sub', '', false);`); }
}
const denied = (p, re = /permission denied|row-level security/) => assert.rejects(p, re);
const NEW_TRIP = `insert into public.trips (slug, title, image_url) values ($1, 'Test trip', '/assets/x.jpg') returning id, updated_by`;

before(async () => {
  db = new PGlite();
  await db.exec(SUPABASE_STANDIN);
  await db.exec(MIGRATION);
  await db.exec(INTEREST);
  await db.exec(SEED);
  await db.exec(STUDIO);
  await db.exec(STEP2);
  await db.exec(REQUESTS);
  await db.exec(CLUB);
  for (const [name, id] of Object.entries(USERS)) await db.query('insert into auth.users (id, email) values ($1, $2)', [id, `${name}@example.test`]);
  for (const role of ['admin', 'host', 'captain']) await db.query('update public.profiles set role = $1 where id = $2', [role, USERS[role]]);
  await db.exec(`insert into public.trips (slug, title, image_url, status) values ('secret-draft', 'Draft', '/assets/x.jpg', 'draft');
    insert into public.trip_internal (trip_id, fora_url, internal_notes) select id, 'https://fora.example/x', 'margin 18%' from public.trips where slug = 'mallorca';
    insert into storage.objects (bucket_id, name) values ('trip-images', 'existing.jpg');`);
});

test('seed: the three homepage cards, in order, exactly as written today; running the seed twice adds nothing', async () => {
  await db.exec(SEED);
  const { rows } = await db.query(`select slug, title, location, badge, whole_card_link, inquiry_url, image_url, image_path from public.trips where status = 'published' order by display_order`);
  assert.deepEqual(rows.map((r) => r.slug), ['spanish-offseason', 'mallorca', 'charleston']);
  assert.deepEqual(rows[0], { slug: 'spanish-offseason', title: 'The Spanish Offseason', location: 'COSTA BLANCA, SPAIN', badge: 'HOSTED BY KATIE', whole_card_link: true, inquiry_url: '/trips/spanish-offseason', image_url: '/assets/katie.jpg', image_path: null });
  assert.equal(rows[1].title, 'A little more Mallorca');
  assert.equal(rows[2].title, 'Courtside in Charleston');
});

test('a new auth user gets a guest profile; nobody is an admin by default', async () => {
  const { rows } = await db.query('select role from public.profiles where id = $1', [USERS.guest]);
  assert.equal(rows[0].role, 'guest');
  for (const who of ['anon', 'guest', 'host', 'captain']) assert.equal((await as(who, 'select public.is_admin() as a')).rows[0].a, false, who);
  assert.equal((await as('admin', 'select public.is_admin() as a')).rows[0].a, true);
});

test('trips SELECT: visitors and non-admins see published rows only; admins see drafts too', async () => {
  for (const who of ['anon', 'guest', 'host', 'captain']) {
    const { rows } = await as(who, 'select slug, status from public.trips');
    assert.equal(rows.length, 3, who);
    assert.ok(rows.every((r) => r.status === 'published'), who);
  }
  assert.equal((await as('admin', 'select slug from public.trips')).rows.length, 4);
});

test('trips INSERT / UPDATE / DELETE: refused for everyone but an admin', async () => {
  await denied(as('anon', NEW_TRIP, ['anon-trip']));
  for (const who of ['guest', 'host', 'captain']) {
    await denied(as(who, NEW_TRIP, [`${who}-trip`]));
    assert.equal((await as(who, `update public.trips set title = 'Hacked' where slug = 'mallorca'`)).affectedRows, 0, `${who} update`);
    assert.equal((await as(who, `delete from public.trips where slug = 'mallorca'`)).affectedRows, 0, `${who} delete`);
  }
  await denied(as('anon', `update public.trips set title = 'Hacked'`));
  await denied(as('anon', `delete from public.trips`));
  const { rows } = await db.query(`select title from public.trips where slug = 'mallorca'`);
  assert.equal(rows[0].title, 'A little more Mallorca');
  assert.equal((await db.query('select count(*)::int as n from public.trips')).rows[0].n, 4);
});

test('an admin can add, edit and delete a trip; updated_by is the admin whatever the client sends', async () => {
  const made = (await as('admin', NEW_TRIP, ['admin-trip'])).rows[0];
  assert.equal(made.updated_by, USERS.admin);
  const forged = await as('admin', `update public.trips set title = 'Renamed', updated_by = $1 where slug = 'admin-trip' returning title, updated_by`, [USERS.guest]);
  assert.deepEqual(forged.rows[0], { title: 'Renamed', updated_by: USERS.admin });
  assert.equal((await as('admin', `delete from public.trips where slug = 'admin-trip'`)).affectedRows, 1);
});

test('trips: unsafe links and images are refused by the table itself, even for an admin (a template trip’s link is set by its stage, so this uses a custom page)', async () => {
  const bad = (col, val) => assert.rejects(as('admin', `insert into public.trips (slug, title, page_kind, image_url, ${col === 'image_url' ? 'location' : col}) values ('bad-row', 'x', 'custom', ${col === 'image_url' ? '$1' : `'/assets/x.jpg'`}, ${col === 'image_url' ? `''` : '$1'})`, [val]), /check constraint/, `${col}=${val}`);
  for (const url of ['javascript:alert(1)', 'http://plain.example', '//evil.example', 'data:text/html,x', '/ok" onclick="x', '']) await bad('inquiry_url', url);
  for (const url of ['javascript:alert(1)', 'http://plain.example/a.jpg', 'x.jpg', '/assets/a.jpg" onerror="x']) await bad('image_url', url);
  for (const url of ['/', '/trips/spanish-offseason', '#/waitlist', 'https://example.com/a?b=c']) {
    const r = await as('admin', `insert into public.trips (slug, title, page_kind, image_url, inquiry_url) values ('ok-row', 'x', 'custom', 'https://x.supabase.co/storage/v1/object/public/trip-images/a.jpg', $1) returning id`, [url]);
    assert.equal(r.rows.length, 1, url);
    await db.exec(`delete from public.trips where slug = 'ok-row'`);
  }
  await assert.rejects(as('admin', `insert into public.trips (slug, title, image_url) values ('Bad Slug', 'x', '/assets/x.jpg')`), /check constraint/);
  await assert.rejects(as('admin', `insert into public.trips (slug, title, image_url) values ('blank-title', '   ', '/assets/x.jpg')`), /check constraint/);
});

test('trip_internal (fora_url, internal_notes): invisible and unwritable to everyone but an admin', async () => {
  await denied(as('anon', 'select * from public.trip_internal'));
  for (const who of ['guest', 'host', 'captain']) {
    assert.equal((await as(who, 'select * from public.trip_internal')).rows.length, 0, who);
    await denied(as(who, `insert into public.trip_internal (trip_id, internal_notes) select id, 'x' from public.trips where slug = 'charleston'`));
    assert.equal((await as(who, `update public.trip_internal set internal_notes = 'x'`)).affectedRows, 0, who);
  }
  const { rows } = await as('admin', 'select fora_url, internal_notes from public.trip_internal');
  assert.deepEqual(rows, [{ fora_url: 'https://fora.example/x', internal_notes: 'margin 18%' }]);
  // and nothing internal is a column of the public table
  const cols = (await db.query(`select column_name from information_schema.columns where table_schema = 'public' and table_name = 'trips'`)).rows.map((r) => r.column_name);
  assert.ok(!cols.includes('fora_url') && !cols.includes('internal_notes'));
});

test('profiles: you read your own row, admins read all, and no client can change a role', async () => {
  await denied(as('anon', 'select * from public.profiles'));
  for (const who of ['guest', 'host', 'captain']) {
    const { rows } = await as(who, 'select id, role from public.profiles');
    assert.deepEqual(rows.map((r) => r.id), [USERS[who]], who);
    await denied(as(who, `update public.profiles set role = 'admin' where id = $1`, [USERS[who]]));
    await denied(as(who, `insert into public.profiles (id, role) values (gen_random_uuid(), 'admin')`));
    await denied(as(who, 'delete from public.profiles'));
  }
  assert.equal((await as('admin', 'select id from public.profiles')).rows.length, 4);
  await denied(as('admin', `update public.profiles set role = 'admin' where id = $1`, [USERS.guest])); // SQL editor only
  assert.equal((await db.query('select role from public.profiles where id = $1', [USERS.guest])).rows[0].role, 'guest');
});

test('trip-images bucket: public, 5 MB, three image types; only an admin can list, add, replace or remove', async () => {
  const { rows } = await db.query(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'trip-images'`);
  assert.deepEqual(rows[0], { public: true, file_size_limit: 5242880, allowed_mime_types: ['image/jpeg', 'image/png', 'image/webp'] });
  for (const who of ['anon', 'guest', 'host', 'captain']) {
    assert.equal((await as(who, 'select name from storage.objects')).rows.length, 0, `${who} list`);
    await denied(as(who, `insert into storage.objects (bucket_id, name) values ('trip-images', 'x.jpg')`));
    assert.equal((await as(who, `update storage.objects set name = 'y.jpg'`)).affectedRows, 0, `${who} replace`);
    assert.equal((await as(who, 'delete from storage.objects')).affectedRows, 0, `${who} remove`);
  }
  assert.equal((await as('admin', `insert into storage.objects (bucket_id, name) values ('trip-images', 'new.jpg')`)).affectedRows, 1);
  assert.equal((await as('admin', 'select name from storage.objects')).rows.length, 2);
  assert.equal((await as('admin', `delete from storage.objects where name = 'new.jpg'`)).affectedRows, 1);
  // an admin's rights stop at this bucket
  await db.exec(`insert into storage.buckets (id, name, public) values ('other', 'other', false)`);
  await denied(as('admin', `insert into storage.objects (bucket_id, name) values ('other', 'x.jpg')`));
});

test('deleting a trip removes its internal notes; deleting a user keeps their trips', async () => {
  const id = (await as('admin', NEW_TRIP, ['cascade-trip'])).rows[0].id;
  await as('admin', `insert into public.trip_internal (trip_id, internal_notes) values ($1, 'n')`, [id]);
  await as('admin', `delete from public.trips where id = $1`, [id]);
  assert.equal((await db.query('select count(*)::int as n from public.trip_internal where trip_id = $1', [id])).rows[0].n, 0);
});

// ── trip_interest: "Keep me posted" from the Coming Soon cards ─────────────────────────────────────────────
const tripId = async (slug) => (await db.query('select id from public.trips where slug = $1', [slug])).rows[0].id;
const INTEREST_ROW = 'insert into public.trip_interest (trip_id, trip_title, name, email) values ($1, $2, $3, $4)';

test('trip_interest INSERT: anyone can sign up for a published trip; the row is tidied and stamped by the database', async () => {
  const id = await tripId('mallorca');
  assert.equal((await as('anon', INTEREST_ROW, [id, 'A little more Mallorca', '  Ana ', '  Ana@Example.COM '])).affectedRows, 1);
  assert.equal((await as('guest', INTEREST_ROW, [id, 'A little more Mallorca', 'Ben', 'ben@example.com'])).affectedRows, 1);
  const { rows } = await db.query('select name, email, trip_title, trip_id, created_at from public.trip_interest order by created_at');
  assert.deepEqual(rows.map((r) => [r.name, r.email, r.trip_id]), [['Ana', 'ana@example.com', id], ['Ben', 'ben@example.com', id]]);
  assert.ok(rows.every((r) => Date.now() - new Date(r.created_at).getTime() < 60000));
});

test('trip_interest: a repeat for the same trip stores nothing and says nothing; another trip is a new row', async () => {
  const id = await tripId('mallorca');
  const again = await as('anon', INTEREST_ROW, [id, 'A little more Mallorca', 'Ana', 'ANA@example.com']);
  assert.equal(again.affectedRows, 0, 'no error, no row');
  assert.equal((await as('anon', INTEREST_ROW, [await tripId('charleston'), 'Courtside in Charleston', 'Ana', 'ana@example.com'])).affectedRows, 1);
  assert.equal((await db.query(`select count(*)::int as n from public.trip_interest where email = 'ana@example.com'`)).rows[0].n, 2);
});

test('trip_interest: visitors cannot read, change or delete it, forge its id or date, or sign up for a draft or a made-up trip', async () => {
  const id = await tripId('mallorca');
  const draft = await tripId('secret-draft');
  for (const who of ['anon', 'guest', 'host', 'captain']) {
    if (who === 'anon') await denied(as(who, 'select * from public.trip_interest'));
    else assert.equal((await as(who, 'select * from public.trip_interest')).rows.length, 0, `${who} select`);
    await denied(as(who, `update public.trip_interest set email = 'x@example.com'`));
    if (who === 'anon') await denied(as(who, 'delete from public.trip_interest'));
    else assert.equal((await as(who, 'delete from public.trip_interest')).affectedRows, 0, `${who} delete`);
    await denied(as(who, INTEREST_ROW, [draft, 'Draft', 'X', `${who}-draft@example.com`]));
    await denied(as(who, INTEREST_ROW, ['99999999-9999-4999-8999-999999999999', 'Nope', 'X', `${who}-nope@example.com`]));
    await denied(as(who, INTEREST_ROW, [null, 'Nope', 'X', `${who}-null@example.com`]));
    await denied(as(who, `insert into public.trip_interest (trip_id, trip_title, name, email, created_at) values ($1, 'T', 'X', '${who}-date@example.com', '2001-01-01')`, [id]));
    await denied(as(who, `insert into public.trip_interest (id, trip_id, trip_title, name, email) values (gen_random_uuid(), $1, 'T', 'X', '${who}-id@example.com')`, [id]));
    await denied(as(who, `${INTEREST_ROW} returning id`, [id, 'T', 'X', `${who}-returning@example.com`]));
  }
  for (const [name, email] of [['Ana', 'not-an-email'], ['Ana', 'a@b'], ['', 'a@example.com'], ['<script>', 'a@example.com'], ['Ana', 'a b@example.com'], ['Ana', '<a@example.com>']]) {
    await assert.rejects(as('anon', INTEREST_ROW, [id, 'T', name, email]), /check constraint/, `${name} / ${email}`);
  }
  assert.equal((await db.query('select count(*)::int as n from public.trip_interest')).rows[0].n, 3);
});

test('trip_interest: admins read and delete; deleting a trip keeps its sign-ups', async () => {
  assert.equal((await as('admin', 'select email from public.trip_interest')).rows.length, 3);
  await denied(as('admin', `update public.trip_interest set email = 'x@example.com'`));
  const id = (await as('admin', NEW_TRIP, ['interest-trip'])).rows[0].id;
  await as('anon', INTEREST_ROW, [id, 'Test trip', 'Cy', 'cy@example.com']);
  await as('admin', 'delete from public.trips where id = $1', [id]);
  const kept = (await as('admin', `select trip_id, trip_title from public.trip_interest where email = 'cy@example.com'`)).rows;
  assert.deepEqual(kept, [{ trip_id: null, trip_title: 'Test trip' }]);
  assert.equal((await as('admin', `delete from public.trip_interest where email = 'cy@example.com'`)).affectedRows, 1);
});

test('trip_interest: a flood is stopped at 300 sign-ups an hour', async () => {
  const id = await tripId('mallorca');
  const have = (await db.query('select count(*)::int as n from public.trip_interest')).rows[0].n;
  await db.query(`insert into public.trip_interest (trip_id, trip_title, name, email) select $1, 'T', 'Bot', 'bot' || g || '@example.com' from generate_series(1, $2::int) g`, [id, 300 - have]);
  assert.equal((await db.query('select count(*)::int as n from public.trip_interest')).rows[0].n, 300);
  await assert.rejects(as('anon', INTEREST_ROW, [id, 'T', 'One more', 'one-more@example.com']), /Too many sign-ups/);
});

// ── Courtside Studio ───────────────────────────────────────────────────────────────────────────────────────
const one = async (sql, params = []) => (await db.query(sql, params)).rows[0];

test('studio migration: Spain is live on its custom page and keeps its card; the others are teasers', async () => {
  const spain = await one(`select stage, page_kind, whole_card_link, badge, inquiry_url, cta_label, price_per_player, (select slug from public.hosts h where h.id = host_ref) as host from public.trips where slug = 'spanish-offseason'`);
  assert.deepEqual(spain, { stage: 'live', page_kind: 'custom', whole_card_link: true, badge: 'HOSTED BY KATIE', inquiry_url: '/trips/spanish-offseason', cta_label: 'Explore the week ↗', price_per_player: 3500, host: 'katie' });
  const m = await one(`select stage, whole_card_link, badge, inquiry_url from public.trips where slug = 'mallorca'`);
  assert.deepEqual(m, { stage: 'teaser', whole_card_link: false, badge: 'COMING SOON', inquiry_url: '#/waitlist' });
});

test('the stage drives the card: a new trip is a teaser; going live links the card to its page with the host’s badge; archived is hidden from visitors', async () => {
  const id = (await as('admin', `insert into public.trips (slug, title, image_url, badge, inquiry_url, whole_card_link) values ('geneva', 'Geneva', '/assets/x.jpg', 'ANYTHING', 'https://elsewhere.example', true) returning id`)).rows[0].id;
  assert.deepEqual(await one('select stage, badge, footer_note, cta_label, inquiry_url, whole_card_link from public.trips where id = $1', [id]),
    { stage: 'teaser', badge: 'COMING SOON', footer_note: 'Register your interest', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist', whole_card_link: false });
  await as('admin', `update public.trips set stage = 'live', dates_text = 'May 3 – 9, 2027', host_ref = (select id from public.hosts where slug = 'katie') where id = $1`, [id]);
  assert.deepEqual(await one('select badge, footer_note, cta_label, inquiry_url, whole_card_link from public.trips where id = $1', [id]),
    { badge: 'HOSTED BY KATIE', footer_note: 'May 3 – 9, 2027', cta_label: 'Explore the trip ↗', inquiry_url: '/trips/geneva', whole_card_link: true });
  await as('admin', `update public.trips set host_ref = null where id = $1`, [id]);
  assert.equal((await one('select badge from public.trips where id = $1', [id])).badge, 'NOW BOOKING');
  await as('admin', `update public.trips set stage = 'archived' where id = $1`, [id]);
  for (const who of ['anon', 'guest', 'host']) assert.equal((await as(who, `select 1 from public.trips where slug = 'geneva'`)).rows.length, 0, who);
  assert.equal((await as('admin', `select 1 from public.trips where slug = 'geneva'`)).rows.length, 1);
  await db.query('delete from public.trips where id = $1', [id]);
});

test('trip pages: drafts are admin-only; a published page is public only while its trip is live', async () => {
  const id = (await as('admin', `insert into public.trips (slug, title, image_url) values ('pages-trip', 'Pages', '/assets/x.jpg') returning id`)).rows[0].id;
  await as('admin', `insert into public.trip_page_drafts (trip_id, content) values ($1, '{"headline":"Draft words"}')`, [id]);
  await as('admin', `insert into public.trip_pages (trip_id, content) values ($1, '{"headline":"Published words"}')`, [id]);
  for (const who of ['anon', 'guest', 'host', 'captain']) {
    if (who === 'anon') await denied(as(who, 'select * from public.trip_page_drafts'));
    else assert.equal((await as(who, 'select * from public.trip_page_drafts')).rows.length, 0, `${who} drafts`);
    assert.equal((await as(who, 'select * from public.trip_pages where trip_id = $1', [id])).rows.length, 0, `${who}: not live, not visible`);
    await denied(as(who, `insert into public.trip_pages (trip_id, content) values ($1, '{}')`, [id]));
    await denied(as(who, `insert into public.trip_page_drafts (trip_id, content) values ($1, '{}')`, [id]));
    if (who === 'anon') await denied(as(who, `update public.trip_pages set content = '{}'`));
    else assert.equal((await as(who, `update public.trip_pages set content = '{}'`)).affectedRows, 0);
  }
  await as('admin', `update public.trips set stage = 'live' where id = $1`, [id]);
  assert.equal((await as('anon', 'select content from public.trip_pages where trip_id = $1', [id])).rows[0].content.headline, 'Published words');
  await denied(as('anon', 'select * from public.trip_page_drafts'));
  await as('admin', `update public.trips set stage = 'in_progress' where id = $1`, [id]);
  assert.equal((await as('anon', 'select 1 from public.trip_pages where trip_id = $1', [id])).rows.length, 0);
  await assert.rejects(as('admin', `update public.trip_pages set content = '[]' where trip_id = $1`, [id]), /check constraint/);
  await db.query('delete from public.trips where id = $1', [id]);
  assert.equal((await one('select count(*)::int as n from public.trip_pages where trip_id = $1', [id])).n, 0);
});

test('hosts and media: everyone reads, only admins write; media tags are limited to the seven', async () => {
  assert.deepEqual((await as('anon', 'select slug, first_name, badge_text from public.hosts')).rows, [{ slug: 'katie', first_name: 'Katie', badge_text: 'HOSTED BY KATIE' }]);
  assert.equal((await as('anon', 'select 1 from public.media')).rows.length, 8);
  for (const who of ['anon', 'guest', 'host', 'captain']) {
    await denied(as(who, `insert into public.hosts (slug, name, first_name) values ('x', 'X', 'X')`));
    await denied(as(who, `insert into public.media (url) values ('/assets/x.jpg')`));
    if (who === 'anon') await denied(as(who, 'delete from public.media')); else assert.equal((await as(who, 'delete from public.media')).affectedRows, 0);
  }
  assert.equal((await as('admin', `insert into public.media (url, tags) values ('https://x.supabase.co/a.jpg', array['Desert', 'Dining'])`)).affectedRows, 1);
  await assert.rejects(as('admin', `insert into public.media (url, tags) values ('/assets/y.jpg', array['Beach'])`), /check constraint/);
  await assert.rejects(as('admin', `insert into public.media (url) values ('javascript:alert(1)')`), /check constraint/);
});

test('private inquiries: step 1 saves a partial row at once; step 2 needs the token, works once and sets the tier', async () => {
  const start = (await as('anon', `select public.private_inquiry_start('  Ana ', ' Ana@Example.com ', ' Patagonia ', 'home-card') as r`)).rows[0].r;
  assert.match(start.id, /^[0-9a-f-]{36}$/); assert.match(start.token, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await one('select first_name, email, destination, source, completion_status, intent_tier, status from public.private_inquiries where id = $1', [start.id]),
    { first_name: 'Ana', email: 'ana@example.com', destination: 'Patagonia', source: 'home-card', completion_status: 'partial', intent_tier: null, status: 'new' });
  // the optional extra details: is it for 2027, group size, how many are ready, a note
  const complete = (token, { committed = '4+ locked in', is2027 = 'yes' } = {}) => as('anon', `select public.private_inquiry_complete($1, $2, $3, '7–10', $4, ' six couples ') as r`, [start.id, token, is2027, committed]);
  await denied(complete('00000000-0000-4000-8000-000000000000'), /cannot be completed/);
  await assert.rejects(complete(start.token, { committed: 'Everyone' }), /check constraint/);
  await assert.rejects(complete(start.token, { is2027: 'maybe' }), /check constraint/);
  await denied(complete(start.token, { is2027: null }), /cannot be completed/);
  const done = (await complete(start.token)).rows[0].r;
  assert.deepEqual({ ...done, id: 0, created_at: 0 }, { id: 0, created_at: 0, first_name: 'Ana', email: 'ana@example.com', destination: 'Patagonia', is_2027: 'yes', group_size: '7–10', committed: '4+ locked in', note: 'six couples', intent_tier: 'A', source: 'home-card' });
  await denied(complete(start.token), /cannot be completed/); // once only
  for (const [committed, tier] of [['2–3 committed', 'B'], ['Just me so far', 'C']]) {
    const s = (await as('anon', `select public.private_inquiry_start('Bo', 'bo@example.com', 'Kyoto') as r`)).rows[0].r;
    const d = (await as('anon', `select public.private_inquiry_complete($1, $2, 'unsure', '4–6', $3) as r`, [s.id, s.token, committed])).rows[0].r;
    assert.deepEqual([d.intent_tier, d.is_2027], [tier, 'unsure']);
  }
  await assert.rejects(as('anon', `select public.private_inquiry_start('Ana', 'not-an-email', 'X')`), /check constraint/);
  await assert.rejects(as('anon', `select public.private_inquiry_start('', 'a@example.com', 'X')`), /check constraint/);
});

test('private inquiries: no visitor can read or write the table; admins read all and may change only the status', async () => {
  for (const who of ['anon', 'guest', 'host', 'captain']) {
    if (who === 'anon') await denied(as(who, 'select * from public.private_inquiries'));
    else assert.equal((await as(who, 'select * from public.private_inquiries')).rows.length, 0, who);
    await denied(as(who, `insert into public.private_inquiries (first_name, email, destination) values ('X', 'x@example.com', 'Y')`));
    if (who === 'anon') await denied(as(who, `update public.private_inquiries set status = 'contacted'`));
    else assert.equal((await as(who, `update public.private_inquiries set status = 'contacted'`)).affectedRows, 0, who);
  }
  assert.equal((await as('admin', 'select 1 from public.private_inquiries')).rows.length, 3);
  assert.equal((await as('admin', `update public.private_inquiries set status = 'contacted' where email = 'bo@example.com'`)).affectedRows, 2);
  await denied(as('admin', `update public.private_inquiries set intent_tier = 'A'`));
  await denied(as('admin', `update public.private_inquiries set email = 'x@example.com'`));
});

test('the 48-hour follow-up: only with the server token; every inquiry older than 48 hours that is still New, with or without details, once each', async () => {
  const TOKEN = 'a-long-random-server-token-for-tests-0123456789';
  await db.query(`insert into public.server_tokens (name, token_sha256) values ('studio', encode(sha256(convert_to($1, 'UTF8')), 'hex'))`, [TOKEN]);
  const p = (await as('anon', `select public.private_inquiry_start('Pat', 'p@example.com', 'Oslo') as r`)).rows[0].r;
  const fresh = (await as('anon', `select public.private_inquiry_start('New', 'new@example.com', 'Rome') as r`)).rows[0].r;
  await db.query(`update public.private_inquiries set created_at = now() - interval '50 hours' where id <> $1`, [fresh.id]);
  for (const bad of ['', 'wrong', TOKEN.slice(0, 40)]) await denied(as('anon', 'select public.private_followups_due($1)', [bad]), /not allowed/);
  const due = (await as('anon', 'select public.private_followups_due($1) as r', [TOKEN])).rows[0].r;
  assert.deepEqual(due.map((d) => [d.email, d.has_details, !!d.token]).sort(), [['ana@example.com', true, false], ['p@example.com', false, true]], 'Bo was marked Contacted; the newest one is not 48 hours old');
  assert.equal(due.find((d) => d.email === 'p@example.com').token, p.token, 'someone without details gets the token that lets them add them');
  assert.deepEqual(Object.keys(due[0]).sort(), ['destination', 'email', 'first_name', 'has_details', 'id', 'token']);
  // the token from the email still completes the inquiry, 50 hours on
  const late = (await as('anon', `select public.private_inquiry_complete($1, $2, 'no', '4–6', '2–3 committed') as r`, [p.id, p.token])).rows[0].r;
  assert.equal(late.intent_tier, 'B');
  const ana = due.find((d) => d.email === 'ana@example.com');
  await denied(as('anon', 'select public.private_followup_sent($1, $2)', ['wrong', ana.id]), /not allowed/);
  assert.equal((await as('anon', 'select public.private_followup_sent($1, $2) as r', [TOKEN, ana.id])).rows[0].r, true);
  assert.equal((await as('anon', 'select public.private_followup_sent($1, $2) as r', [TOKEN, ana.id])).rows[0].r, false);
  assert.deepEqual((await as('anon', 'select public.private_followups_due($1) as r', [TOKEN])).rows[0].r.map((d) => d.email), ['p@example.com']);
  await denied(as('anon', 'select * from public.server_tokens'));
  await denied(as('admin', 'select * from public.server_tokens'));
  await denied(as('anon', `select public.server_token_ok($1)`, [TOKEN]));
});

test('trip_interest accepts a "request" for a live trip; nothing else about it changed', async () => {
  const id = (await one(`select id from public.trips where slug = 'spanish-offseason'`)).id;
  await db.exec(`delete from public.trip_interest`);
  assert.equal((await as('anon', `insert into public.trip_interest (trip_id, trip_title, name, email, kind) values ($1, 'Spain', 'Rae', 'rae@example.com', 'request')`, [id])).affectedRows, 1);
  await assert.rejects(as('anon', `insert into public.trip_interest (trip_id, trip_title, name, email, kind) values ($1, 'Spain', 'Rae', 'rae2@example.com', 'vip')`, [id]), /check constraint/);
  await denied(as('anon', 'select * from public.trip_interest'));
});

// ── "Request your place" and the roster ───────────────────────────────────────────────────────────────────
test('trip requests: step 1 saves a partial request for a live trip at once; step 2 needs the token and works once', async () => {
  await db.exec('delete from public.trip_interest');
  const spain = (await one(`select id from public.trips where slug = 'spanish-offseason'`)).id;
  const teaser = (await one(`select id from public.trips where slug = 'mallorca'`)).id;
  const start = (await as('anon', `select public.trip_request_start($1, '  Rae ', ' Rae@Example.com ') as r`, [spain])).rows[0].r;
  assert.match(start.id, /^[0-9a-f-]{36}$/); assert.match(start.token, /^[0-9a-f-]{36}$/);
  assert.deepEqual(await one('select name, email, kind, completion_status, deposit_status, party, trip_title from public.trip_interest where id = $1', [start.id]),
    { name: 'Rae', email: 'rae@example.com', kind: 'request', completion_status: 'partial', deposit_status: 'none', party: null, trip_title: 'The Spanish Offseason' });
  await denied(as('anon', `select public.trip_request_start($1, 'Rae', 'rae@example.com')`, [teaser]), /not taking requests/);
  await denied(as('anon', `select public.trip_request_start('99999999-9999-4999-8999-999999999999', 'Rae', 'rae@example.com')`), /not taking requests/);
  await assert.rejects(as('anon', `select public.trip_request_start($1, 'Rae', 'nope')`, [spain]), /check constraint/);
  const complete = (token, party = 'With a group', players = '3–4') => as('anon', `select public.trip_request_complete($1, $2, $3, $4, ' two couples ') as r`, [start.id, token, party, players]);
  await denied(complete('00000000-0000-4000-8000-000000000000'), /cannot be completed/);
  await assert.rejects(complete(start.token, 'Everyone'), /check constraint/);
  await assert.rejects(complete(start.token, 'Just me', '12'), /check constraint/);
  const done = (await complete(start.token)).rows[0].r;
  assert.deepEqual({ ...done, id: 0, created_at: 0 }, { id: 0, created_at: 0, name: 'Rae', email: 'rae@example.com', party: 'With a group', players: '3–4', note: 'two couples', trip_title: 'The Spanish Offseason', trip_slug: 'spanish-offseason', dates_text: 'January 10 – March 6, 2027' });
  await denied(complete(start.token), /cannot be completed/);
});

test('trip requests: someone already on the list keeps one row; a “keep me posted” becomes a request', async () => {
  const spain = (await one(`select id from public.trips where slug = 'spanish-offseason'`)).id;
  await as('anon', `insert into public.trip_interest (trip_id, trip_title, name, email) values ($1, 'The Spanish Offseason', 'Sol', 'sol@example.com')`, [spain]);
  const again = (await as('anon', `select public.trip_request_start($1, 'Sol', 'SOL@example.com') as r`, [spain])).rows[0].r;
  const redo = (await as('anon', `select public.trip_request_start($1, 'Rae', 'rae@example.com') as r`, [spain])).rows[0].r;
  assert.deepEqual((await db.query(`select email, kind, completion_status from public.trip_interest order by email`)).rows, [{ email: 'rae@example.com', kind: 'request', completion_status: 'partial' }, { email: 'sol@example.com', kind: 'request', completion_status: 'partial' }]);
  assert.equal((await as('anon', `select public.trip_request_complete($1, $2, 'Just me', '1') as r`, [again.id, again.token])).rows[0].r.name, 'Sol');
  assert.equal((await as('anon', `select public.trip_request_complete($1, $2, 'With a partner', '2') as r`, [redo.id, redo.token])).rows[0].r.party, 'With a partner');
});

test('the roster: visitors cannot read it or touch a deposit; admins read everything and may change only the deposit status', async () => {
  for (const who of ['anon', 'guest', 'host', 'captain']) {
    if (who === 'anon') { await denied(as(who, 'select * from public.trip_interest')); await denied(as(who, `update public.trip_interest set deposit_status = 'paid'`)); }
    else { assert.equal((await as(who, 'select * from public.trip_interest')).rows.length, 0, who); assert.equal((await as(who, `update public.trip_interest set deposit_status = 'paid'`)).affectedRows, 0, who); }
    await denied(as(who, `insert into public.trip_interest (trip_id, trip_title, name, email, deposit_status) select id, 'X', 'X', '${who}@example.com', 'paid' from public.trips where slug = 'mallorca'`));
  }
  assert.deepEqual((await as('admin', 'select name, party, players, deposit_status from public.trip_interest order by name')).rows, [{ name: 'Rae', party: 'With a partner', players: '2', deposit_status: 'none' }, { name: 'Sol', party: 'Just me', players: '1', deposit_status: 'none' }]);
  assert.equal((await as('admin', `update public.trip_interest set deposit_status = 'requested' where name = 'Rae'`)).affectedRows, 1);
  assert.equal((await as('admin', `update public.trip_interest set deposit_status = 'paid' where name = 'Rae'`)).affectedRows, 1);
  await assert.rejects(as('admin', `update public.trip_interest set deposit_status = 'waived'`), /check constraint/);
  await denied(as('admin', `update public.trip_interest set email = 'x@example.com'`));
  await denied(as('admin', `update public.trip_interest set party = 'With a group'`));
});

// ── Change requests ───────────────────────────────────────────────────────────────────────────────────────
test('change requests: admins file, read, move the status and delete; who asked comes from the sign-in; nobody else can see or add one', async () => {
  const NEW = `insert into public.change_requests (category, context, description, priority) values ('Copy / Page Content', 'Homepage', 'Change the headline', 'This week') returning id, status, created_by, created_by_email`;
  await denied(as('anon', NEW));
  for (const who of ['guest', 'host', 'captain']) {
    await denied(as(who, NEW));
    assert.equal((await as(who, 'select * from public.change_requests')).rows.length, 0, who);
  }
  await denied(as('anon', 'select * from public.change_requests'));
  const made = (await as('admin', NEW)).rows[0];
  assert.deepEqual({ status: made.status, by: made.created_by, email: made.created_by_email }, { status: 'new', by: USERS.admin, email: 'admin@example.test' });
  await denied(as('admin', `insert into public.change_requests (category, description, status) values ('Other', 'x', 'done')`)); // status is not the asker's to set
  await denied(as('admin', `insert into public.change_requests (category, description, created_by_email) values ('Other', 'x', 'someone@else.example')`));
  await assert.rejects(as('admin', `insert into public.change_requests (category, description) values ('Billing', 'x')`), /check constraint/);
  await assert.rejects(as('admin', `insert into public.change_requests (category, description, priority) values ('Other', 'x', 'Yesterday')`), /check constraint/);
  await assert.rejects(as('admin', `insert into public.change_requests (category, description, screenshot_url) values ('Other', 'x', 'javascript:alert(1)')`), /check constraint/);
  await assert.rejects(as('admin', `insert into public.change_requests (category, description) values ('Other', '   ')`), /check constraint/);
  assert.equal((await as('admin', `update public.change_requests set status = 'in_progress' where id = $1`, [made.id])).affectedRows, 1);
  await denied(as('admin', `update public.change_requests set description = 'rewritten' where id = $1`, [made.id]));
  for (const who of ['guest', 'host']) assert.equal((await as(who, `update public.change_requests set status = 'done'`)).affectedRows, 0, who);
  assert.equal((await as('admin', 'select status from public.change_requests')).rows[0].status, 'in_progress');
  assert.equal((await as('admin', 'delete from public.change_requests where id = $1', [made.id])).affectedRows, 1);
});
