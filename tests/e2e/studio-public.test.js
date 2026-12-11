// tests/e2e/studio-public.test.js
// What visitors see of Courtside Studio: the two-step private-experience modal and the Studio-built trip page at
// /trips/<slug>. Real browser, the dev server in this process. Supabase is never contacted: the browser's calls
// are answered here, and the server route's calls (lib/studio.js) go to a fake through _setFetch. Emails are read
// from the mailer's log.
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
const KATIE = { name: 'Katie Dellich', first_name: 'Katie', headshot_url: '/assets/katie.jpg', profile_url: '/hosts/katie' };
const GENEVA = { id: '88888888-8888-4888-8888-888888888888', slug: 'geneva', title: 'Geneva in May', location: 'LAKE GENEVA, SWITZERLAND', description: 'Lakeside clay.', image_url: '/assets/coast.jpg', image_alt: 'The lake', stage: 'live', page_kind: 'template', dates_text: 'May 3 – 9, 2027', nights: 6, price_per_player: 4200, fora_estimate: 1800, max_guests: 10, status: 'published', display_order: 15, whole_card_link: true, badge: 'HOSTED BY KATIE', footer_note: 'May 3 – 9, 2027', cta_label: 'Explore the trip ↗', inquiry_url: '/trips/geneva' };
const PAGE = { eyebrow: 'A WEEK ON THE LAKE', subline: 'Lake Geneva · 6 nights', dateline: 'May 3 – 9, 2027', photos: [{ url: '/assets/coast.jpg', alt: 'The lake' }, { url: '/assets/court.jpg', alt: 'Clay' }, { url: '/assets/spain.jpg', alt: 'Old town' }], stats: [{ strong: '6 nights', text: 'Sunday to Saturday' }, { strong: 'Up to 10 guests', text: 'A small circle' }, { strong: 'Red clay', text: 'Four mornings' }], experience: { heading: 'Water, clay\nand long lunches.', paragraphs: ['First paragraph.', 'Second paragraph.'] }, rhythm: { heading: 'Your week.', days: [{ label: 'SUN', title: 'Arrive.', text: 'Dinner by the water.' }, { label: 'MON', title: 'Play.', text: 'Clay in the morning.' }] }, pricing: { eyebrow: 'YOUR WEEK ON THE LAKE', tagline: 'Come with your people.', notice: 'Details in your proposal.' } };

let srv;
let browser;
let inquiries; // what the server route "stored"
let requests;  // …and the trip requests
const contexts = new Set();

function fakeServerSupabase() {
  inquiries = [];
  requests = [];
  _setFetch(async (url, init = {}) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : {};
    const ok = (data) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
    if (u.pathname === '/rest/v1/rpc/private_inquiry_start') {
      const row = { id: `99999999-9999-4999-8999-00000000000${inquiries.length}`, token: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', first_name: body.p_first_name, email: body.p_email, destination: body.p_destination, source: body.p_source, completion_status: 'partial' };
      inquiries.push(row);
      return ok({ id: row.id, token: row.token });
    }
    if (u.pathname === '/rest/v1/rpc/private_inquiry_complete') {
      const row = inquiries.find((r) => r.id === body.p_id && r.token === body.p_token && r.completion_status === 'partial');
      if (!row) return new Response(JSON.stringify({ code: '42501', message: 'This inquiry cannot be completed.' }), { status: 403 });
      Object.assign(row, { is_2027: body.p_is_2027, group_size: body.p_group_size, committed: body.p_committed, note: body.p_note, completion_status: 'complete', intent_tier: body.p_committed === '4+ locked in' ? 'A' : body.p_committed === '2–3 committed' ? 'B' : 'C' });
      return ok(row);
    }
    if (u.pathname === '/rest/v1/rpc/trip_request_start') {
      if (body.p_trip_id !== GENEVA.id) return new Response(JSON.stringify({ code: '42501', message: 'This trip is not taking requests.' }), { status: 403 });
      const row = { id: `77777777-7777-4777-8777-00000000000${requests.length}`, token: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', trip_id: body.p_trip_id, name: body.p_name, email: body.p_email, kind: 'request', completion_status: 'partial' };
      requests.push(row);
      return ok({ id: row.id, token: row.token });
    }
    if (u.pathname === '/rest/v1/rpc/trip_request_complete') {
      const row = requests.find((r) => r.id === body.p_id && r.token === body.p_token && r.completion_status === 'partial');
      if (!row) return new Response(JSON.stringify({ code: '42501' }), { status: 403 });
      Object.assign(row, { party: body.p_party, players: body.p_players, note: body.p_note, completion_status: 'complete' });
      return ok({ ...row, trip_title: GENEVA.title, trip_slug: GENEVA.slug, dates_text: GENEVA.dates_text });
    }
    return new Response('{}', { status: 404 });
  });
}

async function open({ at = '/', viewport = { width: 1440, height: 900 }, trips = [GENEVA], page = PAGE, host = KATIE } = {}) {
  const context = await browser.newContext({ baseURL: srv.base, viewport });
  contexts.add(context);
  const db = { interest: [], calls: [] };
  await context.route('**/cms/supabase-config.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: CONFIG }));
  await context.route((url) => !url.href.startsWith(srv.base) && !url.href.startsWith('blob:') && !url.href.startsWith('data:'), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== FAKE) return route.abort();
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const json = (status, data) => route.fulfill({ status, contentType: 'application/json', headers: cors, body: JSON.stringify(data) });
    db.calls.push(`${req.method()} ${url.pathname}${url.search}`);
    if (url.pathname === '/rest/v1/trips') {
      const slug = (url.searchParams.get('slug') || '').replace('eq.', '');
      if (slug) { const t = trips.find((x) => x.slug === slug && x.stage === 'live'); return json(200, t ? [{ ...t, host, page: page ? { content: page } : null }] : []); }
      return json(200, trips.filter((t) => t.stage !== 'archived'));
    }
    if (url.pathname === '/rest/v1/trip_interest' && req.method() === 'POST') { db.interest.push(req.postDataJSON()); return route.fulfill({ status: 201, headers: cors }); }
    return json(404, {});
  });
  const p = await context.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(String(e)));
  await p.goto(at);
  return { page: p, db, errors };
}
const shot = async (page, name) => { if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` }); };
const progress = (page) => page.$$eval('.pm-progress span', (s) => s.map((x) => x.classList.contains('on')));

describe('Courtside Studio, the public side', { skip: playwright ? false : 'playwright is not installed' }, () => {
  before(async () => {
    useTempMock('courtside-studio-public-');
    process.env.EMAIL_MODE = 'log';
    srv = await startServer();
    browser = await playwright.chromium.launch();
  });
  beforeEach(() => { _resetSentLog(); resetLimits(); fakeServerSupabase(); });
  after(async () => {
    _setFetch(null);
    for (const c of contexts) await c.close().catch(() => {});
    await browser?.close();
    await srv?.close();
  });

  const view = (page) => page.$eval('dialog.pm', (d) => ({ view: d.getAttribute('data-view'), photo: !d.querySelector('[data-top]').hidden, shown: [...d.querySelectorAll('.pm-step')].filter((x) => !x.hidden).map((x) => x.getAttribute('data-view')) }));

  test('Club Courtside: where / first name / email, saved on Continue; a welcome view in place with a green link; optional details; a thank-you', async () => {
    const { page, errors } = await open();
    await page.waitForSelector('[data-trips]:not([data-trips-pending]) [data-trip-fixed]');
    await page.click('[data-trip-fixed] h3');
    await page.waitForSelector('dialog.pm[open]');
    assert.equal(new URL(page.url()).pathname, '/', 'the card does not navigate away');
    assert.deepEqual(await view(page), { view: 'form', photo: true, shown: ['form'] });
    assert.deepEqual(await progress(page), [true, false, false], 'the first segment starts filled');
    const look = await page.$eval('dialog.pm', (d) => { const bar = d.querySelector('.pm-progress'); const h = getComputedStyle(d.querySelector('h2')); return { barH: bar.getBoundingClientRect().height, on: getComputedStyle(bar.children[0]).backgroundColor, bg: getComputedStyle(d).backgroundColor, serif: /Playfair/.test(h.fontFamily), photo: d.querySelector('.pm-photo img').getAttribute('src'), labels: [...d.querySelectorAll('[data-form="1"] label')].map((l) => l.textContent), placeholder: d.querySelector('#pm-where').getAttribute('placeholder'), focus: document.activeElement.id, button: d.querySelector('[data-form="1"] button').textContent, continents: d.querySelectorAll('.pm-continents, [name=continent]').length }; });
    assert.deepEqual(look, { barH: 3, on: 'rgb(52, 76, 59)', bg: 'rgb(255, 253, 248)', serif: true, photo: '/assets/private-trip.jpg', labels: ['Where in the world are you thinking?', 'First name', 'Email'], placeholder: 'Mallorca, Patagonia, somewhere with clay...', focus: 'pm-where', button: 'Continue →', continents: 0 });
    await shot(page, 'pm-1');
    await page.click('[data-form="1"] button');
    assert.equal(await page.textContent('[data-form="1"] .form-status'), 'Tell us where you’re thinking, even roughly.');
    await page.fill('#pm-where', 'Patagonia');
    await page.click('[data-form="1"] button');
    assert.equal(await page.textContent('[data-form="1"] .form-status'), 'Add your first name.');
    await page.fill('#pm-name', 'Ana');
    await page.fill('#pm-email', 'nope');
    await page.click('[data-form="1"] button');
    assert.equal(await page.textContent('[data-form="1"] .form-status'), 'Check your email address.');
    assert.equal(inquiries.length, 0);
    await page.fill('#pm-email', 'ana@example.com');
    await page.click('[data-form="1"] button');
    await page.waitForSelector('.pm-step[data-view="welcome"]:not([hidden])');
    // saved, the team told and the guest welcomed, the moment Continue is pressed
    assert.deepEqual(inquiries.map((r) => [r.first_name, r.email, r.destination, r.source, r.completion_status]), [['Ana', 'ana@example.com', 'Patagonia', 'home-card', 'partial']]);
    assert.deepEqual(sentLog.map((m) => m.subject).sort(), ['Welcome to Club Courtside, Ana', '[New] Club Courtside Inquiry — Ana (Patagonia)']);
    // the welcome view: same dialog, photo still on top, limited availability, a forest-green link
    assert.deepEqual(await view(page), { view: 'welcome', photo: true, shown: ['welcome'] });
    assert.deepEqual(await progress(page), [true, true, false]);
    assert.equal(await page.textContent('.pm-welcome-title'), 'Welcome to Club Courtside, Ana.');
    assert.match(await page.textContent('.pm-step[data-view="welcome"] .pm-lede'), /takes on a limited number of private weeks each year/);
    const more = await page.$eval('[data-more]', (b) => { const s = getComputedStyle(b); return { text: b.textContent, color: s.color, underline: s.textDecorationLine, tag: b.tagName, around: b.parentNode.textContent }; });
    assert.deepEqual(more, { text: 'Share a few more details', color: 'rgb(52, 76, 59)', underline: 'underline', tag: 'BUTTON', around: 'Already have specifics in mind? Share a few more details to improve your chances in the trip curation process.' });
    await page.waitForTimeout(400);
    await shot(page, 'pm-welcome');
    // the optional details
    await page.click('[data-more]');
    await page.waitForSelector('.pm-step[data-view="details"]:not([hidden])');
    assert.deepEqual(await view(page), { view: 'details', photo: false, shown: ['details'] });
    assert.deepEqual(await page.$$eval('[data-form="2"] fieldset', (fs) => fs.map((f) => [f.querySelector('legend').textContent, [...f.querySelectorAll('.option')].map((o) => o.textContent)])), [['Is this trip for 2027?', ['Yes', 'No', 'I don’t know yet']], ['Total group size', ['4–6', '7–10', '11+']], ['How many are 100% ready to explore this?', ['Just me so far', '2–3 committed', '4+ locked in']]]);
    assert.equal(await page.$('#pm-note') !== null, true);
    const circle = (label) => page.evaluate((t) => { const o = [...document.querySelectorAll('.pm-circles .option')].find((x) => x.textContent === t); const b = getComputedStyle(o, '::before'); return { round: b.borderRadius, fill: b.backgroundColor }; }, label);
    assert.deepEqual(await circle('Yes'), { round: '50%', fill: 'rgb(255, 255, 255)' });
    assert.equal(await page.$eval('.pm-circles .option.subtle', (o) => o.textContent + '|' + getComputedStyle(o).borderTopStyle), 'I don’t know yet|dashed', 'the third choice is quieter');
    await page.click('[data-form="2"] button');
    assert.equal(await page.textContent('[data-form="2"] .form-status'), 'Tell us whether this is for 2027.');
    await page.click('.pm-circles .option:has-text("Yes")');
    assert.equal(await page.textContent('[data-form="2"] .form-status'), '', 'the reminder clears once something is chosen');
    await page.waitForFunction(() => getComputedStyle([...document.querySelectorAll('.pm-circles .option')].find((o) => o.textContent === 'Yes'), '::before').backgroundColor === 'rgb(52, 76, 59)'); // the circle fills
    await page.click('.option:has-text("7–10")');
    await page.click('.option:has-text("4+ locked in")');
    await page.fill('#pm-note', 'Six couples, one birthday');
    await page.waitForTimeout(250);
    await shot(page, 'pm-2');
    await page.click('[data-form="2"] button');
    await page.waitForSelector('.pm-step[data-view="thanks"]:not([hidden])');
    assert.deepEqual(await progress(page), [true, true, true]);
    assert.equal(await page.textContent('.pm-done-title'), 'Thank you, Ana.');
    assert.equal(await page.textContent('.pm-step[data-view="thanks"] .pm-lede'), 'Thank you for adding the extra information. It helps us tailor the experience to your group. If you’re accepted into Club Courtside, our staff will email you to talk the trip through.');
    assert.deepEqual({ ...inquiries[0], id: 0, token: 0 }, { id: 0, token: 0, first_name: 'Ana', email: 'ana@example.com', destination: 'Patagonia', source: 'home-card', completion_status: 'complete', is_2027: 'yes', group_size: '7–10', committed: '4+ locked in', note: 'Six couples, one birthday', intent_tier: 'A' });
    assert.equal(sentLog.length, 3, 'one more email: the team’s, with the tier');
    assert.match(sentLog.find((m) => m.subject.startsWith('[Tier A]')).text, /For 2027\?: Yes/);
    await page.click('.pm-step[data-view="thanks"] .pm-close');
    await page.waitForSelector('dialog.pm', { state: 'detached' });
    assert.deepEqual(errors, []);
  });

  test('Club Courtside: stopping at the welcome is a complete inquiry; the details view fits a phone; tiers B and C', async () => {
    const { page } = await open({ viewport: { width: 390, height: 844 } });
    await page.waitForSelector('[data-trips]:not([data-trips-pending]) [data-trip-fixed]');
    for (const [committed, tier] of [[null, null], ['2–3 committed', 'B'], ['Just me so far', 'C']]) {
      await page.$eval('[data-trip-fixed]', (c) => c.scrollIntoView({ inline: 'start', block: 'center', behavior: 'instant' }));
      await page.click('[data-trip-fixed] .card-image');
      await page.waitForSelector('dialog.pm[open]');
      const fit = await page.$eval('dialog.pm', (d) => { const r = d.getBoundingClientRect(); const b = d.querySelector('[data-form="1"] button').getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && b.bottom <= innerHeight && document.documentElement.scrollWidth <= innerWidth; });
      assert.equal(fit, true, 'the first view fits a phone with its button on screen');
      await page.fill('#pm-where', 'Kyoto'); await page.fill('#pm-name', 'Bo'); await page.fill('#pm-email', 'bo@example.com');
      await page.click('[data-form="1"] button');
      await page.waitForSelector('.pm-step[data-view="welcome"]:not([hidden])');
      if (!committed) { await page.waitForTimeout(400); await shot(page, 'pm-welcome-phone'); await page.click('.pm-step[data-view="welcome"] .pm-close'); await page.waitForSelector('dialog.pm', { state: 'detached' }); continue; }
      await page.click('[data-more]');
      await page.waitForSelector('.pm-step[data-view="details"]:not([hidden])');
      await page.waitForTimeout(450); // the view's fade-in
      await shot(page, 'pm-2-phone');
      const s2 = await page.$eval('dialog.pm', (d) => { const g = [...d.querySelectorAll('.pm-options .option')].map((x) => x.getBoundingClientRect()); const r = d.getBoundingClientRect(); const b = d.querySelector('[data-form="2"] button').getBoundingClientRect(); return { cols: new Set(g.slice(0, 3).map((x) => Math.round(x.left))).size, inside: g.every((x) => x.left >= r.left && x.right <= r.right), oneLine: g.every((x) => x.height < 60), fits: [...d.querySelectorAll('.pm-options .option')].every((o) => o.scrollWidth <= o.clientWidth + 1), buttonSeen: b.bottom <= innerHeight }; });
      assert.deepEqual(s2, { cols: 3, inside: true, oneLine: true, fits: true, buttonSeen: true }, 'the details fit a phone: three across, every label on one line, the button on screen');
      await page.click('.option:has-text("I don’t know yet")'); await page.click('.option:has-text("4–6")'); await page.click(`.option:has-text("${committed}")`);
      await page.click('[data-form="2"] button');
      await page.waitForSelector('.pm-step[data-view="thanks"]:not([hidden])');
      assert.deepEqual([inquiries.at(-1).intent_tier, inquiries.at(-1).is_2027], [tier, 'unsure']);
      await page.click('.pm-step[data-view="thanks"] .pm-close');
    }
    assert.deepEqual(inquiries.map((r) => r.completion_status), ['partial', 'complete', 'complete']);
    assert.equal(sentLog.filter((m) => m.subject.startsWith('[New] Club Courtside Inquiry')).length, 3, 'the team hears about every inquiry, including the one left at the welcome');
    assert.ok(sentLog.some((m) => m.subject === '[Tier B] Private Trip Inquiry — Bo (Kyoto · 2–3 committed)') && sentLog.some((m) => m.subject.startsWith('[Tier C]')));
    assert.equal(sentLog.length, 8, 'two emails per inquiry, plus one more for each that added details');
  });

  test('the follow-up email’s link opens the details view for that inquiry, with nothing to re-enter, and leaves no token in the address', async () => {
    // an inquiry made two days ago, never detailed
    inquiries.push({ id: '99999999-9999-4999-8999-0000000000aa', token: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc', first_name: 'Pat', email: 'pat@example.com', destination: 'Oslo', source: 'home-card', completion_status: 'partial' });
    const { page, errors } = await open({ at: '/?club=99999999-9999-4999-8999-0000000000aa.cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
    await page.waitForSelector('dialog.pm[open] .pm-step[data-view="details"]:not([hidden])');
    assert.equal(new URL(page.url()).search, '', 'the token is taken out of the address bar');
    assert.deepEqual(await view(page), { view: 'details', photo: false, shown: ['details'] });
    assert.equal(await page.$eval('[data-form="1"]', (f) => f.closest('.pm-step').hidden), true, 'name, email and destination are not asked again');
    await page.click('.pm-circles .option:has-text("No")'); await page.click('.option:has-text("11+")'); await page.click('.option:has-text("2–3 committed")');
    await page.click('[data-form="2"] button');
    await page.waitForSelector('.pm-step[data-view="thanks"]:not([hidden])');
    assert.equal(await page.textContent('.pm-done-title'), 'Thank you.');
    assert.deepEqual({ status: inquiries[0].completion_status, tier: inquiries[0].intent_tier, y: inquiries[0].is_2027, size: inquiries[0].group_size }, { status: 'complete', tier: 'B', y: 'no', size: '11+' });
    assert.equal(sentLog[0].subject, '[Tier B] Private Trip Inquiry — Pat (Oslo · 2–3 committed)');
    // the same link a second time: the details are already in, and the form says so instead of failing oddly
    const again = await open({ at: '/?club=99999999-9999-4999-8999-0000000000aa.cccccccc-cccc-4ccc-8ccc-cccccccccccc' });
    await again.page.waitForSelector('dialog.pm[open] .pm-step[data-view="details"]:not([hidden])');
    await again.page.click('.pm-circles .option:has-text("Yes")'); await again.page.click('.option:has-text("4–6")'); await again.page.click('.option:has-text("Just me so far")');
    await again.page.click('[data-form="2"] button');
    await again.page.waitForFunction(() => document.querySelector('[data-form="2"] .form-status').textContent.length > 0);
    assert.equal(await again.page.textContent('[data-form="2"] .form-status'), 'We already have your details, or this link has expired. Nothing more is needed.');
    // a malformed link is ignored
    const bad = await open({ at: '/?club=not-a-link' });
    await bad.page.waitForSelector('[data-trips]:not([data-trips-pending]) .card');
    assert.equal(await bad.page.$('dialog.pm'), null);
    assert.deepEqual(errors, []);
  });

  test('a Studio-built trip page has the Spain page’s structure, the trip’s own words, and the five locked questions with the host’s name', async () => {
    const spain = await open({ at: '/trips/spanish-offseason' });
    await spain.page.waitForSelector('.triptitle h1');
    const skeleton = (page) => page.evaluate(() => { const m = document.querySelector('#main'); const pick = (sel) => [...m.querySelectorAll(sel)].length; const css = (sel, prop) => getComputedStyle(m.querySelector(sel))[prop];
      return { order: [...m.querySelectorAll('.triptitle, .mosaic, .tripbody, .facts, .content-section, aside.sticky')].map((e) => e.className.replace('wrap ', '')), mosaicImgs: pick('.mosaic img'), sideImgs: pick('.mosaic .side img'), facts: pick('.facts > div'), questions: pick('details'), mosaicCols: css('.mosaic', 'gridTemplateColumns').split(' ').length, bodyCols: css('.tripbody', 'gridTemplateColumns').split(' ').length, sticky: css('aside.sticky', 'position'), h1: css('.triptitle h1', 'fontSize'), h2: css('.content-section h2', 'fontSize'), price: css('.price', 'fontSize'), dayCols: css('.day', 'gridTemplateColumns') }; });
    const want = await skeleton(spain.page);
    assert.equal(want.questions, 5);
    const { page, errors } = await open({ at: '/trips/geneva' });
    await page.waitForSelector('[data-trip-page] .triptitle h1');
    assert.deepEqual(await skeleton(page), want, 'same sections, in the same order, laid out by the same CSS');
    const dayLook = (pg) => pg.evaluate(() => { const d = document.querySelector('#main .day'); const label = getComputedStyle(d.querySelector('span')); const body = d.querySelector('.tp-daytext') || d.querySelector('div'); const t = getComputedStyle(body); return { label: [label.fontSize, label.color], text: [t.fontSize, t.color, t.letterSpacing] }; });
    assert.deepEqual(await dayLook(page), await dayLook(spain.page), 'itinerary rows read exactly as Spain’s do');
    await shot(page, 'trip-page');
    const text = await page.evaluate(() => { const q = (s) => document.querySelector(s).textContent; return { title: document.title, h1: q('.triptitle h1'), eyebrow: q('.triptitle .eyebrow'), sub: [...document.querySelectorAll('.triptitle p')].map((p) => p.textContent), host: q('.hostinline').replace(/\s+/g, ' '), hostHref: document.querySelector('.hostinline').getAttribute('href'), facts: [...document.querySelectorAll('.facts > div')].map((d) => d.textContent), h2: document.querySelector('.content-section h2').innerHTML, days: [...document.querySelectorAll('.day')].map((d) => d.textContent), price: q('.price'), priceLine: q('aside.sticky p.small'), questions: [...document.querySelectorAll('summary')].map((s) => s.textContent), canonical: document.querySelector('link[rel=canonical]').href }; });
    assert.deepEqual(text, { title: 'Geneva in May — Courtside Travel Co.', h1: 'Geneva in May', eyebrow: 'A WEEK ON THE LAKE', sub: ['Lake Geneva · 6 nights', 'May 3 – 9, 2027'], host: 'Hosted by KatieMeet your host ↗', hostHref: '/hosts/katie', facts: ['6 nightsSunday to Saturday', 'Up to 10 guestsA small circle', 'Red clayFour mornings'], h2: 'Water, clay<br>and long lunches.', days: ['SUNArrive.Dinner by the water.', 'MONPlay.Clay in the morning.'], price: '$4,200', priceLine: '$4,200 per player for the tennis experience, paid to Courtside. Lodging and travel are booked separately through Fora, about $1,800 per guest.',
      questions: ['Can I come on my own?', 'Can my partner come without playing?', 'How much time will we spend with Katie?', 'Is my place reserved when I send a request?', 'What are the payment and cancellation terms?'], canonical: 'https://courtsidetravel.co/trips/geneva' });
    assert.equal(await page.$('[data-edit], [contenteditable]'), null, 'nothing is editable on the public page');
    // the third answer ends with the link that opens the private-experience modal
    await page.click('details:nth-of-type(3) summary');
    assert.match(await page.textContent('details:nth-of-type(3) p'), /tailored to the preferences of the group.*Don’t see exactly what you want\? Curate a private experience here\.$/);
    await page.click('details:nth-of-type(3) a');
    await page.waitForSelector('dialog.pm[open]');
    await page.fill('#pm-where', 'The Alps'); await page.fill('#pm-name', 'Cy'); await page.fill('#pm-email', 'cy@example.com');
    await page.click('[data-form="1"] button');
    await page.waitForSelector('.pm-step[data-view="welcome"]:not([hidden])');
    assert.equal(inquiries[0].source, 'trip-faq');
    await page.keyboard.press('Escape');
    assert.deepEqual(errors, []);
  });

  test('“Request your place” on a Studio trip opens the two-step modal: the private modal’s look, step 1 saved at once, step 2 completes it and both emails go out', async () => {
    const { page, db, errors } = await open({ at: '/trips/geneva', host: null });
    await page.waitForSelector('[data-trip-page] .triptitle h1');
    assert.equal(await page.$('.hostinline'), null);
    assert.equal(await page.textContent('details:nth-of-type(3) summary'), 'How much time will we spend with the tennis pro?');
    await page.click('[data-trip-request]');
    await page.waitForSelector('dialog.pm.pm-request[open]');
    assert.deepEqual(await progress(page), [true, false, false], 'the first segment starts filled');
    const look = await page.$eval('dialog.pm', (d) => { const bar = d.querySelector('.pm-progress'); return { barH: bar.getBoundingClientRect().height, on: getComputedStyle(bar.children[0]).backgroundColor, bg: getComputedStyle(d).backgroundColor, serif: /Playfair/.test(getComputedStyle(d.querySelector('h2')).fontFamily), eyebrow: d.querySelector('.eyebrow').textContent, title: d.querySelector('h2').textContent, lede: d.querySelector('.pm-lede').textContent, photo: d.querySelector('.pm-photo img').getAttribute('src'), labels: [...d.querySelectorAll('[data-form="1"] label')].map((l) => l.textContent), button: d.querySelector('[data-form="1"] button').textContent, width: Math.round(d.getBoundingClientRect().width) }; });
    assert.deepEqual(look, { barH: 3, on: 'rgb(52, 76, 59)', bg: 'rgb(255, 253, 248)', serif: true, eyebrow: 'Geneva in May', title: 'Request your place.', lede: 'May 3 – 9, 2027. Tell us who you are and we’ll write to you personally with availability and a first proposal.', photo: '/assets/coast.jpg', labels: ['First name', 'Email'], button: 'Continue →', width: 560 });
    await shot(page, 'rq-1');
    await page.click('[data-form="1"] button');
    assert.equal(await page.textContent('[data-form="1"] .form-status'), 'Add your first name.');
    await page.fill('#rq-name', 'Rae'); await page.fill('#rq-email', 'rae@example.com');
    await page.click('[data-form="1"] button');
    await page.waitForSelector('.pm-step[data-step="2"]:not([hidden])');
    assert.deepEqual(requests.map((r) => [r.trip_id, r.name, r.email, r.completion_status]), [[GENEVA.id, 'Rae', 'rae@example.com', 'partial']], 'saved the moment Continue is pressed');
    assert.equal(sentLog.length, 0);
    assert.deepEqual(await progress(page), [true, true, false]);
    assert.deepEqual(await page.$$eval('[data-form="2"] fieldset', (fs) => fs.map((f) => [f.querySelector('legend').textContent, [...f.querySelectorAll('.option')].map((o) => o.textContent)])), [['Who’s coming?', ['Just me', 'With a partner', 'With a group']], ['How many players in total?', ['1', '2', '3–4', '5+']]]);
    await page.click('[data-form="2"] button');
    assert.equal(await page.textContent('[data-form="2"] .form-status'), 'Tell us who’s coming.');
    await page.click('.option:has-text("With a group")');
    await page.waitForFunction(() => getComputedStyle([...document.querySelectorAll('.pm-options .option')].find((o) => o.textContent === 'With a group')).borderTopColor === 'rgb(52, 76, 59)'); // forest green when chosen
    await page.click('.option:has-text("3–4")');
    await page.fill('#rq-note', 'Two couples, 3.5 level');
    await page.waitForTimeout(250);
    await shot(page, 'rq-2');
    await page.click('[data-form="2"] button');
    await page.waitForSelector('.pm-step[data-step="3"]:not([hidden])');
    assert.deepEqual(await progress(page), [true, true, true]);
    assert.equal(await page.textContent('.pm-done-title'), 'Thank you, Rae.');
    assert.deepEqual({ party: requests[0].party, players: requests[0].players, note: requests[0].note, status: requests[0].completion_status }, { party: 'With a group', players: '3–4', note: 'Two couples, 3.5 level', status: 'complete' });
    assert.deepEqual(sentLog.map((m) => m.subject).sort(), ['Your request for Geneva in May', '[Request] Geneva in May — Rae (With a group · 3–4 players)']);
    assert.equal(db.interest.length, 0, 'the request went through the server, not straight to the table');
    await page.click('.pm-close');
    await page.waitForSelector('dialog.pm', { state: 'detached' });
    assert.deepEqual(errors, []);
  });

  test('the request modal fits a phone, with every choice on one line; if its file cannot load, the one-step dialog still takes the request', async () => {
    const phone = await open({ at: '/trips/geneva', viewport: { width: 390, height: 844 } });
    await phone.page.waitForSelector('[data-trip-page] .triptitle h1');
    await phone.page.click('[data-trip-request]');
    await phone.page.waitForSelector('dialog.pm.pm-request[open]');
    await phone.page.fill('#rq-name', 'Rae'); await phone.page.fill('#rq-email', 'rae@example.com');
    await phone.page.click('[data-form="1"] button');
    await phone.page.waitForSelector('.pm-step[data-step="2"]:not([hidden])');
    await phone.page.waitForTimeout(450);
    await shot(phone.page, 'rq-2-phone');
    const fit = await phone.page.$eval('dialog.pm', (d) => { const r = d.getBoundingClientRect(); const o = [...d.querySelectorAll('.pm-options .option')]; const b = d.querySelector('[data-form="2"] button').getBoundingClientRect(); return { inside: r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, oneLine: o.every((x) => x.getBoundingClientRect().height < 60 && x.scrollWidth <= x.clientWidth + 1), four: new Set(o.slice(3).map((x) => Math.round(x.getBoundingClientRect().left))).size, buttonSeen: b.bottom <= innerHeight, pageOverflow: document.documentElement.scrollWidth - innerWidth }; });
    assert.deepEqual(fit, { inside: true, oneLine: true, four: 4, buttonSeen: true, pageOverflow: 0 });
    const broken = await open({ at: '/trips/geneva' });
    await broken.page.route('**/cms/request-modal.js', (route) => route.abort());
    await broken.page.waitForSelector('[data-trip-page] .triptitle h1');
    await broken.page.click('[data-trip-request]');
    await broken.page.waitForSelector('dialog.trip-interest[open]');
    await broken.page.fill('#ti-name', 'Rae'); await broken.page.fill('#ti-email', 'rae@example.com');
    await broken.page.click('.ti-send');
    await broken.page.waitForSelector('.ti-done:not([hidden])');
    assert.deepEqual(broken.db.interest, [{ trip_id: GENEVA.id, trip_title: 'Geneva in May', name: 'Rae', email: 'rae@example.com', kind: 'request' }]);
  });

  test('a slug with no live trip says so; the Spanish Offseason page and /trips are the same as ever', async () => {
    const missing = await open({ at: '/trips/not-a-trip' });
    await missing.page.waitForSelector('[data-trip-page] h1');
    assert.equal(await missing.page.textContent('[data-trip-page] h1'), 'Not open yet.');
    const teaser = await open({ at: '/trips/geneva', trips: [{ ...GENEVA, stage: 'in_progress' }] });
    await teaser.page.waitForSelector('[data-trip-page] h1');
    assert.equal(await teaser.page.textContent('[data-trip-page] h1'), 'Not open yet.', 'a trip that is not live has no public page');
    const spain = await open({ at: '/trips/spanish-offseason' });
    await spain.page.waitForSelector('.triptitle h1');
    await spain.page.waitForFunction(() => true);
    assert.equal(await spain.page.textContent('.triptitle h1'), 'The Spanish Offseason');
    assert.equal(await spain.page.getAttribute('aside.sticky a.btn', 'href'), '#/start', 'Spain keeps its own request flow');
  });

  test('the live Spanish Offseason page: hand-built until edits are published from Studio; then the published copy, still on its own Sheet-backed request flow', async () => {
    const SPAIN = { id: '11111111-1111-4111-8111-111111111111', slug: 'spanish-offseason', title: 'The Spanish Offseason', location: 'COSTA BLANCA, SPAIN', image_url: '/assets/katie.jpg', stage: 'live', page_kind: 'custom', status: 'published', dates_text: 'January 10 – March 6, 2027', nights: 6, price_per_player: 3750, fora_estimate: 1500, display_order: 10, whole_card_link: true, badge: 'HOSTED BY KATIE', footer_note: 'Soft launch', cta_label: 'Explore the week ↗', inquiry_url: '/trips/spanish-offseason' };
    const handBuilt = (pg) => pg.evaluate(() => ({ h2: document.querySelector('#main .content-section h2').innerHTML, p0: document.querySelector('#main .content-section p').textContent, price: document.querySelector('#main .price').textContent, request: document.querySelector('#main aside.sticky a.btn').getAttribute('href'), template: !!document.querySelector('#main [data-trip-page]'), days: document.querySelectorAll('#main .day').length, questions: document.querySelectorAll('#main details').length }));
    // nothing published: the hand-built page, exactly as with the CMS off
    const before = await open({ at: '/trips/spanish-offseason', trips: [SPAIN], page: null });
    await before.page.waitForSelector('.triptitle h1');
    await before.page.waitForFunction(() => window.courtsideTripPage !== undefined);
    await before.page.waitForTimeout(300);
    assert.ok(before.db.calls.some((c) => c.includes('slug=eq.spanish-offseason')), 'it asks whether a published copy exists');
    assert.deepEqual(await handBuilt(before.page), { h2: 'A place she knows.<br>A week you’ll remember.', p0: 'Join Katie on Spain’s Costa Blanca. Play at Club de Tenis Almoradí, settle into La Finca Resort and make time for the coast, good food and each other.', price: '$3,500', request: '#/start', template: false, days: 5, questions: 5 });
    assert.deepEqual(before.errors, []);
    // published from Studio: the new words and price, the same structure, the same request link
    const published = { ...PAGE, eyebrow: 'TRAVEL WITH KATIE', experience: { heading: 'A place she knows.\nA week you’ll remember.', paragraphs: ['Clay in the morning, the coast in the afternoon.', 'Katie enjoys the week with you.'] } };
    const after = await open({ at: '/trips/spanish-offseason', trips: [SPAIN], page: published });
    await after.page.waitForSelector('#main [data-trip-page="spanish-offseason"] .triptitle h1');
    assert.deepEqual(await handBuilt(after.page), { h2: 'A place she knows.<br>A week you’ll remember.', p0: 'Clay in the morning, the coast in the afternoon.', price: '$3,750', request: '#/start', template: true, days: 2, questions: 5 });
    assert.equal(await after.page.$('[data-trip-request]'), null, 'no Studio request modal on this page: its button goes to the Sheet-backed flow');
    assert.equal(await after.page.textContent('.triptitle h1'), 'The Spanish Offseason');
    await after.page.click('aside.sticky a.btn');
    await after.page.waitForFunction(() => location.hash === '#/start' || /soft-request|start/.test(location.hash));
    await after.page.waitForSelector('form.soft-form');
    assert.equal(await after.page.textContent('.flow-main h1'), 'Request your place.', 'the existing Spain request form opens, unchanged');
    assert.deepEqual(after.errors, []);
    // Supabase unreachable: the hand-built page
    const down = await open({ at: '/trips/spanish-offseason', trips: [SPAIN], page: published });
    await down.page.route(`${FAKE}/**`, (route) => route.abort());
    await down.page.evaluate(() => localStorage.clear());
    await down.page.reload();
    await down.page.waitForSelector('.triptitle h1');
    await down.page.waitForTimeout(400);
    assert.equal((await handBuilt(down.page)).template, false);
  });

  test('a live Studio trip’s card on the homepage is a live card linking to its page', async () => {
    const { page } = await open({ trips: [GENEVA, { ...GENEVA, id: '77777777-7777-4777-8777-777777777777', slug: 'lisbon', title: 'Lisbon', stage: 'in_progress', whole_card_link: false, badge: 'COMING SOON', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist' }] });
    await page.waitForSelector('[data-trips]:not([data-trips-pending]) [data-trip="geneva"]');
    assert.deepEqual(await page.$$eval('[data-trips-row] > .card', (c) => c.map((x) => [x.getAttribute('data-trip'), x.getAttribute('data-kind')])), [['geneva', 'live'], ['private-trip', 'live'], ['lisbon', 'soon']]);
    assert.equal(await page.getAttribute('[data-trip="geneva"] a', 'href'), '/trips/geneva');
    await page.click('[data-trip="geneva"] h3');
    await page.waitForSelector('[data-trip-page] .triptitle h1');
    assert.equal(await page.textContent('.triptitle h1'), 'Geneva in May');
  });
});
