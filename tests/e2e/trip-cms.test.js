// tests/e2e/trip-cms.test.js
// The trip cards from Supabase and homepage Edit Mode (trip CMS, Phase 3), in a real browser against the dev
// server. Supabase is never contacted: the config is served with a fake project address and this file answers
// for PostgREST, Auth and Storage, keeping rows and files in memory and refusing writes that do not carry the
// admin's token (as Row Level Security does; the real rules are tested in tests/supabase.rls.test.js).
//
// Run: npm run test:e2e   (needs `npx playwright install chromium`)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { ROOT, startServer, useTempMock } from './helpers.js';
import { _setFetch } from '../../lib/studio.js';

let playwright = null;
let sharp = null;
try { playwright = await import('playwright'); sharp = (await import('sharp')).default; } catch { playwright = null; }

const FAKE = 'https://cms.example.test';
const CONFIG = `window.COURTSIDE_SUPABASE = { url: '${FAKE}', anonKey: 'anon-key-for-tests-0123456789' };`;
// The fixture is the hand-written cards from before the CMS. Since the 2026-12-11 polish pass the badge is no longer
// a pill on the photo: it reads in the eyebrow after the place. Everything else in the card is as it was written.
const upgrade = (html) => { const badge = (html.match(/<span class="tag image-tag">([^<]*)<\/span>/) || [])[1]; return html.replace(/<span class="tag image-tag">[^<]*<\/span>/, '').replace(/<div class="eyebrow">([^<]*)<\/div>/, (m, place) => `<div class="eyebrow">${place}${badge ? ` · ${badge}` : ''}</div>`); };
const RAW = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'trip-cards.before.json'), 'utf8'));
const BEFORE = { spain: upgrade(RAW.spain), mallorca: upgrade(RAW.mallorca), charleston: upgrade(RAW.charleston) };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const PEOPLE = {
  admin: { id: '00000000-0000-4000-8000-00000000000a', email: 'kasey@example.test' },
  host: { id: '00000000-0000-4000-8000-00000000000b', email: 'katie@example.test' },
};
function sessionFor(role) {
  const u = PEOPLE[role];
  const exp = Math.floor(Date.now() / 1000) + 3600;
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: u.id, email: u.email, role: 'authenticated', exp })}.sig-${role}`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'r', user: { id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() } };
}
const seedRows = () => [
  { id: '11111111-1111-4111-8111-111111111111', slug: 'spanish-offseason', title: 'The Spanish Offseason', location: 'COSTA BLANCA, SPAIN', description: 'Six nights. Real clay courts. Long lunches.\nA week with the people you love to play with.', badge: 'HOSTED BY KATIE', footer_note: 'Soft launch · January 10 – March 6, 2027. Weeks are forming.', cta_label: 'Explore the week ↗', inquiry_url: '/trips/spanish-offseason', whole_card_link: true, image_url: '/assets/katie.jpg', image_path: null, image_alt: 'Katie celebrating on a clay court in Spain', host_name: 'Katie', status: 'published', display_order: 10 },
  { id: '22222222-2222-4222-8222-222222222222', slug: 'mallorca', title: 'A little more Mallorca', location: 'THE MEDITERRANEAN', description: 'A future Courtside experience.\nHosts, dates and details coming soon.', badge: 'COMING SOON', footer_note: 'Register your interest', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist', whole_card_link: false, image_url: '/assets/mallorca.jpg', image_path: null, image_alt: 'Coastal landscape in Mallorca', host_name: null, status: 'published', display_order: 20 },
  { id: '33333333-3333-4333-8333-333333333333', slug: 'charleston', title: 'Courtside in Charleston', location: 'SOUTH CAROLINA', description: 'A future Courtside experience.\nHosts, dates and details coming soon.', badge: 'COMING SOON', footer_note: 'Register your interest', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist', whole_card_link: false, image_url: '/assets/charleston.jpg', image_path: null, image_alt: 'Moss-draped trees in Charleston', host_name: null, status: 'published', display_order: 30 },
];

let srv;
let browser;
let PHOTO;
const contexts = new Set();

// as: null (a visitor) | 'admin' | 'host'. down: Supabase does not answer. Returns the page and the fake's state.
async function open({ as = null, down = false, viewport = { width: 1440, height: 900 }, at = '/', denyWrites = false } = {}) {
  const context = await browser.newContext({ baseURL: srv.base, viewport });
  contexts.add(context);
  const db = { trips: seedRows(), internal: new Map(), files: new Map(), interest: [], interestDown: false, calls: [], scripts: [], denyWrites, media: [{ id: 'm1', url: '/assets/coast.jpg', path: null, alt: 'The coast', tags: ['Coast'] }, { id: 'm2', url: '/assets/court.jpg', path: null, alt: 'A clay court', tags: ['Tennis'] }] };
  const adminToken = sessionFor('admin').access_token;
  await context.route('**/cms/supabase-config.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: CONFIG }));
  await context.route('**/cms/*.js', (route) => { db.scripts.push(new URL(route.request().url()).pathname); return route.fallback(); });
  await context.route('**/cms/vendor/*.js', (route) => { db.scripts.push(new URL(route.request().url()).pathname); return route.fallback(); });
  await context.route((url) => !url.href.startsWith(srv.base) && !url.href.startsWith('blob:') && !url.href.startsWith('data:'), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== FAKE || down) return route.abort();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const h = req.headers();
    const isAdmin = h.authorization === `Bearer ${adminToken}` && !db.denyWrites;
    const body = (() => { try { return req.postDataJSON(); } catch { return null; } })();
    const single = (h.accept || '').includes('vnd.pgrst.object');
    const json = (status, data) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(data) });
    const rls = () => json(403, { code: '42501', message: 'new row violates row-level security policy for table "trips"' });
    const eq = (name) => (url.searchParams.get(name) || '').replace(/^eq\./, '');
    db.calls.push({ method: req.method(), path: url.pathname, query: url.search, body, admin: h.authorization === `Bearer ${adminToken}`, apikey: h.apikey });
    const p = url.pathname;
    if (p === '/auth/v1/user') return json(200, sessionFor(as || 'admin').user);
    if (p === '/auth/v1/logout') return route.fulfill({ status: 204, headers: cors });
    if (p === '/rest/v1/profiles') { const who = Object.entries(PEOPLE).find(([, v]) => v.id === eq('id')); return json(200, who ? { role: who[0], full_name: '', email: who[1].email } : null); }
    if (p === '/rest/v1/trips') {
      if (req.method() === 'GET') return json(200, db.trips.filter((t) => t.status === 'published').sort((a, b) => a.display_order - b.display_order));
      if (!isAdmin) return rls();
      // What the database's stage trigger does to a template trip (supabase/migrations trips_stage_sync).
      const sync = (r) => { if ((r.page_kind || 'template') !== 'template') return r; const live = r.stage === 'live'; return Object.assign(r, { whole_card_link: live, badge: live ? 'NOW BOOKING' : 'COMING SOON', footer_note: r.dates_text || (live ? 'Dates on request' : 'Register your interest'), cta_label: live ? 'Explore the trip ↗' : 'Keep me posted ↗', inquiry_url: live ? `/trips/${r.slug}` : '#/waitlist' }); };
      if (req.method() === 'POST') {
        if (db.trips.some((t) => t.slug === body.slug)) return json(409, { code: '23505', message: 'duplicate key value violates unique constraint "trips_slug_key"' });
        const row = sync({ id: `44444444-4444-4444-8444-${String(db.trips.length).padStart(12, '0')}`, page_kind: 'template', ...body }); db.trips.push(row); return json(201, single ? { id: row.id, slug: row.slug } : [{ id: row.id, slug: row.slug }]);
      }
      const row = db.trips.find((t) => t.id === eq('id'));
      if (req.method() === 'PATCH') { if (!row) return json(406, { code: 'PGRST116', message: 'no rows' }); sync(Object.assign(row, body)); return json(200, single ? { id: row.id, slug: row.slug } : [{ id: row.id, slug: row.slug }]); }
      if (req.method() === 'DELETE') { db.trips = db.trips.filter((t) => t !== row); return json(200, row ? [{ id: row.id }] : []); }
    }
    if (p === '/rest/v1/trip_internal') {
      if (!isAdmin) return req.method() === 'GET' ? json(200, single ? null : []) : rls();
      if (req.method() === 'GET') { const r = db.internal.get(eq('trip_id')); return json(200, single ? (r || null) : (r ? [r] : [])); }
      const rows = Array.isArray(body) ? body : [body];
      for (const r of rows) db.internal.set(r.trip_id, r);
      return json(201, []);
    }
    if (p === '/rest/v1/trip_interest') {
      if (req.method() === 'GET') return isAdmin ? json(200, db.interest) : json(401, { code: '42501', message: 'permission denied for table trip_interest' });
      if (req.method() === 'POST') {
        if (db.interestDown) return json(500, { message: 'down' });
        if (!db.trips.some((t) => t.id === body.trip_id && t.status === 'published')) return rls();
        db.interest.push({ ...body, prefer: h.prefer });
        return route.fulfill({ status: 201, headers: cors });
      }
    }
    if (p === '/rest/v1/media') {
      if (req.method() === 'GET') return json(200, db.media);
      if (!isAdmin) return rls();
      db.media.unshift({ id: `m${db.media.length + 1}`, ...body }); return json(201, []);
    }
    const PUB = '/storage/v1/object/public/trip-images/', OBJ = '/storage/v1/object/trip-images/';
    if (p.startsWith(PUB)) {
      const f = db.files.get(decodeURIComponent(p.slice(PUB.length)));
      return f ? route.fulfill({ status: 200, contentType: 'image/jpeg', headers: cors, body: f }) : route.fulfill({ status: 404, headers: cors });
    }
    if (p === '/storage/v1/object/list/trip-images') return json(200, isAdmin ? [...db.files.keys()].filter((k) => k.startsWith(`${body.prefix}/`)).map((k) => ({ name: k.slice(body.prefix.length + 1) })) : []);
    if (p.startsWith('/storage/v1/object/trip-images')) {
      if (!isAdmin) return json(403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
      if (req.method() === 'POST') { const name = decodeURIComponent(p.slice(OBJ.length)); const raw = req.postDataBuffer(); const from = raw.indexOf(Buffer.from([0xff, 0xd8, 0xff])); const to = raw.lastIndexOf(Buffer.from([0xff, 0xd9])); db.files.set(name, from >= 0 && to > from ? raw.subarray(from, to + 2) : raw); /* the library sends the photo as one part of a form */ return json(200, { Key: `trip-images/${name}`, Id: name }); }
      if (req.method() === 'DELETE') { for (const n of body.prefixes) db.files.delete(n); return json(200, body.prefixes.map((name) => ({ name }))); }
    }
    return json(404, { message: `not stubbed: ${req.method()} ${p}` });
  });
  if (as) await context.addInitScript((s) => { try { localStorage.setItem('courtside-auth', s); } catch {} }, JSON.stringify(sessionFor(as)));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) errors.push(m.text()); });
  await page.goto(at);
  await page.waitForSelector('[data-trips]:not([data-trips-pending]) .card, [data-trip-host]:not([data-trips-pending])', { state: 'attached' });
  return { page, db, errors, context };
}
const strip = (html) => html.replace(/ data-(trip|trip-id|kind)="[^"]*"/g, '');
const cardsHtml = (page) => page.$$eval('[data-trips-section] [data-trips] > .card:not([data-trip-fixed])', (els) => els.map((e) => { const c = e.cloneNode(true); c.querySelectorAll('.cms-tools').forEach((t) => t.remove()); return c.outerHTML; }));
const titles = (page) => page.$$eval('[data-trips-section] [data-trips] > .card:not([data-trip-fixed]) h3', (els) => els.map((e) => e.textContent));
// Choose the card photo through the picker's Upload tab.
const uploadPhoto = async (page, file) => {
  await page.click('.cms-photo-btn');
  await page.waitForSelector('dialog.cms-picker[open]');
  await page.setInputFiles('.mp-file', file);
  await page.waitForSelector('dialog.cms-picker', { state: 'detached' });
};
const editOn = async (page) => { await page.waitForSelector('.cms-bar'); await page.click('.cms-switch'); await page.waitForSelector('.cms-add'); };
// Type into a field that may sit inside a collapsed group (as someone who opened the group would).
const setField = async (page, name, value) => { await page.$eval(`.cms-form [name=${name}]`, (el) => { const d = el.closest('details'); if (d) d.open = true; }); await page.fill(`.cms-form [name=${name}]`, value); };
const writes = (db) => db.calls.filter((c) => c.method !== 'GET' && !c.path.startsWith('/auth/'));

describe('trip cards from Supabase and homepage Edit Mode', { skip: playwright ? false : 'playwright is not installed' }, () => {
  before(async () => {
    useTempMock('courtside-cms-');
    srv = await startServer();
    _setFetch(async () => new Response('{}', { status: 401 })); // the milestone email route would otherwise call the real Supabase
    browser = await playwright.chromium.launch();
    PHOTO = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 60, g: 120, b: 90 } } }).jpeg().toBuffer();
  });
  after(async () => {
    _setFetch(null);
    for (const c of contexts) await c.close().catch(() => {});
    await browser?.close();
    await srv?.close();
  });

  test('a visitor: the same three cards, pixel rules unchanged, one plain request to Supabase, no library, no controls', async () => {
    const { page, db, errors } = await open();
    assert.deepEqual((await cardsHtml(page)).map(strip), [BEFORE.spain, BEFORE.mallorca, BEFORE.charleston]);
    const css = await page.$eval('[data-trips] .card-image', (el) => { const i = getComputedStyle(el.querySelector('img')); const c = getComputedStyle(el); const card = getComputedStyle(el.closest('.card')); return { h: c.height, overflow: c.overflow, fit: i.objectFit, pos: i.objectPosition, radius: card.borderRadius }; });
    assert.deepEqual(css, { h: '245px', overflow: 'hidden', fit: 'cover', pos: '50% 35%', radius: '4px' });
    assert.deepEqual(db.calls.map((c) => `${c.method} ${c.path}`), ['GET /rest/v1/trips']);
    assert.equal(db.calls[0].apikey, 'anon-key-for-tests-0123456789');
    assert.match(db.calls[0].query, /status=eq\.published/);
    assert.ok(!db.scripts.some((s) => /edit-mode|vendor/.test(s)), 'Edit Mode and the Supabase library are not downloaded');
    assert.equal(await page.$('.cms-bar'), null);
    assert.equal(await page.evaluate(() => typeof window.supabase), 'undefined');
    assert.deepEqual(errors, []);
  });

  test('a visitor at 390px: one column and the 260px crop, as before', async () => {
    const { page } = await open({ viewport: { width: 390, height: 844 } });
    const css = await page.$eval('[data-trips] .card-image', (el) => ({ h: getComputedStyle(el).height, w: Math.round(el.getBoundingClientRect().width), row: Math.round(document.querySelector('[data-trips-section] .sectiontop').getBoundingClientRect().width) }));
    assert.equal(css.h, '260px');
    assert.ok(Math.abs(css.w - css.row) <= 2, 'one card fills the row, as the single column did');
  });

  test('what Supabase holds is what every page shows: home, /trips and Katie’s page', async () => {
    for (const at of ['/', '/trips', '/hosts/katie']) {
      const { page, db } = await open({ at });
      db.trips[0].title = 'Spain, renamed';
      db.trips = db.trips.filter((t) => t.slug !== 'charleston');
      await page.evaluate(() => window.courtsideTrips.refresh());
      const seen = await page.$$eval('.card:not([data-trip-fixed]) h3', (els) => els.map((e) => e.textContent));
      assert.deepEqual(seen, at === '/hosts/katie' ? ['Spain, renamed'] : ['Spain, renamed', 'A little more Mallorca'], at);
      assert.equal(await page.$('.cms-bar'), null, at);
    }
  });

  test('Supabase down: the built-in cards appear anyway, with no page errors', async () => {
    const { page, errors } = await open({ down: true });
    assert.deepEqual((await cardsHtml(page)).map(strip), [BEFORE.spain, BEFORE.mallorca, BEFORE.charleston]);
    assert.equal(await page.isVisible('[data-trips] .card'), true);
    assert.deepEqual(errors, []);
  });

  test('a returning visitor sees the last known cards at once, then the update', async () => {
    const { page, db, context } = await open();
    db.trips[1].title = 'Mallorca, updated';
    const again = await context.newPage();
    await again.goto('/');
    await again.waitForFunction(() => [...document.querySelectorAll('[data-trips] h3')].some((h) => h.textContent === 'Mallorca, updated'));
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('courtside-trips-v1')).trips.length), 3);
  });

  test('a signed-in host gets no toolbar and no controls', async () => {
    const { page, db } = await open({ as: 'host' });
    await page.waitForFunction(() => window.courtsideEditMode === true);
    await page.waitForTimeout(400);
    assert.equal(await page.$('.cms-bar'), null);
    assert.equal(await page.$('.cms-tools, .cms-add'), null);
    assert.equal(writes(db).length, 0);
  });

  test('an admin: toolbar on the homepage only; Edit Mode off is the visitor’s page; on adds tools and a card-sized + tile', async () => {
    const { page, errors } = await open({ as: 'admin' });
    await page.waitForSelector('.cms-bar');
    assert.equal(await page.isVisible('.cms-bar .cms-logout'), true);
    assert.deepEqual((await cardsHtml(page)).map(strip), [BEFORE.spain, BEFORE.mallorca, BEFORE.charleston]);
    assert.equal(await page.$('.cms-tools, .cms-add'), null, 'off: nothing added to the page');
    await editOn(page);
    assert.equal(await page.$$eval('.cms-tools', (e) => e.length), 3);
    assert.equal(await page.textContent('.cms-bar-msg'), '', 'no warning once the database has answered');
    assert.deepEqual(await page.$$eval('.cms-tools button', (b) => b.slice(0, 2).map((x) => x.getAttribute('aria-label'))), ['Edit The Spanish Offseason', 'Delete The Spanish Offseason']);
    assert.equal(await page.$eval('.cms-tools', (t) => getComputedStyle(t).opacity), '0', 'hidden until hover');
    await page.hover('[data-trip="mallorca"]');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-trip="mallorca"] .cms-tools')).opacity === '1');
    const box = await page.$eval('[data-trip="mallorca"]', (c) => { const t = c.querySelector('.cms-tools').getBoundingClientRect(); const r = c.getBoundingClientRect(); return { top: Math.round(t.top - r.top), right: Math.round(r.right - t.right) }; });
    assert.ok(box.top <= 16 && box.right <= 16, 'top-right corner of the card');
    assert.ok(/^rgb\(179, 38, 30\)$/.test(await page.$eval('.cms-del-btn', (b) => getComputedStyle(b).color)), 'the delete icon is red');
    // The card under the tools is untouched, and a new row holds the + tile at card size.
    assert.deepEqual((await cardsHtml(page)).map(strip), [BEFORE.spain, BEFORE.mallorca, BEFORE.charleston]);
    const sizes = await page.evaluate(() => { const c = document.querySelector('[data-trips] .card').getBoundingClientRect(); const a = document.querySelector('.cms-add').getBoundingClientRect(); return { cw: Math.round(c.width), aw: Math.round(a.width), ah: a.height }; });
    assert.equal(sizes.aw, sizes.cw);
    assert.ok(sizes.ah >= 400);
    // Off again, then other pages: no controls.
    await page.click('.cms-switch');
    await page.waitForSelector('.cms-add', { state: 'detached' });
    assert.equal(await page.$('.cms-tools'), null);
    await page.click('.cms-switch');
    await page.waitForSelector('.cms-add');
    await page.click('a.textlink[href="/trips"]');
    await page.waitForFunction(() => location.pathname === '/trips');
    await page.waitForSelector('[data-trips] .card');
    assert.equal(await page.isVisible('.cms-bar'), false);
    assert.equal(await page.$('.cms-tools, .cms-add'), null, '/trips has no edit controls');
    await page.goBack();
    await page.waitForSelector('.cms-add');
    assert.deepEqual(errors, []);
  });

  test('Float a trip: four fields and optional dates, a photo from upload or the library, a preview that is the published card, saved as a teaser', async () => {
    const { page, db, errors } = await open({ as: 'admin' });
    await editOn(page);
    await page.click('.cms-add');
    await page.waitForSelector('dialog.cms-quick[open]');
    assert.equal(await page.textContent('#cms-title'), 'Float a trip');
    assert.equal(await page.textContent('.cms-save'), 'Float this trip');
    assert.deepEqual(await page.$$eval('.cms-quick .cms-fields label', (l) => l.map((x) => x.firstChild.textContent.trim())), ['Title', 'Location', 'Short description', 'Dates']);
    assert.equal(await page.$('.cms-quick [name=badge], .cms-quick [name=footer_note], .cms-quick [name=inquiry_url], .cms-quick [name=whole_card_link], .cms-quick [name=cta_label], .cms-quick details'), null, 'no implementation fields');
    await page.click('.cms-save');
    assert.equal(await page.textContent('.cms-error'), 'Add a photo first.');
    // the picker: Upload and Courtside Library; a wrong file type is explained
    await page.click('.cms-photo-btn');
    await page.waitForSelector('dialog.cms-picker[open]');
    assert.deepEqual(await page.$$eval('.mp-tabs [role=tab]', (t) => t.map((x) => x.textContent)), ['Upload', 'Courtside Library']);
    await page.setInputFiles('.mp-file', { name: 'notes.heic', mimeType: 'image/heic', buffer: Buffer.from('x') });
    await page.waitForFunction(() => document.querySelector('.cms-picker .cms-file-note').classList.contains('error'));
    assert.match(await page.textContent('.cms-picker .cms-file-note'), /HEIC photos can’t be used directly/);
    await page.click('.cms-picker .cms-cancel');
    await page.fill('.cms-form [name=title]', 'Geneva in May');
    await uploadPhoto(page, { name: 'geneva.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
    await page.fill('.cms-form [name=location]', 'SWITZERLAND');
    assert.match(await page.textContent('.cms-quick label[for=cms-description]'), /about 90 characters · the card shows two lines/);
    await page.fill('.cms-form [name=description]', 'x'.repeat(120));
    assert.equal(await page.textContent('#cms-desc-count'), '120 characters · the card will trim this to two lines');
    assert.ok((await page.$eval('.cms-preview .cardbody p', (p) => Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)))) <= 2, 'the preview shows the same two-line hold');
    await page.fill('.cms-form [name=description]', 'Lakeside clay.\nFive easy days.');
    assert.equal(await page.textContent('#cms-desc-count'), '30 characters');
    const pv = await page.evaluate(() => { const p = document.querySelector('.cms-preview'); const live = document.querySelector('[data-trips] .card').getBoundingClientRect().width; const img = p.querySelector('img'); const s = getComputedStyle(img); return { w: p.querySelector('.card').getBoundingClientRect().width, live, h: getComputedStyle(p.querySelector('.card-image')).height, fit: s.objectFit, pos: s.objectPosition, inert: p.inert, kind: p.querySelector('.card').getAttribute('data-kind'), badge: p.querySelector('.eyebrow').textContent, pills: p.querySelectorAll('.image-tag').length, html: p.innerHTML }; });
    assert.equal(Math.round(pv.w), Math.round(pv.live), 'the preview is a real card wide');
    assert.deepEqual({ h: pv.h, fit: pv.fit, pos: pv.pos, inert: pv.inert, kind: pv.kind, badge: pv.badge, pills: pv.pills }, { h: '245px', fit: 'cover', pos: '50% 35%', inert: true, kind: 'soon', badge: 'SWITZERLAND · COMING SOON', pills: 0 });
    await page.click('.cms-sizes [data-size=phone]');
    assert.deepEqual(await page.$eval('.cms-preview', (p) => ({ w: Math.round(p.querySelector('.card').getBoundingClientRect().width), h: getComputedStyle(p.querySelector('.card-image')).height })), { w: 351, h: '260px' });
    await page.click('.cms-sizes [data-size=desktop]');
    assert.equal(writes(db).filter((c) => c.path === '/rest/v1/trips').length, 0, 'the trip is not saved until asked');
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-quick', { state: 'detached' });
    await page.waitForFunction(() => document.querySelectorAll('[data-trips] > .card[data-trip-id]').length === 4);
    assert.equal(await page.textContent('.cms-bar-msg'), 'Published as a teaser.');
    const [name, bytes] = [...db.files.entries()][0];
    assert.match(name, /^trips\/geneva-in-may\/[0-9a-f-]{36}\.jpg$/, 'in this trip’s own folder');
    const meta = await sharp(bytes).metadata();
    assert.deepEqual({ w: meta.width, h: meta.height, f: meta.format }, { w: 1440, h: 960, f: 'jpeg' });
    const row = db.trips[3];
    assert.deepEqual({ ...row, id: 0 }, { id: 0, page_kind: 'template', title: 'Geneva in May', location: 'SWITZERLAND', description: 'Lakeside clay.\nFive easy days.', dates_text: '', image_url: `${FAKE}/storage/v1/object/public/trip-images/${name}`, image_path: name, image_alt: 'Geneva in May', status: 'published', stage: 'teaser', display_order: 40, slug: 'geneva-in-may', whole_card_link: false, badge: 'COMING SOON', footer_note: 'Register your interest', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist' });
    const published = strip((await cardsHtml(page))[3]);
    assert.equal(published, strip(pv.html), 'the published card is the preview');
    assert.equal(await page.$eval('[data-trip="geneva-in-may"] img', (i) => i.complete && i.naturalWidth), 1440);
    // a second trip with the same title gets its own address; its photo comes from the Courtside Library
    await page.click('.cms-add');
    await page.fill('.cms-form [name=title]', 'Geneva in May');
    await page.fill('.cms-form [name=dates_text]', 'May 3 – 9, 2027');
    await page.click('.cms-photo-btn');
    await page.click('.mp-tabs [data-tab=library]');
    await page.waitForSelector('[data-grid=library] .mp-thumb');
    assert.equal(await page.$('[data-grid=trip] .mp-thumb'), null, 'a new trip is not shown another trip’s uploads');
    assert.deepEqual(await page.$$eval('.mp-filter button', (b) => b.map((x) => x.textContent)), ['All', 'Tennis', 'Mountains', 'Desert', 'Forest', 'City', 'Coast', 'Dining']);
    await page.click('.mp-filter [data-tag=Coast]');
    assert.equal(await page.$$eval('[data-grid=library] .mp-thumb', (t) => t.length), 1);
    await page.click('[data-grid=library] .mp-thumb');
    await page.waitForSelector('dialog.cms-picker', { state: 'detached' });
    assert.equal(await page.textContent('.cms-preview .cardfoot span'), 'May 3 – 9, 2027', 'dates show on the card when given');
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-quick', { state: 'detached' });
    assert.match(db.trips[4].slug, /^geneva-in-may-[a-z0-9]{4}$/);
    assert.deepEqual({ url: db.trips[4].image_url, path: db.trips[4].image_path, note: db.trips[4].footer_note }, { url: '/assets/coast.jpg', path: null, note: 'May 3 – 9, 2027' });
    assert.equal(db.files.size, 1, 'a library photo is not copied');
    assert.deepEqual(errors, []);
  });

  test('edit a trip card: prefilled; saving changes the row; a new upload replaces and removes the old photo; Studio is one click away', async () => {
    const { page, db } = await open({ as: 'admin' });
    db.files.set('old.jpg', PHOTO);
    Object.assign(db.trips[1], { image_url: `${FAKE}/storage/v1/object/public/trip-images/old.jpg`, image_path: 'old.jpg' });
    await editOn(page);
    await page.hover('[data-trip="mallorca"]');
    await page.click('[data-trip="mallorca"] .cms-edit-btn');
    await page.waitForSelector('dialog.cms-quick[open]');
    assert.equal(await page.textContent('#cms-title'), 'Edit trip card');
    assert.equal(await page.textContent('.cms-save'), 'Save Changes');
    assert.equal(await page.inputValue('.cms-form [name=title]'), 'A little more Mallorca');
    assert.equal(await page.inputValue('.cms-form [name=description]'), 'A future Courtside experience.\nHosts, dates and details coming soon.');
    assert.equal(await page.$eval('.cms-preview img', (i) => i.getAttribute('src')), db.trips[1].image_url);
    assert.equal(await page.getAttribute('.cms-more a', 'href'), '/admin/trips/mallorca');
    await page.fill('.cms-form [name=title]', 'Mallorca in June');
    assert.equal(await page.textContent('.cms-preview h3'), 'Mallorca in June', 'the preview follows every keystroke');
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-quick', { state: 'detached' });
    assert.deepEqual(await titles(page), ['The Spanish Offseason', 'Mallorca in June', 'Courtside in Charleston']);
    assert.equal(db.trips[1].slug, 'mallorca', 'the address never changes on edit');
    assert.deepEqual([...db.files.keys()], ['old.jpg'], 'the photo is kept when none is chosen');
    await page.hover('[data-trip="mallorca"]');
    await page.click('[data-trip="mallorca"] .cms-edit-btn');
    await uploadPhoto(page, { name: 'new.png', mimeType: 'image/png', buffer: await sharp(PHOTO).resize(900).png().toBuffer() });
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-quick', { state: 'detached' });
    assert.equal(db.files.has('old.jpg'), false, 'the replaced photo is removed from storage');
    assert.equal(db.files.size, 1);
    assert.match(db.trips[1].image_path, /^trips\/mallorca\//);
    // the Spain card keeps its own badge, footer and link in the preview and when saved
    await page.hover('[data-trip="spanish-offseason"]');
    await page.click('[data-trip="spanish-offseason"] .cms-edit-btn');
    assert.equal(await page.$eval('.cms-preview .card', (c) => c.getAttribute('data-kind')), 'live');
    await page.click('.cms-cancel');
    await page.waitForSelector('dialog.cms-quick', { state: 'detached' });
    // the Spain card's name and dates are connected to the Sheet and the emails: typing in either asks first
    Object.assign(db.trips[0], { stage: 'live', page_kind: 'custom' });
    await page.evaluate(() => window.courtsideTrips.refresh());
    await page.hover('[data-trip="spanish-offseason"]');
    await page.click('[data-trip="spanish-offseason"] .cms-edit-btn');
    await page.waitForSelector('dialog.cms-quick[open]');
    await page.click('.cms-form [name=title]');
    await page.keyboard.type('X');
    await page.waitForSelector('dialog.cms-guard[open]');
    assert.equal(await page.inputValue('.cms-form [name=title]'), 'The Spanish Offseason', 'nothing was typed');
    assert.deepEqual(await page.$$eval('dialog.cms-guard button', (b) => b.map((x) => x.textContent)), ['Go back', 'Keep going']);
    await page.click('.cms-guard-back');
    await page.waitForSelector('dialog.cms-guard', { state: 'detached' });
    await page.fill('.cms-form [name=description]', 'Six nights of clay.');
    assert.equal(await page.$('dialog.cms-guard'), null, 'the description is ordinary copy: no question');
    page.once('dialog', (dlg) => dlg.accept());
    await page.click('.cms-cancel');
  });

  test('delete: a confirmation naming the trip; Cancel keeps it; Delete removes the row and only an uploaded photo', async () => {
    const { page, db } = await open({ as: 'admin' });
    db.files.set('char.jpg', PHOTO);
    Object.assign(db.trips[2], { image_url: `${FAKE}/storage/v1/object/public/trip-images/char.jpg`, image_path: 'char.jpg' });
    await editOn(page);
    await page.hover('[data-trip="mallorca"]');
    await page.click('[data-trip="mallorca"] .cms-del-btn');
    await page.waitForSelector('dialog.cms-confirm[open]');
    assert.equal(await page.textContent('#cms-del-title'), 'Delete ‘A little more Mallorca’?');
    assert.match(await page.textContent('.cms-confirm .cms-body p'), /^This cannot be undone\./);
    await page.click('.cms-confirm .cms-cancel');
    await page.waitForSelector('dialog.cms-confirm', { state: 'detached' });
    assert.equal(db.trips.length, 3);
    assert.equal(writes(db).length, 0);
    await page.hover('[data-trip="mallorca"]');
    await page.click('[data-trip="mallorca"] .cms-del-btn');
    await page.click('.cms-confirm-del');
    await page.waitForSelector('dialog.cms-confirm', { state: 'detached' });
    assert.deepEqual(await titles(page), ['The Spanish Offseason', 'Courtside in Charleston']);
    assert.ok(!db.calls.some((c) => c.method === 'DELETE' && c.path.startsWith('/storage/')), 'a site asset (/assets/mallorca.jpg) is never deleted');
    assert.equal(await page.textContent('.cms-bar-msg'), 'Deleted ‘A little more Mallorca’.');
    await page.hover('[data-trip="charleston"]');
    await page.click('[data-trip="charleston"] .cms-del-btn');
    await page.click('.cms-confirm-del');
    await page.waitForSelector('dialog.cms-confirm', { state: 'detached' });
    assert.equal(db.files.size, 0, 'the uploaded photo goes with its trip');
    assert.deepEqual(await titles(page), ['The Spanish Offseason']);
  });

  test('when the database refuses (not an admin, or sign-in expired) the form says so, keeps the text and leaves no stray photo', async () => {
    const { page, db } = await open({ as: 'admin', denyWrites: false });
    await editOn(page);
    await page.click('.cms-add');
    await page.fill('.cms-form [name=title]', 'Refused trip');
    await uploadPhoto(page, { name: 'a.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
    assert.equal(db.files.size, 1);
    // storage accepted the photo; now the table refuses the row
    await page.route(`${FAKE}/rest/v1/trips*`, (route) => route.request().method() === 'POST' ? route.fulfill({ status: 403, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ code: '42501', message: 'new row violates row-level security policy for table "trips"' }) }) : route.fallback());
    await page.click('.cms-save');
    await page.waitForFunction(() => document.querySelector('.cms-quick .cms-error').textContent.length > 0);
    assert.equal(await page.textContent('.cms-quick .cms-error'), 'This account is not allowed to change trips.');
    assert.equal(await page.inputValue('.cms-form [name=title]'), 'Refused trip');
    assert.equal(await page.isEnabled('.cms-save'), true);
    assert.equal(db.files.size, 0, 'the photo uploaded for the refused row was removed');
    assert.equal(db.trips.length, 3);
    db.denyWrites = true;
    page.once('dialog', (dlg) => dlg.accept());
    await page.click('.cms-x');
    await page.waitForSelector('dialog.cms-quick', { state: 'detached' });
    await page.hover('[data-trip="mallorca"]');
    await page.click('[data-trip="mallorca"] .cms-del-btn');
    await page.click('.cms-confirm-del');
    await page.waitForFunction(() => document.querySelector('.cms-confirm .cms-error').textContent.length > 0);
    assert.equal(await page.textContent('.cms-confirm .cms-error'), 'This account is not allowed to change trips.');
    assert.equal(db.trips.length, 3);
  });

  test('Edit Mode on a phone: tools always visible, the preview above the form at the page’s own crop', async () => {
    const { page } = await open({ as: 'admin', viewport: { width: 390, height: 844 } });
    await editOn(page);
    await page.locator('[data-trip="mallorca"] .cms-edit-btn').scrollIntoViewIfNeeded();
    await page.click('[data-trip="mallorca"] .cms-edit-btn');
    await page.waitForSelector('dialog.cms-quick[open]');
    const m = await page.evaluate(() => { const d = document.querySelector('.cms-dialog').getBoundingClientRect(); const p = document.querySelector('.cms-preview-col').getBoundingClientRect(); const f = document.querySelector('.cms-fields').getBoundingClientRect(); return { fits: d.width <= innerWidth, above: p.bottom <= f.top + 1 && document.querySelector('.cms-preview .card').getBoundingClientRect().bottom <= p.bottom, h: getComputedStyle(document.querySelector('.cms-preview .card-image')).height, sizes: getComputedStyle(document.querySelector('.cms-sizes')).display, scrollX: document.documentElement.scrollWidth <= innerWidth }; });
    assert.deepEqual(m, { fits: true, above: true, h: '260px', sizes: 'none', scrollX: true });
  });

  test('“Request a Change” shows in the site header only while an admin has Edit Mode on, and for nobody else', async () => {
    const visitor = await open();
    assert.equal(await visitor.page.$('.cms-change-btn'), null);
    const host = await open({ as: 'host' });
    await host.page.waitForFunction(() => window.courtsideEditMode === true);
    await host.page.waitForTimeout(400);
    assert.equal(await host.page.$('.cms-change-btn'), null);
    const { page, db, errors } = await open({ as: 'admin' });
    await page.waitForSelector('.cms-bar');
    // signed in, Edit Mode off: not shown
    assert.equal(await page.isVisible('header .cms-change-btn'), false, 'hidden until Edit Mode is switched on');
    assert.equal(await page.$eval('header .cms-change-btn', (b) => getComputedStyle(b).display), 'none');
    // Edit Mode on: there it is
    await editOn(page);
    await page.waitForSelector('header .cms-change-btn', { state: 'visible' });
    const look = await page.$eval('header .cms-change-btn', (b) => { const s = getComputedStyle(b); const r = b.getBoundingClientRect(); const h = document.querySelector('header').getBoundingClientRect(); return { text: b.textContent, bg: s.backgroundColor, color: s.color, inHeader: r.top >= h.top && r.bottom <= h.bottom, onScreen: r.right <= innerWidth && r.left >= 0 }; });
    assert.deepEqual(look, { text: 'Request a Change', bg: 'rgb(164, 91, 60)', color: 'rgb(255, 255, 255)', inHeader: true, onScreen: true });
    // off again: gone; on again: back
    await page.click('.cms-switch');
    await page.waitForSelector('header .cms-change-btn', { state: 'hidden' });
    await page.click('.cms-switch');
    await page.waitForSelector('header .cms-change-btn', { state: 'visible' });
    // while Edit Mode stays on it follows the admin to other pages, and knows which page it is on
    await page.click('a.textlink[href="/trips"]');
    await page.waitForFunction(() => location.pathname === '/trips');
    assert.equal(await page.isVisible('header .cms-change-btn'), true);
    await page.click('header .cms-change-btn');
    await page.waitForSelector('dialog.cr[open]');
    assert.match(await page.inputValue('dialog.cr [name=context]'), /^Hosted tennis trips \(\/trips\)$/);
    await page.click('.cr-chip:has-text("Copy / Page Content")');
    await page.fill('#cr-description', 'Reword the intro.');
    await page.route(`${FAKE}/rest/v1/change_requests*`, (route) => { db.changeRows = (db.changeRows || []).concat([route.request().postDataJSON()]); return route.fulfill({ status: 201, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ id: '99999999-9999-4999-8999-999999999999' }) }); });
    await page.click('dialog.cr .cms-save');
    await page.waitForSelector('dialog.cr .cr-done');
    assert.deepEqual(db.changeRows, [{ category: 'Copy / Page Content', context: 'Hosted tennis trips (/trips)', description: 'Reword the intro.', priority: 'Whenever' }]);
    await page.click('dialog.cr .cr-ok');
    // a reload with Edit Mode still on keeps it; a fresh admin visit (Edit Mode off) does not show it
    await page.reload();
    await page.waitForSelector('header .cms-change-btn', { state: 'visible' });
    const fresh = await open({ as: 'admin', at: '/trips' });
    await fresh.page.waitForSelector('header .cms-change-btn', { state: 'attached' });
    assert.equal(await fresh.page.isVisible('header .cms-change-btn'), false);
    // on a phone with Edit Mode on it is still in the header and on screen
    const phone = await open({ as: 'admin', viewport: { width: 390, height: 844 } });
    await editOn(phone.page);
    await phone.page.waitForSelector('header .cms-change-btn', { state: 'visible' });
    assert.deepEqual(await phone.page.$eval('header .cms-change-btn', (b) => { const r = b.getBoundingClientRect(); return { on: r.left >= 0 && r.right <= innerWidth, noScroll: document.documentElement.scrollWidth <= innerWidth }; }), { on: true, noScroll: true });
    // logging out takes it away
    await page.goto('/');
    await page.waitForSelector('.cms-bar');
    await page.click('button.cms-logout');
    await page.waitForSelector('header .cms-change-btn', { state: 'detached' });
    assert.deepEqual(errors, []);
  });

  test('Log out removes the toolbar and the sign-in; the page is the visitor’s again', async () => {
    const { page, db } = await open({ as: 'admin' });
    await editOn(page);
    assert.equal(await page.getAttribute('.cms-bar a.cms-studio-link', 'href'), '/admin', 'the toolbar links to the Command Center');
    await page.click('button.cms-logout');
    await page.waitForSelector('.cms-bar', { state: 'detached' });
    assert.equal(await page.$('.cms-tools, .cms-add'), null);
    assert.equal(await page.evaluate(() => localStorage.getItem('courtside-auth')), null);
    assert.equal(await page.evaluate(() => document.body.classList.contains('cms-edit')), false);
    assert.ok(db.calls.some((c) => c.path === '/auth/v1/logout'));
    assert.deepEqual((await cardsHtml(page)).map(strip), [BEFORE.spain, BEFORE.mallorca, BEFORE.charleston]);
  });
  // ── The homepage row (one line that scrolls sideways) and the permanent private-trip card ────────────────
  const rowState = (page) => page.evaluate(() => {
    const r = document.querySelector('[data-trips-row]');
    const kids = [...r.children];
    const tops = kids.map((k) => Math.round(k.getBoundingClientRect().top));
    const head = document.querySelector('[data-trips-section] .sectiontop').getBoundingClientRect();
    const ctl = document.querySelector('[data-trips-section] .trip-arrows');
    const shown = !ctl.hidden && getComputedStyle(ctl).display !== 'none';
    const fade = (pseudo) => getComputedStyle(r.parentNode, pseudo).opacity;
    return { n: kids.length, widths: kids.map((k) => Math.round(k.getBoundingClientRect().width)), lefts: kids.map((k) => Math.round(k.getBoundingClientRect().left)), oneLine: tops.every((t) => t === tops[0]),
      rowW: head.width, contentLeft: Math.round(head.left), headingLeft: Math.round(document.querySelector('[data-trips-section] h2').getBoundingClientRect().left), trackLeft: Math.round(r.getBoundingClientRect().left), trackW: Math.round(r.getBoundingClientRect().width), vw: document.documentElement.clientWidth,
      left: Math.round(r.scrollLeft), max: r.scrollWidth - r.clientWidth, arrowsShown: shown, prev: shown && !ctl.querySelector('.trip-prev').disabled, next: shown && !ctl.querySelector('.trip-next').disabled,
      fadeLeft: fade('::before'), fadeRight: fade('::after'), pageOverflow: document.documentElement.scrollWidth - innerWidth,
      order: kids.map((k) => k.matches('.cms-add') ? '+' : k.hasAttribute('data-trip-fixed') ? 'private' : k.getAttribute('data-trip')), snap: getComputedStyle(r).scrollSnapType, overflowX: getComputedStyle(r).overflowX };
  });

  test('homepage row: one line, cards exactly a grid column wide, the private-trip card last, a peek of the next card, arrows only when needed', async () => {
    const { page, db, errors } = await open();
    const grid = await open({ at: '/trips' });
    const gridCard = await grid.page.$eval('[data-trips] > .card', (c) => ({ w: Math.round(c.getBoundingClientRect().width), display: getComputedStyle(c.parentNode).display, cols: getComputedStyle(c.parentNode).gridTemplateColumns.split(' ').length, fixed: document.querySelectorAll('[data-trip-fixed]').length, arrows: document.querySelectorAll('.trip-arrow').length }));
    assert.deepEqual({ ...gridCard, w: 0 }, { w: 0, display: 'grid', cols: 3, fixed: 0, arrows: 0 }, '/trips stays a three-column grid with no private card and no arrows');
    let st = await rowState(page);
    assert.deepEqual(st.order, ['spanish-offseason', 'private', 'mallorca', 'charleston'], 'live → private → coming soon');
    assert.ok(st.oneLine, 'nothing wraps');
    // The homepage's three-column grid gave each card (row width - two 25px gaps) / 3. The row keeps that width.
    const col = Math.round((st.rowW - 50) / 3);
    assert.equal(col, 402, 'the column width the homepage grid had at 1440px');
    assert.ok(st.widths.every((w) => w === col), `each card is a grid column wide (${st.widths} vs ${col})`);
    assert.equal(st.overflowX, 'auto');
    assert.match(st.snap, /^x /);
    assert.equal(st.pageOverflow, 0, 'the page itself never scrolls sideways');
    assert.deepEqual({ prev: st.prev, next: st.next }, { prev: false, next: true }, 'four cards: only the forward arrow');
    const peek = st.vw - st.lefts[3];
    assert.ok(peek >= 20 && peek <= 120, `a subtle peek of the fourth card (${peek}px)`);
    // full-bleed track, aligned start, fades and header arrows
    assert.deepEqual({ trackLeft: st.trackLeft, trackW: st.trackW }, { trackLeft: 0, trackW: st.vw }, 'the track spans the window');
    assert.equal(st.lefts[0], st.headingLeft, 'the first card starts under the heading');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.trip-row'), '::after').opacity === '1');
    assert.equal(st.fadeLeft, '0', 'right fade only, at the start');
    assert.equal(await page.$('.trip-row button, [data-trips-row] button'), null, 'no arrow floats over the photography');
    const head = await page.$eval('.trip-head-actions', (a) => { const link = a.querySelector('a.textlink').getBoundingClientRect(); const b = [...a.querySelectorAll('.trip-arrows button')].map((x) => x.getBoundingClientRect()); const h2 = document.querySelector('[data-trips-section] h2').getBoundingClientRect(); return { afterLink: b[0].left > link.right, sameRow: Math.abs((b[0].top + b[0].height / 2) - (link.top + link.height / 2)) < 14, inHeader: b[0].bottom <= h2.bottom + 2, round: getComputedStyle(a.querySelector('button')).borderRadius, size: Math.round(b[0].width), faded: getComputedStyle(a.querySelector('.trip-prev')).opacity }; });
    assert.deepEqual(head, { afterLink: true, sameRow: true, inHeader: true, round: '50%', size: 40, faded: '0.32' });
    // the private card: the same card, the same crop, a link to /private-groups
    const priv = await page.$eval('[data-trip-fixed]', (c) => { const i = c.querySelector('img'); const s = getComputedStyle(i); return { href: c.querySelector('a').getAttribute('href'), whole: c.firstElementChild.tagName, pills: c.querySelectorAll('.image-tag, .tag').length, eyebrow: c.querySelector('.eyebrow').textContent, title: c.querySelector('h3').textContent, text: c.querySelector('p').textContent, foot: [...c.querySelectorAll('.cardfoot span')].map((x) => x.textContent), src: i.getAttribute('src'), h: getComputedStyle(c.querySelector('.card-image')).height, fit: s.objectFit, pos: s.objectPosition, loaded: i.naturalWidth, id: c.getAttribute('data-trip-id') }; });
    assert.deepEqual(priv, { href: '/private-groups', whole: 'A', pills: 0, eyebrow: 'BESPOKE · ANYWHERE YOU WANT', title: 'Club Courtside', text: 'Exclusive off-menu weeks for those wanting a private, tailored stay. Anywhere in the world, with the tennis pro and people of your choosing.', foot: ['Private groups', 'Start a trip ↗'], src: '/assets/private-trip.jpg', h: '245px', fit: 'cover', pos: '50% 35%', loaded: 1080, id: null });
    // arrows move one card at a time and disappear at the ends
    await page.click('.trip-next');
    await page.waitForFunction(() => { const r = document.querySelector('[data-trips-row]'); return r.scrollLeft >= r.scrollWidth - r.clientWidth - 2; });
    st = await rowState(page);
    assert.deepEqual({ prev: st.prev, next: st.next }, { prev: true, next: false });
    assert.ok(st.lefts[0] < st.contentLeft - 100, 'cards glide past the heading line toward the window edge');
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.trip-row'), '::before').opacity === '1' && getComputedStyle(document.querySelector('.trip-row'), '::after').opacity === '0');
    await page.click('.trip-prev');
    await page.waitForFunction(() => document.querySelector('[data-trips-row]').scrollLeft <= 2);
    // seven trips: still one line, and one click moves exactly one card + gap
    for (let i = 0; i < 4; i++) db.trips.push({ ...seedRows()[1], id: `55555555-5555-4555-8555-00000000000${i}`, slug: `extra-${i}`, title: `Extra ${i}`, display_order: 100 + i });
    await page.evaluate(() => window.courtsideTrips.refresh());
    st = await rowState(page);
    assert.equal(st.n, 8);
    assert.ok(st.oneLine && st.widths.every((w) => w === col));
    assert.equal(st.order[1], 'private');
    await page.click('.trip-next');
    await page.waitForFunction((w) => Math.abs(document.querySelector('[data-trips-row]').scrollLeft - (w + 25)) <= 2, col);
    // a repaint (new data arriving) leaves the row where the visitor scrolled it
    const before = await page.$eval('[data-trips-row]', (r) => r.scrollLeft);
    db.trips[0].title = 'Spain again';
    await page.evaluate(() => window.courtsideTrips.refresh());
    assert.ok(before > 300 && Math.abs((await page.$eval('[data-trips-row]', (r) => r.scrollLeft)) - before) <= 2, 'within a pixel of where it was');
    // two trips + the private card fit: no arrows at all
    db.trips = db.trips.slice(0, 2);
    await page.evaluate(() => window.courtsideTrips.refresh());
    st = await rowState(page);
    assert.deepEqual({ n: st.n, arrows: st.arrowsShown, max: st.max <= 4 }, { n: 3, arrows: false, max: true });
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.trip-row'), '::after').opacity === '0'); // nothing more to see: no fade
    // no trips at all: the private card still stands
    db.trips = [];
    await page.evaluate(() => window.courtsideTrips.refresh());
    assert.deepEqual((await rowState(page)).order, ['private']);
    assert.equal(await page.isVisible('[data-trips-section] h2'), true);
    // the private card opens the private-experience modal (tests/e2e/studio-public.test.js); its link is still /private-groups
    assert.equal(await page.getAttribute('[data-trip-fixed] a', 'href'), '/private-groups');
    assert.deepEqual(errors, []);
  });

  test('homepage row at wide desktop, laptop, tablet and phone: aligned with the heading, full-bleed, right column width, no sideways page scroll', async () => {
    for (const [w, h, perRow] of [[2560, 1300, 3], [1920, 1080, 3], [1280, 720, 3], [1024, 768, 3], [390, 844, 1]]) {
      const { page } = await open({ viewport: { width: w, height: h } });
      const st = await rowState(page);
      const col = perRow === 3 ? Math.round((st.rowW - 50) / 3) : Math.round(st.rowW);
      assert.ok(st.oneLine && st.n === 4, `${w}: one line`);
      assert.ok(st.widths.every((x) => Math.abs(x - col) <= 1), `${w}: card width ${st.widths[0]} vs column ${col}`);
      assert.ok(Math.abs(st.lefts[0] - st.headingLeft) <= 1, `${w}: first card under the heading (${st.lefts[0]} vs ${st.headingLeft})`);
      assert.deepEqual({ trackLeft: st.trackLeft, trackW: st.trackW, pageOverflow: st.pageOverflow }, { trackLeft: 0, trackW: st.vw, pageOverflow: 0 }, `${w}: full-bleed without widening the page`);
      assert.equal(st.max > 4, true, `${w}: scrolls`);
      assert.equal(st.arrowsShown, w > 800, `${w}: header arrows on desktop only`);
      if (w === 2560) assert.ok(st.lefts[3] + st.widths[3] <= st.vw && st.lefts[3] > st.contentLeft + st.rowW, 'on a wide monitor the fourth card shows in full, beyond the page container');
      if (w === 390) {
        assert.ok(st.vw - st.lefts[1] >= 6, 'the next card peeks in');
        await page.evaluate(() => document.querySelector('[data-trips-row]').scrollTo({ left: 99999, behavior: 'instant' }));
        await page.waitForFunction((x) => Math.abs(document.querySelector('[data-trips-row]').lastElementChild.getBoundingClientRect().left - x) <= 2, st.contentLeft);
      }
    }
  });

  test('wide screens: only the header comes in, to the section bounds; the hero, its photo’s bleed, the cards, the newsletter and the footer are as they were', async () => {
    const edges = (page) => page.evaluate(() => { const L = (sel) => { const r = document.querySelector(sel).getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; };
      return { logo: L('header .logo')[0], nav: L('header .nav')[1], hero: L('.hero-copy h1')[0], photo: L('.hero-photo')[1], heading: L('[data-trips-section] h2')[0], headRight: L('[data-trips-section] .sectiontop')[1], card: L('[data-trips-row] .card')[0], cardW: Math.round(document.querySelector('[data-trips-row] .card').getBoundingClientRect().width), news: L('.newsletter'), footL: L('.foot .logo')[0], overflow: document.documentElement.scrollWidth - innerWidth, headerLine: Math.round(document.querySelector('header').getBoundingClientRect().width), headerH: Math.round(document.querySelector('header').getBoundingClientRect().height) }; });
    // The body at each width, as measured before any wide-screen change (2026-12-11). None of it may move.
    const BODY = {
      390: { hero: 23, photo: 390, heading: 23, headRight: 367, card: 23, cardW: 343, news: [20, 371], footL: 20 },
      1024: { hero: 72, photo: 1024, heading: 51, headRight: 973, card: 51, cardW: 291, news: [51, 973], footL: 51 },
      1280: { hero: 90, photo: 1280, heading: 64, headRight: 1216, card: 64, cardW: 367, news: [64, 1216], footL: 64 },
      1360: { hero: 95, photo: 1360, heading: 68, headRight: 1292, card: 68, cardW: 391, news: [68, 1292], footL: 68 },
      1440: { hero: 101, photo: 1440, heading: 92, headRight: 1348, card: 92, cardW: 402, news: [72, 1368], footL: 72 },
      1512: { hero: 96, photo: 1506, heading: 132, headRight: 1380, card: 132, cardW: 400, news: [76, 1436], footL: 76 },
      1920: { hero: 300, photo: 1710, heading: 356, headRight: 1564, card: 356, cardW: 386, news: [96, 1824], footL: 96 },
      2560: { hero: 620, photo: 2030, heading: 708, headRight: 1852, card: 708, cardW: 365, news: [128, 2432], footL: 128 },
    };
    // The header: at the window's 5vw gutters below 1600px (as before, a 14-inch laptop at 1512px included); from
    // 1600px up, at the section's bounds.
    const HEADER = { 390: [20, 371], 1024: [51, 973], 1280: [64, 1216], 1360: [68, 1292], 1440: [72, 1368], 1512: [76, 1436], 1920: [356, 1564], 2560: [708, 1852] };
    for (const [w, want] of Object.entries(BODY)) {
      const { page } = await open({ viewport: { width: Number(w), height: 900 } });
      const e = await edges(page);
      assert.deepEqual({ hero: e.hero, photo: e.photo, heading: e.heading, headRight: e.headRight, card: e.card, cardW: e.cardW, news: e.news, footL: e.footL }, want, `${w}px: the body is unchanged`);
      assert.deepEqual([e.logo, e.nav], HEADER[w], `${w}px: header edges`);
      if (Number(w) >= 1600) assert.deepEqual([e.logo, e.nav], [e.heading, e.headRight], `${w}px: the logo sits above the section heading and the navigation above the section link`);
      assert.deepEqual({ overflow: e.overflow, line: e.headerLine, h: e.headerH }, { overflow: 0, line: Number(w), h: Number(w) <= 800 ? 80 : 93 }, `${w}px: no sideways scroll; the header’s band still spans the window at its usual height`);
    }
  });

  test('ordering: live trips in their order, then the private card, then Coming Soon in theirs; /trips keeps plain database order', async () => {
    const { page, db } = await open();
    db.trips.push({ ...seedRows()[0], id: '66666666-6666-4666-8666-666666666666', slug: 'geneva-live', title: 'Geneva', display_order: 25 });
    db.trips.push({ ...seedRows()[1], id: '77777777-7777-4777-8777-777777777777', slug: 'early-soon', title: 'Early teaser', display_order: 5 });
    await page.evaluate(() => window.courtsideTrips.refresh());
    assert.deepEqual((await rowState(page)).order, ['spanish-offseason', 'geneva-live', 'private', 'early-soon', 'mallorca', 'charleston']);
    const grid = await open({ at: '/trips' });
    grid.db.trips = db.trips;
    await grid.page.evaluate(() => window.courtsideTrips.refresh());
    assert.deepEqual(await grid.page.$$eval('[data-trips] > .card', (c) => c.map((x) => x.getAttribute('data-trip'))), ['early-soon', 'spanish-offseason', 'mallorca', 'geneva-live', 'charleston']);
  });

  test('visual hierarchy: live and Club Courtside cards are full colour and lift on hover; Coming Soon is softened and recessed, and comes back to full colour under the pointer', async () => {
    const { page } = await open();
    const look = (sel) => page.$eval(sel, (c) => { const i = getComputedStyle(c.querySelector('img')); const s = getComputedStyle(c); return { filter: i.filter, bg: s.backgroundColor, pills: c.querySelectorAll('.image-tag, .tag').length, eyebrow: c.querySelector('.eyebrow').textContent, cursor: s.cursor, h: getComputedStyle(c.querySelector('.card-image')).height, pos: i.objectPosition }; });
    assert.deepEqual(await look('[data-trip="spanish-offseason"]'), { filter: 'none', bg: 'rgb(255, 253, 248)', pills: 0, eyebrow: 'COSTA BLANCA, SPAIN · HOSTED BY KATIE', cursor: 'auto', h: '245px', pos: '50% 35%' });
    assert.deepEqual(await look('[data-trip-fixed]'), { filter: 'none', bg: 'rgb(255, 253, 248)', pills: 0, eyebrow: 'BESPOKE · ANYWHERE YOU WANT', cursor: 'auto', h: '245px', pos: '50% 35%' });
    assert.deepEqual(await look('[data-trip="mallorca"]'), { filter: 'saturate(0.55) brightness(0.97)', bg: 'rgb(242, 239, 231)', pills: 0, eyebrow: 'THE MEDITERRANEAN · COMING SOON', cursor: 'pointer', h: '245px', pos: '50% 35%' });
    // hover: live lifts and zooms to 1.03; coming soon stays still but regains its colour, with no blur anywhere
    await page.hover('[data-trip="spanish-offseason"] h3');
    await page.waitForFunction(() => { const c = document.querySelector('[data-trip="spanish-offseason"]'); return getComputedStyle(c).boxShadow !== 'none' && getComputedStyle(c.querySelector('img')).transform === 'matrix(1.03, 0, 0, 1.03, 0, 0)'; });
    // photo, surface and title fade on one clock: the same duration and curve for each
    const fades = await page.$eval('[data-trip="mallorca"]', (c) => { const t = (el) => { const s = getComputedStyle(el); return [...new Set(s.transitionDuration.split(', '))].join() + ' ' + [...new Set(s.transitionTimingFunction.split(', '))].join(); }; return { card: t(c), cardProps: getComputedStyle(c).transitionProperty, photo: t(c.querySelector('img')), title: t(c.querySelector('h3')) }; });
    assert.deepEqual(fades, { card: '0.3s ease', cardProps: 'background-color, border-color', photo: '0.3s ease', title: '0.3s ease' });
    await page.hover('[data-trip="mallorca"] h3');
    // partway through, all three have moved and none has finished: they travel together
    await page.waitForTimeout(130);
    const mid = await page.$eval('[data-trip="mallorca"]', (c) => ({ bg: getComputedStyle(c).backgroundColor, photo: getComputedStyle(c.querySelector('img')).filter, title: getComputedStyle(c.querySelector('h3')).color }));
    assert.ok(mid.bg !== 'rgb(242, 239, 231)' && mid.bg !== 'rgb(255, 253, 248)' && mid.photo !== 'saturate(0.55) brightness(0.97)' && mid.photo !== 'saturate(1) brightness(1)' && mid.title !== 'rgb(72, 68, 59)' && mid.title !== 'rgb(48, 44, 36)', `mid-fade: ${JSON.stringify(mid)}`);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('[data-trip="mallorca"] img')).filter === 'saturate(1) brightness(1)');
    assert.deepEqual(await page.$eval('[data-trip="mallorca"]', (c) => ({ bg: getComputedStyle(c).backgroundColor, border: getComputedStyle(c).borderTopColor, title: getComputedStyle(c.querySelector('h3')).color })), { bg: 'rgb(255, 253, 248)', border: 'rgb(222, 219, 209)', title: 'rgb(48, 44, 36)' }, 'the surface and title arrive at the standard card as the photo reaches full colour');
    assert.deepEqual(await page.$eval('[data-trip="spanish-offseason"]', (c) => ({ bg: getComputedStyle(c).backgroundColor, border: getComputedStyle(c).borderTopColor, title: getComputedStyle(c.querySelector('h3')).color })), { bg: 'rgb(255, 253, 248)', border: 'rgb(222, 219, 209)', title: 'rgb(48, 44, 36)' });
    assert.deepEqual(await page.$eval('[data-trip="mallorca"]', (c) => ({ shadow: getComputedStyle(c).boxShadow, zoom: getComputedStyle(c.querySelector('img')).transform, blur: /blur/.test(getComputedStyle(c.querySelector('img')).filter + getComputedStyle(c).backdropFilter) })), { shadow: 'none', zoom: 'none', blur: false });
    await page.hover('[data-trips-section] h2');
    await page.waitForFunction(() => { const c = document.querySelector('[data-trip="mallorca"]'); return getComputedStyle(c.querySelector('img')).filter === 'saturate(0.55) brightness(0.97)' && getComputedStyle(c).backgroundColor === 'rgb(242, 239, 231)' && getComputedStyle(c.querySelector('h3')).color === 'rgb(72, 68, 59)'; }); // and back to rest together
    // a tap (touch) does the same on a phone
    const phone = await open({ viewport: { width: 390, height: 844 } });
    const touch = await phone.page.evaluate(() => { const rules = [...document.styleSheets].flatMap((s) => { try { return [...s.cssRules]; } catch { return []; } }).map((r) => r.selectorText || ''); return { surface: rules.some((t) => t.includes('.card[data-kind="soon"]:active') && !t.includes(' img') && !t.includes(' h3')), photo: rules.some((t) => t.includes('.card[data-kind="soon"]:active img')), title: rules.some((t) => t.includes('.card[data-kind="soon"]:active h3')) }; });
    assert.deepEqual(touch, { surface: true, photo: true, title: true }, ':active covers the surface, the photo and the title');
    // the same hierarchy on /trips
    const grid = await open({ at: '/trips' });
    assert.equal((await grid.page.$eval('[data-trip="mallorca"] img', (i) => getComputedStyle(i).filter)), 'saturate(0.55) brightness(0.97)');
  });

  test('card layout: footers sit level across a row, descriptions hold to two lines, titles are one size', async () => {
    for (const [w, h] of [[1440, 900], [1280, 720]]) {
      const { page, db } = await open({ viewport: { width: w, height: h } });
      db.trips[1].description = '';                                   // no description at all
      db.trips[2].description = 'A very long description that keeps going well past what two lines can hold on a card, with more words, and then some more words after that, and still more, until it would be four or five lines if nothing stopped it.';
      db.trips[2].title = 'A deliberately long title that wraps onto a second line';
      await page.evaluate(() => window.courtsideTrips.refresh());
      const m = await page.$$eval('[data-trips-row] > .card', (cards) => cards.map((c) => { const foot = c.querySelector('.cardfoot').getBoundingClientRect(); const p = c.querySelector('.cardbody p'); const lh = parseFloat(getComputedStyle(p).lineHeight); const r = c.getBoundingClientRect(); return { slug: c.getAttribute('data-trip'), footTop: Math.round(foot.top), footBottom: Math.round(foot.bottom), cardBottom: Math.round(r.bottom), cardH: Math.round(r.height), lines: Math.round(p.getBoundingClientRect().height / lh), clipped: p.scrollHeight > p.clientHeight + 1, title: getComputedStyle(c.querySelector('h3')).fontSize }; }));
      assert.equal(new Set(m.map((x) => x.footTop)).size, 1, `${w}: the divider above every footer is on one line (${m.map((x) => x.footTop)})`);
      assert.equal(new Set(m.map((x) => x.cardH)).size, 1, `${w}: cards are one height`);
      assert.ok(m.every((x) => x.lines <= 2), `${w}: no description shows more than two lines (${m.map((x) => x.lines)})`);
      assert.equal(m.find((x) => x.slug === 'charleston').clipped, true, 'the long one is trimmed');
      assert.equal(new Set(m.map((x) => x.title)).size, 1, 'titles are one size; a long one wraps instead of shrinking');
      assert.ok(m.every((x) => x.cardBottom - x.footBottom === m[0].cardBottom - m[0].footBottom));
    }
    // the same on the /trips grid and on a phone
    const grid = await open({ at: '/trips' });
    const tops = await grid.page.$$eval('[data-trips] > .card .cardfoot', (f) => f.map((x) => Math.round(x.getBoundingClientRect().top)));
    assert.equal(new Set(tops).size, 1, '/trips: footers level');
    const phone = await open({ viewport: { width: 390, height: 844 } });
    const pm = await phone.page.$$eval('[data-trips-row] > .card', (cards) => cards.map((c) => { const p = c.querySelector('.cardbody p'); return { h: Math.round(c.getBoundingClientRect().height), lines: Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)), foot: Math.round(c.getBoundingClientRect().bottom - c.querySelector('.cardfoot').getBoundingClientRect().bottom) }; }));
    assert.ok(new Set(pm.map((x) => x.h)).size === 1 && pm.every((x) => x.lines <= 2) && new Set(pm.map((x) => x.foot)).size === 1, `phone: ${JSON.stringify(pm)}`);
  });

  test('Coming Soon → the interest dialog: opens from anywhere on the card, saves first name + email for that trip, then confirms', async () => {
    const { page, db, errors } = await open();
    await page.click('[data-trip="mallorca"] h3');
    await page.waitForSelector('dialog.trip-interest[open]');
    assert.equal(new URL(page.url()).hash, '', 'the old #/waitlist link is not followed');
    const shown = await page.$eval('dialog.trip-interest', (d) => ({ img: d.querySelector('.ti-photo img').getAttribute('src'), eyebrow: d.querySelector('.eyebrow').textContent, title: d.querySelector('h2').textContent, line: d.querySelector('.ti-ask .ti-line').textContent, fields: [...d.querySelectorAll('.ti-fields label')].map((l) => l.textContent), button: d.querySelector('.ti-send').textContent, focus: document.activeElement.name }));
    assert.deepEqual(shown, { img: '/assets/mallorca.jpg', eyebrow: 'THE MEDITERRANEAN', title: 'A little more Mallorca', line: 'Dates and hosts are still forming. Leave your email and we’ll reach out first.', fields: ['First name', 'Email'], button: 'Keep me posted', focus: 'name' });
    await page.click('.ti-send');
    assert.equal(await page.textContent('.ti-error'), 'Add your first name.');
    await page.fill('#ti-name', 'Ana');
    await page.fill('#ti-email', 'not-an-email');
    await page.click('.ti-send');
    assert.equal(await page.textContent('.ti-error'), 'Check your email address.');
    assert.equal(db.interest.length, 0);
    db.interestDown = true;
    await page.fill('#ti-email', 'ana@example.com');
    await page.click('.ti-send');
    await page.waitForFunction(() => /didn’t send/.test(document.querySelector('.ti-error').textContent));
    assert.equal(await page.inputValue('#ti-email'), 'ana@example.com', 'the form keeps what was typed');
    db.interestDown = false;
    await page.click('.ti-send');
    await page.waitForSelector('.ti-done:not([hidden])');
    assert.deepEqual(db.interest, [{ trip_id: '22222222-2222-4222-8222-222222222222', trip_title: 'A little more Mallorca', name: 'Ana', email: 'ana@example.com', prefer: 'return=minimal' }]);
    assert.equal(await page.textContent('.ti-done'), 'You’re on the list.Thanks, Ana. We’ll email you first when A little more Mallorca has dates and a host.Done');
    assert.equal(await page.isVisible('.ti-form'), false);
    await page.click('.ti-close');
    await page.waitForSelector('dialog.trip-interest', { state: 'detached' });
    // the card's own link opens it too, for the trip that was clicked; Escape closes
    await page.click('[data-trip="charleston"] .cardfoot a');
    await page.waitForSelector('dialog.trip-interest[open]');
    assert.equal(await page.textContent('#ti-title'), 'Courtside in Charleston');
    await page.keyboard.press('Escape');
    await page.waitForSelector('dialog.trip-interest', { state: 'detached' });
    // a bot that fills the hidden field is thanked and nothing is sent
    await page.click('[data-trip="charleston"] h3');
    await page.fill('#ti-name', 'Bot'); await page.fill('#ti-email', 'bot@example.com');
    await page.$eval('.ti-hp', (el) => { el.value = 'http://spam.example'; });
    await page.click('.ti-send');
    await page.waitForSelector('.ti-done:not([hidden])');
    assert.equal(db.interest.length, 1);
    await page.click('.ti-x');
    // live and private cards still just navigate
    await page.click('[data-trip="spanish-offseason"] h3');
    await page.waitForFunction(() => location.pathname === '/trips/spanish-offseason');
    assert.equal(await page.$('dialog.trip-interest'), null);
    // and the same dialog on /trips
    const grid = await open({ at: '/trips' });
    await grid.page.click('[data-trip="mallorca"] .card-image');
    await grid.page.waitForSelector('dialog.trip-interest[open]');
    assert.deepEqual(errors, []);
  });

  test('interest dialog on a phone fits the screen; with the CMS off or the database unreachable the card’s link works as before', async () => {
    const phone = await open({ viewport: { width: 390, height: 844 } });
    await phone.page.evaluate(() => document.querySelector('[data-trips-row]').scrollTo({ left: 700, behavior: 'instant' }));
    await phone.page.click('[data-trip="mallorca"] h3');
    await phone.page.waitForSelector('dialog.trip-interest[open]');
    const fit = await phone.page.$eval('dialog.trip-interest', (d) => { const r = d.getBoundingClientRect(); const b = d.querySelector('.ti-send').getBoundingClientRect(); return { inX: r.left >= 0 && r.right <= innerWidth, inY: r.top >= 0 && r.bottom <= innerHeight, buttonSeen: b.bottom <= innerHeight, font: getComputedStyle(d.querySelector('#ti-email')).fontSize, pageOverflow: document.documentElement.scrollWidth - innerWidth }; });
    assert.deepEqual(fit, { inX: true, inY: true, buttonSeen: true, font: '16px', pageOverflow: 0 });
    const down = await open({ down: true });
    await down.page.click('[data-trip="mallorca"] .cardfoot a');
    await down.page.waitForFunction(() => location.hash === '#/waitlist');
    assert.equal(await down.page.$('dialog.trip-interest'), null);
  });

  test('Edit Mode in the row: the + tile ends the row; Coming Soon cards are inert; a new trip slides in without wrapping', async () => {
    const { page, db, errors } = await open({ as: 'admin' });
    await editOn(page);
    let st = await rowState(page);
    assert.deepEqual(st.order, ['spanish-offseason', 'private', 'mallorca', 'charleston', '+'], 'the + tile ends the row');
    assert.ok(st.oneLine && st.widths.every((w) => w === st.widths[0]));
    assert.equal(await page.textContent('.cms-add'), '+Float a trip');
    assert.equal(await page.$('[data-trip-fixed] .cms-tools'), null, 'the private card has no edit or delete');
    // Edit Mode on: a click on a Coming Soon card or the private card does nothing; the tools still work
    await page.click('[data-trip="mallorca"] h3');
    await page.click('[data-trip="mallorca"] .cardfoot a');
    await page.waitForTimeout(250);
    assert.equal(await page.$('dialog'), null);
    assert.equal(new URL(page.url()).hash, '');
    await page.click('.trip-next');
    await page.waitForFunction(() => document.querySelector('[data-trips-row]').scrollLeft > 100);
    await page.click('.cms-add');
    await page.fill('.cms-form [name=title]', 'Geneva in May');
    await uploadPhoto(page, { name: 'g.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
    assert.equal(Math.round(await page.$eval('.cms-preview .card', (c) => c.getBoundingClientRect().width)), st.widths[0], 'the preview is a row card wide');
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-quick', { state: 'detached' });
    await page.waitForFunction(() => document.querySelectorAll('[data-trips-row] > .card[data-trip-id]').length === 4);
    st = await rowState(page);
    assert.deepEqual(st.order, ['spanish-offseason', 'private', 'mallorca', 'charleston', 'geneva-in-may', '+']);
    assert.ok(st.oneLine, 'still one line');
    await page.waitForFunction((id) => { const r = document.querySelector('[data-trips-row]').getBoundingClientRect(); const c = document.querySelector(`[data-trip-id="${id}"]`).getBoundingClientRect(); return c.left >= r.left - 2 && c.right <= r.right + 2; }, db.trips[3].id);
    await page.click('.cms-switch');
    await page.waitForSelector('.cms-add', { state: 'detached' });
    assert.deepEqual((await rowState(page)).order, ['spanish-offseason', 'private', 'mallorca', 'charleston', 'geneva-in-may']);
    assert.deepEqual(errors, []);
  });
});
