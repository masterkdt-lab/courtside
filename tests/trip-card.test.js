// tests/trip-card.test.js — public/cms/trips.js card(): the one trip-card renderer.
// Zero drift: for the three launch trips it must write the HTML public/pages.js tripcard() wrote by hand before
// the CMS (tests/fixtures/trip-cards.before.json, captured from that function), give or take the two data-
// attributes Edit Mode uses to find a card. And nothing typed into the CMS can become markup or a script link.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BEFORE = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'fixtures', 'trip-cards.before.json'), 'utf8'));
const SRC = fs.readFileSync(path.join(ROOT, 'public', 'cms', 'trips.js'), 'utf8');

function load(config = { url: '', anonKey: '' }) {
  const window = { COURTSIDE_SUPABASE: config };
  vm.runInNewContext(SRC, { window, document: {}, setTimeout, clearTimeout, fetch: () => new Promise(() => {}), AbortController, CustomEvent: class {} });
  return window.courtsideTrips;
}
const strip = (html) => html.replace(/ data-(trip|trip-id|kind)="[^"]*"/g, '');

test('the three launch cards are written exactly as before the CMS', () => {
  const T = load();
  const [spain, mallorca, charleston] = T.list();
  assert.equal(strip(T.card(spain)), BEFORE.spain);
  assert.equal(strip(T.card(mallorca)), BEFORE.mallorca);
  assert.equal(strip(T.card(charleston)), BEFORE.charleston);
  assert.equal(strip(T.grid()), `<div class="grid" data-trips>${BEFORE.spain}${BEFORE.mallorca}${BEFORE.charleston}</div>`);
  assert.equal(strip(T.hostCard('spanish-offseason')).replace(/^<div[^>]*>|<\/div>$/g, ''), BEFORE.spain);
});

test('the built-in copy matches supabase/seed.sql word for word', () => {
  const seed = fs.readFileSync(path.join(ROOT, 'supabase', 'seed.sql'), 'utf8');
  for (const t of load().FALLBACK) {
    for (const key of ['slug', 'title', 'location', 'badge', 'footer_note', 'cta_label', 'inquiry_url', 'image_url', 'image_alt']) assert.ok(seed.includes(`'${t[key]}'`), `${t.slug}.${key}`);
    for (const line of t.description.split('\n')) assert.ok(seed.includes(line), `${t.slug} description`);
  }
});

test('text from the CMS is escaped; a new line becomes <br>', () => {
  const html = load().card({ slug: 'x', title: '<img src=x onerror=alert(1)>', location: '"><script>', description: 'one & two\n<b>three</b>', badge: '<i>', footer_note: "it's", cta_label: 'Go >', inquiry_url: '#/waitlist', image_url: '/assets/a.jpg', image_alt: '" onload="x' });
  assert.ok(!/<script|<img src=x|<b>|<i>|onload="x"/.test(html));
  assert.match(html, /<h3>&lt;img src=x onerror=alert\(1\)&gt;<\/h3>/);
  assert.match(html, /one &amp; two<br>&lt;b&gt;three&lt;\/b&gt;/);
  assert.match(html, /alt="&quot; onload=&quot;x"/);
});

test('an unsafe link falls back to the waitlist and an unsafe image is dropped; blob: images only in the preview', () => {
  const T = load();
  const base = { slug: 'x', title: 't', image_url: '/assets/a.jpg' };
  for (const bad of ['javascript:alert(1)', 'http://plain.example', '//evil.example', 'data:text/html,x', '/a" onclick="x', '']) {
    assert.match(T.card({ ...base, inquiry_url: bad }), /<a href="#\/waitlist">/, bad);
    assert.match(T.card({ ...base, inquiry_url: bad, whole_card_link: true }), /<article[^>]*><a href="#\/waitlist">/, bad);
  }
  for (const ok of ['/', '/trips/spanish-offseason', '#/waitlist', 'https://example.com/a?b=c']) assert.ok(T.card({ ...base, inquiry_url: ok }).includes(`href="${ok}"`), ok);
  for (const bad of ['javascript:alert(1)', 'http://x.example/a.jpg', 'blob:http://x/1', 'x.jpg']) assert.ok(!T.card({ ...base, image_url: bad }).includes('<img'), bad);
  assert.ok(T.card({ ...base, image_url: 'blob:http://x/1' }, { preview: true }).includes('<img src="blob:http://x/1"'));
  assert.ok(T.card({ ...base, image_url: 'https://p.supabase.co/storage/v1/object/public/trip-images/a.jpg' }).includes('<img src="https://p.supabase.co/'));
});

test('with an empty config the CMS is off: built-in cards, shown at once, nothing fetched', () => {
  let fetched = 0;
  const window = { COURTSIDE_SUPABASE: { url: '', anonKey: '' } };
  vm.runInNewContext(SRC, { window, document: {}, setTimeout, clearTimeout, fetch: () => { fetched++; return new Promise(() => {}); }, AbortController, CustomEvent: class {} });
  assert.equal(window.courtsideTrips.on, false);
  assert.equal(fetched, 0);
  assert.ok(!window.courtsideTrips.grid().includes('data-trips-pending'));
});

test('row(): live trips, then the permanent private-trip card, then Coming Soon; grid() keeps database order and has no private card', () => {
  const T = load();
  const html = strip(T.row());
  assert.ok(html.includes(`${BEFORE.spain}<article class="card" data-trip-fixed><a href="/private-groups">`), 'Spain (live) first, then the private card');
  assert.ok(html.endsWith(`</a></article>${BEFORE.mallorca}${BEFORE.charleston}</div></div>`), 'then the Coming Soon cards, in their own order');
  assert.match(html, /<img src="\/assets\/private-trip\.jpg" alt="[^"]+"><span class="tag image-tag">BESPOKE<\/span>/);
  assert.match(html, /<div class="eyebrow">ANYWHERE YOU WANT<\/div><h3>Make your own private trip<\/h3><p class="muted">Have a group and a destination in mind\? Tell us where and when—we’ll handle the courts, the pro, and the stay\.<\/p>/);
  assert.match(html, /<span>Private groups<\/span><span>Start a trip ↗<\/span>/);
  assert.ok(!/<button/.test(html), 'no arrows over the cards');
  assert.match(T.rowControls(), /^<div class="trip-arrows" hidden><button[^>]*class="trip-prev"[^>]*aria-label="Previous trips" disabled>.*<button[^>]*class="trip-next"[^>]*aria-label="More trips">/);
  assert.ok(!T.grid().includes('private-trip'));
  assert.equal(strip(T.grid()), `<div class="grid" data-trips>${BEFORE.spain}${BEFORE.mallorca}${BEFORE.charleston}</div>`);
  assert.ok(fs.existsSync(path.join(ROOT, 'public', 'assets', 'private-trip.jpg')));
});

test('card(): data-kind is "live" when the whole card is the link and "soon" otherwise', () => {
  const T = load();
  const kinds = [...T.list()].map((t) => (T.card(t).match(/data-kind="(\w+)"/) || [])[1]);
  assert.deepEqual(kinds, ['live', 'soon', 'soon']);
});
