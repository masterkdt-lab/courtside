// public/cms/edit-mode.js — Edit Mode for the homepage trip cards (IMPLEMENTATION_PLAN.md, Phase 3).
// Fetched only by a browser that holds a sign-in from /admin (public/cms/trips.js), and does nothing unless that
// user's role is admin. Hiding these controls is a convenience, not the protection: every write below is checked
// again by the database (Row Level Security in supabase/migrations), which refuses anyone who is not an admin.
//
// Homepage only (path "/"). Off: the page is what visitors see. On: each card gets Edit and Delete and a "+" tile
// ends the row. The add/edit dialog is public/cms/quick-add.js, which previews the card with courtsideTrips.card().
(function () {
  'use strict';
  var auth = window.courtsideAuth;
  var T = window.courtsideTrips;
  if (!auth || !T || !T.on || window.courtsideEditMode) return;
  window.courtsideEditMode = true;

  var BUCKET = 'trip-images';
  var EDIT_KEY = 'courtside-edit-mode';
  var OFFLINE_MSG = 'Can’t reach the trip database right now.';
  var ICON_EDIT = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>';
  var ICON_DELETE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/><path d="M10 11v6M14 11v6"/></svg>';

  var client = null;
  var editing = false;
  var bar = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function onHome() { return window.location.pathname === '/' && !/^#\/.+/.test(window.location.hash); }
  function active() { return editing && onHome(); }
  function say(text) { if (bar) bar.querySelector('.cms-bar-msg').textContent = text || ''; }
  function isUuid(id) { return /^[0-9a-f]{8}-[0-9a-f]{4}-/.test(String(id || '')); }

  // What the admin is told when the database or the network says no.
  function friendly(err) {
    var msg = String((err && (err.message || err.error_description || err.error)) || err || '');
    var code = String((err && (err.code || err.statusCode || err.status)) || '');
    if (/jwt|token|not authenticated|unauthorized/i.test(msg) || code === '401' || code === 'PGRST301') return 'Your sign-in has expired. Open /admin in another tab, sign in, then try again here.';
    if (/row-level security|permission denied|violates row/i.test(msg) || code === '42501' || code === '403') return 'This account is not allowed to change trips.';
    if (/payload too large|exceeded the maximum|too large/i.test(msg) || code === '413') return 'That photo is too large. Try a smaller one.';
    if (/mime type|not supported/i.test(msg)) return 'Use a JPG, PNG or WebP photo.';
    if (/check constraint/i.test(msg)) return 'One of the fields is not in a form the site accepts. Check the link and the text lengths.';
    if (/failed to fetch|network|load failed|abort/i.test(msg)) return 'No connection. Check your internet and try again.';
    return 'That did not save. Try again.';
  }

  // ── Toolbar ────────────────────────────────────────────────────────────────────────────────────────────
  function buildBar() {
    bar = document.createElement('div');
    bar.className = 'cms-bar';
    bar.setAttribute('role', 'region');
    bar.setAttribute('aria-label', 'Site editing');
    bar.innerHTML = '<label class="cms-switch"><input type="checkbox" role="switch" id="cms-toggle"><span class="cms-track"></span><span>Edit Mode</span></label>' +
      '<span class="cms-bar-msg" role="status" aria-live="polite"></span><a class="cms-logout cms-studio-link" href="/admin">Studio</a><button type="button" class="cms-logout">Log out</button>';
    document.body.appendChild(bar);
    bar.querySelector('#cms-toggle').addEventListener('change', function (e) { setEditing(e.target.checked); });
    bar.querySelector('button.cms-logout').addEventListener('click', logOut);
  }
  function setEditing(on) {
    editing = !!on;
    try { window.sessionStorage.setItem(EDIT_KEY, editing ? '1' : ''); } catch (e) { /* private mode */ }
    say('');
    sync();
    if (editing) T.refresh();
  }
  // Bring the page in line with the current state: toolbar only on the homepage, tools only when Edit Mode is on.
  function sync() {
    if (!bar) return;
    bar.hidden = !onHome();
    // "Request a Change" shows in the site header only while Edit Mode is switched on (on any page of the site).
    var change = document.querySelector('header .cms-change-btn');
    if (change) change.hidden = !editing;
    bar.querySelector('#cms-toggle').checked = editing;
    var was = document.body.classList.contains('cms-edit');
    document.body.classList.toggle('cms-edit', active());
    if (was !== active()) T.paint(); // repaints the grid (empty-section rule) and fires courtside:trips → decorate()
    else decorate();
  }
  function decorate() {
    var grid = document.querySelector('[data-trips-section] [data-trips]');
    var old = document.querySelectorAll('.cms-tools, .cms-add');
    for (var i = 0; i < old.length; i++) old[i].remove();
    if (!grid || !active()) return;
    var cards = grid.querySelectorAll('.card[data-trip-id]');
    for (var j = 0; j < cards.length; j++) {
      var id = cards[j].getAttribute('data-trip-id');
      if (!isUuid(id)) continue; // the built-in copy (database not reached): nothing to edit
      var title = (cards[j].querySelector('h3') || {}).textContent || 'this trip';
      var tools = document.createElement('div');
      tools.className = 'cms-tools';
      tools.innerHTML = '<button type="button" class="cms-edit-btn" data-id="' + esc(id) + '" aria-label="Edit ' + esc(title) + '" title="Edit">' + ICON_EDIT + '</button>' +
        '<button type="button" class="cms-del-btn" data-id="' + esc(id) + '" aria-label="Delete ' + esc(title) + '" title="Delete">' + ICON_DELETE + '</button>';
      cards[j].appendChild(tools);
    }
    var add = document.createElement('button');
    add.type = 'button';
    add.className = 'cms-add';
    add.innerHTML = '<span class="cms-plus" aria-hidden="true">+</span><span>Float a trip</span>';
    grid.appendChild(add); // the very end of the row
    if (T.arrows) T.arrows();
    // Shown only while the cards on screen are the built-in copy; cleared as soon as the database's own arrive.
    var offline = cards.length > 0 && !isUuid(cards[0].getAttribute('data-trip-id'));
    var msg = bar ? bar.querySelector('.cms-bar-msg').textContent : '';
    if (offline) say(OFFLINE_MSG); else if (msg === OFFLINE_MSG) say('');
  }
  function logOut() {
    say('Signing out…');
    auth.signOut().then(teardown);
  }
  function teardown() {
    editing = false;
    try { window.sessionStorage.removeItem(EDIT_KEY); } catch (e) { /* private mode */ }
    document.body.classList.remove('cms-edit');
    if (bar) { bar.remove(); bar = null; }
    var change = document.querySelector('.cms-change-btn');
    if (change) change.remove();
    T.paint();
    var old = document.querySelectorAll('.cms-tools, .cms-add');
    for (var i = 0; i < old.length; i++) old[i].remove();
  }

  document.addEventListener('click', function (e) {
    if (!active() || !e.target.closest) return;
    var edit = e.target.closest('.cms-edit-btn');
    var del = e.target.closest('.cms-del-btn');
    var add = e.target.closest('.cms-add');
    if (!edit && !del && !add) return;
    e.preventDefault();
    e.stopPropagation();
    if (add) return openEditor(null);
    var id = (edit || del).getAttribute('data-id');
    var trip = T.list().filter(function (t) { return t.id === id; })[0];
    if (!trip) return;
    if (edit) openEditor(trip); else openDelete(trip);
  }, true);
  document.addEventListener('courtside:trips', decorate);
  document.addEventListener('courtside:view', sync);
  window.addEventListener('popstate', function () { setTimeout(sync, 0); });
  window.addEventListener('hashchange', function () { setTimeout(sync, 0); });

  // ── Add / Edit ─────────────────────────────────────────────────────────────────────────────────────────
  // The dialog itself is public/cms/quick-add.js (shared with /admin): Photo, Title, Location, Short
  // description and optional Dates. Everything else about a trip is edited in Studio.
  var quickAdd = null;
  function loadQuickAdd() {
    if (window.courtsideQuickAdd) return Promise.resolve(window.courtsideQuickAdd);
    if (!quickAdd) {
      quickAdd = new Promise(function (resolve, reject) {
        var el = document.createElement('script');
        el.src = '/cms/quick-add.js';
        el.onload = function () { resolve(window.courtsideQuickAdd); };
        el.onerror = function () { quickAdd = null; reject(new Error('quick add')); };
        document.head.appendChild(el);
      });
    }
    return quickAdd;
  }
  // "Request a Change": a prominent button in the site header, for admins only, and only while Edit Mode is on. The form is
  // public/cms/change-request.js; it needs the photo helpers in quick-add.js for an optional screenshot.
  var changeForm = null;
  function loadChangeForm() {
    if (window.courtsideChangeRequest) return Promise.resolve(window.courtsideChangeRequest);
    if (!changeForm) {
      changeForm = loadQuickAdd().then(function () {
        return new Promise(function (resolve, reject) {
          var el = document.createElement('script');
          el.src = '/cms/change-request.js';
          el.onload = function () { resolve(window.courtsideChangeRequest); };
          el.onerror = function () { changeForm = null; reject(new Error('change request')); };
          document.head.appendChild(el);
        });
      });
    }
    return changeForm;
  }
  function addChangeButton() {
    var nav = document.querySelector('header .nav') || document.querySelector('header');
    if (!nav || document.querySelector('.cms-change-btn')) return;
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'cms-change-btn';
    b.textContent = 'Request a Change';
    b.hidden = !editing;
    b.addEventListener('click', function () {
      loadChangeForm().then(function (cr) { cr.open({ client: client }); }, function () { say('The form did not load. Check your connection.'); });
    });
    nav.insertBefore(b, nav.querySelector('#navtoggle'));
  }

  function openEditor(trip) {
    loadQuickAdd().then(function (qa) {
      qa.open({ client: client, trip: trip, onSaved: function (saved) { reveal(saved.id); say(saved.isNew ? 'Published as a teaser.' : 'Saved.'); } });
    }, function () { say('The editor did not load. Check your connection.'); });
  }
  // Slide the row to a card that was just added or changed.
  function reveal(id) {
    var el = document.querySelector('[data-trips-row] .card[data-trip-id="' + String(id).replace(/[^0-9a-f-]/g, '') + '"]');
    if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'nearest' });
  }

  // ── Delete ─────────────────────────────────────────────────────────────────────────────────────────────
  function openDelete(trip) {
    var busy = false;
    var d = document.createElement('dialog');
    d.className = 'cms-dialog cms-confirm';
    d.setAttribute('aria-labelledby', 'cms-del-title');
    d.innerHTML = '<div class="cms-body"><strong id="cms-del-title">Delete ‘' + esc(trip.title) + '’?</strong><p>This cannot be undone. The card comes off the homepage, the trips page and anywhere else it appears.</p></div>' +
      '<div class="cms-foot"><span class="cms-error" role="alert"></span><button type="button" class="cms-btn ghost cms-cancel">Cancel</button><button type="button" class="cms-btn danger cms-confirm-del">Delete</button></div>';
    document.body.appendChild(d);
    function close() { if (busy) return; d.close(); d.remove(); }
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    d.querySelector('.cms-cancel').addEventListener('click', close);
    d.querySelector('.cms-confirm-del').addEventListener('click', function (e) {
      if (busy) return;
      busy = true;
      e.currentTarget.disabled = true;
      e.currentTarget.textContent = 'Deleting…';
      client.from('trips').delete().eq('id', trip.id).select('id').then(function (res) {
        if (res.error) throw res.error;
        if (!res.data || res.data.length !== 1) throw { code: '42501', message: 'row-level security' }; // nothing was deleted
        // The row is gone, so its uploaded photo is unused. Site assets (no path) are left alone.
        var tidy = trip.image_path && !/^library\//.test(trip.image_path) ? client.storage.from(BUCKET).remove([trip.image_path]).then(function () {}, function () {}) : Promise.resolve();
        return tidy.then(function () { return T.refresh(); }).then(function () { busy = false; close(); say('Deleted ‘' + trip.title + '’.'); });
      }).catch(function (err) {
        busy = false;
        e.target.disabled = false;
        e.target.textContent = 'Delete';
        d.querySelector('.cms-error').textContent = friendly(err);
      });
    });
    d.showModal();
    d.querySelector('.cms-cancel').focus();
  }

  // ── Start ──────────────────────────────────────────────────────────────────────────────────────────────
  auth.profile().then(function (p) {
    if (!p || p.role !== 'admin') return; // signed out, or a host / captain / guest: the page stays as visitors see it
    return auth.client().then(function (c) {
      client = c;
      c.auth.onAuthStateChange(function (event) { if (event === 'SIGNED_OUT') teardown(); });
      buildBar();
      addChangeButton();
      try { editing = window.sessionStorage.getItem(EDIT_KEY) === '1'; } catch (e) { editing = false; }
      sync();
      if (editing) T.refresh();
    });
  }).catch(function () { /* no connection: the page stays as visitors see it */ });
})();
