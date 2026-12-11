#!/usr/bin/env node
// scripts/verify-rls.js — asks the live Supabase project the permission questions an anonymous visitor could ask,
// using only the public key from public/cms/supabase-config.js. Exit 1 when any boundary is open.
// (The same boundaries for guest / host / captain / admin are proven by tests/supabase.rls.test.js against the
// same migration; this script confirms the deployed project matches for the public, which is everyone on the web.)
//
//   node scripts/verify-rls.js
// It tries to write; every write is expected to be refused. Nothing is created when the project is correct.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = fs.readFileSync(path.join(ROOT, 'public', 'cms', 'supabase-config.js'), 'utf8');
const url = (src.match(/url:\s*'([^']*)'/) || [])[1];
const key = (src.match(/anonKey:\s*'([^']*)'/) || [])[1];
if (!url || !key) { console.error('public/cms/supabase-config.js is empty: nothing to verify.'); process.exit(1); }

const call = async (method, p, body, headers = {}) => {
  const res = await fetch(url + p, { method, headers: { apikey: key, authorization: `Bearer ${key}`, 'content-type': 'application/json', prefer: 'return=representation', ...headers }, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
  const text = await res.text();
  let json; try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, json, text };
};
const results = [];
const check = (name, ok, detail = '') => { results.push(ok); console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`); };
const refused = (r) => r.status === 401 || r.status === 403 || (r.status >= 400 && /row-level security|permission denied|not allowed|Unauthorized|signups? .*disabled|not authorized/i.test(r.text));
const TRIP = { slug: 'rls-probe', title: 'RLS probe', image_url: '/assets/x.jpg' };

let r = await call('GET', '/rest/v1/trips?select=slug,status&order=display_order');
check('visitor reads the published trips', r.status === 200 && r.json.length >= 1 && r.json.every((t) => t.status === 'published'), `${r.json?.length} rows`);
r = await call('GET', '/rest/v1/trips?select=slug&status=eq.draft');
check('visitor sees no drafts', r.status === 200 && r.json.length === 0);
r = await call('GET', '/rest/v1/trips?select=*&limit=1');
check('no internal field is a column of trips', r.status === 200 && !('fora_url' in (r.json[0] || {})) && !('internal_notes' in (r.json[0] || {})));
r = await call('POST', '/rest/v1/trips', TRIP);
check('visitor cannot add a trip', refused(r), String(r.status));
r = await call('PATCH', '/rest/v1/trips?slug=eq.mallorca', { title: 'Hacked' });
check('visitor cannot edit a trip', refused(r) || (r.status === 200 && r.json.length === 0), String(r.status));
r = await call('DELETE', '/rest/v1/trips?slug=eq.mallorca');
check('visitor cannot delete a trip', refused(r) || (r.status === 200 && r.json.length === 0), String(r.status));
r = await call('GET', '/rest/v1/trips?select=title&slug=eq.mallorca');
check('…and the trip is unchanged', r.status === 200 && r.json.length === 1 && r.json[0].title !== 'Hacked');
r = await call('GET', '/rest/v1/trip_internal?select=*');
check('visitor cannot read trip_internal', refused(r) || (r.status === 200 && r.json.length === 0), String(r.status));
r = await call('GET', '/rest/v1/profiles?select=*');
check('visitor cannot read profiles', refused(r) || (r.status === 200 && r.json.length === 0), String(r.status));
r = await call('POST', '/rest/v1/profiles', { id: '00000000-0000-0000-0000-0000000000ff', role: 'admin' });
check('visitor cannot create a profile', refused(r), String(r.status));
r = await call('POST', '/rest/v1/rpc/is_admin', {});
check('is_admin() is false for a visitor', r.status === 200 && r.json === false);
r = await call('POST', '/auth/v1/signup', { email: `probe-${Date.now()}@example.com`, password: 'not-a-real-account-000' });
check('public sign-up is off', r.status >= 400 && /disabled|not allowed/i.test(r.text), String(r.status));
r = await call('POST', '/storage/v1/object/trip-images/rls-probe.jpg', 'x', { 'content-type': 'image/jpeg' });
check('visitor cannot upload an image', refused(r) || r.status >= 400, String(r.status));
r = await call('POST', '/storage/v1/object/list/trip-images', { prefix: '', limit: 10 });
check('visitor cannot list the bucket', refused(r) || (r.status === 200 && Array.isArray(r.json) && r.json.length === 0), String(r.status));
r = await call('GET', '/storage/v1/bucket/trip-images');
check('visitor cannot read bucket settings', r.status >= 400, String(r.status));

r = await call('GET', '/rest/v1/trip_interest?select=*');
check('visitor cannot read trip_interest', refused(r), String(r.status));
r = await call('POST', '/rest/v1/trip_interest', { trip_id: '99999999-9999-4999-8999-999999999999', trip_title: 'No such trip', name: 'Probe', email: 'probe@example.com' }, { prefer: 'return=minimal' });
check('visitor cannot sign up for a trip that does not exist', refused(r), String(r.status));
r = await call('PATCH', '/rest/v1/trip_interest?email=eq.probe@example.com', { email: 'x@example.com' });
check('visitor cannot edit trip_interest', refused(r), String(r.status));
r = await call('DELETE', '/rest/v1/trip_interest?email=eq.probe@example.com');
check('visitor cannot delete from trip_interest', refused(r), String(r.status));

const failed = results.filter((ok) => !ok).length;
console.log(failed ? `\n${failed} boundary check(s) FAILED` : `\nall ${results.length} checks passed`);
process.exit(failed ? 1 : 0);
