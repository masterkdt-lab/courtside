// tests/e2e/studio-admin.test.js
// Courtside Studio for admins: the /admin Command Center and the Studio page (/admin/trips/<slug>). Real browser,
// the dev server in this process. Supabase is never contacted: this file answers for it, keeping rows in memory
// (the database's own permission rules are tested in tests/supabase.rls.test.js). Milestone emails are read from
// the mailer's log.
//
// Run: npm run test:e2e   (needs `npx playwright install chromium`)

import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, test } from 'node:test';
import { startServer, useTempMock } from './helpers.js';
import { _setFetch } from '../../lib/studio.js';
import { _resetSentLog, sentLog } from '../../lib/email.js';
import { _reset as resetLimits } from '../../lib/ratelimit.js';

let playwright = null;
try { playwright = await import('playwright'); } catch { playwright = null; }

const FAKE = 'https://cms.example.test';
const CONFIG = `window.COURTSIDE_SUPABASE = { url: '${FAKE}', anonKey: 'anon-key-for-tests-0123456789' };`;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const PEOPLE = { admin: { id: '00000000-0000-4000-8000-00000000000a', email: 'jk@example.test' }, host: { id: '00000000-0000-4000-8000-00000000000b', email: 'katie@example.test' } };
function sessionFor(role) {
  const u = PEOPLE[role];
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: u.id, email: u.email, role: 'authenticated', exp })}.sig-${role}`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user: { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } };
}
const KATIE = { id: 'aaaaaaaa-0000-4000-8000-000000000001', slug: 'katie', name: 'Katie Dellich', first_name: 'Katie', badge_text: 'HOSTED BY KATIE', headshot_url: '/assets/katie.jpg', profile_url: '/hosts/katie' };
const base = (o) => ({ description: '', status: 'published', page_kind: 'template', dates_text: '', nights: null, price_per_player: null, fora_estimate: null, max_guests: null, host_ref: null, image_path: null, image_alt: '', ...o });
const seed = () => [
  base({ id: '11111111-1111-4111-8111-111111111111', slug: 'spanish-offseason', title: 'The Spanish Offseason', location: 'COSTA BLANCA, SPAIN', stage: 'live', page_kind: 'custom', display_order: 10, image_url: '/assets/katie.jpg', whole_card_link: true, badge: 'HOSTED BY KATIE', footer_note: 'Soft launch', cta_label: 'Explore the week ↗', inquiry_url: '/trips/spanish-offseason', host_ref: KATIE.id, dates_text: 'January 10 – March 6, 2027', price_per_player: 3500 }),
  base({ id: '22222222-2222-4222-8222-222222222222', slug: 'mallorca', title: 'A little more Mallorca', location: 'THE MEDITERRANEAN', stage: 'teaser', display_order: 20, image_url: '/assets/mallorca.jpg' }),
  base({ id: '33333333-3333-4333-8333-333333333333', slug: 'geneva', title: 'Geneva in May', location: 'LAKE GENEVA', description: 'Lakeside clay.', stage: 'in_progress', display_order: 30, image_url: '/assets/coast.jpg' }),
];
const sync = (r) => { if (r.page_kind !== 'template') return r; const live = r.stage === 'live'; const h = r.host_ref === KATIE.id ? KATIE.badge_text : null; return Object.assign(r, { whole_card_link: live, badge: live ? (h || 'NOW BOOKING') : 'COMING SOON', footer_note: r.dates_text || (live ? 'Dates on request' : 'Register your interest'), cta_label: live ? 'Explore the trip ↗' : 'Keep me posted ↗', inquiry_url: live ? `/trips/${r.slug}` : '#/waitlist' }); };

let srv;
let browser;
let db;
let PNG; // a real 800×500 image for the optional screenshot
const contexts = new Set();

function freshDb() {
  db = { trips: seed().map(sync), drafts: new Map(), pages: new Map(), internal: new Map(), writes: [],
    interest: [
      { id: 'i1', trip_id: '22222222-2222-4222-8222-222222222222', name: 'Ana', email: 'ana@example.com', kind: 'interest', completion_status: 'complete', deposit_status: 'none', party: null, players: null, note: '', created_at: '2026-12-09T10:00:00Z' },
      { id: 'i2', trip_id: '22222222-2222-4222-8222-222222222222', name: 'Bo', email: 'bo@example.com', kind: 'interest', completion_status: 'complete', deposit_status: 'none', party: null, players: null, note: '', created_at: '2026-12-10T10:00:00Z' },
      { id: 'g1', trip_id: '33333333-3333-4333-8333-333333333333', name: 'Cy', email: 'cy@example.com', kind: 'request', completion_status: 'complete', deposit_status: 'none', party: 'With a group', players: '3–4', note: 'Two couples', created_at: '2026-12-10T11:00:00Z' },
      { id: 'g2', trip_id: '33333333-3333-4333-8333-333333333333', name: 'Di', email: 'di@example.com', kind: 'request', completion_status: 'partial', deposit_status: 'none', party: null, players: null, note: '', created_at: '2026-12-10T12:00:00Z' },
      { id: 'g3', trip_id: '33333333-3333-4333-8333-333333333333', name: 'Ed', email: 'ed@example.com', kind: 'interest', completion_status: 'complete', deposit_status: 'none', party: null, players: null, note: '', created_at: '2026-12-08T12:00:00Z' },
    ],
    inquiries: [
      { id: 'c1', first_name: 'Carl', email: 'carl@example.com', destination: 'Tuscany', continent: null, open_to_anywhere: true, is_2027: 'unsure', group_size: '4–6', committed: 'Just me so far', note: '', completion_status: 'complete', intent_tier: 'C', status: 'new', created_at: '2026-12-10T09:00:00Z' },
      { id: 'p1', first_name: 'Pat', email: 'pat@example.com', destination: 'Oslo', continent: null, open_to_anywhere: false, is_2027: null, group_size: null, committed: null, note: '', completion_status: 'partial', intent_tier: null, status: 'new', created_at: '2026-12-10T12:00:00Z' },
      { id: 'a1', first_name: 'Ana', email: 'ana@example.com', destination: 'Patagonia', continent: 'South America', open_to_anywhere: false, is_2027: 'yes', group_size: '7–10', committed: '4+ locked in', note: 'Six couples', completion_status: 'complete', intent_tier: 'A', status: 'new', created_at: '2026-12-08T09:00:00Z' },
      { id: 'b1', first_name: 'Bea', email: 'bea@example.com', destination: 'Kyoto', continent: 'Asia', open_to_anywhere: false, is_2027: 'no', group_size: '11+', committed: '2–3 committed', note: '', completion_status: 'complete', intent_tier: 'B', status: 'contacted', created_at: '2026-12-09T09:00:00Z' },
    ],
    changes: [{ id: 'ch1', category: 'Copy / Page Content', context: 'Homepage (/)', description: 'Change the headline to something warmer.', priority: 'This week', screenshot_url: null, status: 'in_progress', created_by_email: 'jk@example.test', created_at: '2026-12-09T09:00:00Z' }], files: new Map(),
    media: [{ id: 'm1', url: '/assets/court.jpg', path: null, alt: 'A clay court', tags: ['Tennis'] }, { id: 'm2', url: '/assets/spain.jpg', path: null, alt: 'Old town', tags: ['City', 'Coast'] }] };
}

// The server route (lib/studio.js) asks Supabase too: answer from the same rows.
function fakeServerSupabase() {
  const adminToken = sessionFor('admin').access_token;
  _setFetch(async (url, init = {}) => {
    const u = new URL(url);
    const bearer = init.headers.authorization.replace('Bearer ', '');
    const ok = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/rest/v1/rpc/is_admin') return ok(bearer === adminToken);
    if (bearer !== adminToken) return ok({}, 401);
    const id = (u.searchParams.get('id') || u.searchParams.get('trip_id') || '').replace('eq.', '');
    if (u.pathname === '/rest/v1/trips') { const t = db.trips.find((x) => x.id === id); return ok(t ? [{ ...t, host: t.host_ref ? { name: KATIE.name } : null }] : []); }
    if (u.pathname === '/rest/v1/trip_internal') return ok(db.internal.has(id) ? [db.internal.get(id)] : []);
    if (u.pathname === '/rest/v1/trip_page_drafts') return ok(db.drafts.has(id) ? [{ content: db.drafts.get(id) }] : []);
    if (u.pathname === '/rest/v1/change_requests') { const row = db.changes.find((x) => x.id === id); return ok(row ? [row] : []); }
    if (u.pathname === '/auth/v1/user') return ok({ email: PEOPLE.admin.email });
    return ok({}, 404);
  });
}

async function open({ as = 'admin', at = '/admin', viewport = { width: 1440, height: 900 } } = {}) {
  const context = await browser.newContext({ baseURL: srv.base, viewport });
  contexts.add(context);
  const adminToken = sessionFor('admin').access_token;
  await context.route('**/cms/supabase-config.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: CONFIG }));
  await context.route((url) => !url.href.startsWith(srv.base) && !url.href.startsWith('blob:') && !url.href.startsWith('data:'), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== FAKE) return route.abort();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const h = req.headers();
    const isAdmin = h.authorization === `Bearer ${adminToken}`;
    const body = (() => { try { return req.postDataJSON(); } catch { return null; } })();
    const single = (h.accept || '').includes('vnd.pgrst.object');
    const json = (status, data) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(data) });
    const out = (rows) => (single ? (rows.length ? json(200, rows[0]) : json(406, { code: 'PGRST116', message: 'no rows', details: 'The result contains 0 rows' })) : json(200, rows));
    const eq = (name) => (url.searchParams.get(name) || '').replace(/^eq\./, '');
    const p = url.pathname;
    const m = req.method();
    if (m !== 'GET' && !p.startsWith('/auth/')) db.writes.push({ method: m, path: p, query: url.search, body, admin: isAdmin });
    if (p === '/auth/v1/user') return json(200, sessionFor(as).user);
    if (p === '/auth/v1/logout') return route.fulfill({ status: 204, headers: cors });
    if (p === '/rest/v1/profiles') { const who = Object.entries(PEOPLE).find(([, v]) => v.id === eq('id')); return json(200, who ? { role: who[0], full_name: '', email: who[1].email } : null); }
    const embed = (t) => ({ ...t, host: t.host_ref ? KATIE : null, internal: db.internal.get(t.id) || null, draft: db.drafts.has(t.id) ? { content: db.drafts.get(t.id) } : null });
    if (p === '/rest/v1/trips') {
      if (m === 'GET') {
        let rows = db.trips.filter((t) => isAdmin || (t.status === 'published' && t.stage !== 'archived'));
        if (eq('slug')) rows = rows.filter((t) => t.slug === eq('slug'));
        return out(rows.sort((a, b) => a.display_order - b.display_order).map(embed));
      }
      if (!isAdmin) return json(403, { code: '42501', message: 'row-level security' });
      if (m === 'POST') { if (db.trips.some((t) => t.slug === body.slug)) return json(409, { code: '23505', message: 'duplicate key' }); const row = sync(base({ id: `44444444-4444-4444-8444-${String(db.trips.length).padStart(12, '0')}`, ...body })); db.trips.push(row); return out([row]); }
      const row = db.trips.find((t) => t.id === eq('id'));
      if (m === 'PATCH') { if (!row) return out([]); sync(Object.assign(row, body)); return out([row]); }
    }
    if (!isAdmin && ['/rest/v1/trip_page_drafts', '/rest/v1/trip_internal', '/rest/v1/private_inquiries'].includes(p)) return json(m === 'GET' ? 200 : 403, m === 'GET' ? [] : { code: '42501', message: 'row-level security' });
    if (p === '/rest/v1/hosts') return json(200, [KATIE]);
    if (p === '/rest/v1/media') return json(200, db.media);
    const tripId = eq('trip_id');
    if (p === '/rest/v1/trip_page_drafts') { if (m === 'GET') return out(db.drafts.has(tripId) ? [{ content: db.drafts.get(tripId) }] : []); db.drafts.set(body.trip_id, body.content); return json(201, []); }
    if (p === '/rest/v1/trip_pages') { if (m === 'GET') return out(db.pages.has(tripId) ? [{ content: db.pages.get(tripId) }] : []); if (!isAdmin) return json(403, {}); db.pages.set(body.trip_id, JSON.parse(JSON.stringify(body.content))); return json(201, []); }
    if (p === '/rest/v1/trip_internal') { if (m === 'GET') return out(db.internal.has(tripId) ? [db.internal.get(tripId)] : []); db.internal.set(body.trip_id, body); return json(201, []); }
    if (p === '/rest/v1/trip_interest') {
      if (m === 'GET') return json(200, isAdmin ? db.interest.filter((r) => !tripId || r.trip_id === tripId).sort((a, b) => b.created_at.localeCompare(a.created_at)) : []);
      const row = db.interest.find((r) => r.id === eq('id'));
      if (m === 'PATCH' && isAdmin && row && Object.keys(body).join() === 'deposit_status') { row.deposit_status = body.deposit_status; return json(200, [{ id: row.id, deposit_status: row.deposit_status }]); }
      return json(403, { code: '42501', message: 'permission denied' });
    }
    if (p === '/rest/v1/private_inquiries') {
      if (m === 'GET') return json(200, db.inquiries);
      const row = db.inquiries.find((r) => r.id === eq('id'));
      if (m === 'PATCH' && row && Object.keys(body).join() === 'status') { row.status = body.status; return json(200, [{ id: row.id, status: row.status }]); }
      return json(403, { code: '42501', message: 'permission denied' });
    }
    if (p === '/rest/v1/change_requests') {
      if (!isAdmin) return json(m === 'GET' ? 200 : 403, m === 'GET' ? [] : { code: '42501', message: 'row-level security' });
      if (m === 'GET') return json(200, [...db.changes].sort((a, b) => b.created_at.localeCompare(a.created_at)));
      if (m === 'POST') { const row = { id: `99999999-9999-4999-8999-00000000000${db.changes.length}`, screenshot_url: null, status: 'new', created_by_email: PEOPLE.admin.email, created_at: new Date().toISOString(), ...body }; db.changes.push(row); return out([{ id: row.id }]); }
      const row = db.changes.find((r) => r.id === eq('id'));
      if (m === 'PATCH' && row && Object.keys(body).join() === 'status') { row.status = body.status; return json(200, [{ id: row.id, status: row.status }]); }
      return json(403, { code: '42501' });
    }
    if (p === '/storage/v1/object/list/trip-images') return json(200, []);
    if (p.startsWith('/storage/v1/object/trip-images/') && m === 'POST') { if (!isAdmin) return json(403, {}); const name = decodeURIComponent(p.slice('/storage/v1/object/trip-images/'.length)); db.files.set(name, true); return json(200, { Key: `trip-images/${name}`, Id: name }); }
    if (p === '/storage/v1/object/trip-images' && m === 'DELETE') { for (const n of body.prefixes) db.files.delete(n); return json(200, []); }
    return json(404, { message: `not stubbed: ${m} ${p}` });
  });
  await context.addInitScript((s) => { try { localStorage.setItem('courtside-auth', s); } catch {} }, JSON.stringify(sessionFor(as)));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(at);
  return { page, errors };
}
// SHOTS=<folder> saves screenshots of the screens under test (for a human look; not part of the assertions).
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
const tripWrites = (pathname) => db.writes.filter((w) => w.path === pathname);
const edit = (page, path) => page.locator(`#main [data-edit="${path}"]`);
const saved = (page) => page.waitForFunction(() => document.getElementById('st-pill').textContent === 'Saved');

describe('Courtside Studio for admins', { skip: playwright ? false : 'playwright is not installed' }, () => {
  before(async () => {
    useTempMock('courtside-studio-admin-');
    process.env.EMAIL_MODE = 'log';
    srv = await startServer();
    browser = await playwright.chromium.launch();
    PNG = await (await import('sharp')).default({ create: { width: 800, height: 500, channels: 3, background: '#a45b3c' } }).png().toBuffer();
  });
  beforeEach(() => { freshDb(); _resetSentLog(); resetLimits(); fakeServerSupabase(); });
  after(async () => {
    _setFetch(null);
    for (const c of contexts) await c.close().catch(() => {});
    await browser?.close();
    await srv?.close();
  });

  test('Command Center: three zones; the lineup with “+ Float a trip”; the pipeline by stage with counts and readiness; inquiries with Tier A first', async () => {
    const { page, errors } = await open();
    await page.waitForSelector('[data-cc-pipeline] .cc-row');
    assert.deepEqual(await page.$$eval('.cc-zone', (z) => z.map((x) => [x.querySelector('.eyebrow').textContent, x.querySelector('h2').textContent])), [['QUICK ADD', 'Test a destination'], ['TRIP PIPELINE', 'Where every trip stands'], ['PRIVATE INQUIRIES', 'Who’s asking for their own week'], ['CHANGE REQUESTS', 'What you’ve asked us to change']]);
    assert.equal(await page.textContent('[data-zone=quick] .cc-sub'), 'Publish a teaser card to gauge demand and capture emails—no dates, pricing, or full itinerary required.');
    assert.deepEqual(await page.$$eval('[data-cc-cards] > *', (c) => c.map((x) => (x.matches('.card') ? `${x.getAttribute('data-trip')}:${x.getAttribute('data-kind')}` : x.textContent))), ['spanish-offseason:live', 'mallorca:soon', 'geneva:soon', '+Float a trip']);
    const pipeline = await page.$$eval('.cc-group', (g) => g.map((x) => [x.querySelector('h3').textContent.trim(), [...x.querySelectorAll('.cc-row')].map((r) => ({ name: r.querySelector('.cc-name').textContent, loc: r.querySelector('.cc-loc').textContent, n: r.querySelector('.cc-count strong').textContent, dots: [...r.querySelectorAll('.cc-dot')].map((d) => d.textContent + (d.classList.contains('on') ? '✓' : '·')).join(' '), href: r.querySelector('.cc-open').getAttribute('href'), open: r.querySelector('.cc-open').textContent }))]));
    assert.deepEqual(pipeline, [
      ['Live 1', [{ name: 'The Spanish Offseason', loc: 'COSTA BLANCA, SPAIN', n: '0', dots: 'Host✓ Dates✓ Pricing✓ Page Ready✓', href: '/admin/trips/spanish-offseason', open: 'Open Studio →' }]],
      ['In Progress 1', [{ name: 'Geneva in May', loc: 'LAKE GENEVA', n: '3', dots: 'Host· Dates· Pricing· Page Ready·', href: '/admin/trips/geneva', open: 'Open Studio →' }]],
      ['Teasers 1', [{ name: 'A little more Mallorca', loc: 'THE MEDITERRANEAN', n: '2', dots: 'Host· Dates· Pricing· Page Ready·', href: '/admin/trips/mallorca', open: 'Open Studio →' }]],
    ]);
    assert.deepEqual(await page.$$eval('[data-cc-inquiries] .cc-table th', (h) => h.map((x) => x.textContent)), ['Name', 'Destination', 'For 2027?', 'Group size', 'Locked in', 'Tier', 'Status']);
    const queue = await page.$$eval('[data-cc-inquiries] .cc-table tbody tr', (rows) => rows.map((r) => [...r.querySelectorAll('td')].map((d) => d.textContent.trim())));
    assert.deepEqual(queue, [
      ['Anaana@example.com', 'PatagoniaSouth AmericaSix couples', 'Yes', '7–10', '4+ locked in', 'Tier A', 'New'],
      ['Beabea@example.com', 'KyotoAsia', 'No', '11+', '2–3 committed', 'Tier B', 'Contacted'],
      ['Carlcarl@example.com', 'TuscanyOpen to anywhere', 'Not sure yet', '4–6', 'Just me so far', 'Tier C', 'New'],
      ['Patpat@example.com', 'Oslo', '—', '—', '—', 'No details yet', 'New'],
    ]);
    await shot(page, 'cc');
    await page.evaluate(() => document.querySelector('[data-zone=inquiries]').scrollIntoView());
    await shot(page, 'cc-queue');
    await page.evaluate(() => window.scrollTo(0, 0));
    // one click moves the status along, and it is saved
    for (const next of ['Contacted', 'Proposal Sent', 'New']) {
      await page.click('[data-inquiry=a1] .cc-status');
      await page.waitForFunction((t) => document.querySelector('[data-inquiry=a1] .cc-status').textContent === t, next);
    }
    assert.deepEqual(tripWrites('/rest/v1/private_inquiries').map((w) => w.body), [{ status: 'contacted' }, { status: 'proposal_sent' }, { status: 'new' }]);
    assert.deepEqual(errors, []);
  });

  test('“+ Float a trip” from the Command Center: four fields, a library photo, saved as a teaser, and the team is told', async () => {
    const { page } = await open();
    await page.waitForSelector('[data-float]');
    await page.click('[data-float]');
    await page.waitForSelector('dialog.cms-quick[open]');
    assert.deepEqual(await page.$$eval('.cms-quick .cms-fields label', (l) => l.map((x) => x.firstChild.textContent.trim())), ['Title', 'Location', 'Short description', 'Dates']);
    await page.fill('.cms-form [name=title]', 'Lisbon in spring');
    await page.fill('.cms-form [name=location]', 'PORTUGAL');
    await page.click('.cms-photo-btn');
    await page.click('.mp-tabs [data-tab=library]');
    await page.click('[data-grid=library] .mp-thumb');
    await page.click('.cms-save');
    await page.waitForSelector('[data-trip-row="lisbon-in-spring"]');
    const row = db.trips.at(-1);
    assert.deepEqual({ slug: row.slug, stage: row.stage, status: row.status, badge: row.badge, order: row.display_order, image: row.image_url, path: row.image_path }, { slug: 'lisbon-in-spring', stage: 'teaser', status: 'published', badge: 'COMING SOON', order: 40, image: '/assets/court.jpg', path: null });
    assert.equal(await page.$eval('[data-trip-row="lisbon-in-spring"]', (r) => r.closest('.cc-group').getAttribute('data-stage')), 'teaser');
    await page.waitForFunction(() => document.querySelectorAll('[data-cc-cards] .card').length === 4);
    assert.equal(sentLog.length, 1);
    assert.equal(sentLog[0].subject, 'New trip in Studio: Lisbon in spring');
    assert.deepEqual(sentLog[0].to, ['team@courtsidetravel.co']);
    assert.match(sentLog[0].text, /LAUNCH CHECKLIST \(1 of 5\)\n\[x\] Hero photo[\s\S]*Open in Studio: https:\/\/courtsidetravel\.co\/admin\/trips\/lisbon-in-spring/);
    // clicking a card in the lineup opens the same small editor for it
    await page.click('[data-cc-cards] [data-trip="mallorca"] h3');
    await page.waitForSelector('dialog.cms-quick[open]');
    assert.equal(await page.inputValue('.cms-form [name=title]'), 'A little more Mallorca');
  });

  test('Studio and the Command Center are for admins only', async () => {
    const host = await open({ as: 'host', at: '/admin/trips/geneva' });
    await host.page.waitForFunction(() => location.pathname === '/admin');
    await host.page.waitForSelector('#view-in:not([hidden])');
    assert.equal(await host.page.textContent('#in-role'), 'host');
    assert.equal(await host.page.isVisible('#cc'), false);
    assert.equal(db.writes.length, 0);
  });

  test('Page Builder: the page is the editor. Type on it, it autosaves to the draft; the look is the site’s; visitors see nothing until it is published', async () => {
    const { page, errors } = await open({ at: '/admin/trips/geneva' });
    await page.waitForSelector('#main .triptitle h1[data-edit]');
    assert.equal(await page.textContent('#st-title'), 'Geneva in May');
    assert.equal(await page.textContent('#st-stage'), 'In Progress');
    const look = await page.evaluate(() => { const css = (s, p) => getComputedStyle(document.querySelector(s))[p]; return { h1: css('#main .triptitle h1', 'fontSize'), h1Font: /Playfair/.test(css('#main .triptitle h1', 'fontFamily')), mosaic: css('#main .mosaic', 'gridTemplateColumns').split(' ').length, body: css('#main .tripbody', 'gridTemplateColumns').split(' ').length, sticky: css('#main aside.sticky', 'position'), questions: document.querySelectorAll('#main details').length, q3: document.querySelectorAll('#main summary')[2].textContent, faqEditable: document.querySelectorAll('#main details [data-edit]').length, pickers: document.querySelectorAll('input[type=color], select[name*=font]').length }; });
    assert.deepEqual(look, { h1: '61px', h1Font: true, mosaic: 2, body: 2, sticky: 'sticky', questions: 5, q3: 'How much time will we spend with the tennis pro?', faqEditable: 0, pickers: 0 });
    // type in the headline: counter, limit, no line break, autosave
    await edit(page, '@title').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Geneva, slowly');
    assert.equal(await page.textContent('.st-counter'), '14 / 60');
    assert.equal(await page.isVisible('.st-counter'), true);
    await page.waitForFunction(() => document.getElementById('st-pill').textContent === 'Saving…');
    await page.keyboard.press('Enter');
    assert.equal(await page.textContent('#main .triptitle h1'), 'Geneva, slowly', 'Enter does not break a headline');
    await saved(page);
    assert.equal(db.trips[2].title, 'Geneva, slowly');
    assert.equal(await page.textContent('#st-title'), 'Geneva, slowly');
    await edit(page, 'eyebrow').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('X'.repeat(55));
    assert.equal((await edit(page, 'eyebrow').textContent()).length, 40, 'a headline cannot run past its limit');
    assert.equal(await page.textContent('.st-counter'), '40 / 40');
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('A WEEK ON THE LAKE');
    // a paragraph, a fact, an itinerary row
    await edit(page, 'experience.paragraphs.0').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Mornings on red clay, afternoons on the water.');
    await edit(page, 'stats.1.strong').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Ten guests');
    await edit(page, 'rhythm.days.0.title').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Arrive by the lake.');
    await saved(page);
    const draft = db.drafts.get(db.trips[2].id);
    assert.deepEqual({ eyebrow: draft.eyebrow, p0: draft.experience.paragraphs[0], stat: draft.stats[1].strong, day: draft.rhythm.days[0].title, days: draft.rhythm.days.length }, { eyebrow: 'A WEEK ON THE LAKE', p0: 'Mornings on red clay, afternoons on the water.', stat: 'Ten guests', day: 'Arrive by the lake.', days: 5 });
    await shot(page, 'studio-page');
    // rows can be added and removed
    await page.click('[data-add-day]');
    await page.waitForFunction(() => document.querySelectorAll('#main .day').length === 6);
    await page.hover('#main .day:nth-of-type(2)');
    await page.click('#main [data-remove-day="0"]');
    await page.waitForFunction(() => document.querySelectorAll('#main .day').length === 5);
    await saved(page);
    assert.equal(db.drafts.get(db.trips[2].id).rhythm.days[0].label, 'DAYS 2–3');
    // every photo slot has a button; the picker has This Trip and Courtside Library
    assert.deepEqual(await page.$$eval('#main .tp-swap', (b) => b.map((x) => x.textContent)), ['Swap photo', '+ Add photo', '+ Add photo']);
    await page.click('[data-photo-btn="1"]');
    await page.waitForSelector('dialog.cms-picker[open]');
    assert.deepEqual(await page.$$eval('.mp-tabs [role=tab]', (t) => t.map((x) => x.textContent)), ['This Trip', 'Courtside Library']);
    await page.click('.mp-tabs [data-tab=library]');
    await page.click('.mp-filter [data-tag=City]');
    await page.click('[data-grid=library] .mp-thumb');
    await page.waitForSelector('dialog.cms-picker', { state: 'detached' });
    assert.equal(await page.getAttribute('#main [data-photo="1"] img', 'src'), '/assets/spain.jpg');
    await saved(page);
    assert.equal(db.drafts.get(db.trips[2].id).photos[1].url, '/assets/spain.jpg');
    assert.equal(db.pages.size, 0, 'nothing is published by editing');
    // Save Draft is always clickable: with nothing to save it still answers Saving… → Saved! → Saved
    const before = db.writes.length;
    await page.click('#st-save');
    assert.equal(await page.textContent('#st-save'), 'Saving…');
    await page.waitForFunction(() => getComputedStyle(document.getElementById('st-save')).backgroundColor === 'rgb(185, 181, 168)'); // greyed while it answers
    await page.waitForFunction(() => document.getElementById('st-save').textContent === 'Saved!');
    await page.waitForFunction(() => document.getElementById('st-save').textContent === 'Saved' && !document.getElementById('st-save').classList.contains('is-busy'));
    assert.equal(db.writes.length, before, 'nothing was sent, because everything was already saved');
    // and with something pending it saves at once instead of waiting
    await edit(page, 'subline').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Lake Geneva · 6 nights');
    await page.click('#st-save');
    await page.waitForFunction(() => document.getElementById('st-save').textContent === 'Saved!');
    assert.equal(db.drafts.get(db.trips[2].id).subline, 'Lake Geneva · 6 nights');
    assert.deepEqual(errors, []);
  });

  test('Ops & Roster: the offer and the host save; sign-ups are listed; the Launch Gate opens only when all five are in place, then publishes and tells the team', async () => {
    const { page, errors } = await open({ at: '/admin/trips/geneva' });
    await page.waitForSelector('#main .triptitle h1[data-edit]');
    await page.click('.st-tabs [data-tab=ops]');
    await page.waitForSelector('[data-gate]');
    assert.deepEqual(await page.$$eval('.st-ops label', (l) => l.map((x) => x.firstChild.textContent.trim())), ['Price per player', 'Fora estimate', 'Dates', 'Nights', 'Max guests', 'Fora booking link', 'Internal notes', 'Host']);
    const gate = () => page.$$eval('.st-check li', (l) => l.map((x) => x.getAttribute('data-check') + (x.classList.contains('on') ? '✓' : '·')));
    assert.deepEqual(await gate(), ['Hero photo✓', 'Price·', 'Host·', 'Dates·', 'Fora link·']);
    assert.equal(await page.isDisabled('[data-stage=live]'), true, 'a half-built trip cannot go live');
    assert.match(await page.textContent('.st-gate-msg'), /^Not ready: Price, Host, Dates, Fora link\.$/);
    await page.fill('[name=price_per_player]', '4200');
    await page.fill('[name=fora_estimate]', '1,800');
    await page.fill('[name=dates_text]', 'May 3 – 9, 2027');
    await page.fill('[name=nights]', '6');
    await page.fill('[name=max_guests]', '10');
    await page.fill('[name=fora_url]', 'https://fora.example/geneva');
    assert.deepEqual(await gate(), ['Hero photo✓', 'Price✓', 'Host·', 'Dates✓', 'Fora link✓']);
    assert.equal(await page.isDisabled('[data-stage=live]'), true);
    await page.selectOption('[name=host_ref]', KATIE.id);
    await page.waitForFunction(() => /How much time will we spend with Katie/.test(document.querySelector('.st-host').textContent));
    assert.deepEqual(await gate(), ['Hero photo✓', 'Price✓', 'Host✓', 'Dates✓', 'Fora link✓']);
    assert.equal(await page.isDisabled('[data-stage=live]'), false);
    await saved(page);
    const t = db.trips[2];
    assert.deepEqual({ price: t.price_per_player, fora: t.fora_estimate, dates: t.dates_text, nights: t.nights, guests: t.max_guests, host: t.host_ref }, { price: 4200, fora: 1800, dates: 'May 3 – 9, 2027', nights: 6, guests: 10, host: KATIE.id });
    assert.equal(db.internal.get(t.id).fora_url, 'https://fora.example/geneva');
    assert.ok(!('fora_url' in t), 'the Fora link is kept out of the public trip row');
    await shot(page, 'studio-ops');
    // the page builder now shows the host and the price
    await page.click('.st-tabs [data-tab=page]');
    assert.deepEqual(await page.evaluate(() => ({ q3: document.querySelectorAll('#main summary')[2].textContent, host: document.querySelector('#main .hostinline').textContent, price: document.querySelector('#main .price').textContent, line: document.querySelector('#main aside.sticky p.small').textContent })), { q3: 'How much time will we spend with Katie?', host: 'Hosted by KatieMeet your host ↗', price: '$4,200', line: '$4,200 per player for the tennis experience, paid to Courtside. Lodging and travel are booked separately through Fora, about $1,800 per guest.' });
    // go live
    await page.click('.st-tabs [data-tab=ops]');
    assert.equal(db.pages.size, 0);
    await page.click('[data-stage=live]');
    await page.waitForFunction(() => document.getElementById('st-stage').textContent === 'Live');
    assert.deepEqual({ stage: t.stage, link: t.inquiry_url, badge: t.badge, whole: t.whole_card_link }, { stage: 'live', link: '/trips/geneva', badge: 'HOSTED BY KATIE', whole: true });
    assert.ok(db.pages.get(t.id).rhythm.days.length === 5, 'the draft became the published page');
    assert.equal(await page.getAttribute('#st-view', 'href'), '/trips/geneva');
    assert.equal(await page.isVisible('#st-publish'), true);
    await page.waitForFunction(() => /^Live at \/trips\/geneva/.test(document.querySelector('.st-gate-msg').textContent));
    for (let i = 0; i < 40 && !sentLog.length; i++) await page.waitForTimeout(50);
    assert.equal(sentLog[0].subject, 'Now live: Geneva in May');
    assert.match(sentLog[0].text, /LAUNCH CHECKLIST \(5 of 5\)[\s\S]*Live page: https:\/\/courtsidetravel\.co\/trips\/geneva/);
    // once live, edits stay in the draft until "Publish changes"
    await page.click('.st-tabs [data-tab=page]');
    await edit(page, 'eyebrow').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('EDITED AFTER LAUNCH');
    await saved(page);
    assert.equal(db.drafts.get(t.id).eyebrow, 'EDITED AFTER LAUNCH');
    assert.notEqual(db.pages.get(t.id).eyebrow, 'EDITED AFTER LAUNCH', 'visitors still see the published copy');
    await page.click('#st-publish');
    await page.waitForFunction(() => document.getElementById('st-publish').textContent === 'Published');
    assert.equal(db.pages.get(t.id).eyebrow, 'EDITED AFTER LAUNCH');
    // archive
    await page.click('.st-tabs [data-tab=ops]');
    await page.click('[data-stage=archived]');
    await page.waitForFunction(() => document.getElementById('st-stage').textContent === 'Archived');
    assert.equal(t.stage, 'archived');
    assert.equal(sentLog.length, 1, 'only going live is announced');
    assert.deepEqual(errors, []);
  });

  test('Ops & Roster: one guest roster beside the offer and the gate: requests first with party and a one-click deposit status, then the people keeping posted', async () => {
    const { page, errors } = await open({ at: '/admin/trips/geneva#ops' });
    await page.waitForSelector('[data-roster] .st-roster');
    assert.equal(await page.textContent('[data-roster] h2'), 'Guest roster');
    assert.deepEqual(await page.$$eval('.st-tally span', (t) => t.map((x) => x.textContent)), ['2 requests', '0 deposits paid', '0 requested', '1 keeping posted']);
    assert.deepEqual(await page.$$eval('.st-roster th', (h) => h.map((x) => x.textContent)), ['Guest', 'Party', 'Deposit']);
    const rows = () => page.$$eval('.st-roster tbody tr', (r) => r.map((x) => [...x.querySelectorAll('td')].map((d) => d.textContent.trim())));
    assert.deepEqual(await rows(), [
      ['Didi@example.comDec 10', 'Step 1 only', 'No deposit'],
      ['Cycy@example.comDec 10', 'With a group · 3–4 playersTwo couples', 'No deposit'],
      ['Eded@example.comDec 8', 'Keep me posted', ''],
    ]);
    // the roster sits in the same tab as price, dates, host and the launch checklist
    assert.deepEqual(await page.evaluate(() => ({ offer: !!document.querySelector('.st-ops [name=price_per_player]'), host: !!document.querySelector('.st-ops [name=host_ref]'), gate: !!document.querySelector('.st-ops [data-gate]'), roster: !!document.querySelector('.st-ops [data-roster]') })), { offer: true, host: true, gate: true, roster: true });
    const beside = await page.evaluate(() => { const r = document.querySelector('[data-roster]').getBoundingClientRect(); const o = document.querySelector('.st-ops [name=price_per_player]').closest('.st-card').getBoundingClientRect(); return { rightOfOffer: r.left > o.right, visible: r.top < innerHeight, noOverflow: document.querySelector('.st-roster').scrollWidth <= document.querySelector('[data-roster]').clientWidth }; });
    assert.deepEqual(beside, { rightOfOffer: true, visible: true, noOverflow: true }, 'the roster is on screen beside the offer, under the launch gate');
    await shot(page, 'studio-roster');
    for (const [label, tally] of [['Deposit requested', ['2 requests', '0 deposits paid', '1 requested', '1 keeping posted']], ['Deposit paid', ['2 requests', '1 deposit paid', '0 requested', '1 keeping posted']], ['No deposit', ['2 requests', '0 deposits paid', '0 requested', '1 keeping posted']]]) {
      await page.click('[data-guest=g1] .st-deposit');
      await page.waitForFunction((t) => document.querySelector('[data-guest=g1] .st-deposit').textContent === t, label);
      assert.deepEqual(await page.$$eval('.st-tally span', (t) => t.map((x) => x.textContent)), tally);
    }
    assert.deepEqual(tripWrites('/rest/v1/trip_interest').map((w) => [w.query, w.body]), [['?id=eq.g1&select=id%2Cdeposit_status', { deposit_status: 'requested' }], ['?id=eq.g1&select=id%2Cdeposit_status', { deposit_status: 'paid' }], ['?id=eq.g1&select=id%2Cdeposit_status', { deposit_status: 'none' }]]);
    assert.equal(await page.$eval('[data-guest=g2] .st-deposit', (b) => b.textContent), 'No deposit', 'only the guest that was clicked changed');
    // typing a max-guests figure shows it in the tally when the tab is next drawn
    await page.fill('[name=max_guests]', '10');
    await saved(page);
    await page.click('.st-tabs [data-tab=page]'); await page.click('.st-tabs [data-tab=ops]');
    assert.ok((await page.$$eval('.st-tally span', (t) => t.map((x) => x.textContent))).includes('10 max guests'));
    // a trip with nobody yet says so
    const empty = await open({ at: '/admin/trips/spanish-offseason#ops' });
    await empty.page.waitForSelector('[data-roster]');
    assert.match(await empty.page.textContent('[data-roster] .cc-empty'), /^Nobody yet\./);
    assert.deepEqual(errors, []);
  });

  test('Request a Change: easy to spot on /admin with a log of what was asked; the form saves, emails the team and shows in the log; the status moves with a click', async () => {
    const { page, errors } = await open();
    await page.waitForSelector('[data-cc-changes] .cr-log');
    // prominent: a filled terracotta button in the top bar, and again beside the log
    const btn = await page.$$eval('.cms-change-btn', (b) => b.map((x) => { const s = getComputedStyle(x); const r = x.getBoundingClientRect(); return { text: x.textContent, bg: s.backgroundColor, color: s.color, weight: s.fontWeight, tall: r.height >= 36, inTopBar: !!x.closest('.cc-top') }; }));
    assert.deepEqual(btn, [{ text: 'Request a Change', bg: 'rgb(164, 91, 60)', color: 'rgb(255, 255, 255)', weight: '600', tall: true, inTopBar: true }, { text: 'Request a Change', bg: 'rgb(164, 91, 60)', color: 'rgb(255, 255, 255)', weight: '600', tall: true, inTopBar: false }]);
    assert.equal(await page.isVisible('.cc-top .cms-change-btn'), true);
    const log = () => page.$$eval('.cr-log tbody tr', (r) => r.map((x) => [...x.querySelectorAll('td')].map((d) => d.textContent.trim())));
    assert.deepEqual(await page.$$eval('.cr-log th', (h) => h.map((x) => x.textContent)), ['Request', 'Page / trip', 'Priority', 'Filed', 'Status']);
    assert.deepEqual(await log(), [['Copy / Page ContentChange the headline to something warmer.', 'Homepage (/)', 'This week', 'Dec 9jk@example.test', 'In progress']]);
    // the form
    await page.click('.cc-top .cms-change-btn');
    await page.waitForSelector('dialog.cr[open]');
    const form = await page.$eval('dialog.cr', (d) => ({ title: d.querySelector('h2').textContent, categories: [...d.querySelectorAll('[name=category]')].map((i) => i.value), priorities: [...d.querySelectorAll('[name=priority]')].map((i) => i.value + (i.checked ? '*' : '')), context: d.querySelector('[name=context]').value, labels: [...d.querySelectorAll('.cr-body label:not(.cr-chip), .cr-body legend')].map((l) => l.textContent.trim()), file: d.querySelector('#cr-file').getAttribute('accept') }));
    assert.deepEqual(form, { title: 'Request a change', categories: ['Copy / Page Content', 'Photos / Media', 'Feature / Layout', 'Other'], priorities: ['Whenever*', 'This week', 'Urgent'], context: 'Studio home (/admin)', labels: ['What kind of change?', 'Page or trip', 'What should change?', 'How soon?', 'Screenshot optional'], file: 'image/jpeg,image/png,image/webp' });
    await shot(page, 'change-form');
    await page.click('dialog.cr .cms-save');
    assert.equal(await page.textContent('dialog.cr .cms-error'), 'Choose what kind of change it is.');
    await page.click('.cr-chip:has-text("Feature / Layout")');
    await page.click('dialog.cr .cms-save');
    assert.equal(await page.textContent('dialog.cr .cms-error'), 'Describe what should change.');
    await page.fill('#cr-description', 'Add a map to the trip page.\nUnder the itinerary.');
    await page.click('.cr-chip:has-text("Urgent")');
    await page.setInputFiles('#cr-file', { name: 'shot.png', mimeType: 'image/png', buffer: PNG });
    await page.waitForFunction(() => document.querySelector('dialog.cr .cms-file-note').textContent === 'Attached.');
    await page.click('dialog.cr .cms-save');
    await page.waitForSelector('dialog.cr .cr-done');
    const row = db.changes.at(-1);
    assert.match(row.screenshot_path, /^change-requests\/[0-9a-f-]{36}\.jpg$/);
    assert.deepEqual({ ...row, id: 0, created_at: 0, screenshot_url: 0, screenshot_path: 0 }, { id: 0, created_at: 0, screenshot_url: 0, screenshot_path: 0, status: 'new', created_by_email: 'jk@example.test', category: 'Feature / Layout', context: 'Studio home (/admin)', description: 'Add a map to the trip page.\nUnder the itinerary.', priority: 'Urgent' });
    assert.ok(db.files.has(row.screenshot_path));
    for (let i = 0; i < 40 && !sentLog.length; i++) await page.waitForTimeout(50);
    assert.equal(sentLog[0].subject, '[Urgent] Change request — Feature / Layout · Studio home (/admin)');
    assert.deepEqual(sentLog[0].to, ['team@courtsidetravel.co', 'kc@nextwave.bet']);
    assert.match(sentLog[0].text, /Add a map to the trip page\.\nUnder the itinerary\./);
    await page.click('dialog.cr .cr-ok');
    await page.waitForSelector('dialog.cr', { state: 'detached' });
    await page.waitForFunction(() => document.querySelectorAll('.cr-log tbody tr').length === 2);
    assert.deepEqual((await log())[0].slice(0, 3).concat((await log())[0][4]), ['Feature / LayoutAdd a map to the trip page.\nUnder the itinerary.Screenshot ↗', 'Studio home (/admin)', 'Urgent', 'New']);
    await page.evaluate(() => document.querySelector('[data-zone=changes]').scrollIntoView());
    await shot(page, 'change-log');
    for (const next of ['In progress', 'Done', 'New']) {
      await page.click(`[data-change="${row.id}"] .cr-status`);
      await page.waitForFunction(([id, t]) => document.querySelector(`[data-change="${id}"] .cr-status`).textContent === t, [row.id, next]);
    }
    assert.deepEqual(tripWrites('/rest/v1/change_requests').filter((w) => w.method === 'PATCH').map((w) => w.body), [{ status: 'in_progress' }, { status: 'done' }, { status: 'new' }]);
    assert.deepEqual(errors, []);
  });

  test('Request a Change in Studio is in the bar and already knows the trip and the tab', async () => {
    const { page } = await open({ at: '/admin/trips/geneva' });
    await page.waitForSelector('#main .triptitle h1[data-edit]');
    assert.equal(await page.isVisible('.st-bar #st-change'), true);
    assert.equal(await page.$eval('#st-change', (b) => getComputedStyle(b).backgroundColor), 'rgb(164, 91, 60)');
    await page.click('#st-change');
    await page.waitForSelector('dialog.cr[open]');
    assert.equal(await page.inputValue('dialog.cr [name=context]'), 'Trip: Geneva in May · Page Builder (/admin/trips/geneva)');
    await page.click('.cr-chip:has-text("Photos / Media")');
    await page.fill('#cr-description', 'The hero should be the lake at dusk.');
    await page.click('dialog.cr .cms-save');
    await page.waitForSelector('dialog.cr .cr-done');
    assert.deepEqual({ trip: db.changes.at(-1).trip_id, context: db.changes.at(-1).context, priority: db.changes.at(-1).priority, shot: db.changes.at(-1).screenshot_url }, { trip: '33333333-3333-4333-8333-333333333333', context: 'Trip: Geneva in May · Page Builder (/admin/trips/geneva)', priority: 'Whenever', shot: null });
    assert.equal(await page.getAttribute('dialog.cr .cms-foot a', 'href'), '/admin#changes');
    await page.click('dialog.cr .cr-ok');
    await page.click('.st-tabs [data-tab=ops]');
    await page.click('#st-change');
    assert.equal(await page.inputValue('dialog.cr [name=context]'), 'Trip: Geneva in May · Ops & Roster (/admin/trips/geneva)');
    // on a phone the button is still on screen
    const phone = await open({ at: '/admin/trips/geneva', viewport: { width: 390, height: 844 } });
    await phone.page.waitForSelector('#st-change');
    assert.deepEqual(await phone.page.$eval('#st-change', (b) => { const r = b.getBoundingClientRect(); return { on: r.left >= 0 && r.right <= innerWidth && r.top >= 0, noScroll: document.documentElement.scrollWidth <= innerWidth }; }), { on: true, noScroll: true });
  });

  test('the Spanish Offseason opens in Studio as a full page, like any trip; ordinary edits (copy, price) just save', async () => {
    const { page, errors } = await open({ at: '/admin/trips/spanish-offseason' });
    await page.waitForSelector('#main .triptitle h1[data-edit]');
    const shown = await page.evaluate(() => { const q = (s) => document.querySelector(s).textContent; return { note: !!document.querySelector('#main .st-note'), h1: q('#main .triptitle h1'), eyebrow: q('#main .triptitle .eyebrow'), sub: [...document.querySelectorAll('#main .triptitle p')].map((p) => p.textContent), photos: [...document.querySelectorAll('#main .mosaic img')].map((i) => i.getAttribute('src')), facts: [...document.querySelectorAll('#main .facts > div')].map((d) => d.textContent), h2: document.querySelector('#main .content-section h2').innerHTML, days: [...document.querySelectorAll('#main .day')].map((d) => d.querySelector('span').textContent), price: q('#main .price'), request: document.querySelector('#main aside.sticky a.btn').getAttribute('href'), questions: document.querySelectorAll('#main details').length, host: q('#main .hostinline') }; });
    assert.deepEqual(shown, { note: false, h1: 'The Spanish Offseason', eyebrow: 'TRAVEL WITH KATIE', sub: ['Costa Blanca, Spain · Six nights', 'Soft launch · January 10 – March 6, 2027. Weeks are forming.'], photos: ['/assets/hero.webp', '/assets/katie.jpg', '/assets/spain.jpg'], facts: ['6 nightsSunday to Saturday', '4–12 playersPrivate groups', 'Your kind of tennisTime to play. Room to breathe.'], h2: 'A place she knows.<br>A week you’ll remember.', days: ['SUNDAY', 'MON–TUE', 'WED', 'THU–FRI', 'SATURDAY'], price: '$3,500', request: '#/start', questions: 5, host: 'Hosted by KatieMeet your host ↗' });
    await shot(page, 'studio-spain');
    // copy: no warning, it just saves
    await edit(page, 'experience.paragraphs.0').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Clay in the morning, the coast in the afternoon.');
    await edit(page, 'stats.0.text').click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('Sunday to Saturday, unhurried');
    await saved(page);
    assert.equal(await page.$('dialog.cms-guard'), null, 'no warning for ordinary copy');
    const draft = db.drafts.get('11111111-1111-4111-8111-111111111111');
    assert.deepEqual([draft.experience.paragraphs[0], draft.stats[0].text, draft.rhythm.days.length], ['Clay in the morning, the coast in the afternoon.', 'Sunday to Saturday, unhurried', 5]);
    // price: no warning either
    await page.click('.st-tabs [data-tab=ops]');
    await page.fill('[name=price_per_player]', '3750');
    await page.fill('[name=fora_url]', 'https://fora.example/spain');
    await saved(page);
    assert.equal(await page.$('dialog.cms-guard'), null, 'no warning for the price or the Fora link');
    assert.equal(db.trips[0].price_per_player, 3750);
    assert.equal(await page.$eval('[data-stage=live]', (b) => b.getAttribute('aria-pressed')), 'true');
    assert.equal(db.pages.size, 0, 'nothing reaches the live page until it is published');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, []);
  });

  test('the Spanish Offseason’s connected fields ask first: Go back leaves them alone; Keep going needs a second click after three seconds', async () => {
    const { page, errors } = await open({ at: '/admin/trips/spanish-offseason' });
    await page.waitForSelector('#main .triptitle h1[data-edit]');
    assert.deepEqual(await page.$$eval('#main [data-wired]', (e) => e.map((x) => x.getAttribute('data-edit'))), ['@title', 'dateline'], 'the name and the dates line are marked as connected');
    const guard = () => page.$eval('dialog.cms-guard', (d) => ({ title: d.querySelector('strong').textContent, text: d.querySelector('#cms-guard-text').textContent, more: d.querySelectorAll('.cms-body p')[1].textContent, buttons: [...d.querySelectorAll('button')].map((b) => b.textContent), back: getComputedStyle(d.querySelector('.cms-guard-back')).backgroundColor, go: getComputedStyle(d.querySelector('.cms-guard-go')).backgroundColor, focus: document.activeElement.className }));
    // typing in the name: the modal opens before anything changes
    await edit(page, '@title').click();
    await page.keyboard.type('X');
    await page.waitForSelector('dialog.cms-guard[open]');
    assert.equal(await page.textContent('#main .triptitle h1'), 'The Spanish Offseason', 'not one character went in');
    const g = await guard();
    assert.equal(g.title, 'The trip’s name is wired to the Google Sheet and the emails.');
    assert.match(g.text, /confirmation and team emails, and the rows in the Google Sheet/);
    assert.match(g.more, /They can stop matching the site, and a guest may see one thing and be emailed another\./);
    assert.deepEqual(g.buttons, ['Go back', 'Keep going']);
    assert.deepEqual({ back: g.back, go: g.go, focusOnBack: /cms-guard-back/.test(g.focus) }, { back: 'rgb(52, 76, 59)', go: 'rgb(179, 38, 30)', focusOnBack: true }, 'a calm green Go back (focused), a red Keep going');
    await shot(page, 'guard');
    await page.click('.cms-guard-back');
    await page.waitForSelector('dialog.cms-guard', { state: 'detached' });
    assert.equal(await page.textContent('#main .triptitle h1'), 'The Spanish Offseason');
    assert.equal(tripWrites('/rest/v1/trips').length, 0, 'Go back saved nothing');
    // Escape is Go back too
    await edit(page, '@title').click();
    await page.keyboard.type('X');
    await page.waitForSelector('dialog.cms-guard[open]');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.cms-guard', { state: 'detached' });
    assert.equal(await page.textContent('#main .triptitle h1'), 'The Spanish Offseason');
    // Keep going → "Click again to confirm", which refuses clicks for three seconds
    await edit(page, '@title').click();
    await page.keyboard.type('X');
    await page.waitForSelector('dialog.cms-guard[open]');
    const t0 = Date.now();
    await page.click('.cms-guard-go');
    assert.deepEqual(await page.$eval('.cms-guard-go', (b) => ({ text: b.textContent, stage: b.getAttribute('data-stage'), disabled: b.getAttribute('aria-disabled') })), { text: 'Click again to confirm', stage: 'waiting', disabled: 'true' });
    // (force: the test tool would otherwise wait for the button to stop being marked disabled, which is the point)
    await page.click('.cms-guard-go', { force: true });
    await page.waitForTimeout(800);
    await page.click('.cms-guard-go', { force: true });
    await page.keyboard.press('Enter');
    assert.equal(await page.$('dialog.cms-guard[open]') !== null, true, 'early second clicks do nothing');
    assert.equal(await page.textContent('#main .triptitle h1'), 'The Spanish Offseason');
    assert.equal(await page.evaluate(() => window.courtsideGuard.DELAY_MS), 3000);
    await page.waitForFunction(() => document.querySelector('.cms-guard-go').getAttribute('data-stage') === 'armed');
    assert.ok(Date.now() - t0 >= 2900, `armed only after about three seconds (${Date.now() - t0}ms)`);
    assert.equal(await page.$eval('.cms-guard-go', (b) => b.getAttribute('aria-disabled')), null);
    await page.click('.cms-guard-go');
    await page.waitForSelector('dialog.cms-guard', { state: 'detached' });
    // now the name can be edited, and it is not asked again for this field
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type('The Spanish Offseason 2027');
    await saved(page);
    assert.equal(db.trips[0].title, 'The Spanish Offseason 2027');
    assert.equal(await page.$('dialog.cms-guard'), null);
    // a different connected field asks on its own: the dates line on the page
    await edit(page, 'dateline').click();
    await page.keyboard.type('X');
    await page.waitForSelector('dialog.cms-guard[open]');
    assert.equal(await page.textContent('dialog.cms-guard strong'), 'The dates are wired to the Google Sheet and the emails.');
    await page.click('.cms-guard-back');
    // Ops: the dates field, the host and the stage
    await page.click('.st-tabs [data-tab=ops]');
    assert.equal(await page.$$eval('.st-ops .st-wired', (e) => e.length), 3);
    await page.click('[name=dates_text]');
    await page.keyboard.type('X');
    await page.waitForSelector('dialog.cms-guard[open]');
    await page.click('.cms-guard-back');
    assert.equal(await page.inputValue('[name=dates_text]'), 'January 10 – March 6, 2027');
    await page.selectOption('[name=host_ref]', '');
    await page.waitForSelector('dialog.cms-guard[open]');
    assert.match(await page.textContent('#cms-guard-text'), /written around Katie as the host/);
    assert.equal(await page.inputValue('[name=host_ref]'), KATIE.id, 'the choice is put back while the question is open');
    await page.click('.cms-guard-back');
    assert.equal(db.trips[0].host_ref, KATIE.id);
    await page.click('[data-stage=archived]');
    await page.waitForSelector('dialog.cms-guard[open]');
    assert.match(await page.textContent('#cms-guard-text'), /removes its card and page from the site while the request form, the Sheet and the emails keep running/);
    await page.click('.cms-guard-back');
    assert.equal(db.trips[0].stage, 'live');
    assert.equal(await page.textContent('#st-stage'), 'Live');
    // an ordinary trip never asks
    const plain = await open({ at: '/admin/trips/geneva' });
    await plain.page.waitForSelector('#main .triptitle h1[data-edit]');
    assert.equal(await plain.page.$('#main [data-wired]'), null);
    await edit(plain.page, '@title').click();
    await plain.page.keyboard.type('!');
    await saved(plain.page);
    assert.equal(await plain.page.$('dialog.cms-guard'), null);
    const none = await open({ at: '/admin/trips/nope' });
    await none.page.waitForSelector('#main .st-note h1');
    assert.equal(await none.page.textContent('#main .st-note h1'), 'No such trip');
    assert.deepEqual(errors, []);
  });
});
