// tests/e2e/pages.test.js
// Real page addresses for the public pages and the consent banner + GA4 (2026-11-09), in mock mode against a
// dev server started in this process. Every request that would leave 127.0.0.1 is aborted and recorded, except
// in the consent tests, which serve public/analytics.js with a fake measurement ID and answer the
// googletagmanager.com request with a stub (Google is never contacted).
//
// Run: npm run test:e2e   (needs `npx playwright install chromium`)

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { NOINDEX, ROOT, freshIp, http, readMock, resetMock, sentEmails, startServer, useTempMock, cmsOff } from './helpers.js';
import { PAGES } from '../../scripts/make-pages.js';

let playwright = null;
try {
  playwright = await import('playwright');
} catch {
  playwright = null;
}

const MOBILE = { width: 390, height: 844 };
const DESKTOP = { width: 1440, height: 900 };
const FAKE_ID = 'G-TEST12345';
const ANALYTICS = fs.readFileSync(path.join(ROOT, 'public', 'analytics.js'), 'utf8');
const HOME_TITLE = 'Courtside Travel Co. — Hosted tennis trips with your pro';

let srv;
let browser;
const contexts = new Set();

async function open({ viewport = DESKTOP, ip = freshIp(), gaId = '', gated = false } = {}) {
  const context = await browser.newContext({ baseURL: srv.base, viewport, extraHTTPHeaders: { 'x-forwarded-for': ip } });
  await cmsOff(context);
  if (!gated) await context.addInitScript(() => { try { localStorage.setItem('courtside-gate', 'iminvited'); } catch {} });
  contexts.add(context);
  const external = [];
  const gtm = [];
  await context.route((url) => !url.href.startsWith(srv.base), (route) => { external.push(route.request().url()); return route.abort(); });
  if (gaId) {
    // Registered later, so these run first (Playwright runs matching routes in reverse registration order).
    await context.route(/^https:\/\/www\.googletagmanager\.com\//, (route) => {
      gtm.push(route.request().url());
      return route.fulfill({ status: 200, contentType: 'text/javascript', body: 'window.__gtagStub=(window.__gtagStub||0)+1;' });
    });
    await context.route(`${srv.base}/analytics.js`, (route) => route.fulfill({
      status: 200, contentType: 'text/javascript; charset=utf-8', body: ANALYTICS.replace(/const GA_MEASUREMENT_ID = '[^']*';/, `const GA_MEASUREMENT_ID = '${gaId}';`),
    }));
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !/^Failed to load resource/.test(msg.text())) errors.push(`console.error: ${msg.text()}`);
  });
  page.errors = () => errors;
  page.external = () => external;
  page.gtm = () => gtm;
  page.close2 = async () => { await context.close(); contexts.delete(context); };
  return page;
}

const rendered = (page) => page.waitForFunction(() => document.querySelector('#main .route-fade') !== null);
async function visit(page, url) {
  await page.goto(url);
  await rendered(page);
}
const pathIs = (page, p) => page.waitForFunction((x) => location.pathname === x && location.hash === '', p, { timeout: 8000 });
const hashIs = (page, h) => page.waitForFunction((x) => location.pathname === '/' && location.hash === x, h, { timeout: 8000 });
const mainText = (page) => page.locator('#main').evaluate((el) => el.innerText.replace(/\s+/g, ' ').trim());
const textShows = (page, t) => page.waitForFunction((x) => (document.querySelector('#main')?.innerText || '').replace(/\s+/g, ' ').includes(x), t, { timeout: 8000 });
const dataLayer = (page) => page.evaluate(() => (window.dataLayer || []).map((a) => JSON.parse(JSON.stringify(Array.from(a)))));
const pageViews = async (page) => (await dataLayer(page)).filter((a) => a[0] === 'event' && a[1] === 'page_view').map((a) => a[2]);
const consent = (page) => page.evaluate(() => localStorage.getItem('courtside-consent'));
const bannerVisible = (page) => page.evaluate(() => { const b = document.getElementById('cs-consent'); return !!b && !b.hidden && b.getBoundingClientRect().height > 0; });

describe('Real page addresses and consent (mock store)', { skip: playwright ? false : 'playwright is not installed' }, () => {
  before(async () => {
    useTempMock('courtside-pages-');
    srv = await startServer();
    browser = await playwright.chromium.launch();
  });
  beforeEach(async () => { await resetMock(); });
  after(async () => {
    for (const context of contexts) await context.close().catch(() => {});
    await browser?.close();
    await srv?.close();
  });

  test('each public path returns 200 HTML with its own title, canonical and noscript, and the SPA renders that view', async () => {
    const seen = new Set();
    const page = await open();
    for (const p of PAGES) {
      const res = await http(srv.base, p.path);
      assert.equal(res.status, 200, p.path);
      assert.match(res.headers.get('content-type'), /^text\/html/);
      const title = res.text.match(/<title>([^<]*)<\/title>/)[1];
      assert.ok(!seen.has(title), `${p.path} has its own title`);
      seen.add(title);
      assert.match(res.text, new RegExp(`<link rel="canonical" href="https://courtsidetravel\\.co${p.canonical || p.path}">`));
      assert.match(res.text, /<noscript><section class="wrap"><h1>/);
      if (p.path === '/spain') assert.match(res.text, /<meta name="robots" content="noindex,follow">/);
      else if (p.path === '/invite') assert.match(res.text, NOINDEX);
      else assert.doesNotMatch(res.text, NOINDEX);
      await visit(page, p.path);
      assert.equal(await page.title(), p.title, `${p.path}: the SPA keeps the page title`);
      assert.equal(await page.locator('#main noscript').count(), 0, 'the view replaced the summary');
    }
    await visit(page, '/');
    assert.equal(await page.title(), HOME_TITLE);
    assert.match(await mainText(page), /Tennis takes you further\./);
    await visit(page, '/trips/spanish-offseason');
    assert.match(await mainText(page), /Request your place/);
    await visit(page, '/hosts/katie');
    assert.doesNotMatch(await mainText(page), /Pennsylvania roots/, 'the letter starts folded');
    await page.click('.notecard-open');
    await page.waitForFunction(() => document.querySelector('.notecard-more p:last-of-type')?.offsetHeight > 0);
    assert.match(await mainText(page), /Pennsylvania roots\. A world of courts\. Let's play!/);
    assert.equal(await page.locator('#main a.btn', { hasText: 'Explore Spain with Katie' }).count(), 2);
    assert.match(await mainText(page), /A LONG-TERM AMBITION/);
    await visit(page, '/trips');
    assert.match(await mainText(page), /More journeys coming soon\./);
    assert.equal(await page.locator('#main .card .eyebrow', { hasText: 'COMING SOON' }).count(), 2); // the status reads in the eyebrow (2026-12-11), not on the photo
    assert.deepEqual(page.errors(), []);
    // The real ID is configured (KC, 2026-11-09): the banner and Cookie settings are present, and still
    // nothing is requested from Google until the visitor clicks Allow.
    assert.deepEqual(page.external(), [], 'no external requests before consent');
    assert.equal(await page.locator('#cs-consent').count(), 1, 'the consent banner is present');
    assert.equal(await page.locator('#cs-cookie-settings').count(), 1, 'Cookie settings is in the footer');
    assert.equal(await page.evaluate(() => document.querySelectorAll('script[src*="googletagmanager"]').length), 0, 'gtag.js is not loaded before Allow');
    const consentDefault = await page.evaluate(() => (window.dataLayer || []).map((e) => Array.from(e)).find((e) => e[0] === 'consent' && e[1] === 'default'));
    assert.equal(consentDefault?.[2]?.analytics_storage, 'denied', 'Consent Mode defaults to denied');
    await page.close2();
  });

  test('gate off (2026-11-24): every page opens with no code screen and no invitation links; /spain still shows the pop-up', async () => {
    for (const viewport of [DESKTOP, MOBILE]) {
      const page = await open({ viewport, gated: true });
      for (const path of ['/', '/trips', '/trips/spanish-offseason', '/hosts/katie', '/about', '/private-groups', '/#/start']) {
        await visit(page, path);
        assert.equal(await page.locator('#cs-gate').count(), 0, `${path}: no code screen`);
        assert.equal(await page.locator('#main').isVisible(), true);
        assert.equal(await page.locator('a[href="/invite"], a[href="#/invite"], a[href="/#/invite"]').count(), 0, `${path}: no invitation link`);
        assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /I have an invitation|Enter invitation|Enter (invite )?code/i, path);
      }
      await visit(page, '/spain');
      await page.waitForSelector('#cs-popup');
      assert.deepEqual(page.errors(), []);
      await page.close2();
    }
  });

  test('the sitemap lists the six indexable paths and /privacy', async () => {
    const res = await http(srv.base, '/sitemap.xml');
    assert.equal(res.status, 200);
    const locs = [...res.text.matchAll(/<loc>https:\/\/courtsidetravel\.co([^<]*)<\/loc>/g)].map((m) => m[1]);
    assert.deepEqual(locs, ['/', '/trips', '/trips/spanish-offseason', '/hosts/katie', '/about', '/apply', '/privacy', '/private-groups']);
  });

  test('old /#/trip-style links land on the new path (the address is replaced, not pushed)', async () => {
    const page = await open();
    const map = [['#/trip', '/trips/spanish-offseason'], ['#/trips', '/trips'], ['#/host', '/hosts/katie'], ['#/about', '/about'], ['#/apply', '/apply'], ['#/', '/']];
    for (const [hash, target] of map) {
      await page.goto('about:blank');
      await visit(page, `/${hash}`);
      await pathIs(page, target);
      assert.equal(await page.title(), PAGES.find((p) => p.path === target)?.title || HOME_TITLE, hash);
      await page.goBack();
      assert.equal(await page.evaluate(() => location.href), 'about:blank', `${hash}: the old address is not left in history`);
    }
    // In-page: an old hash link clicked inside the SPA moves to the path as well.
    await visit(page, '/');
    await page.evaluate(() => { location.hash = '/trip'; });
    await pathIs(page, '/trips/spanish-offseason');
    await textShows(page, 'Request your place');
    assert.deepEqual(page.errors(), []);
    await page.close2();
  });

  test('navigation: links stay in the page, back/forward and a refresh on a deep path work, private flows keep hash routes', async () => {
    const page = await open();
    await visit(page, '/');
    await page.evaluate(() => { window.__sameDocument = true; });
    await page.click('header a[href="/trips"]');
    await pathIs(page, '/trips');
    await textShows(page, 'Where tennis');
    await page.click('#main a[href="/trips/spanish-offseason"]');
    await pathIs(page, '/trips/spanish-offseason');
    await textShows(page, 'Request your place');
    assert.equal(await page.title(), PAGES.find((p) => p.route === 'trip').title);
    await page.click('#main a.hostinline');
    await pathIs(page, '/hosts/katie');
    await textShows(page, 'Katie Dellich.');
    assert.equal(await page.evaluate(() => window.__sameDocument), true, 'no full page load so far');

    await page.goBack();
    await pathIs(page, '/trips/spanish-offseason');
    await textShows(page, 'Your Sunday–Saturday rhythm.');
    await page.goBack();
    await pathIs(page, '/trips');
    await textShows(page, 'Where tennis');
    await page.goForward();
    await pathIs(page, '/trips/spanish-offseason');
    await textShows(page, 'Your Sunday–Saturday rhythm.');

    await page.reload();
    await rendered(page);
    await textShows(page, 'Your Sunday–Saturday rhythm.');
    assert.equal(await page.title(), PAGES.find((p) => p.route === 'trip').title);

    // Into the request form (soft launch: one screen at the hash route /#/start).
    await page.evaluate(() => { window.__sameDocument = true; });
    await page.click('#main a[href="#/start"]');
    await hashIs(page, '#/start');
    await textShows(page, 'Request your place.');
    await page.waitForSelector('#main input[name=kind]');
    assert.equal(await page.evaluate(() => window.__sameDocument), true);
    await page.goBack();
    await pathIs(page, '/trips/spanish-offseason');
    await textShows(page, 'Your Sunday–Saturday rhythm.');

    // The breadcrumb and the footer.
    await page.click('#main .breadcrumb a[href="/trips"]');
    await pathIs(page, '/trips');
    await page.click('footer a[href="/about"]');
    await pathIs(page, '/about');
    await textShows(page, 'Travel with');
    await page.click('footer a[href="/privacy"]');
    await page.waitForURL(`${srv.base}/privacy`);
    assert.match(await page.locator('main h1').textContent(), /Privacy notice/);
    assert.equal(await page.evaluate(() => window.__sameDocument), undefined, '/privacy is its own page');
    assert.deepEqual(page.errors(), []);
    assert.deepEqual(page.external(), []);
    await page.close2();
  });

  test('soft launch: the one-screen request writes one Soft Launch row (each choice), sends the emails and thanks the guest', async () => {
    const page = await open();
    await visit(page, '/trips/spanish-offseason');
    assert.match(await mainText(page), /\$3,500 per player for the tennis experience, paid to Courtside\. Lodging and travel are booked separately through Fora, about \$1,500 per guest\./);
    assert.match(await mainText(page), /Soft launch · January 10 – March 6, 2027\. Weeks are forming\./);
    await page.click('#main a[href="#/start"]');
    await hashIs(page, '#/start');
    await page.click('#main button[type=submit]');
    await textShows(page, 'Choose “Join a week”');
    await page.check('#main input[name=kind][value="Join a week"]');
    await page.fill('#main input[name=name]', 'Path Tester');
    await page.fill('#main input[name=email]', 'path.tester@example.com');
    await page.fill('#main input[name=timing]', 'late January');
    await page.check('#main input[name=consent]');
    await page.click('#main button[type=submit]');
    await hashIs(page, '#/thanks');
    await textShows(page, 'Katie will reach out personally within a day or two.');
    assert.equal(await page.locator('#main a.btn[href="/trips/spanish-offseason"]').count(), 1);
    await page.close2();

    const ig = await open({ viewport: MOBILE, gated: true });
    await visit(ig, '/spain');
    await ig.click('.cs-actions a[href="/trips/spanish-offseason"]');
    await pathIs(ig, '/trips/spanish-offseason');
    await ig.click('#main a[href="#/start"]');
    await ig.check('#main input[name=kind][value="Whole week"]');
    await ig.fill('#main input[name=name]', 'Group Tester');
    await ig.fill('#main input[name=email]', 'group.tester@example.com');
    await ig.check('#main input[name=consent]');
    await ig.click('#main button[type=submit]');
    await hashIs(ig, '#/thanks');

    const data = readMock();
    assert.equal((data.requests || []).length, 0, 'nothing in the old Requests tab');
    assert.equal((data.groups || []).length, 0, 'nothing in the old Groups tab');
    assert.equal(data.soft_launch.length, 2);
    const [a, b] = data.soft_launch;
    assert.deepEqual([a['Full name'], a.Email, a['Join or Whole week'], a['Preferred timing'], a.Consent, a.Source, a.Status], ['Path Tester', 'path.tester@example.com', 'Join a week', 'late January', 'Yes', 'site', '']);
    assert.deepEqual([b['Join or Whole week'], b.Source], ['Whole week', 'instagram /spain']);
    assert.match(a['Timestamp (PT)'], /^\d{4}-\d{2}-\d{2} \d{1,2}:\d{2} (AM|PM)$/);
    const sentLog = await sentEmails();
    const team = sentLog.filter((m) => /Soft launch request/.test(m.subject));
    assert.equal(team.length, 2, 'one team email per request');
    assert.equal(sentLog.filter((m) => m.subject === 'Your Spanish Offseason request is in').length, 2, 'one guest confirmation per request');
    assert.deepEqual(ig.errors(), []);
    await ig.close2();
  });

  test('soft launch: /spain skips the gate, shows the pop-up (X, outside tap, Escape), and the buttons lead to Katie and Spain', async () => {
    for (const viewport of [DESKTOP, MOBILE]) {
      const page = await open({ viewport, gated: true });
      await visit(page, '/spain');
      assert.equal(await page.locator('#cs-gate').count(), 0, '/spain skips the gate');
      await page.waitForSelector('#cs-popup');
      const pop = (await page.locator('#cs-popup').innerText()).replace(/\s+/g, ' ');
      assert.match(pop, /Katie’s back\./);
      assert.match(pop, /And Courtside starts in Spain: six nights on the Costa Blanca with Katie\. Clay mornings, long lunches and good people\./);
      assert.match(pop, /Spain · January 10 – March 6, 2027/i);
      assert.equal(await page.locator('#cs-popup h1 em').innerText(), 'back.');
      assert.equal(await page.locator('#cs-popup form, #cs-popup input').count(), 0, 'no form in the pop-up');
      await page.click('#cs-popup .cs-close');
      assert.equal(await page.locator('#cs-popup').count(), 0, 'X closes it');
      await visit(page, '/spain');
      await page.waitForSelector('#cs-popup');
      await page.mouse.click(5, 5);
      assert.equal(await page.locator('#cs-popup').count(), 0, 'a tap outside closes it');
      await visit(page, '/spain');
      await page.waitForSelector('#cs-popup');
      await page.keyboard.press('Escape');
      assert.equal(await page.locator('#cs-popup').count(), 0, 'Escape closes it');
      await visit(page, '/spain');
      await page.click('#cs-popup a.cs-btn');
      await pathIs(page, '/hosts/katie');
      assert.equal(await page.locator('#cs-popup').count(), 0);
      assert.equal(await page.locator('#cs-gate').count(), 0, 'the rest of the site stays open after /spain');
      assert.equal(await page.locator('#main .host-end a.btn[href="/trips/spanish-offseason"]').count(), 1, 'Meet Katie ends with a button to Spain');
      await visit(page, '/spain');
      await page.click('#cs-popup a.cs-outline');
      await pathIs(page, '/trips/spanish-offseason');
      await textShows(page, 'Your Sunday–Saturday rhythm.');
      assert.deepEqual(page.errors(), []);
      await page.close2();
    }
  });

  test('nov 24: three-item nav, no "Powered by", the timing placeholder, and a Private groups request lands in its own tab', async () => {
    for (const viewport of [DESKTOP, MOBILE]) {
      const page = await open({ viewport });
      for (const path of ['/', '/trips', '/trips/spanish-offseason', '/hosts/katie', '/about', '/private-groups', '/privacy']) {
        await page.goto(path);
        assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /powered by/i, `${path} has no Powered by`);
        const nav = await page.locator('header nav a').allTextContents();
        if (path !== '/privacy' || nav.length) assert.deepEqual(nav.map((t) => t.trim()), ['Explore trips', 'Meet Katie', 'Private groups'], `${path} nav`);
      }
      await page.goto('/');
      assert.deepEqual((await page.locator('#mobilenav a').allTextContents()).map((t) => t.trim()), ['Explore trips', 'Meet Katie', 'Private groups']);
      assert.equal(await page.locator('header a[href="/apply"], header a[href="/invite"], #mobilenav a[href="/apply"], footer a[href="/apply"]').count(), 0, 'no Host with us / Enter invitation links in the shell');
      await page.goto('/#/start');
      assert.equal(await page.locator('#main input[name=timing]').getAttribute('placeholder'), 'Soft launch · January 10 – March 6, 2027');
      assert.equal(await page.locator('#main input[name=timing]').getAttribute('required'), null, 'timing stays optional');
      await page.close2();
    }
    const nf = await http(srv.base, '/nope');
    assert.doesNotMatch(nf.text, /powered by/i, '404 has no Powered by');

    const page = await open({ viewport: MOBILE });
    await visit(page, '/');
    await page.click('#navtoggle');
    await page.click('#mobilenav a[href="/private-groups"]');
    await pathIs(page, '/private-groups');
    await textShows(page, 'BUILD YOUR OWN TENNIS CAMP');
    assert.match(await page.locator('#main .hero h1').innerText(), /Your dream tennis\s+escape starts here!/);
    await textShows(page, 'Hosted by Katie Dellich | Courtside Travel Co.');
    assert.doesNotMatch(await mainText(page), /Approximately 2 minutes|No commitment required/);
    assert.equal(await page.locator('#main input[name=name]').count(), 0, 'the form is on its own page');
    await page.click('#main .hero a.btn');
    await page.waitForFunction(() => location.hash === '#/build-your-camp');
    await textShows(page, 'Build your own tennis camp.');
    await textShows(page, 'STEP 1 OF 3');
    await page.click('#main button[type=submit]');
    await textShows(page, 'Add your name and email so Katie can reach you.');
    await page.fill('#main input[name=name]', 'Punta Tester');
    await page.fill('#main input[name=email]', 'punta.tester@example.com');
    await page.fill('#main input[name=phone]', '+1 415 555 0199');
    await page.fill('#main input[name=where]', 'Punta Mita');
    await page.fill('#main input[name=when]', 'March next year');
    await page.click('#main button[type=submit]:has-text("Continue")');
    await textShows(page, 'STEP 2 OF 3');
    let rows = readMock().private_groups;
    assert.equal(rows.length, 1, 'step 1 creates the row');
    assert.deepEqual([rows[0].Stage, rows[0]['Your name'], rows[0]['1. Where'], rows[0]['3. Tennis players']], ['Started', 'Punta Tester', 'Punta Mita', '']);
    const id = rows[0]['Request ID'];
    assert.match(id, /^PG-[0-9A-Z]{8}$/);
    await page.click('label:has(input[value="5–7 players"])');
    await page.click('label:has(input[value="3 days"])');
    await page.click('label:has(input[value="Mixed levels"])');
    await page.click('label:has(input[value="Doubles strategy"])');
    await page.click('label:has(input[value="Live-ball drills"])');
    await page.click(`label:has(input[value="I'll arrange my own"])`);
    await page.click('#main button[type=submit]:has-text("Confirm my trip")');
    await textShows(page, 'STEP 3 OF 3');
    rows = readMock().private_groups;
    assert.equal(rows.length, 1, 'step 2 updates the same row');
    assert.deepEqual([rows[0].Stage, rows[0]['6. Focus']], ['Trip details', 'Doubles strategy, Live-ball drills']);
    assert.equal((await sentEmails()).filter((m) => /Private group request/.test(m.subject)).length, 0, 'no team email before the end');
    await page.click('#main button.back');
    await textShows(page, 'STEP 2 OF 3');
    assert.equal(await page.locator('input[value="5–7 players"]').isChecked(), true, 'Back keeps the answers');
    await page.click('#main button[type=submit]:has-text("Confirm my trip")');
    await page.fill('#main textarea[name=notes]', 'Eight of us');
    await page.click('#main button[type=submit]:has-text("Exciting things ahead")');
    await page.waitForSelector('.pg-thanks');
    assert.equal(await page.evaluate(() => location.hash), '#/build-your-camp', 'the thank-you is on the same page');
    await textShows(page, 'Katie will reach out personally within a day or two.');
    const data = readMock();
    assert.equal((data.requests || []).length, 0);
    assert.equal((data.soft_launch || []).length, 0);
    assert.equal(data.private_groups.length, 1);
    const r = data.private_groups[0];
    assert.deepEqual(
      [r['Request ID'], r.Stage, r['Your name'], r.Email, r.Phone, r['1. Where'], r['2. When'], r['3. Tennis players'], r['4. Days of tennis'], r['5. Group level'], r['6. Focus'], r['7. Accommodations'], r['8. Anything else'], r.Source],
      [id, 'Complete', 'Punta Tester', 'punta.tester@example.com', '+1 415 555 0199', 'Punta Mita', 'March next year', '5–7 players', '3 days', 'Mixed levels', 'Doubles strategy, Live-ball drills', "I'll arrange my own", 'Eight of us', 'site'],
    );
    const mail = (await sentEmails()).filter((m) => /Private group request/.test(m.subject));
    assert.equal(mail.length, 1);
    assert.deepEqual(page.errors(), []);
    await page.close2();
  });

  test('analytics: the banner waits for the /spain pop-up; pop-up clicks and private-group steps are sent as events', async () => {
    const page = await open({ viewport: MOBILE, gaId: FAKE_ID, gated: true });
    await visit(page, '/spain');
    await page.waitForSelector('#cs-popup');
    assert.equal(await bannerVisible(page), false, 'no banner under the pop-up');
    await page.click('#cs-popup .cs-close');
    await page.waitForFunction(() => { const b = document.getElementById('cs-consent'); return b && !b.hidden; });
    await page.click('#cs-consent [data-consent=granted]');
    await page.waitForFunction(() => window.__gtagStub === 1);
    await visit(page, '/spain');
    await page.waitForSelector('#cs-popup');
    assert.equal(await bannerVisible(page), false, 'decided: no banner');
    await page.click('#cs-popup a.cs-btn');
    await pathIs(page, '/hosts/katie');
    const events = async () => (await dataLayer(page)).filter((a) => a[0] === 'event').map((a) => [a[1], a[2]]);
    let ev = await events();
    assert.ok(ev.some(([n, p]) => n === 'popup_view' && p.popup === 'katies_back'));
    assert.ok(ev.some(([n, p]) => n === 'popup_click' && p.link === 'meet_katie'));
    await page.route('**/api/private-groups', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"ok":true,"requestId":"PG-AAAAAAAA"}' }));
    await visit(page, '/#/build-your-camp');
    await page.fill('#main input[name=name]', 'GA Tester');
    await page.fill('#main input[name=email]', 'ga.tester@example.com');
    await page.click('#main button[type=submit]:has-text("Continue")');
    await textShows(page, 'STEP 2 OF 3');
    await page.click('#main button[type=submit]:has-text("Confirm my trip")');
    await textShows(page, 'STEP 3 OF 3');
    await page.click('#main button[type=submit]:has-text("Exciting things ahead")');
    await page.waitForSelector('.pg-thanks');
    ev = await events();
    assert.deepEqual(ev.filter(([n]) => n === 'private_group_step').map(([, p]) => `${p.step_number}:${p.step_name}`), ['1:contact', '2:trip_details', '3:complete']);
    assert.ok(ev.some(([n, p]) => n === 'generate_lead' && p.lead_type === 'private_group_request'));
    assert.doesNotMatch(JSON.stringify(ev), /ga\.tester|GA Tester|PG-/, 'no personal data or ids in events');
    assert.deepEqual(page.errors(), []);
    await page.close2();
  });

  test('soft launch: guests never see the group, proposal or payment screens', async () => {
    const page = await open();
    for (const hash of ['#/received', '#/group', '#/proposal', '#/payment', '#/trip-home', '#/preferences', '#/join/CSM-ABCDEFGH', '#/match-home']) {
      await page.goto(`/${hash}`);
      await pathIs(page, '/trips/spanish-offseason');
    }
    await visit(page, '/');
    assert.equal(await page.locator('a[href="/#/group"], a[href="/#/trip-home"]').count(), 0, 'no My group / My trip links');
    await page.close2();
  });

  test('the mobile menu links to the real paths and closes after navigating', async () => {
    const page = await open({ viewport: MOBILE });
    await visit(page, '/trips/spanish-offseason');
    await page.click('#navtoggle');
    assert.equal(await page.locator('#mobilenav').isVisible(), true);
    await page.click('#mobilenav a[href="/hosts/katie"]');
    await pathIs(page, '/hosts/katie');
    assert.equal(await page.locator('#mobilenav').isVisible(), false);
    assert.equal(await page.locator('#mobilenav a[href="/#/group"], #mobilenav a[href="/#/trip-home"]').count(), 0, 'soft launch: no My group / My trip');
    assert.deepEqual(page.errors(), []);
    await page.close2();
  });

  test('consent with a measurement ID: nothing loads before Allow; Allow loads gtag.js and sends clean page views', async () => {
    const page = await open({ gaId: FAKE_ID });
    await visit(page, '/trips');
    await page.waitForSelector('#cs-consent:not([hidden])');
    const banner = page.locator('#cs-consent');
    assert.equal(await banner.getAttribute('aria-label'), 'Cookie choice');
    assert.match(await banner.innerText(), /We use analytics cookies to understand how people find Courtside\. Allow them\?/);
    assert.equal(await banner.locator('a[href="/privacy"]').count(), 1);
    assert.equal(await banner.locator('button').count(), 2);
    assert.equal(await page.locator('footer #cs-cookie-settings').count(), 1);
    await page.waitForTimeout(400);
    assert.deepEqual(page.gtm(), [], 'gtag.js is not requested before Allow');
    const layer = await dataLayer(page);
    assert.deepEqual(layer[0], ['consent', 'default', { ad_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied', analytics_storage: 'denied' }]);
    assert.equal(layer.filter((a) => a[0] === 'event').length, 0, 'no events while undecided');
    assert.deepEqual((await page.context().cookies()).filter((c) => c.name.startsWith('_ga')), []);

    // Keyboard: Allow with Enter.
    await banner.locator('[data-consent=granted]').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => window.__gtagStub === 1);
    assert.equal(page.gtm().length, 1);
    assert.equal(page.gtm()[0], `https://www.googletagmanager.com/gtag/js?id=${FAKE_ID}`);
    assert.equal(await consent(page), 'granted');
    assert.equal(await bannerVisible(page), false);
    let after = await dataLayer(page);
    assert.ok(after.some((a) => a[0] === 'consent' && a[1] === 'update' && a[2].analytics_storage === 'granted'));
    assert.ok(after.some((a) => a[0] === 'config' && a[1] === FAKE_ID && a[2].send_page_view === false));
    assert.deepEqual((await pageViews(page)).map((v) => v.page_location), [`${srv.base}/trips`]);

    // SPA navigations: public paths as they are, private hash routes as the route name only.
    await page.click('#main a[href="/trips/spanish-offseason"]');
    await pathIs(page, '/trips/spanish-offseason');
    await page.evaluate(() => { location.hash = '/invite?code=GUEST1'; });
    await page.waitForFunction(() => location.pathname === '/trips/spanish-offseason' && location.hash === '');
    await page.waitForTimeout(200);
    const views = (await pageViews(page)).map((v) => v.page_location.slice(srv.base.length));
    assert.deepEqual(views.slice(0, 2), ['/trips', '/trips/spanish-offseason']);
    assert.ok(views.includes('/#/invite'), views.join(' '));
    const serialized = JSON.stringify(await dataLayer(page));
    assert.doesNotMatch(serialized, /CSM-|CSG-|GUEST1|@/, 'no ids, codes or emails reach analytics');

    // A successful waitlist sign-up sends generate_lead with no personal data.
    await visit(page, '/#/waitlist');
    await page.fill('#main input[name=email]', 'lead.tester@example.com');
    await page.check('#main input[name=consent]');
    await page.click('#main form button.btn');
    await hashIs(page, '#/waitlist-done');
    const leads = (await dataLayer(page)).filter((a) => a[0] === 'event' && a[1] === 'generate_lead');
    assert.deepEqual(leads, [['event', 'generate_lead', { lead_type: 'waitlist' }]]);
    assert.doesNotMatch(JSON.stringify(await dataLayer(page)), /lead\.tester/);

    // Next visit: gtag.js loads on load, no banner.
    await visit(page, '/about');
    await page.waitForFunction(() => window.__gtagStub === 1);
    assert.equal(await bannerVisible(page), false);
    assert.deepEqual(page.external(), []);
    assert.deepEqual(page.errors(), []);
    await page.close2();
  });

  test('consent: No thanks loads nothing and is remembered; Cookie settings reopens the banner', async () => {
    const page = await open({ gaId: FAKE_ID, viewport: MOBILE });
    await visit(page, '/');
    await page.waitForSelector('#cs-consent:not([hidden])');
    await page.click('#cs-consent [data-consent=denied]');
    assert.equal(await consent(page), 'denied');
    assert.equal(await bannerVisible(page), false);
    await page.reload();
    await rendered(page);
    await page.waitForTimeout(400);
    assert.equal(await bannerVisible(page), false, 'the choice is remembered');
    assert.deepEqual(page.gtm(), []);

    await page.click('#cs-cookie-settings');
    assert.equal(await bannerVisible(page), true);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.consent), 'granted', 'focus moves into the banner');
    await page.keyboard.press('Escape');
    assert.equal(await bannerVisible(page), false);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'cs-cookie-settings', 'focus returns to Cookie settings');
    assert.deepEqual(page.gtm(), []);

    await page.click('#cs-cookie-settings');
    await page.click('#cs-consent [data-consent=granted]');
    await page.waitForFunction(() => window.__gtagStub === 1);
    assert.equal(await consent(page), 'granted');

    // And back to No thanks: consent is withdrawn and any _ga cookie removed.
    await page.evaluate(() => { document.cookie = '_ga=GA1.1.123; path=/'; });
    await page.click('#cs-cookie-settings');
    await page.click('#cs-consent [data-consent=denied]');
    const last = (await dataLayer(page)).filter((a) => a[0] === 'consent').at(-1);
    assert.deepEqual(last, ['consent', 'update', { analytics_storage: 'denied' }]);
    assert.equal(await page.evaluate(() => document.cookie.includes('_ga=')), false);
    assert.deepEqual(page.errors(), []);
    await page.close2();
  });

  test('consent on /privacy: the banner and Cookie settings are there; Allow sends the /privacy page view', async () => {
    const page = await open({ gaId: FAKE_ID });
    await page.goto('/privacy');
    await page.waitForSelector('#cs-consent:not([hidden])');
    assert.equal(await page.locator('footer #cs-cookie-settings').count(), 1);
    assert.deepEqual(page.gtm(), []);
    await page.click('#cs-consent [data-consent=granted]');
    await page.waitForFunction(() => window.__gtagStub === 1);
    assert.deepEqual((await pageViews(page)).map((v) => v.page_location), [`${srv.base}/privacy`]);
    assert.deepEqual(page.errors(), []);
    await page.close2();
  });
});
