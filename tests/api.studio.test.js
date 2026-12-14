// tests/api.studio.test.js — lib/studio.js (Courtside Studio's server routes) with Supabase stood in by a fake
// fetch and the mailer in its log mode (lib/email.js sentLog). The database's own rules for these calls are
// tested for real in tests/supabase.rls.test.js.

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GET, POST, _setFetch, CHECKLIST } from '../lib/studio.js';
import { _resetSentLog, sentLog } from '../lib/email.js';
import { _reset as resetLimits } from '../lib/ratelimit.js';
import { SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL, TEAM_EMAIL } from '../lib/studio-config.js';
import { CHANGE_REQUEST_TO, changeRequestEmail, clubInquiryTeam, detailsLink, privateInquiryFollowup, privateInquiryGuest, privateInquiryTeam, tripMilestone, tripRequestGuest, tripRequestTeam } from '../lib/email-studio.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ID = '11111111-1111-4111-8111-111111111111';
const TOKEN = '22222222-2222-4222-8222-222222222222';
const ROW = { id: ID, first_name: 'Ana', email: 'ana@example.com', destination: 'Patagonia', continent: 'South America', open_to_anywhere: false, is_2027: 'yes', group_size: '7–10', committed: '4+ locked in', note: 'six couples', intent_tier: 'A', source: 'home-card' };
let calls;
let handlers;
let ip = 0;

function fakeSupabase() {
  calls = [];
  handlers = {};
  _setFetch(async (url, init = {}) => {
    const u = new URL(url);
    assert.equal(u.origin, SUPABASE_URL, 'only Supabase is called');
    const body = init.body ? JSON.parse(init.body) : undefined;
    calls.push({ path: u.pathname, query: u.search, body, bearer: init.headers.authorization.replace('Bearer ', ''), apikey: init.headers.apikey });
    const h = handlers[u.pathname];
    const out = h ? await h(body, init) : { status: 404, data: { message: 'not stubbed' } };
    return new Response(JSON.stringify(out.data ?? null), { status: out.status ?? 200, headers: { 'content-type': 'application/json' } });
  });
}
const post = (pathname, body, headers = {}) => POST(new Request(`https://courtsidetravel.co${pathname}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': `10.9.0.${++ip}`, ...headers }, body: JSON.stringify(body) }));
const get = (pathname, headers = {}) => GET(new Request(`https://courtsidetravel.co${pathname}`, { headers }));

beforeEach(() => {
  process.env.EMAIL_MODE = 'log';
  delete process.env.NOTIFY_EMAILS;
  _resetSentLog();
  resetLimits();
  fakeSupabase();
});

test('the server and the browser name the same Supabase project, and neither holds a secret key', () => {
  const pub = fs.readFileSync(path.join(ROOT, 'public', 'cms', 'supabase-config.js'), 'utf8');
  assert.ok(pub.includes(`url: '${SUPABASE_URL}'`));
  assert.ok(pub.includes(`anonKey: '${SUPABASE_PUBLISHABLE_KEY}'`));
  assert.match(SUPABASE_PUBLISHABLE_KEY, /^sb_publishable_/);
  for (const f of ['lib/studio.js', 'lib/studio-config.js', 'lib/email-studio.js', 'api/lineup.js']) assert.ok(!/sb_secret_|service_role/.test(fs.readFileSync(path.join(ROOT, f), 'utf8')), f);
});

test('existing routes keep working: Studio rides on api/lineup.js by rewrite, the function count stays at eleven, and nothing imports the Sheet store', async () => {
  const src = fs.readFileSync(path.join(ROOT, 'lib', 'studio.js'), 'utf8');
  assert.ok(!/store\.js|store\.sheets|request-scope|private-groups/.test(src.replace(/^\/\/.*$/gm, '')));
  assert.equal(fs.readdirSync(path.join(ROOT, 'api')).filter((f) => f.endsWith('.js')).length, 11, 'eleven route files + the middleware = the Hobby plan’s twelve');
  const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8'));
  assert.deepEqual(vercel.rewrites.slice(0, 2), [{ source: '/api/private-groups', destination: '/api/lineup' }, { source: '/api/private-groups-reminders', destination: '/api/lineup' }]);
  for (const source of ['/api/private-inquiry', '/api/private-inquiry-followups', '/api/studio-notify', '/api/trip-request']) assert.ok(vercel.rewrites.some((r) => r.source === source && r.destination === '/api/lineup'), source);
  assert.deepEqual(vercel.crons[0], { path: '/api/private-groups-reminders', schedule: '0 17 * * *' });
  assert.deepEqual(vercel.crons[1], { path: '/api/private-inquiry-followups', schedule: '30 17 * * *' });
  // through the real function: a Studio address reaches Studio; the lineup's own address is as it was
  const lineup = await import('../api/lineup.js');
  handlers['/rest/v1/rpc/private_inquiry_start'] = () => ({ data: { id: ID, token: TOKEN } });
  const viaLineup = await lineup.POST(new Request('https://courtsidetravel.co/api/private-inquiry', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.7.7.7' }, body: JSON.stringify({ step: 1, firstName: 'Ana', email: 'ana@example.com', destination: 'X', website: '' }) }));
  assert.deepEqual(await viaLineup.json(), { ok: true, id: ID, token: TOKEN });
  assert.equal((await lineup.GET(new Request('https://courtsidetravel.co/api/private-inquiry-followups'))).status, 401, 'the daily job still needs its secret');
  assert.equal((await lineup.POST(new Request('https://courtsidetravel.co/api/lineup', { method: 'POST' }))).status, 405, 'POST /api/lineup is still refused');
});

test('step 1 is the whole inquiry: saved at once, the team is told and the guest is welcomed', async () => {
  handlers['/rest/v1/rpc/private_inquiry_start'] = () => ({ data: { id: ID, token: TOKEN } });
  const res = await post('/api/private-inquiry', { step: 1, firstName: '  Ana ', email: ' Ana@Example.com ', destination: ' Patagonia ', source: 'home-card', website: '' });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { ok: true, id: ID, token: TOKEN });
  assert.deepEqual(calls, [{ path: '/rest/v1/rpc/private_inquiry_start', query: '', body: { p_first_name: 'Ana', p_email: 'ana@example.com', p_destination: 'Patagonia', p_source: 'home-card' }, bearer: SUPABASE_PUBLISHABLE_KEY, apikey: SUPABASE_PUBLISHABLE_KEY }]);
  assert.deepEqual(sentLog.map((m) => m.subject).sort(), ['Welcome to Club Courtside, Ana', '[New] Club Courtside Inquiry — Ana (Patagonia)']);
  const team = sentLog.find((m) => String(m.to).includes(TEAM_EMAIL));
  const guest = sentLog.find((m) => String(m.to).includes('ana@example.com'));
  assert.match(team.text, /Where: Patagonia[\s\S]*have not added the extra details/);
  assert.match(guest.text, /We take on a limited number each year/);
  assert.equal(clubInquiryTeam({ first_name: 'Ana', email: 'ana@example.com', destination: 'Patagonia' }).replyTo, 'ana@example.com');
});

test('step 1 refuses bad input with a message per field, and thanks a bot without storing anything', async () => {
  const bad = await post('/api/private-inquiry', { step: 1, firstName: '', email: 'nope', destination: ' ', website: '' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys((await bad.json()).errors).sort(), ['destination', 'email', 'firstName']);
  const bot = await post('/api/private-inquiry', { step: 1, firstName: 'Bot', email: 'bot@example.com', destination: 'X', website: 'http://spam.example' });
  const body = await bot.json();
  assert.equal(bot.status, 200);
  assert.ok(body.ok && body.id && body.token);
  assert.equal(calls.length, 0);
});

test('the optional details complete the row; the team gets a second email with the tier; the guest is not emailed again', async () => {
  handlers['/rest/v1/rpc/private_inquiry_complete'] = () => ({ data: ROW });
  const res = await post('/api/private-inquiry', { step: 2, id: ID, token: TOKEN, is2027: 'yes', groupSize: '7–10', committed: '4+ locked in', note: ' six couples ', continent: 'Europe', openToAnywhere: true });
  assert.deepEqual(await res.json(), { ok: true, tier: 'A' });
  assert.deepEqual(calls[0].body, { p_id: ID, p_token: TOKEN, p_is_2027: 'yes', p_group_size: '7–10', p_committed: '4+ locked in', p_note: 'six couples' }, 'no continent is asked for or sent any more');
  assert.equal(sentLog.length, 1);
  const team = sentLog[0];
  assert.ok(String(team.to).includes(TEAM_EMAIL));
  assert.equal(team.subject, '[Tier A] Private Trip Inquiry — Ana (Patagonia · 4+ locked in)');
  for (const piece of ['For 2027?: Yes', '7–10', '4+ locked in', 'six couples', 'ana@example.com', 'home-card']) assert.ok(team.text.includes(piece), piece);
  assert.equal(privateInquiryTeam(ROW).replyTo, 'ana@example.com', 'a reply from the team goes straight to the guest');
  assert.ok(!/Tier|locked in/.test(privateInquiryGuest(ROW).text), 'the guest never sees the scoring');
});

test('step 2: bad answers are refused before the database is asked; a wrong token or a finished form gets one answer', async () => {
  const bad = await post('/api/private-inquiry', { step: 2, id: ID, token: TOKEN, is2027: 'maybe', groupSize: '2', committed: 'All' });
  assert.equal(bad.status, 400);
  assert.deepEqual(Object.keys((await bad.json()).errors).sort(), ['committed', 'groupSize', 'is2027']);
  assert.equal(calls.length, 0);
  handlers['/rest/v1/rpc/private_inquiry_complete'] = () => ({ status: 403, data: { code: '42501', message: 'This inquiry cannot be completed.' } });
  const closed = await post('/api/private-inquiry', { step: 2, id: ID, token: TOKEN, is2027: 'unsure', groupSize: '4–6', committed: 'Just me so far' });
  assert.equal(closed.status, 409);
  assert.equal(sentLog.length, 0);
});

test('the modal route is rate limited per visitor', async () => {
  handlers['/rest/v1/rpc/private_inquiry_start'] = () => ({ data: { id: ID, token: TOKEN } });
  const same = { 'x-forwarded-for': '10.8.8.8' };
  let last;
  for (let i = 0; i < 13; i++) last = await post('/api/private-inquiry', { step: 1, firstName: 'A', email: 'a@example.com', destination: 'X', website: '' }, same);
  assert.equal(last.status, 429);
});

test('the daily follow-up: needs the cron secret; without the server token it does nothing; otherwise marks first, then sends the right note once each', async () => {
  delete process.env.CRON_SECRET; delete process.env.STUDIO_SERVER_TOKEN;
  assert.equal((await get('/api/private-inquiry-followups')).status, 401);
  process.env.CRON_SECRET = 'cron-secret';
  assert.equal((await get('/api/private-inquiry-followups', { authorization: 'Bearer wrong' })).status, 401);
  const idle = await get('/api/private-inquiry-followups', { authorization: 'Bearer cron-secret' });
  assert.deepEqual(await idle.json(), { ok: false, reason: 'not_configured', due: 0, sent: 0 });
  assert.equal(calls.length, 0);
  process.env.STUDIO_SERVER_TOKEN = 'a-long-random-server-token-for-tests-0123456789';
  const OTHER = '33333333-3333-4333-8333-333333333333';
  handlers['/rest/v1/rpc/private_followups_due'] = (b) => ({ data: b.p_token === process.env.STUDIO_SERVER_TOKEN ? [
    { id: ID, first_name: 'Ana', email: 'ana@example.com', destination: 'Patagonia', has_details: true, token: null },
    { id: OTHER, first_name: 'Pat', email: 'pat@example.com', destination: 'Oslo', has_details: false, token: TOKEN },
    { id: TOKEN, first_name: 'Bo', email: 'bo@example.com', destination: 'Kyoto', has_details: false, token: ID },
  ] : [] });
  handlers['/rest/v1/rpc/private_followup_sent'] = (b) => ({ data: b.p_id !== TOKEN }); // Bo was marked by someone else first
  const res = await get('/api/private-inquiry-followups', { authorization: 'Bearer cron-secret' });
  assert.deepEqual(await res.json(), { ok: true, due: 3, sent: 2 });
  assert.equal(sentLog.length, 2);
  const withDetails = sentLog.find((m) => String(m.to).includes('ana@example.com'));
  const without = sentLog.find((m) => String(m.to).includes('pat@example.com'));
  // already gave the extra details: thanked for it, told it helps, and no link
  assert.equal(withDetails.subject, 'Your Club Courtside inquiry: Patagonia');
  assert.match(withDetails.text, /Thank you for filling out the extra trip information when you first wrote to us/);
  assert.match(withDetails.text, /gives you more opportunity to be selected/);
  assert.ok(!/club=|give us a little more information/.test(withDetails.text + withDetails.html), 'no extra-details link');
  // has not: still under review, with the green link straight to the extra-details view for that inquiry
  assert.equal(without.subject, 'A little more about Oslo?');
  assert.match(without.text, /Thank you for your request about Oslo/);
  assert.match(without.text, /If you have not heard from our staff yet, your inquiry to take part in a private Club Courtside experience is still under review/);
  const link = `https://courtsidetravel.co/?club=${OTHER}.${TOKEN}`;
  assert.ok(without.text.includes(`Add a few details: ${link}`));
  assert.ok(without.html.includes(`<a href="${link}" style="color:#344c3b;font-weight:700;text-decoration:underline;">see if you can give us a little more information</a>`), 'a forest-green link');
  assert.equal(detailsLink({ id: OTHER, token: TOKEN }), link);
  assert.ok(!/pat@example\.com|Pat\b/.test(link), 'the link carries no name or email');
  for (const m of sentLog) assert.ok(!/2027/.test(m.text), 'neither note assumes a year');
  delete process.env.CRON_SECRET; delete process.env.STUDIO_SERVER_TOKEN;
});

test('the follow-up note: without a token (or with details) it is the thank-you; with a token it is the “a little more” note', () => {
  const base = { id: ID, first_name: 'Ana', email: 'ana@example.com', destination: 'Patagonia' };
  assert.match(privateInquiryFollowup({ ...base, has_details: true, token: null }).html, /Thank you for the extra detail\./);
  assert.match(privateInquiryFollowup({ ...base, has_details: false, token: null }).text, /extra trip information/, 'no token means no link can be made, so never promise one');
  const ask = privateInquiryFollowup({ ...base, has_details: false, token: TOKEN });
  assert.match(ask.html, /Your inquiry is still with us\./);
  assert.match(ask.text, /improve your chances in the curation process/);
  assert.equal(ask.replyTo, TEAM_EMAIL);
});

test('change requests: an admin’s filed request is read back as that admin and emailed to the team and the developer', async () => {
  const body = { event: 'change', changeId: ID };
  assert.equal((await post('/api/studio-notify', body)).status, 401);
  handlers['/rest/v1/rpc/is_admin'] = (b, init) => ({ data: init.headers.authorization === 'Bearer admin-jwt' });
  assert.equal((await post('/api/studio-notify', body, { authorization: 'Bearer host-jwt' })).status, 403);
  handlers['/rest/v1/change_requests'] = () => ({ data: [] });
  assert.equal((await post('/api/studio-notify', body, { authorization: 'Bearer admin-jwt' })).status, 404);
  assert.equal((await post('/api/studio-notify', { event: 'change', changeId: 'nope' }, { authorization: 'Bearer admin-jwt' })).status, 400);
  handlers['/rest/v1/change_requests'] = () => ({ data: [{ id: ID, category: 'Photos / Media', context: 'Trip: Geneva in May · Page Builder (/admin/trips/geneva)', description: 'Swap the hero.\nThe lake one is better.', priority: 'Urgent', screenshot_url: 'https://x.supabase.co/storage/v1/object/public/trip-images/change-requests/a.jpg', created_by_email: 'jk@nextwave.bet' }] });
  const ok = await post('/api/studio-notify', body, { authorization: 'Bearer admin-jwt' });
  assert.equal(ok.status, 200);
  assert.equal(calls.at(-1).bearer, 'admin-jwt');
  const mail = sentLog[0];
  assert.equal(mail.subject, '[Urgent] Change request — Photos / Media · Trip: Geneva in May · Page Builder (/admin/trips/geneva)');
  assert.deepEqual(mail.to, ['team@courtsidetravel.co', 'kc@nextwave.bet']);
  assert.equal(CHANGE_REQUEST_TO, 'team@courtsidetravel.co, kc@nextwave.bet');
  assert.match(mail.text, /Priority: Urgent\nFrom: jk@nextwave\.bet[\s\S]*Swap the hero\.\nThe lake one is better\.[\s\S]*Screenshot: https:\/\/x\.supabase\.co/);
  assert.equal(changeRequestEmail({ category: 'Other', description: 'x', priority: 'Whenever' }).subject, 'Change request — Other');
  assert.ok(!/<script>/.test(changeRequestEmail({ category: 'Other', description: '<script>alert(1)</script>', priority: 'Whenever' }).html));
});

test('“Request your place”: step 1 saves the partial request; step 2 completes it and emails the team and the guest', async () => {
  handlers['/rest/v1/rpc/trip_request_start'] = () => ({ data: { id: ID, token: TOKEN } });
  const one = await post('/api/trip-request', { step: 1, tripId: ID, firstName: ' Rae ', email: ' Rae@Example.com ', website: '' });
  assert.deepEqual(await one.json(), { ok: true, id: ID, token: TOKEN });
  assert.deepEqual(calls[0].body, { p_trip_id: ID, p_name: 'Rae', p_email: 'rae@example.com' });
  assert.equal(sentLog.length, 0);
  handlers['/rest/v1/rpc/trip_request_complete'] = () => ({ data: { id: ID, name: 'Rae', email: 'rae@example.com', party: 'With a group', players: '3–4', note: 'two couples', trip_title: 'Geneva in May', trip_slug: 'geneva', dates_text: 'May 3 – 9, 2027' } });
  const two = await post('/api/trip-request', { step: 2, id: ID, token: TOKEN, party: 'With a group', players: '3–4', note: ' two couples ' });
  assert.deepEqual(await two.json(), { ok: true });
  assert.deepEqual(calls[1].body, { p_id: ID, p_token: TOKEN, p_party: 'With a group', p_players: '3–4', p_note: 'two couples' });
  const team = sentLog.find((m) => String(m.to).includes(TEAM_EMAIL));
  const guest = sentLog.find((m) => String(m.to).includes('rae@example.com'));
  assert.equal(team.subject, '[Request] Geneva in May — Rae (With a group · 3–4 players)');
  assert.match(team.text, /Open the roster: https:\/\/courtsidetravel\.co\/admin\/trips\/geneva#ops/);
  assert.equal(guest.subject, 'Your request for Geneva in May');
  assert.match(guest.text, /Nothing is booked or charged yet/);
  assert.equal(tripRequestTeam({ name: 'Sol', party: 'Just me', players: '1', trip_title: 'T', trip_slug: 't', email: 's@example.com' }).subject, '[Request] T — Sol (Just me · 1 player)');
  assert.equal(tripRequestGuest({ name: 'Sol', email: 's@example.com', trip_title: 'T' }).to, 's@example.com');
});

test('“Request your place”: bad input, a trip that is not live, an expired form and a bot are each handled without an email', async () => {
  const bad = await post('/api/trip-request', { step: 1, tripId: 'nope', firstName: '', email: 'x', website: '' });
  assert.deepEqual(Object.keys((await bad.json()).errors).sort(), ['email', 'firstName', 'form']);
  handlers['/rest/v1/rpc/trip_request_start'] = () => ({ status: 403, data: { code: '42501', message: 'This trip is not taking requests.' } });
  assert.equal((await post('/api/trip-request', { step: 1, tripId: ID, firstName: 'Rae', email: 'rae@example.com', website: '' })).status, 409);
  const bot = await post('/api/trip-request', { step: 1, tripId: ID, firstName: 'Bot', email: 'bot@example.com', website: 'http://spam.example' });
  assert.equal(bot.status, 200);
  assert.equal(calls.length, 1, 'the bot reached nothing');
  const two = await post('/api/trip-request', { step: 2, id: ID, token: TOKEN, party: 'Everyone', players: '12' });
  assert.deepEqual(Object.keys((await two.json()).errors).sort(), ['party', 'players']);
  handlers['/rest/v1/rpc/trip_request_complete'] = () => ({ status: 403, data: { code: '42501' } });
  assert.equal((await post('/api/trip-request', { step: 2, id: ID, token: TOKEN, party: 'Just me', players: '1' })).status, 409);
  assert.equal(sentLog.length, 0);
});

test('milestone emails: only a signed-in admin can trigger them; the facts come from the database', async () => {
  const body = { event: 'created', tripId: ID };
  assert.equal((await post('/api/studio-notify', body)).status, 401);
  assert.equal((await post('/api/studio-notify', body, { authorization: `Bearer ${SUPABASE_PUBLISHABLE_KEY}` })).status, 401, 'the public key is not a sign-in');
  handlers['/rest/v1/rpc/is_admin'] = (b, init) => (init.headers.authorization === 'Bearer admin-jwt' ? { data: true } : init.headers.authorization === 'Bearer host-jwt' ? { data: false } : { status: 401, data: {} });
  assert.equal((await post('/api/studio-notify', body, { authorization: 'Bearer expired' })).status, 401);
  assert.equal((await post('/api/studio-notify', body, { authorization: 'Bearer host-jwt' })).status, 403);
  assert.equal(sentLog.length, 0);
  handlers['/rest/v1/trips'] = () => ({ data: [{ id: ID, slug: 'geneva', title: 'Geneva in May', location: 'SWITZERLAND', stage: 'in_progress', page_kind: 'template', dates_text: 'May 3 – 9, 2027', price_per_player: 4200, image_url: '/assets/x.jpg', host: { name: 'Katie Dellich' } }] });
  handlers['/rest/v1/trip_internal'] = () => ({ data: [{ fora_url: null }] });
  handlers['/rest/v1/trip_page_drafts'] = () => ({ data: [{ content: { photos: [{ url: 'https://x/a.jpg' }] } }] });
  handlers['/auth/v1/user'] = () => ({ data: { email: 'jk@nextwave.bet' } });
  const ok = await post('/api/studio-notify', body, { authorization: 'Bearer admin-jwt' });
  assert.equal(ok.status, 200);
  assert.ok(calls.filter((c) => c.path !== '/rest/v1/rpc/is_admin').every((c) => c.bearer === 'admin-jwt'), 'read as the admin');
  const mail = sentLog[0];
  assert.equal(mail.subject, 'New trip in Studio: Geneva in May');
  assert.ok(String(mail.to).includes(TEAM_EMAIL));
  assert.match(mail.text, /LAUNCH CHECKLIST \(4 of 5\)/);
  assert.match(mail.text, /\[x\] Hero photo\n\[x\] Price\n\[x\] Host\n\[x\] Dates\n\[ \] Fora link/);
  assert.match(mail.text, /Open in Studio: https:\/\/courtsidetravel\.co\/admin\/trips\/geneva/);
  assert.match(mail.text, /Created by: jk@nextwave\.bet/);
  // "live" is refused unless the database says the trip is live
  assert.equal((await post('/api/studio-notify', { event: 'live', tripId: ID }, { authorization: 'Bearer admin-jwt' })).status, 409);
  handlers['/rest/v1/trips'] = () => ({ data: [{ id: ID, slug: 'geneva', title: 'Geneva in May', stage: 'live', page_kind: 'template', dates_text: 'May 3 – 9, 2027', price_per_player: 4200, host: { name: 'Katie Dellich' } }] });
  await post('/api/studio-notify', { event: 'live', tripId: ID }, { authorization: 'Bearer admin-jwt' });
  assert.equal(sentLog[1].subject, 'Now live: Geneva in May');
  assert.match(sentLog[1].text, /Live page: https:\/\/courtsidetravel\.co\/trips\/geneva/);
  assert.equal((await post('/api/studio-notify', { event: 'deleted', tripId: ID }, { authorization: 'Bearer admin-jwt' })).status, 400);
});

test('other addresses and methods are refused', async () => {
  assert.equal((await post('/api/studio', {})).status, 405);
  assert.equal((await get('/api/private-inquiry')).status, 405);
  assert.equal((await get('/api/studio-notify')).status, 405);
});

test('email templates: every one has a text and an HTML body, escapes what people type, and the checklist has five items', () => {
  const nasty = { ...ROW, first_name: 'Ana <b>', destination: '<script>alert(1)</script>', note: '"quoted" & more' };
  for (const mail of [privateInquiryTeam(nasty), clubInquiryTeam(nasty), privateInquiryGuest(nasty), privateInquiryFollowup(nasty), privateInquiryFollowup({ ...nasty, token: TOKEN }), tripMilestone({ event: 'created', trip: { title: '<i>T</i>' }, checklist: CHECKLIST.map((label) => ({ label, done: false })), link: 'https://courtsidetravel.co/admin/trips/t' })]) {
    assert.ok(mail.to && mail.subject && mail.text.length > 40 && mail.html.startsWith('<!doctype html>'));
    assert.ok(!/<script>|<b>|<i>T/.test(mail.html), mail.subject);
  }
  assert.deepEqual([...CHECKLIST], ['Hero photo', 'Price', 'Host', 'Dates', 'Fora link']);
});
