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

let playwright = null;
let sharp = null;
try { playwright = await import('playwright'); sharp = (await import('sharp')).default; } catch { playwright = null; }

const FAKE = 'https://cms.example.test';
const CONFIG = `window.COURTSIDE_SUPABASE = { url: '${FAKE}', anonKey: 'anon-key-for-tests-0123456789' };`;
const BEFORE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'trip-cards.before.json'), 'utf8'));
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
  const db = { trips: seedRows(), internal: new Map(), files: new Map(), calls: [], scripts: [], denyWrites };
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
      if (req.method() === 'POST') { const row = { id: `44444444-4444-4444-8444-${String(db.trips.length).padStart(12, '0')}`, ...body }; db.trips.push(row); return json(201, single ? { id: row.id } : [{ id: row.id }]); }
      const row = db.trips.find((t) => t.id === eq('id'));
      if (req.method() === 'PATCH') { if (!row) return json(406, { code: 'PGRST116', message: 'no rows' }); Object.assign(row, body); return json(200, single ? { id: row.id } : [{ id: row.id }]); }
      if (req.method() === 'DELETE') { db.trips = db.trips.filter((t) => t !== row); return json(200, row ? [{ id: row.id }] : []); }
    }
    if (p === '/rest/v1/trip_internal') {
      if (!isAdmin) return req.method() === 'GET' ? json(200, single ? null : []) : rls();
      if (req.method() === 'GET') { const r = db.internal.get(eq('trip_id')); return json(200, single ? (r || null) : (r ? [r] : [])); }
      const rows = Array.isArray(body) ? body : [body];
      for (const r of rows) db.internal.set(r.trip_id, r);
      return json(201, []);
    }
    if (p.startsWith('/storage/v1/object/public/trip-images/')) {
      const f = db.files.get(p.split('/').pop());
      return f ? route.fulfill({ status: 200, contentType: 'image/jpeg', headers: cors, body: f }) : route.fulfill({ status: 404, headers: cors });
    }
    if (p.startsWith('/storage/v1/object/trip-images')) {
      if (!isAdmin) return json(403, { statusCode: '403', error: 'Unauthorized', message: 'new row violates row-level security policy' });
      if (req.method() === 'POST') { const name = p.split('/').pop(); const raw = req.postDataBuffer(); const from = raw.indexOf(Buffer.from([0xff, 0xd8, 0xff])); const to = raw.lastIndexOf(Buffer.from([0xff, 0xd9])); db.files.set(name, from >= 0 && to > from ? raw.subarray(from, to + 2) : raw); /* the library sends the photo as one part of a form */ return json(200, { Key: `trip-images/${name}`, Id: name }); }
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
const strip = (html) => html.replace(/ data-trip(-id)?="[^"]*"/g, '');
const cardsHtml = (page) => page.$$eval('[data-trips-section] [data-trips] > .card:not([data-trip-fixed])', (els) => els.map((e) => { const c = e.cloneNode(true); c.querySelectorAll('.cms-tools').forEach((t) => t.remove()); return c.outerHTML; }));
const titles = (page) => page.$$eval('[data-trips-section] [data-trips] > .card:not([data-trip-fixed]) h3', (els) => els.map((e) => e.textContent));
const editOn = async (page) => { await page.waitForSelector('.cms-bar'); await page.click('.cms-switch'); await page.waitForSelector('.cms-add'); };
// Type into a field that may sit inside a collapsed group (as someone who opened the group would).
const setField = async (page, name, value) => { await page.$eval(`.cms-form [name=${name}]`, (el) => { const d = el.closest('details'); if (d) d.open = true; }); await page.fill(`.cms-form [name=${name}]`, value); };
const writes = (db) => db.calls.filter((c) => c.method !== 'GET' && !c.path.startsWith('/auth/'));

describe('trip cards from Supabase and homepage Edit Mode', { skip: playwright ? false : 'playwright is not installed' }, () => {
  before(async () => {
    useTempMock('courtside-cms-');
    srv = await startServer();
    browser = await playwright.chromium.launch();
    PHOTO = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: { r: 60, g: 120, b: 90 } } }).jpeg().toBuffer();
  });
  after(async () => {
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
    const css = await page.$eval('[data-trips] .card-image', (el) => ({ h: getComputedStyle(el).height, w: Math.round(el.getBoundingClientRect().width), row: Math.round(el.closest('.trip-row').getBoundingClientRect().width) }));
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

  test('add a trip: the preview is the published card, the photo is resized, and the row carries the COMING SOON defaults', async () => {
    const { page, db, errors } = await open({ as: 'admin' });
    await editOn(page);
    await page.click('.cms-add');
    await page.waitForSelector('dialog.cms-dialog[open]');
    assert.equal(await page.textContent('#cms-title'), 'Add a trip');
    assert.equal(await page.textContent('.cms-save'), 'Confirm & Publish');
    assert.equal(await page.$eval('.cms-details', (d) => d.open), false, 'Card details starts collapsed');
    assert.deepEqual(await page.evaluate(() => ['badge', 'footer_note', 'cta_label', 'inquiry_url'].map((n) => document.forms[0].elements[n]?.value ?? document.querySelector(`.cms-form [name=${n}]`).value)), ['COMING SOON', 'Register your interest', 'Keep me posted ↗', '#/waitlist']);
    await page.click('.cms-save');
    assert.equal(await page.textContent('.cms-error'), 'Add a photo first.');
    await page.setInputFiles('#cms-file', { name: 'notes.heic', mimeType: 'image/heic', buffer: Buffer.from('x') });
    await page.waitForFunction(() => document.querySelector('.cms-file-note').classList.contains('error'));
    assert.match(await page.textContent('.cms-file-note'), /HEIC photos can’t be used directly/);
    await page.setInputFiles('#cms-file', { name: 'geneva.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
    await page.waitForFunction(() => /^Ready: 1440 × 960/.test(document.querySelector('.cms-file-note').textContent));
    await page.click('.cms-save');
    assert.equal(await page.textContent('.cms-error'), 'Give the trip a title.');
    await page.fill('#cms-title-input, .cms-form [name=title]', 'Geneva in May');
    await page.fill('.cms-form [name=location]', 'SWITZERLAND');
    await page.fill('.cms-form [name=description]', 'Lakeside clay.\nFive easy days.');
    // The preview: same function, same CSS, same width as a card on the page behind it.
    const pv = await page.evaluate(() => { const p = document.querySelector('.cms-preview'); const live = document.querySelector('[data-trips] .card').getBoundingClientRect().width; const img = p.querySelector('img'); const s = getComputedStyle(img); return { w: p.querySelector('.card').getBoundingClientRect().width, live, h: getComputedStyle(p.querySelector('.card-image')).height, fit: s.objectFit, pos: s.objectPosition, src: img.getAttribute('src').slice(0, 5), inert: p.inert, html: p.innerHTML }; });
    assert.equal(Math.round(pv.w), Math.round(pv.live));
    assert.deepEqual({ h: pv.h, fit: pv.fit, pos: pv.pos, src: pv.src, inert: pv.inert }, { h: '245px', fit: 'cover', pos: '50% 35%', src: 'blob:', inert: true });
    await page.click('.cms-sizes [data-size=phone]');
    assert.deepEqual(await page.$eval('.cms-preview', (p) => ({ w: Math.round(p.querySelector('.card').getBoundingClientRect().width), h: getComputedStyle(p.querySelector('.card-image')).height })), { w: 351, h: '260px' });
    await page.click('.cms-sizes [data-size=desktop]');
    await page.$eval('.cms-form [name=inquiry_url]', (el) => { el.value = 'javascript:alert(1)'; });
    await page.click('.cms-save');
    assert.equal(await page.textContent('.cms-error'), 'The link must start with /, #/ or https://');
    assert.equal(await page.$eval('.cms-details', (d) => d.open), true, 'the group opens to show the field at fault');
    assert.equal(writes(db).length, 0, 'nothing is sent until the form is valid');
    await setField(page, 'inquiry_url', '#/waitlist');
    await setField(page, 'fora_url', 'https://fora.example/geneva');
    await setField(page, 'internal_notes', 'Net 18%');
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-dialog', { state: 'detached' });
    await page.waitForFunction(() => document.querySelectorAll('[data-trips] > .card[data-trip-id]').length === 4);
    assert.equal(await page.textContent('.cms-bar-msg'), 'Published.');
    // What was sent
    const upload = db.calls.find((c) => c.method === 'POST' && c.path.startsWith('/storage/v1/object/trip-images/'));
    assert.ok(upload.admin, 'the upload carries the admin’s own token');
    const [name, bytes] = [...db.files.entries()][0];
    assert.match(name, /^[0-9a-f-]{36}\.jpg$/);
    const meta = await sharp(bytes).metadata();
    assert.deepEqual({ w: meta.width, h: meta.height, f: meta.format }, { w: 1440, h: 960, f: 'jpeg' });
    assert.ok(bytes.length < PHOTO.length + 200000 && bytes.length < 5 * 1024 * 1024);
    const row = db.trips[3];
    assert.match(row.slug, /^geneva-in-may-[a-z0-9]{4}$/);
    assert.deepEqual({ ...row, id: 0, slug: 0 }, { id: 0, slug: 0, title: 'Geneva in May', location: 'SWITZERLAND', description: 'Lakeside clay.\nFive easy days.', badge: 'COMING SOON', footer_note: 'Register your interest', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist', whole_card_link: false, image_url: `${FAKE}/storage/v1/object/public/trip-images/${name}`, image_path: name, image_alt: 'Geneva in May', host_name: null, status: 'published', display_order: 40 });
    assert.deepEqual(db.internal.get(row.id), { trip_id: row.id, fora_url: 'https://fora.example/geneva', internal_notes: 'Net 18%' });
    assert.ok(!('fora_url' in row) && !('internal_notes' in row), 'internal fields never go into the public table');
    // The published card is the preview, with the stored photo in place of the local one.
    const published = strip((await cardsHtml(page))[3]);
    const previewed = strip(pv.html).replace(/src="blob:[^"]*"/, `src="${row.image_url}"`).replace('alt=""', 'alt="Geneva in May"');
    assert.equal(published, previewed);
    assert.equal(await page.$eval('[data-trips] > .card[data-trip-id]:nth-of-type(4) img', (i) => i.complete && i.naturalWidth), 1440);
    assert.deepEqual(errors, []);
  });

  test('edit a trip: prefilled with its data and photo; saving changes the row; a new photo replaces and removes the old one', async () => {
    const { page, db } = await open({ as: 'admin' });
    db.files.set('old.jpg', PHOTO);
    Object.assign(db.trips[1], { image_url: `${FAKE}/storage/v1/object/public/trip-images/old.jpg`, image_path: 'old.jpg' });
    db.internal.set(db.trips[1].id, { trip_id: db.trips[1].id, fora_url: 'https://fora.example/m', internal_notes: 'hold' });
    await editOn(page);
    await page.hover('[data-trip="mallorca"]');
    await page.click('[data-trip="mallorca"] .cms-edit-btn');
    await page.waitForSelector('dialog.cms-dialog[open]');
    assert.equal(await page.textContent('#cms-title'), 'Edit trip');
    assert.equal(await page.textContent('.cms-save'), 'Save Changes');
    assert.equal(await page.inputValue('.cms-form [name=title]'), 'A little more Mallorca');
    assert.equal(await page.inputValue('.cms-form [name=description]'), 'A future Courtside experience.\nHosts, dates and details coming soon.');
    assert.equal(await page.$eval('.cms-preview img', (i) => i.getAttribute('src')), db.trips[1].image_url);
    await page.waitForFunction(() => document.querySelector('.cms-form [name=internal_notes]').value === 'hold');
    await page.fill('.cms-form [name=title]', 'Mallorca in June');
    assert.equal(await page.textContent('.cms-preview h3'), 'Mallorca in June', 'the preview follows every keystroke');
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-dialog', { state: 'detached' });
    assert.deepEqual(await titles(page), ['The Spanish Offseason', 'Mallorca in June', 'Courtside in Charleston']);
    assert.equal(db.trips[1].slug, 'mallorca', 'the slug never changes on edit');
    assert.equal(db.trips[1].image_path, 'old.jpg', 'the photo is kept when none is chosen');
    assert.deepEqual([...db.files.keys()], ['old.jpg']);
    // now replace the photo
    await page.hover('[data-trip="mallorca"]');
    await page.click('[data-trip="mallorca"] .cms-edit-btn');
    await page.setInputFiles('#cms-file', { name: 'new.png', mimeType: 'image/png', buffer: await sharp(PHOTO).resize(900).png().toBuffer() });
    await page.waitForFunction(() => /^Ready: 900 × 600/.test(document.querySelector('.cms-file-note').textContent));
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-dialog', { state: 'detached' });
    assert.equal(db.files.has('old.jpg'), false, 'the replaced photo is removed from storage');
    assert.equal(db.files.size, 1);
    assert.equal(db.trips[1].image_path, [...db.files.keys()][0]);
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
    await page.setInputFiles('#cms-file', { name: 'a.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
    await page.waitForFunction(() => /^Ready/.test(document.querySelector('.cms-file-note').textContent));
    await page.fill('.cms-form [name=title]', 'Refused trip');
    // storage accepts, the table refuses
    await page.route(`${FAKE}/rest/v1/trips*`, (route) => route.request().method() === 'POST' ? route.fulfill({ status: 403, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ code: '42501', message: 'new row violates row-level security policy for table "trips"' }) }) : route.fallback());
    await page.click('.cms-save');
    await page.waitForFunction(() => document.querySelector('.cms-error').textContent.length > 0);
    assert.equal(await page.textContent('.cms-error'), 'This account is not allowed to change trips.');
    assert.equal(await page.inputValue('.cms-form [name=title]'), 'Refused trip');
    assert.equal(await page.isEnabled('.cms-save'), true);
    assert.equal(db.files.size, 0, 'the photo uploaded for the refused row was removed');
    assert.equal(db.trips.length, 3);
    // delete refused
    db.denyWrites = true;
    page.once('dialog', (dlg) => dlg.accept());
    await page.click('.cms-x');
    await page.waitForSelector('dialog.cms-dialog', { state: 'detached' });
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
    await page.waitForSelector('dialog.cms-dialog[open]');
    const m = await page.evaluate(() => { const d = document.querySelector('.cms-dialog').getBoundingClientRect(); const p = document.querySelector('.cms-preview-col').getBoundingClientRect(); const f = document.querySelector('.cms-fields').getBoundingClientRect(); return { fits: d.width <= innerWidth, above: p.bottom <= f.top + 1 && document.querySelector('.cms-preview .card').getBoundingClientRect().bottom <= p.bottom, h: getComputedStyle(document.querySelector('.cms-preview .card-image')).height, sizes: getComputedStyle(document.querySelector('.cms-sizes')).display, scrollX: document.documentElement.scrollWidth <= innerWidth }; });
    assert.deepEqual(m, { fits: true, above: true, h: '260px', sizes: 'none', scrollX: true });
  });

  test('Log out removes the toolbar and the sign-in; the page is the visitor’s again', async () => {
    const { page, db } = await open({ as: 'admin' });
    await editOn(page);
    await page.click('.cms-logout');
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
    return { n: kids.length, widths: kids.map((k) => Math.round(k.getBoundingClientRect().width)), oneLine: tops.every((t) => t === tops[0]), rowW: r.parentNode.getBoundingClientRect().width, left: Math.round(r.scrollLeft), max: r.scrollWidth - r.clientWidth, prev: !document.querySelector('.trip-prev').hidden && getComputedStyle(document.querySelector('.trip-prev')).display !== 'none', next: !document.querySelector('.trip-next').hidden && getComputedStyle(document.querySelector('.trip-next')).display !== 'none', pageOverflow: document.documentElement.scrollWidth - innerWidth, order: kids.map((k) => k.matches('.cms-add') ? '+' : k.hasAttribute('data-trip-fixed') ? 'private' : k.getAttribute('data-trip')), snap: getComputedStyle(r).scrollSnapType, overflowX: getComputedStyle(r).overflowX };
  });

  test('homepage row: one line, cards exactly a grid column wide, the private-trip card last, a peek of the next card, arrows only when needed', async () => {
    const { page, db, errors } = await open();
    const grid = await open({ at: '/trips' });
    const gridCard = await grid.page.$eval('[data-trips] > .card', (c) => ({ w: Math.round(c.getBoundingClientRect().width), display: getComputedStyle(c.parentNode).display, cols: getComputedStyle(c.parentNode).gridTemplateColumns.split(' ').length, fixed: document.querySelectorAll('[data-trip-fixed]').length, arrows: document.querySelectorAll('.trip-arrow').length }));
    assert.deepEqual({ ...gridCard, w: 0 }, { w: 0, display: 'grid', cols: 3, fixed: 0, arrows: 0 }, '/trips stays a three-column grid with no private card and no arrows');
    let st = await rowState(page);
    assert.deepEqual(st.order, ['spanish-offseason', 'mallorca', 'charleston', 'private']);
    assert.ok(st.oneLine, 'nothing wraps');
    // The homepage's three-column grid gave each card (row width - two 25px gaps) / 3. The row keeps that width.
    const col = Math.round((st.rowW - 50) / 3);
    assert.equal(col, 402, 'the column width the homepage grid had at 1440px');
    assert.ok(st.widths.every((w) => w === col), `each card is a grid column wide (${st.widths} vs ${col})`);
    assert.equal(st.overflowX, 'auto');
    assert.match(st.snap, /^x /);
    assert.equal(st.pageOverflow, 0, 'the page itself never scrolls sideways');
    assert.deepEqual({ prev: st.prev, next: st.next }, { prev: false, next: true }, 'four cards: only the forward arrow');
    const peek = await page.evaluate(() => { const r = document.querySelector('[data-trips-row]').getBoundingClientRect(); const c = document.querySelector('[data-trip-fixed]').getBoundingClientRect(); return Math.round(r.right - c.left); });
    assert.ok(peek >= 20 && peek <= 120, `a subtle peek of the fourth card (${peek}px)`);
    // the private card: the same card, the same crop, a link to /private-groups
    const priv = await page.$eval('[data-trip-fixed]', (c) => { const i = c.querySelector('img'); const s = getComputedStyle(i); return { href: c.querySelector('a').getAttribute('href'), whole: c.firstElementChild.tagName, badge: c.querySelector('.image-tag').textContent, eyebrow: c.querySelector('.eyebrow').textContent, title: c.querySelector('h3').textContent, text: c.querySelector('p').textContent, foot: [...c.querySelectorAll('.cardfoot span')].map((x) => x.textContent), src: i.getAttribute('src'), h: getComputedStyle(c.querySelector('.card-image')).height, fit: s.objectFit, pos: s.objectPosition, loaded: i.naturalWidth, id: c.getAttribute('data-trip-id') }; });
    assert.deepEqual(priv, { href: '/private-groups', whole: 'A', badge: 'BESPOKE', eyebrow: 'ANYWHERE YOU WANT', title: 'Make your own private trip', text: 'Have a group and a destination in mind? Tell us where and when—we’ll handle the courts, the pro, and the stay.', foot: ['Private groups', 'Start a trip ↗'], src: '/assets/private-trip.jpg', h: '245px', fit: 'cover', pos: '50% 35%', loaded: 1080, id: null });
    // arrows move one card at a time and disappear at the ends
    await page.click('.trip-next');
    await page.waitForFunction(() => { const r = document.querySelector('[data-trips-row]'); return r.scrollLeft >= r.scrollWidth - r.clientWidth - 2; });
    st = await rowState(page);
    assert.deepEqual({ prev: st.prev, next: st.next }, { prev: true, next: false });
    await page.click('.trip-prev');
    await page.waitForFunction(() => document.querySelector('[data-trips-row]').scrollLeft <= 2);
    // seven trips: still one line, and one click moves exactly one card + gap
    for (let i = 0; i < 4; i++) db.trips.push({ ...seedRows()[1], id: `55555555-5555-4555-8555-00000000000${i}`, slug: `extra-${i}`, title: `Extra ${i}`, display_order: 100 + i });
    await page.evaluate(() => window.courtsideTrips.refresh());
    st = await rowState(page);
    assert.equal(st.n, 8);
    assert.ok(st.oneLine && st.widths.every((w) => w === col));
    assert.equal(st.order.at(-1), 'private');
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
    assert.deepEqual({ n: st.n, prev: st.prev, next: st.next, max: st.max <= 4 }, { n: 3, prev: false, next: false, max: true });
    // no trips at all: the private card still stands
    db.trips = [];
    await page.evaluate(() => window.courtsideTrips.refresh());
    assert.deepEqual((await rowState(page)).order, ['private']);
    assert.equal(await page.isVisible('[data-trips-section] h2'), true);
    // the private card opens the private-groups page
    await page.click('[data-trip-fixed] a');
    await page.waitForFunction(() => location.pathname === '/private-groups');
    assert.deepEqual(errors, []);
  });

  test('homepage row on a phone and a tablet: swipeable, one card (or three) wide, no arrows on the phone, no sideways page scroll', async () => {
    const phone = await open({ viewport: { width: 390, height: 844 } });
    let st = await rowState(phone.page);
    assert.ok(st.oneLine && st.n === 4);
    assert.ok(st.widths.every((w) => Math.abs(w - st.rowW) <= 1), 'each card fills the row');
    assert.deepEqual({ prev: st.prev, next: st.next, pageOverflow: st.pageOverflow, scrolls: st.max > 800 }, { prev: false, next: false, pageOverflow: 0, scrolls: true });
    const peek = await phone.page.evaluate(() => { const r = document.querySelector('[data-trips-row]').getBoundingClientRect(); const c = document.querySelectorAll('[data-trips-row] > .card')[1].getBoundingClientRect(); return Math.round(r.right - c.left); });
    assert.ok(peek >= 6, `the next card peeks in (${peek}px)`);
    await phone.page.evaluate(() => document.querySelector('[data-trips-row]').scrollTo({ left: 99999, behavior: 'instant' }));
    await phone.page.waitForFunction(() => { const r = document.querySelector('[data-trips-row]'); const c = document.querySelector('[data-trip-fixed]').getBoundingClientRect(); return Math.abs(c.left - r.getBoundingClientRect().left) <= 2; });
    const tablet = await open({ viewport: { width: 1024, height: 768 } });
    st = await rowState(tablet.page);
    assert.ok(st.oneLine && st.widths.every((w) => w === Math.round((st.rowW - 50) / 3)) && st.pageOverflow === 0 && st.next);
  });

  test('Edit Mode in the row: the + tile sits after the last trip and before the private card; a new trip slides in without wrapping', async () => {
    const { page, db, errors } = await open({ as: 'admin' });
    await editOn(page);
    let st = await rowState(page);
    assert.deepEqual(st.order, ['spanish-offseason', 'mallorca', 'charleston', '+', 'private']);
    assert.ok(st.oneLine && st.widths.every((w) => w === st.widths[0]));
    assert.equal(await page.$('[data-trip-fixed] .cms-tools'), null, 'the private card has no edit or delete');
    await page.click('.trip-next');
    await page.waitForFunction(() => document.querySelector('[data-trips-row]').scrollLeft > 100);
    await page.click('.cms-add');
    await page.setInputFiles('#cms-file', { name: 'g.jpg', mimeType: 'image/jpeg', buffer: PHOTO });
    await page.waitForFunction(() => /^Ready/.test(document.querySelector('.cms-file-note').textContent));
    await page.fill('.cms-form [name=title]', 'Geneva in May');
    assert.equal(Math.round(await page.$eval('.cms-preview .card', (c) => c.getBoundingClientRect().width)), st.widths[0], 'the preview is a row card wide');
    await page.click('.cms-save');
    await page.waitForSelector('dialog.cms-dialog', { state: 'detached' });
    await page.waitForFunction(() => document.querySelectorAll('[data-trips-row] > .card[data-trip-id]').length === 4);
    st = await rowState(page);
    assert.deepEqual(st.order.map((o) => o.replace(/^geneva-in-may-.*/, 'new')), ['spanish-offseason', 'mallorca', 'charleston', 'new', '+', 'private']);
    assert.ok(st.oneLine, 'still one line');
    await page.waitForFunction((id) => { const r = document.querySelector('[data-trips-row]').getBoundingClientRect(); const c = document.querySelector(`[data-trip-id="${id}"]`).getBoundingClientRect(); return c.left >= r.left - 2 && c.right <= r.right + 2; }, db.trips[3].id);
    await page.click('.cms-switch');
    await page.waitForSelector('.cms-add', { state: 'detached' });
    assert.deepEqual((await rowState(page)).order.map((o) => o.replace(/^geneva-in-may-.*/, 'new')), ['spanish-offseason', 'mallorca', 'charleston', 'new', 'private']);
    assert.deepEqual(errors, []);
  });
});
