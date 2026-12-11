// tests/e2e/admin.test.js
// The /admin sign-in page (trip CMS, Phase 2), in a real browser against the dev server. Supabase is never
// contacted: public/cms/supabase-config.js is served with a fake project address and every request to that
// address is answered here the way Supabase Auth and PostgREST answer. What the database allows is tested in
// tests/supabase.rls.test.js; this file is about what the page shows and sends.
//
// Run: npm run test:e2e   (needs `npx playwright install chromium`)

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { NOINDEX, http, startServer, useTempMock } from './helpers.js';

let playwright = null;
try { playwright = await import('playwright'); } catch { playwright = null; }

const FAKE = 'https://cms.example.test';
const CONFIG = `window.COURTSIDE_SUPABASE = { url: '${FAKE}', anonKey: 'anon-key-for-tests-0123456789' };`;
const EMPTY_CONFIG = `window.COURTSIDE_SUPABASE = { url: '', anonKey: '' };`;
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const USERS = {
  'kasey@example.test': { id: '00000000-0000-0000-0000-00000000000a', password: 'correct horse battery', role: 'admin' },
  'katie@example.test': { id: '00000000-0000-0000-0000-00000000000b', password: 'clay court mornings', role: 'host' },
};
function sessionFor(email) {
  const u = USERS[email];
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const user = { id: u.id, aud: 'authenticated', role: 'authenticated', email, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
  return { access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: u.id, email, role: 'authenticated', exp })}.sig`, token_type: 'bearer', expires_in: 3600, expires_at: exp, refresh_token: 'refresh-token', user };
}

let srv;
let browser;
const contexts = new Set();

// configured:false serves an empty config (the CMS switched off). Returns the page and what it sent to the fake project.
async function open({ configured = true, hash = '' } = {}) {
  const context = await browser.newContext({ baseURL: srv.base, viewport: { width: 1280, height: 800 } });
  contexts.add(context);
  const calls = [];
  const state = { email: null, password: {} };
  await context.route((url) => !url.href.startsWith(srv.base), async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin !== FAKE) return route.abort();
    const body = (() => { try { return req.postDataJSON() || {}; } catch { return {}; } })();
    calls.push({ method: req.method(), path: url.pathname, query: url.search, body, apikey: req.headers().apikey || '' });
    const json = (status, data) => route.fulfill({ status, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(data) });
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' } });
    if (url.pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'password') {
      const u = USERS[body.email];
      if (!u || (state.password[body.email] || u.password) !== body.password) return json(400, { code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' });
      state.email = body.email;
      return json(200, sessionFor(body.email));
    }
    if (url.pathname === '/auth/v1/user' && req.method() === 'GET') return json(200, sessionFor(state.email || 'kasey@example.test').user);
    if (url.pathname === '/auth/v1/user' && req.method() === 'PUT') { state.password[state.email || 'kasey@example.test'] = body.password; return json(200, sessionFor(state.email || 'kasey@example.test').user); }
    if (url.pathname === '/auth/v1/recover') return json(200, {});
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204, headers: { 'access-control-allow-origin': '*' } });
    if (['/rest/v1/trips', '/rest/v1/trip_interest', '/rest/v1/private_inquiries'].includes(url.pathname)) return json(200, []);
    if (url.pathname === '/rest/v1/profiles') {
      const id = (url.searchParams.get('id') || '').replace('eq.', '');
      const [email, u] = Object.entries(USERS).find(([, v]) => v.id === id) || [];
      return json(200, u ? { role: u.role, full_name: '', email } : null);
    }
    return json(404, { message: 'not stubbed' });
  });
  await context.route('**/cms/supabase-config.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: configured ? CONFIG : EMPTY_CONFIG }));
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  await page.goto(`/admin${hash}`);
  return { page, calls, errors, context, state };
}
const visible = (page) => page.evaluate(() => [...document.querySelectorAll('.adm-card')].filter((s) => !s.hidden).map((s) => s.id));
const signIn = async (page, email, password) => {
  await page.fill('#si-email', email);
  await page.fill('#si-password', password);
  await page.click('#form-signin button[type=submit]');
};

describe('/admin (trip CMS sign-in)', { skip: playwright ? false : 'playwright is not installed' }, () => {
  before(async () => {
    useTempMock('courtside-admin-');
    srv = await startServer();
    browser = await playwright.chromium.launch();
  });
  after(async () => {
    for (const c of contexts) await c.close().catch(() => {});
    await browser?.close();
    await srv?.close();
  });

  test('is served at /admin only and is noindex; the one way in from the site is the footer’s “Dashboard” link (2026-12-11), marked nofollow', async () => {
    const res = await http(srv.base, '/admin');
    assert.equal(res.status, 200);
    assert.match(res.text, NOINDEX);
    assert.equal((await http(srv.base, '/admin.html')).status, 404);
    for (const p of ['/', '/trips', '/trips/spanish-offseason', '/hosts/katie', '/about', '/apply', '/invite', '/spain', '/private-groups', '/privacy']) {
      const body = (await http(srv.base, p)).text;
      const links = body.match(/<a\b[^>]*href="\/admin"[^>]*>[^<]*<\/a>/g) || [];
      assert.deepEqual(links, ['<a href="/admin" rel="nofollow">Dashboard</a>'], `${p}: exactly one link to /admin, in the footer`);
      assert.match(body, /<div class="footlinks"><a href="\/about">About Courtside<\/a><a href="\/privacy">Privacy<\/a><a href="\/admin" rel="nofollow">Dashboard<\/a><\/div>/, `${p}: with the other utility links`);
      assert.ok(!/<nav[\s\S]*?\/admin[\s\S]*?<\/nav>/.test(body), `${p}: not in the navigation`);
    }
    for (const p of ['/sitemap.xml', '/robots.txt', '/pages.js', '/app.js']) assert.ok(!/["'/]admin\b/.test((await http(srv.base, p)).text), `${p} does not mention /admin`);
  });

  test('the footer’s Dashboard link sits with the other utility links, in their style, and opens the sign-in', async () => {
    const context = await browser.newContext({ baseURL: srv.base, viewport: { width: 1440, height: 900 } });
    contexts.add(context);
    await context.route('**/cms/supabase-config.js', (route) => route.fulfill({ status: 200, contentType: 'text/javascript', body: CONFIG }));
    await context.route((url) => !url.href.startsWith(srv.base), (route) => route.abort());
    const page = await context.newPage();
    await page.goto('/about');
    await page.waitForSelector('.foot .footlinks a[href="/admin"]');
    const look = await page.$$eval('.foot .footlinks > *', (els) => els.map((e) => { const s = getComputedStyle(e); const r = e.getBoundingClientRect(); return { text: e.textContent, size: s.fontSize, color: s.color, top: Math.round(r.top + r.height / 2) }; }));
    assert.deepEqual(look.map((l) => l.text), ['About Courtside', 'Privacy', 'Dashboard', 'Cookie settings']);
    assert.equal(new Set(look.map((l) => `${l.size} ${l.color}`)).size, 1, 'same size and colour as the links beside it');
    assert.ok(Math.max(...look.map((l) => l.top)) - Math.min(...look.map((l) => l.top)) <= 2, 'on one line');
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    await page.click('.foot .footlinks a[href="/admin"]');
    await page.waitForSelector('#view-signin:not([hidden])');
    assert.equal(new URL(page.url()).pathname, '/admin');
    // and on a phone the footer still fits
    const phone = await browser.newContext({ baseURL: srv.base, viewport: { width: 390, height: 844 } });
    contexts.add(phone);
    await phone.route((url) => !url.href.startsWith(srv.base), (route) => route.abort());
    const pp = await phone.newPage();
    await pp.goto('/');
    await pp.waitForSelector('.foot .footlinks a[href="/admin"]');
    assert.deepEqual(await pp.$eval('.foot .footlinks a[href="/admin"]', (a) => { const r = a.getBoundingClientRect(); return { inside: r.left >= 0 && r.right <= innerWidth, noScroll: document.documentElement.scrollWidth <= innerWidth }; }), { inside: true, noScroll: true });
  });

  test('the config in the repository holds only a publishable key, and with an empty config the page says sign-in is not set up', async () => {
    const cfg = (await http(srv.base, '/cms/supabase-config.js')).text;
    assert.ok(!/service_role|sb_secret_|eyJ[A-Za-z0-9_-]{10,}/i.test(cfg), 'no secret or legacy JWT key');
    assert.match(cfg, /anonKey: '(sb_publishable_[A-Za-z0-9_-]+)?'/);
    const { page, calls, errors } = await open({ configured: false });
    await page.waitForSelector('#view-off:not([hidden])');
    assert.deepEqual(await visible(page), ['view-off']);
    assert.equal(calls.length, 0, 'nothing is sent anywhere');
    assert.equal(await page.evaluate(() => typeof window.supabase), 'undefined', 'the library is not loaded');
    assert.deepEqual(errors, []);
  });

  test('a wrong password is refused with one plain message that does not say whether the email exists', async () => {
    const { page, errors } = await open();
    await page.waitForSelector('#view-signin:not([hidden])');
    for (const [email, password] of [['kasey@example.test', 'wrong password'], ['nobody@example.test', 'whatever it is']]) {
      await signIn(page, email, password);
      await page.waitForFunction(() => document.getElementById('status').className.includes('error'));
      assert.equal(await page.textContent('#status'), 'That email and password don’t match.');
      assert.deepEqual(await visible(page), ['view-signin']);
    }
    assert.equal(await page.evaluate(() => localStorage.getItem('courtside-auth')), null, 'no session is stored');
    assert.deepEqual(errors, []);
  });

  test('an admin signs in, sees their role and the homepage link, stays signed in on reload, and logs out', async () => {
    const { page, calls, errors } = await open();
    await page.waitForSelector('#view-signin:not([hidden])');
    await signIn(page, 'kasey@example.test', 'correct horse battery');
    await page.waitForSelector('#cc:not([hidden]) .cc-top');
    assert.equal(await page.textContent('.cc-who'), 'kasey@example.test');
    assert.equal(await page.isVisible('#main'), false, 'an admin lands in the Command Center');
    assert.equal(await page.inputValue('#si-password'), '', 'the password field is cleared');
    const token = calls.find((c) => c.path === '/auth/v1/token');
    assert.equal(token.apikey, 'anon-key-for-tests-0123456789', 'only the anon key is ever sent');
    assert.ok(await page.evaluate(() => !!localStorage.getItem('courtside-auth')));
    assert.equal(await page.evaluate(() => window.courtsideAuth.hasStoredSession()), true);
    await page.reload();
    await page.waitForSelector('#cc:not([hidden]) .cc-top');
    await page.click('[data-signout]');
    await page.waitForSelector('#view-signin:not([hidden])');
    assert.equal(await page.evaluate(() => localStorage.getItem('courtside-auth')), null);
    assert.ok(calls.some((c) => c.path === '/auth/v1/logout'));
    assert.deepEqual(errors, []);
  });

  test('a host signs in but is not offered Edit Mode', async () => {
    const { page } = await open();
    await page.waitForSelector('#view-signin:not([hidden])');
    await signIn(page, 'katie@example.test', 'clay court mornings');
    await page.waitForSelector('#view-in:not([hidden])');
    assert.equal(await page.textContent('#in-role'), 'host');
    assert.equal(await page.isVisible('#in-home'), false);
    assert.match(await page.textContent('#in-note'), /host tools are on the way/);
  });

  test('forgot password: one message whether or not the address has an account, and the link returns to /admin', async () => {
    const { page, calls } = await open();
    await page.waitForSelector('#view-signin:not([hidden])');
    await page.fill('#si-email', 'nobody@example.test');
    await page.click('#to-reset');
    assert.equal(await page.inputValue('#rs-email'), 'nobody@example.test');
    await page.click('#form-reset button[type=submit]');
    await page.waitForFunction(() => document.getElementById('status').className.includes('ok'));
    assert.equal(await page.textContent('#status'), 'If that address has an account, a link is on its way.');
    const recover = calls.find((c) => c.path === '/auth/v1/recover');
    assert.equal(recover.body.email, 'nobody@example.test');
    assert.match(decodeURIComponent(recover.query), new RegExp(`redirect_to=${srv.base}/admin`));
  });

  test('an invitation link asks for a password (10+ characters, typed twice) before anything else, then signs in', async () => {
    const s = sessionFor('kasey@example.test');
    const hash = `#access_token=${s.access_token}&refresh_token=${s.refresh_token}&expires_in=3600&expires_at=${s.expires_at}&token_type=bearer&type=invite`;
    const { page, calls, errors } = await open({ hash });
    await page.waitForSelector('#view-password:not([hidden])');
    assert.equal(new URL(page.url()).hash, '', 'the token is removed from the address bar');
    await page.fill('#np-password', 'short');
    await page.fill('#np-confirm', 'short');
    await page.click('#form-password button[type=submit]');
    assert.equal(await page.textContent('#status'), 'Use at least 10 characters.');
    await page.fill('#np-password', 'a much longer password');
    await page.fill('#np-confirm', 'a much longer passw0rd');
    await page.click('#form-password button[type=submit]');
    assert.equal(await page.textContent('#status'), 'The two passwords don’t match.');
    assert.ok(!calls.some((c) => c.method === 'PUT'), 'nothing is sent until both checks pass');
    await page.fill('#np-confirm', 'a much longer password');
    await page.click('#form-password button[type=submit]');
    await page.waitForSelector('#cc:not([hidden]) .cc-top');
    assert.equal(calls.find((c) => c.method === 'PUT' && c.path === '/auth/v1/user').body.password, 'a much longer password');
    assert.deepEqual(errors, []);
  });

  test('an expired link says so and offers sign-in', async () => {
    const { page } = await open({ hash: '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired' });
    await page.waitForSelector('#view-signin:not([hidden])');
    await page.waitForFunction(() => document.getElementById('status').textContent.length > 0);
    assert.match(await page.textContent('#status'), /expired or was already used/);
  });
});
