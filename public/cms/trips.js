// public/cms/trips.js — the trip cards: one renderer and one list, for every page that shows them.
//
//   courtsideTrips.card(trip, opts)   the card's HTML. The ONLY place a trip card is written: the home page,
//                                     /trips, Katie's page and the Edit Mode preview all call it, so the preview
//                                     is the published card. Markup and classes are the ones public/pages.js
//                                     tripcard() wrote by hand before the CMS; the crop comes from the same CSS
//                                     (.card-image height + img object-fit:cover + object-position center 35%).
//   courtsideTrips.list()             the trips to show now, in order (never empty unless the database says so).
//   courtsideTrips.grid()             '<div class="grid" data-trips>…cards…</div>' for a page template.
//   courtsideTrips.hostCard(slug)     one card in Katie's page wrapper (empty when that trip is gone).
//   courtsideTrips.refresh()          re-read from Supabase and repaint every grid on the page.
//
// Where the list comes from, in order: the last good answer from Supabase kept in this browser → the copy built
// in below (the three cards the site launched with). Supabase is then asked once per page load with a plain
// fetch and the public key (no library); if the answer differs the grids are repainted in place. A first-time
// visitor's cards stay invisible (their space reserved) until Supabase answers or 1.5 s pass, so nobody watches a
// built-in card turn into a different one. If Supabase is slow, down or paused, the page still has its cards.
(function () {
  'use strict';
  var cfg = window.COURTSIDE_SUPABASE || {};
  var URL_BASE = String(cfg.url || '').replace(/\/+$/, '');
  var KEY = String(cfg.anonKey || '');
  var ON = /^https:\/\//.test(URL_BASE) && KEY.length > 20;
  var CACHE_KEY = 'courtside-trips-v1';
  var COLUMNS = 'id,slug,title,location,description,badge,footer_note,cta_label,inquiry_url,whole_card_link,image_url,image_path,image_alt,host_name,status,display_order';
  var FIRST_PAINT_WAIT_MS = 1500;
  var FETCH_TIMEOUT_MS = 6000;

  // The cards the site launched with (supabase/seed.sql holds the same three rows).
  var FALLBACK = [
    { id: 'seed-spain', slug: 'spanish-offseason', title: 'The Spanish Offseason', location: 'COSTA BLANCA, SPAIN', description: 'Six nights. Real clay courts. Long lunches.\nA week with the people you love to play with.', badge: 'HOSTED BY KATIE', footer_note: 'Soft launch · January 10 – March 6, 2027. Weeks are forming.', cta_label: 'Explore the week ↗', inquiry_url: '/trips/spanish-offseason', whole_card_link: true, image_url: '/assets/katie.jpg', image_path: null, image_alt: 'Katie celebrating on a clay court in Spain', host_name: 'Katie', status: 'published', display_order: 10 },
    { id: 'seed-mallorca', slug: 'mallorca', title: 'A little more Mallorca', location: 'THE MEDITERRANEAN', description: 'A future Courtside experience.\nHosts, dates and details coming soon.', badge: 'COMING SOON', footer_note: 'Register your interest', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist', whole_card_link: false, image_url: '/assets/mallorca.jpg', image_path: null, image_alt: 'Coastal landscape in Mallorca', host_name: null, status: 'published', display_order: 20 },
    { id: 'seed-charleston', slug: 'charleston', title: 'Courtside in Charleston', location: 'SOUTH CAROLINA', description: 'A future Courtside experience.\nHosts, dates and details coming soon.', badge: 'COMING SOON', footer_note: 'Register your interest', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist', whole_card_link: false, image_url: '/assets/charleston.jpg', image_path: null, image_alt: 'Moss-draped trees in Charleston', host_name: null, status: 'published', display_order: 30 },
  ];

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }
  // Text with line breaks: escaped, then each newline becomes <br> (at most three lines).
  function lines(s) { return String(s == null ? '' : s).split(/\r?\n/).slice(0, 3).map(esc).join('<br>'); }
  // The same rules the database enforces (supabase/migrations): a path on this site, a hash route or https.
  function safeLink(u) { u = String(u == null ? '' : u); return /^(\/($|[^\/\\])|#\/|https:\/\/)/.test(u) && !/[\s"'<>]/.test(u) ? u : '#/waitlist'; }
  function safeImage(u, allowBlob) { u = String(u == null ? '' : u); if (allowBlob && /^blob:/.test(u)) return u; return /^(\/assets\/|https:\/\/)/.test(u) && !/[\s"'<>]/.test(u) ? u : ''; }

  // opts.preview: the Edit Mode preview (a local blob: image is allowed, and links do nothing).
  function card(trip, opts) {
    opts = opts || {};
    var t = trip || {};
    var src = safeImage(t.image_url, !!opts.preview);
    var href = esc(safeLink(t.inquiry_url));
    var image = '<div class="card-image">' + (src ? '<img src="' + esc(src) + '" alt="' + esc(t.image_alt) + '">' : '') +
      (t.badge ? '<span class="tag image-tag">' + esc(t.badge) + '</span>' : '') + '</div>';
    var top = '<div class="eyebrow">' + esc(t.location) + '</div><h3>' + esc(t.title) + '</h3><p class="muted">' + lines(t.description) + '</p>';
    var attrs = ' data-trip="' + esc(t.slug) + '"' + (t.id ? ' data-trip-id="' + esc(t.id) + '"' : '');
    if (t.whole_card_link) {
      return '<article class="card"' + attrs + '><a href="' + href + '">' + image + '<div class="cardbody">' + top +
        '<div class="cardfoot"><span>' + esc(t.footer_note) + '</span><span>' + esc(t.cta_label) + '</span></div></div></a></article>';
    }
    return '<article class="card"' + attrs + '>' + image + '<div class="cardbody">' + top +
      '<div class="cardfoot"><span>' + esc(t.footer_note) + '</span><a href="' + href + '">' + esc(t.cta_label) + '</a></div></div></article>';
  }

  function readCache() {
    try {
      var c = JSON.parse(window.localStorage.getItem(CACHE_KEY) || 'null');
      return c && Array.isArray(c.trips) ? c.trips : null;
    } catch (e) { return null; }
  }
  function writeCache(trips) {
    try { window.localStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), trips: trips })); } catch (e) { /* private mode */ }
  }

  var cached = ON ? readCache() : null;
  var trips = cached || FALLBACK;
  var settled = !ON || !!cached; // false: a first visit, still waiting for the first answer

  function list() { return trips.slice(); }
  function find(slug) { for (var i = 0; i < trips.length; i++) if (trips[i].slug === slug) return trips[i]; return null; }
  function cards() { return trips.map(function (t) { return card(t); }).join(''); }
  function grid() { return '<div class="grid" data-trips' + (settled ? '' : ' data-trips-pending') + '>' + cards() + '</div>'; }
  function hostCard(slug) {
    var t = find(slug);
    return '<div data-trip-host="' + esc(slug) + '"' + (settled ? '' : ' data-trips-pending') + ' style="max-width:390px;margin-top:30px">' + (t ? card(t) : '') + '</div>';
  }

  // Repaint what is on the page now, without re-rendering the page around it (forms and pop-ups stay as they are).
  function paint() {
    var i;
    var grids = document.querySelectorAll('[data-trips]');
    for (i = 0; i < grids.length; i++) {
      grids[i].innerHTML = cards();
      grids[i].removeAttribute('data-trips-pending');
      var section = grids[i].closest('[data-trips-section]');
      if (section) section.hidden = trips.length === 0 && !document.body.classList.contains('cms-edit');
    }
    var hosts = document.querySelectorAll('[data-trip-host]');
    for (i = 0; i < hosts.length; i++) {
      var t = find(hosts[i].getAttribute('data-trip-host'));
      hosts[i].innerHTML = t ? card(t) : '';
      hosts[i].removeAttribute('data-trips-pending');
      var hs = hosts[i].closest('section');
      if (hs) hs.hidden = !t;
    }
    document.dispatchEvent(new CustomEvent('courtside:trips', { detail: { trips: list() } }));
  }
  function settle() { if (!settled) { settled = true; paint(); } }
  function set(next) {
    var changed = JSON.stringify(next) !== JSON.stringify(trips);
    trips = next;
    writeCache(next);
    if (changed || !settled) { settled = true; paint(); }
  }

  function refresh() {
    if (!ON) return Promise.resolve(list());
    var ctl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctl) ctl.abort(); }, FETCH_TIMEOUT_MS);
    return fetch(URL_BASE + '/rest/v1/trips?select=' + COLUMNS + '&status=eq.published&order=display_order.asc,created_at.asc', {
      headers: { apikey: KEY, authorization: 'Bearer ' + KEY, accept: 'application/json' },
      signal: ctl ? ctl.signal : undefined,
      cache: 'no-store',
    }).then(function (res) {
      if (!res.ok) throw new Error('trips ' + res.status);
      return res.json();
    }).then(function (rows) {
      if (!Array.isArray(rows)) throw new Error('trips: not a list');
      set(rows);
      return list();
    }).catch(function () { settle(); return list(); }).then(function (out) { clearTimeout(timer); return out; });
  }

  window.courtsideTrips = { on: ON, card: card, list: list, find: find, grid: grid, hostCard: hostCard, refresh: refresh, paint: paint, FALLBACK: FALLBACK, COLUMNS: COLUMNS, safeLink: safeLink };

  if (ON) {
    setTimeout(settle, FIRST_PAINT_WAIT_MS);
    refresh();
    // Edit Mode is fetched only by a browser that already holds a sign-in (set on /admin).
    if (window.courtsideAuth && window.courtsideAuth.hasStoredSession()) {
      var css = document.createElement('link'); css.rel = 'stylesheet'; css.href = '/cms/edit-mode.css'; document.head.appendChild(css);
      var js = document.createElement('script'); js.src = '/cms/edit-mode.js'; js.defer = true; document.head.appendChild(js);
    }
  }
})();
