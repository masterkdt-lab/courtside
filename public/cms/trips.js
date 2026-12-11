// public/cms/trips.js — the trip cards: one renderer and one list, for every page that shows them.
//
//   courtsideTrips.card(trip, opts)   the card's HTML. The ONLY place a trip card is written: the home page,
//                                     /trips, Katie's page and the Edit Mode preview all call it, so the preview
//                                     is the published card. Markup and classes are the ones public/pages.js
//                                     tripcard() wrote by hand before the CMS; the crop comes from the same CSS
//                                     (.card-image height + img object-fit:cover + object-position center 35%).
//   courtsideTrips.list()             the trips to show now, in order (never empty unless the database says so).
//   courtsideTrips.grid()             '<div class="grid" data-trips>…cards…</div>' for a page template.
//   courtsideTrips.row()              the homepage's single sideways-scrolling row: the same cards at the same width,
//                                     ordered live trips → the "Make your own private trip" card → Coming Soon.
//   courtsideTrips.rowControls()      the ← → buttons for that row, for the section header.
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
  var COLUMNS = 'id,slug,title,location,description,badge,footer_note,cta_label,inquiry_url,whole_card_link,image_url,image_path,image_alt,host_name,status,display_order,stage,page_kind,dates_text';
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

  // A trip's stage (teaser / in_progress / live / archived) decides how its card behaves. The database keeps
  // whole_card_link in step with it, which is also what the built-in copy carries.
  function isLive(t) { return t.stage ? t.stage === 'live' : !!t.whole_card_link; }

  // opts.preview: the Edit Mode preview (a local blob: image is allowed, and links do nothing).
  function card(trip, opts) {
    opts = opts || {};
    var t = trip || {};
    var src = safeImage(t.image_url, !!opts.preview);
    var href = esc(safeLink(t.inquiry_url));
    // Nothing sits on the photo. The trip's status or host (its badge) reads in the small line above the title,
    // after the place: "COSTA BLANCA, SPAIN · HOSTED BY KATIE", "THE MEDITERRANEAN · COMING SOON".
    var image = '<div class="card-image">' + (src ? '<img src="' + esc(src) + '" alt="' + esc(t.image_alt) + '">' : '') + '</div>';
    var eyebrow = t.eyebrow != null ? String(t.eyebrow) : [t.location, t.badge].filter(function (x) { return String(x == null ? '' : x).trim() !== ''; }).join(' · ');
    var top = '<div class="eyebrow">' + esc(eyebrow) + '</div><h3>' + esc(t.title) + '</h3><p class="muted">' + lines(t.description) + '</p>';
    // data-kind drives the look (public/v2.css): "live" = a trip you can act on now (the whole card is its link),
    // "soon" = a Coming Soon teaser (softer photo, opens the interest form instead of navigating).
    var attrs = ' data-trip="' + esc(t.slug) + '"' + (t.id ? ' data-trip-id="' + esc(t.id) + '"' : '') + ' data-kind="' + (isLive(t) ? 'live' : 'soon') + '"';
    if (isLive(t)) {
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
  // The "Club Courtside" card (private trips): on the homepage row for every visitor, always. Not a trip and not in
  // the database: it is the door to /private-groups. Written by card() like every other card, so it has the same
  // shape and the same crop.
  var PRIVATE_TRIP = { slug: 'private-trip', title: 'Club Courtside', eyebrow: 'BESPOKE · ANYWHERE YOU WANT', location: 'ANYWHERE YOU WANT', description: 'Exclusive off-menu weeks for those wanting a private, tailored stay. Anywhere in the world, with the tennis pro and people of your choosing.', badge: 'BESPOKE', footer_note: 'Private groups', cta_label: 'Start a trip ↗', inquiry_url: '/private-groups', whole_card_link: true, image_url: '/assets/private-trip.jpg', image_alt: 'Friends sharing a long outdoor dinner table at dusk' };
  function privateCard() { return card(PRIVATE_TRIP).replace('<article class="card"', '<article class="card" data-trip-fixed'); }
  // The homepage row's order: trips you can book now, then the private-trip card, then the Coming Soon teasers.
  // Each group keeps the database's own order (display_order).
  function rowCards() {
    var live = '', soon = '';
    for (var i = 0; i < trips.length; i++) { if (isLive(trips[i])) live += card(trips[i]); else soon += card(trips[i]); }
    return live + privateCard() + soon;
  }
  var ARROW = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
  // The ← → buttons for the section header (next to "Explore the collection").
  function rowControls() {
    return '<div class="trip-arrows" hidden><button type="button" class="trip-prev" data-trip-arrow="-1" aria-label="Previous trips" disabled>' + ARROW + '</button>' +
      '<button type="button" class="trip-next" data-trip-arrow="1" aria-label="More trips">' + ARROW + '</button></div>';
  }
  function row() {
    return '<div class="trip-row"><div class="grid trip-scroller" data-trips data-trips-row role="region" aria-label="Trips" tabindex="0"' + (settled ? '' : ' data-trips-pending') + '>' + rowCards() + '</div></div>';
  }
  // Keeps the header arrows and the edge fades in step with the row: arrows appear only when the row has more
  // than fits and fade at either end; the left fade shows only once the row has moved, the right while more remains.
  function arrows() {
    if (!document.querySelectorAll) return;
    // The visible page width without a classic scrollbar (100vw would include it and push the page sideways).
    document.documentElement.style.setProperty('--trip-vw', document.documentElement.clientWidth + 'px');
    var sections = document.querySelectorAll('[data-trips-section]');
    for (var i = 0; i < sections.length; i++) {
      var el = sections[i].querySelector('[data-trips-row]');
      if (!el) continue;
      var max = el.scrollWidth - el.clientWidth;
      var more = max > 4;
      var atStart = el.scrollLeft <= 4;
      var atEnd = el.scrollLeft >= max - 4;
      el.parentNode.classList.toggle('can-prev', more && !atStart);
      el.parentNode.classList.toggle('can-next', more && !atEnd);
      var ctl = sections[i].querySelector('.trip-arrows');
      if (!ctl) continue;
      ctl.hidden = !more;
      ctl.querySelector('.trip-prev').disabled = atStart;
      ctl.querySelector('.trip-next').disabled = atEnd;
    }
  }
  function step(el, dir) {
    var first = el.querySelector('.card, .cms-add');
    var gap = parseFloat(window.getComputedStyle(el).columnGap) || 25;
    var by = first ? first.getBoundingClientRect().width + gap : el.clientWidth;
    el.scrollBy({ left: dir * by, behavior: 'smooth' });
  }

  function hostCard(slug) {
    var t = find(slug);
    return '<div data-trip-host="' + esc(slug) + '"' + (settled ? '' : ' data-trips-pending') + ' style="max-width:390px;margin-top:30px">' + (t ? card(t) : '') + '</div>';
  }

  // Repaint what is on the page now, without re-rendering the page around it (forms and pop-ups stay as they are).
  function paint() {
    var i;
    var grids = document.querySelectorAll('[data-trips]');
    for (i = 0; i < grids.length; i++) {
      var isRow = grids[i].hasAttribute('data-trips-row');
      var left = grids[i].scrollLeft; // a repaint must not throw the row back to its start
      grids[i].innerHTML = isRow ? rowCards() : cards();
      if (isRow && left && grids[i].scrollTo) grids[i].scrollTo({ left: left, behavior: 'instant' });
      grids[i].removeAttribute('data-trips-pending');
      var section = grids[i].closest('[data-trips-section]');
      if (section) section.hidden = !isRow && trips.length === 0; // the homepage row always has the private-trip card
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
    arrows();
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

  window.courtsideTrips = { on: ON, openInterest: openInterest, openPrivate: function (source) { return loadPrivateModal().then(function (m) { return m.open(source); }); }, isLive: isLive, card: card, list: list, find: find, grid: grid, row: row, rowControls: rowControls, arrows: arrows, hostCard: hostCard, refresh: refresh, paint: paint, FALLBACK: FALLBACK, COLUMNS: COLUMNS, safeLink: safeLink };

  // ── "Keep me posted" for a Coming Soon trip ────────────────────────────────────────────────────────────────
  // One small dialog: the trip's photo, where it is, its name, and a first name + email. Saved with a plain
  // request to Supabase's trip_interest table, which visitors can add to and never read. The Google Sheet
  // waitlist is a different thing and is not involved.
  var EMAIL = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>]+$/;
  // mode 'request': the same dialog as "Request your place" on a live trip's page (saved with kind 'request').
  function openInterest(t, mode) {
    var request = mode === 'request';
    var old = document.querySelector('dialog.trip-interest');
    if (old) old.remove();
    var d = document.createElement('dialog');
    if (!d.showModal) return false;
    d.className = 'trip-interest';
    d.setAttribute('aria-labelledby', 'ti-title');
    var src = safeImage(t.image_url, false);
    d.innerHTML = '<button type="button" class="ti-x" aria-label="Close">×</button>' +
      '<div class="ti-photo">' + (src ? '<img src="' + esc(src) + '" alt="' + esc(t.image_alt) + '">' : '') + '</div>' +
      '<div class="ti-body"><div class="eyebrow">' + esc(t.location || 'Coming soon') + '</div><h2 id="ti-title">' + esc(t.title) + '</h2>' +
      '<div class="ti-ask"><p class="ti-line">' + (request ? 'Tell us who you are and we’ll write to you personally with availability and a first proposal. No payment.' : 'Dates and hosts are still forming. Leave your email and we’ll reach out first.') + '</p>' +
      '<form class="ti-form" novalidate><div class="ti-fields"><label for="ti-name">First name</label><input id="ti-name" name="name" type="text" autocomplete="given-name" maxlength="80" required>' +
      '<label for="ti-email">Email</label><input id="ti-email" name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254" required></div>' +
      '<input class="ti-hp" name="website" type="text" tabindex="-1" autocomplete="off" aria-hidden="true">' +
      '<p class="ti-error" role="alert"></p><button type="submit" class="btn ti-send">' + (request ? 'Request your place' : 'Keep me posted') + '</button>' +
      '<p class="ti-note">We’ll only use this to tell you about this trip. <a href="/privacy">Privacy</a></p></form></div>' +
      '<div class="ti-done" hidden tabindex="-1"><p class="ti-line"><strong>' + (request ? 'Request received.' : 'You’re on the list.') + '</strong></p><p class="ti-line ti-done-text"></p><button type="button" class="btn ti-close">Done</button></div></div>';
    document.body.appendChild(d);
    var form = d.querySelector('form');
    var error = d.querySelector('.ti-error');
    var send = d.querySelector('.ti-send');
    var busy = false;
    function close() { d.close(); d.remove(); }
    function done(name) {
      d.querySelector('.ti-ask').hidden = true;
      var box = d.querySelector('.ti-done');
      box.querySelector('.ti-done-text').textContent = 'Thanks' + (name ? ', ' + name : '') + (request ? '. We’ll write to you personally about ' + t.title + '.' : '. We’ll email you first when ' + t.title + ' has dates and a host.');
      box.hidden = false;
      box.querySelector('.ti-close').focus();
      try { if (window.courtsideAnalytics && window.courtsideAnalytics.lead) window.courtsideAnalytics.lead(request ? 'trip_request' : 'trip_interest'); } catch (e) { /* analytics is optional */ }
    }
    d.querySelector('.ti-x').addEventListener('click', close);
    d.querySelector('.ti-close').addEventListener('click', close);
    d.addEventListener('click', function (e) { if (e.target === d) close(); }); // a click on the backdrop
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      var name = String(form.elements.name.value || '').trim();
      var email = String(form.elements.email.value || '').trim();
      form.elements.name.removeAttribute('aria-invalid');
      form.elements.email.removeAttribute('aria-invalid');
      if (!name || /[<>]/.test(name)) { error.textContent = 'Add your first name.'; form.elements.name.setAttribute('aria-invalid', 'true'); form.elements.name.focus(); return; }
      if (!EMAIL.test(email)) { error.textContent = 'Check your email address.'; form.elements.email.setAttribute('aria-invalid', 'true'); form.elements.email.focus(); return; }
      error.textContent = '';
      if (form.elements.website.value) { done(name); return; } // a bot filled the hidden field: look successful, send nothing
      busy = true; send.disabled = true; send.textContent = 'Sending…';
      fetch(URL_BASE + '/rest/v1/trip_interest', {
        method: 'POST',
        headers: { apikey: KEY, authorization: 'Bearer ' + KEY, 'content-type': 'application/json', prefer: 'return=minimal' },
        body: JSON.stringify(request ? { trip_id: t.id, trip_title: String(t.title).slice(0, 80), name: name.slice(0, 80), email: email, kind: 'request' } : { trip_id: t.id, trip_title: String(t.title).slice(0, 80), name: name.slice(0, 80), email: email }),
      }).then(function (res) {
        if (!res.ok) throw new Error('interest ' + res.status);
        done(name);
      }).catch(function () {
        busy = false; send.disabled = false; send.textContent = request ? 'Request your place' : 'Keep me posted';
        error.textContent = 'That didn’t send. Check your connection and try again.';
      });
    });
    d.showModal();
    form.elements.name.focus();
    return true;
  }
  // Fetch one of the modal files the first time it is needed; resolves with the global it defines.
  var scripts = {};
  function loadScript(src, name) {
    if (window[name]) return Promise.resolve(window[name]);
    if (!scripts[src]) {
      scripts[src] = new Promise(function (resolve, reject) {
        var el = document.createElement('script');
        el.src = src;
        el.onload = function () { window[name] ? resolve(window[name]) : reject(new Error(name)); };
        el.onerror = function () { delete scripts[src]; reject(new Error(name)); };
        document.head.appendChild(el);
      });
    }
    return scripts[src];
  }
  var privateModalPromise = null;
  function loadPrivateModal() {
    if (window.courtsidePrivateModal) return Promise.resolve(window.courtsidePrivateModal);
    if (!privateModalPromise) {
      privateModalPromise = new Promise(function (resolve, reject) {
        var s = document.createElement('script');
        s.src = '/cms/private-modal.js';
        s.onload = function () { window.courtsidePrivateModal ? resolve(window.courtsidePrivateModal) : reject(new Error('private modal')); };
        s.onerror = function () { privateModalPromise = null; reject(new Error('private modal')); };
        document.head.appendChild(s);
      });
    }
    return privateModalPromise;
  }
  // Can this card open the form? Only a real database trip (the built-in copy has no id to file the sign-up under).
  function interestTrip(cardEl) {
    var id = cardEl.getAttribute('data-trip-id');
    if (!ON || !/^[0-9a-f]{8}-[0-9a-f]{4}-/.test(String(id || ''))) return null;
    for (var i = 0; i < trips.length; i++) if (trips[i].id === id) return trips[i];
    return null;
  }

  if (document.addEventListener) {
    document.addEventListener('click', function (e) {
      if (!e.target || !e.target.closest) return;
      // The header arrows.
      var b = e.target.closest('[data-trip-arrow]');
      if (b) {
        var section = b.closest('[data-trips-section]');
        var el = section && section.querySelector('[data-trips-row]');
        if (el) step(el, Number(b.getAttribute('data-trip-arrow')));
        return;
      }
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.button) return;
      // The private-experience modal: the "Make your own private trip" card, and any link marked data-private-modal
      // (the third question on every trip page). The modal's file is fetched on the first such click; if it cannot
      // be, the link goes where it always did (/private-groups).
      var priv = e.target.closest('[data-trips-row] [data-trip-fixed], [data-private-modal]');
      if (priv && !document.body.classList.contains('cms-edit')) {
        var source = priv.getAttribute('data-private-modal') || 'home-card';
        var href = (priv.querySelector && priv.querySelector('a[href]') || priv).getAttribute('href') || '/private-groups';
        e.preventDefault(); e.stopPropagation();
        loadPrivateModal().then(function (m) { if (!m.open(source)) window.location.href = href; }, function () { window.location.href = href; });
        return;
      }
      // "Request your place" on a Studio-built trip page.
      var req = e.target.closest('[data-trip-request]');
      if (req && req.closest('[data-trip-page]') && window.courtsideTripPageData) {
        // The two-step modal (public/cms/request-modal.js), fetched on first use. If it cannot load, the small
        // one-step dialog takes the request instead, so the button never does nothing.
        var data = window.courtsideTripPageData;
        var hero = data.content && data.content.photos && data.content.photos[0] && data.content.photos[0].url ? data.content.photos[0] : { url: data.trip.image_url, alt: data.trip.image_alt };
        e.preventDefault(); e.stopPropagation();
        loadScript('/cms/request-modal.js', 'courtsideRequestModal').then(function (m) { if (!m.open(data.trip, hero)) openInterest(data.trip, 'request'); }, function () { openInterest(data.trip, 'request'); });
        return;
      }
      // A Coming Soon card: a click anywhere on it (or on its link) opens the interest form. With Edit Mode on
      // the card does nothing (its Edit and Delete buttons are handled by Edit Mode before this runs).
      var soon = e.target.closest('[data-trips] .card[data-kind="soon"]');
      if (!soon || e.target.closest('.cms-tools')) return;
      if (document.body.classList.contains('cms-edit')) { e.preventDefault(); e.stopPropagation(); return; }
      var t = interestTrip(soon);
      if (t && openInterest(t)) { e.preventDefault(); e.stopPropagation(); }
      // otherwise (CMS off, or the database not reached) the card's own link works as it always has
    }, true);
    document.addEventListener('scroll', function (e) { if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-trips-row')) arrows(); }, true);
    document.addEventListener('courtside:view', arrows);
    window.addEventListener('resize', arrows);
    window.addEventListener('load', arrows);
  }

  // The link in the 48-hour follow-up email: /?club=<inquiry id>.<one-time token>. Open the Club Courtside
  // modal straight at its extra-details view for that inquiry, and take the token out of the address bar.
  try {
    var club = /[?&]club=([0-9a-f-]{36})\.([0-9a-f-]{36})(&|$)/i.exec(window.location.search || '');
    if (club && window.history && window.history.replaceState) {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
      var resume = { id: club[1], token: club[2] };
      var openResume = function () { loadPrivateModal().then(function (m) { m.open('followup-email', resume); }, function () { /* the page still works without it */ }); };
      if (document.readyState === 'complete') openResume(); else window.addEventListener('load', openResume);
    }
  } catch (e) { /* an unreadable address is not a reason to break the page */ }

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
