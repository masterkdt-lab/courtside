// lib/studio.js — Courtside Studio's server routes (IMPLEMENTATION_PLAN.md section 14). Served by api/lineup.js
// through rewrites (vercel.json), as /api/private-groups already is: the Hobby plan allows 12 functions and the
// middleware counts as one, so the project stays at eleven route files. Three addresses:
//
//   POST /api/private-inquiry            the two-step private-experience modal
//     { step: 1, firstName, email, destination, source, website }        → 200 { ok, id, token }
//     { step: 2, id, token, is2027, groupSize, committed, note }          → 200 { ok, tier }
//     Step 1 is the whole inquiry: it is saved, the team is told and the guest is welcomed. Step 2 is optional
//     extra detail for the same row (from the modal, or later from the follow-up email's link); the database
//     sets the intent tier and the team gets a second email. 400 { errors } · 429 · 500.
//   GET  /api/private-inquiry-followups  the daily job (Authorization: Bearer CRON_SECRET, as the other cron):
//     sends the 48-hour note to finished inquiries still marked New, once each → 200 { ok, due, sent }
//   POST /api/trip-request               the two-step "Request your place" modal on a Studio trip page (see tripRequest)
//   POST /api/studio-notify              { event: 'created' | 'live', tripId } with the admin's own sign-in
//     (Authorization: Bearer <Supabase session>): emails the team the milestone → 200 { ok }
//                                        { event: 'change', changeId }: emails a change request an admin just filed
//
// Everything is stored in Supabase through database functions that check their own caller (supabase/migrations);
// this file holds no database secret. It does not read or write the Google Sheet. It only uses the existing
// mailer (lib/email.js) to send.

import { sendEmail } from './email.js';
import { changeRequestEmail, clubInquiryTeam, privateInquiryFollowup, privateInquiryGuest, privateInquiryTeam, tripMilestone, tripRequestGuest, tripRequestTeam } from './email-studio.js';
import { getSecret } from './env.js';
import { json, readJson } from './http.js';
import { clientIp, ipHash } from './ids.js';
import { check } from './ratelimit.js';
import { SITE, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './studio-config.js';

export const INQUIRY_LIMIT = Object.freeze({ limit: 12, windowMs: 10 * 60 * 1000 });
export const NOTIFY_LIMIT = Object.freeze({ limit: 30, windowMs: 10 * 60 * 1000 });
export const PARTIES = Object.freeze(['Just me', 'With a partner', 'With a group']);
export const PLAYERS = Object.freeze(['1', '2', '3–4', '5+']);
export const CONTINENTS = Object.freeze(['North America', 'Europe', 'South America', 'Africa', 'Asia', 'Oceania']);
export const IS_2027 = Object.freeze(['yes', 'no', 'unsure']);
export const GROUP_SIZES = Object.freeze(['4–6', '7–10', '11+']);
export const COMMITTED = Object.freeze(['Just me so far', '2–3 committed', '4+ locked in']);
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>.]{2,}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

// Tests replace the network (Supabase) here; the mailer already logs instead of sending in tests.
let fetchImpl = (...args) => fetch(...args);
export function _setFetch(fn) { fetchImpl = fn || ((...args) => fetch(...args)); }

// One call to Supabase's REST API. bearer: a signed-in user's token; without it the public key (a visitor).
async function supabase(pathname, { method = 'GET', body, bearer } = {}) {
  const res = await fetchImpl(`${SUPABASE_URL}${pathname}`, {
    method,
    headers: { apikey: SUPABASE_PUBLISHABLE_KEY, authorization: `Bearer ${bearer || SUPABASE_PUBLISHABLE_KEY}`, 'content-type': 'application/json', accept: 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { ok: res.ok, status: res.status, data };
}
const rpc = (name, args, bearer) => supabase(`/rest/v1/rpc/${name}`, { method: 'POST', body: args, bearer });

export function validateStep1(body) {
  const value = { firstName: text(body.firstName, 80), email: text(body.email, 254).toLowerCase(), destination: text(body.destination, 160), source: text(body.source, 80) };
  const errors = {};
  if (!value.firstName || /[<>]/.test(value.firstName)) errors.firstName = 'Add your first name.';
  if (!EMAIL.test(value.email)) errors.email = 'Check your email address.';
  if (!value.destination) errors.destination = 'Tell us where you’re thinking, even roughly.';
  return { value, errors };
}
export function validateStep2(body) {
  const value = { id: text(body.id, 40), token: text(body.token, 40), is2027: text(body.is2027, 10), groupSize: text(body.groupSize, 40), committed: text(body.committed, 40), note: text(body.note, 300) };
  const errors = {};
  if (!UUID.test(value.id) || !UUID.test(value.token)) errors.form = 'This form has expired. Please start again.';
  if (!IS_2027.includes(value.is2027)) errors.is2027 = 'Tell us whether this is for 2027.';
  if (!GROUP_SIZES.includes(value.groupSize)) errors.groupSize = 'Choose a group size.';
  if (!COMMITTED.includes(value.committed)) errors.committed = 'Choose how many are ready.';
  return { value, errors };
}

async function privateInquiry(request) {
  const hash = await ipHash(clientIp(request), getSecret());
  if (!check('private-inquiry', hash, INQUIRY_LIMIT).allowed) return json(429, { ok: false, reason: 'rate_limited' });
  const body = await readJson(request);
  if (!body || typeof body !== 'object') return json(400, { ok: false, errors: { form: 'Send the request as JSON.' } });
  const fakeIds = () => ({ id: crypto.randomUUID(), token: crypto.randomUUID() });

  if (Number(body.step) === 1) {
    // A bot that fills the hidden field is answered as if it worked; nothing is stored.
    if (typeof body.website !== 'string' ? body.website !== undefined : body.website !== '') return json(200, { ok: true, ...fakeIds() });
    const { value, errors } = validateStep1(body);
    if (Object.keys(errors).length) return json(400, { ok: false, errors });
    const r = await rpc('private_inquiry_start', { p_first_name: value.firstName, p_email: value.email, p_destination: value.destination, p_source: value.source });
    if (!r.ok || !r.data?.id) { console.error('[studio] private_inquiry_start', r.status, r.data?.message || ''); return json(500, { ok: false, reason: 'server_error' }); }
    // The short form is a complete inquiry in itself: the team hears at once and the guest gets their welcome.
    // The inquiry is saved whatever happens to the emails; sendEmail never throws.
    const row = { first_name: value.firstName, email: value.email, destination: value.destination, source: value.source };
    const [team, guest] = await Promise.all([sendEmail(clubInquiryTeam(row)), sendEmail(privateInquiryGuest(row))]);
    if (!team.ok || !guest.ok) console.error('[studio] inquiry emails', { team: team.ok, guest: guest.ok });
    return json(200, { ok: true, id: r.data.id, token: r.data.token });
  }

  if (Number(body.step) === 2) {
    const { value, errors } = validateStep2(body);
    if (Object.keys(errors).length) return json(400, { ok: false, errors });
    const r = await rpc('private_inquiry_complete', { p_id: value.id, p_token: value.token, p_is_2027: value.is2027, p_group_size: value.groupSize, p_committed: value.committed, p_note: value.note });
    if (!r.ok || !r.data?.id) {
      // A row that does not exist, a wrong token, or one already completed: the same answer for all three.
      if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404) return json(409, { ok: false, reason: 'not_open', errors: { form: 'This form has expired. Please start again.' } });
      console.error('[studio] private_inquiry_complete', r.status, r.data?.message || '');
      return json(500, { ok: false, reason: 'server_error' });
    }
    const row = r.data;
    // The optional details: the team gets a second email with the tier. The guest is thanked in the modal.
    const team = await sendEmail(privateInquiryTeam(row));
    if (!team.ok) console.error('[studio] inquiry details email failed');
    return json(200, { ok: true, tier: row.intent_tier });
  }
  return json(400, { ok: false, errors: { form: 'Unknown step.' } });
}

// "Request your place" on a Studio trip page: the same two steps as the private-experience modal, saved into the
// trip's own sign-up list (trip_interest) through two database functions.
//   { step: 1, tripId, firstName, email, website }                 → 200 { ok, id, token }
//   { step: 2, id, token, party, players, note }                   → 200 { ok }   (+ team and guest emails)
async function tripRequest(request) {
  const hash = await ipHash(clientIp(request), getSecret());
  if (!check('trip-request', hash, INQUIRY_LIMIT).allowed) return json(429, { ok: false, reason: 'rate_limited' });
  const body = await readJson(request);
  if (!body || typeof body !== 'object') return json(400, { ok: false, errors: { form: 'Send the request as JSON.' } });
  if (Number(body.step) === 1) {
    if (typeof body.website !== 'string' ? body.website !== undefined : body.website !== '') return json(200, { ok: true, id: crypto.randomUUID(), token: crypto.randomUUID() });
    const value = { tripId: text(body.tripId, 40), firstName: text(body.firstName, 80), email: text(body.email, 254).toLowerCase() };
    const errors = {};
    if (!UUID.test(value.tripId)) errors.form = 'This trip is not taking requests.';
    if (!value.firstName || /[<>]/.test(value.firstName)) errors.firstName = 'Add your first name.';
    if (!EMAIL.test(value.email)) errors.email = 'Check your email address.';
    if (Object.keys(errors).length) return json(400, { ok: false, errors });
    const r = await rpc('trip_request_start', { p_trip_id: value.tripId, p_name: value.firstName, p_email: value.email });
    if (!r.ok || !r.data?.id) {
      if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404) return json(409, { ok: false, reason: 'not_open', errors: { form: 'This trip is not taking requests right now.' } });
      console.error('[studio] trip_request_start', r.status, r.data?.message || '');
      return json(500, { ok: false, reason: 'server_error' });
    }
    return json(200, { ok: true, id: r.data.id, token: r.data.token });
  }
  if (Number(body.step) === 2) {
    const value = { id: text(body.id, 40), token: text(body.token, 40), party: text(body.party, 40), players: text(body.players, 10), note: text(body.note, 300) };
    const errors = {};
    if (!UUID.test(value.id) || !UUID.test(value.token)) errors.form = 'This form has expired. Please start again.';
    if (!PARTIES.includes(value.party)) errors.party = 'Tell us who is coming.';
    if (!PLAYERS.includes(value.players)) errors.players = 'Choose how many players.';
    if (Object.keys(errors).length) return json(400, { ok: false, errors });
    const r = await rpc('trip_request_complete', { p_id: value.id, p_token: value.token, p_party: value.party, p_players: value.players, p_note: value.note });
    if (!r.ok || !r.data?.id) {
      if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404) return json(409, { ok: false, reason: 'not_open', errors: { form: 'This form has expired. Please start again.' } });
      console.error('[studio] trip_request_complete', r.status, r.data?.message || '');
      return json(500, { ok: false, reason: 'server_error' });
    }
    const [team, guest] = await Promise.all([sendEmail(tripRequestTeam(r.data)), sendEmail(tripRequestGuest(r.data))]);
    if (!team.ok || !guest.ok) console.error('[studio] trip request emails', { team: team.ok, guest: guest.ok });
    return json(200, { ok: true });
  }
  return json(400, { ok: false, errors: { form: 'Unknown step.' } });
}

// The daily job. Without STUDIO_SERVER_TOKEN (set once in Vercel) it reports that and does nothing.
async function followups(request) {
  const secret = String(process.env.CRON_SECRET ?? '').trim();
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) return json(401, { ok: false, reason: 'unauthorized' });
  const token = String(process.env.STUDIO_SERVER_TOKEN ?? '').trim();
  if (!token) return json(200, { ok: false, reason: 'not_configured', due: 0, sent: 0 });
  const due = await rpc('private_followups_due', { p_token: token });
  if (!due.ok || !Array.isArray(due.data)) { console.error('[studio] followups_due', due.status); return json(500, { ok: false, reason: 'server_error' }); }
  let sent = 0;
  for (const row of due.data) {
    // Mark first, then send: if the mark fails the note is not sent, so nobody can be written to twice.
    const marked = await rpc('private_followup_sent', { p_token: token, p_id: row.id });
    if (!marked.ok || marked.data !== true) continue;
    const r = await sendEmail(privateInquiryFollowup(row));
    if (r.ok) sent += 1; else console.error('[studio] followup email failed', row.id);
  }
  return json(200, { ok: true, due: due.data.length, sent });
}

export const CHECKLIST = Object.freeze(['Hero photo', 'Price', 'Host', 'Dates', 'Fora link']);

// The milestone emails. The caller must be a signed-in admin: the database is asked, with the caller's own token.
async function notify(request) {
  const hash = await ipHash(clientIp(request), getSecret());
  if (!check('studio-notify', hash, NOTIFY_LIMIT).allowed) return json(429, { ok: false, reason: 'rate_limited' });
  const bearer = (request.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!bearer || bearer === SUPABASE_PUBLISHABLE_KEY) return json(401, { ok: false, reason: 'unauthorized' });
  const admin = await rpc('is_admin', {}, bearer);
  if (!admin.ok) return json(401, { ok: false, reason: 'unauthorized' });
  if (admin.data !== true) return json(403, { ok: false, reason: 'forbidden' });
  const body = await readJson(request);
  const event = body?.event;
  const tripId = text(body?.tripId, 40);
  // A change request an admin has just filed: read it back as that admin and email it on.
  if (event === 'change') {
    const changeId = text(body?.changeId, 40);
    if (!UUID.test(changeId)) return json(400, { ok: false, errors: { form: 'Unknown change request.' } });
    const found = await supabase(`/rest/v1/change_requests?id=eq.${changeId}&select=id,category,context,description,priority,screenshot_url,created_by_email,created_at`, { bearer });
    const row = Array.isArray(found.data) ? found.data[0] : null;
    if (!row) return json(404, { ok: false, reason: 'not_found' });
    const sent = await sendEmail(changeRequestEmail(row));
    return sent.ok ? json(200, { ok: true }) : json(502, { ok: false, reason: 'email_failed' });
  }
  if (!['created', 'live'].includes(event) || !UUID.test(tripId)) return json(400, { ok: false, errors: { form: 'Unknown event or trip.' } });
  // Read as the admin, so the facts in the email are the database's, not the browser's.
  const [trip, internal, draft, user] = await Promise.all([
    supabase(`/rest/v1/trips?id=eq.${tripId}&select=id,slug,title,location,stage,page_kind,dates_text,price_per_player,image_url,host:hosts(name)`, { bearer }),
    supabase(`/rest/v1/trip_internal?trip_id=eq.${tripId}&select=fora_url`, { bearer }),
    supabase(`/rest/v1/trip_page_drafts?trip_id=eq.${tripId}&select=content`, { bearer }),
    supabase('/auth/v1/user', { bearer }),
  ]);
  const t = Array.isArray(trip.data) ? trip.data[0] : null;
  if (!t) return json(404, { ok: false, reason: 'not_found' });
  if (event === 'live' && t.stage !== 'live') return json(409, { ok: false, reason: 'not_live' });
  // The hero is the first photo of the page; until the page has been edited that is the card's own photo.
  const photos = draft.data?.[0]?.content?.photos;
  const hero = photos ? photos[0]?.url : t.image_url;
  const done = [!!hero, t.price_per_player != null, !!t.host?.name, !!String(t.dates_text || '').trim(), !!internal.data?.[0]?.fora_url];
  const mail = tripMilestone({
    event, by: user.data?.email || '',
    trip: { ...t, host_name: t.host?.name || '' },
    checklist: CHECKLIST.map((label, i) => ({ label, done: done[i] })),
    link: event === 'live' ? `${SITE}/trips/${t.slug}` : `${SITE}/admin/trips/${t.slug}`,
  });
  const r = await sendEmail(mail);
  return r.ok ? json(200, { ok: true }) : json(502, { ok: false, reason: 'email_failed' });
}

function pathOf(request) {
  try { return new URL(request.url).pathname.replace(/\/+$/, ''); } catch { return ''; }
}
const notAllowed = (allow) => new Response(JSON.stringify({ ok: false, reason: 'method_not_allowed' }), { status: 405, headers: { 'content-type': 'application/json; charset=utf-8', allow } });

export async function POST(request) {
  try {
    const p = pathOf(request);
    if (p === '/api/private-inquiry') return await privateInquiry(request);
    if (p === '/api/studio-notify') return await notify(request);
    if (p === '/api/trip-request') return await tripRequest(request);
    return notAllowed('GET');
  } catch (err) {
    console.error('[studio]', err);
    return json(500, { ok: false, reason: 'server_error' });
  }
}
export async function GET(request) {
  try {
    if (pathOf(request) === '/api/private-inquiry-followups') return await followups(request);
    return notAllowed('POST');
  } catch (err) {
    console.error('[studio]', err);
    return json(500, { ok: false, reason: 'server_error' });
  }
}

// The addresses api/lineup.js hands to this file.
export const STUDIO_GET_PATHS = Object.freeze(['/api/private-inquiry-followups']);
export const STUDIO_POST_PATHS = Object.freeze(['/api/private-inquiry', '/api/studio-notify', '/api/trip-request']);
