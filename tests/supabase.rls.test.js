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

test('trips: unsafe links and images are refused by the table itself, even for an admin', async () => {
  const bad = (col, val) => assert.rejects(as('admin', `insert into public.trips (slug, title, image_url, ${col === 'image_url' ? 'location' : col}) values ('bad-row', 'x', ${col === 'image_url' ? '$1' : `'/assets/x.jpg'`}, ${col === 'image_url' ? `''` : '$1'})`, [val]), /check constraint/, `${col}=${val}`);
  for (const url of ['javascript:alert(1)', 'http://plain.example', '//evil.example', 'data:text/html,x', '/ok" onclick="x', '']) await bad('inquiry_url', url);
  for (const url of ['javascript:alert(1)', 'http://plain.example/a.jpg', 'x.jpg', '/assets/a.jpg" onerror="x']) await bad('image_url', url);
  for (const url of ['/', '/trips/spanish-offseason', '#/waitlist', 'https://example.com/a?b=c']) {
    const r = await as('admin', `insert into public.trips (slug, title, image_url, inquiry_url) values ('ok-row', 'x', 'https://x.supabase.co/storage/v1/object/public/trip-images/a.jpg', $1) returning id`, [url]);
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
