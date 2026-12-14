// public/cms/quick-add.js — two dialogs every admin screen shares (the homepage's Edit Mode, the /admin Command
// Center and Studio). Loaded only for a signed-in admin. Every write is checked again by the database.
//
//   courtsideMedia.pick({ client, slug, existing, title })  → Promise<{ url, path, alt } | null>
//       The photo picker. Two tabs: Upload (to this trip's own folder in Storage, or to the library with tags)
//       and Courtside Library (the reusable photos in the media table, filtered by tag).
//   courtsideMedia.prepare(file)                  → Promise<{ blob, width, height }>   (resize to 1440px JPEG)
//   courtsideQuickAdd.open({ client, trip, onSaved })
//       "Float a trip": Photo, Title, Location, Short description and optional Dates. Nothing else. A new trip is
//       saved as a teaser; the database sets its badge, footer and link from its stage.
(function () {
  'use strict';
  if (window.courtsideQuickAdd) return;
  var T = window.courtsideTrips;
  var BUCKET = 'trip-images';
  var TAGS = ['Tennis', 'Mountains', 'Desert', 'Forest', 'City', 'Coast', 'Dining'];
  var MAX_WIDTH = 1440, MIN_WIDTH = 400, MAX_SOURCE_BYTES = 30 * 1024 * 1024, MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
  var TYPES = /^image\/(jpeg|png|webp)$/;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }
  function slugify(title) {
    return String(title || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'trip';
  }
  // What the admin is told when the database or the network says no.
  function friendly(err) {
    var msg = String((err && (err.message || err.error_description || err.error)) || err || '');
    var code = String((err && (err.code || err.statusCode || err.status)) || '');
    if (/jwt|token|not authenticated|unauthorized/i.test(msg) || code === '401' || code === 'PGRST301') return 'Your sign-in has expired. Open /admin in another tab, sign in, then try again here.';
    if (/row-level security|permission denied|violates row/i.test(msg) || code === '42501' || code === '403') return 'This account is not allowed to change trips.';
    if (/payload too large|exceeded the maximum|too large/i.test(msg) || code === '413') return 'That photo is too large. Try a smaller one.';
    if (/mime type|not supported/i.test(msg)) return 'Use a JPG, PNG or WebP photo.';
    if (/check constraint/i.test(msg)) return 'One of the fields is not in a form the site accepts. Check the text lengths.';
    if (/failed to fetch|network|load failed|abort/i.test(msg)) return 'No connection. Check your internet and try again.';
    return 'That did not save. Try again.';
  }

  // Checks the file, then redraws it at most 1440px wide as a JPEG. The crop on a card or page is CSS and is not
  // touched here; this only keeps a 9 MB phone photo from becoming a 9 MB download.
  function prepare(file) {
    if (!file) return Promise.reject(new Error('Choose a photo.'));
    if (!TYPES.test(file.type)) {
      var heic = /heic|heif/i.test(file.type + ' ' + file.name);
      return Promise.reject(new Error(heic ? 'iPhone HEIC photos can’t be used directly. Export it as a JPG first.' : 'Use a JPG, PNG or WebP photo.'));
    }
    if (file.size > MAX_SOURCE_BYTES) return Promise.reject(new Error('That file is over 30 MB. Choose a smaller photo.'));
    var load = typeof createImageBitmap === 'function'
      ? createImageBitmap(file, { imageOrientation: 'from-image' }).catch(function () { return createImageBitmap(file); })
      : Promise.reject(new Error('no decoder'));
    return load.catch(function () { throw new Error('That photo could not be read. Try another file.'); }).then(function (bmp) {
      if (bmp.width < MIN_WIDTH) throw new Error('That photo is only ' + bmp.width + ' pixels wide and would look blurry. Use one at least ' + MIN_WIDTH + ' wide.');
      var scale = Math.min(1, MAX_WIDTH / bmp.width);
      var canvas = document.createElement('canvas');
      canvas.width = Math.round(bmp.width * scale);
      canvas.height = Math.round(bmp.height * scale);
      var ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
      if (bmp.close) bmp.close();
      return new Promise(function (resolve, reject) {
        canvas.toBlob(function (blob) {
          if (!blob) return reject(new Error('That photo could not be prepared. Try another file.'));
          if (blob.size > MAX_UPLOAD_BYTES) return reject(new Error('That photo is still over 5 MB after resizing. Try another one.'));
          resolve({ blob: blob, width: canvas.width, height: canvas.height });
        }, 'image/jpeg', 0.85);
      });
    });
  }
  // Uploads a prepared photo and returns where it lives. folder: "trips/<slug>" or "library".
  function upload(client, blob, folder) {
    var path = folder + '/' + uuid() + '.jpg';
    var store = client.storage.from(BUCKET);
    return store.upload(path, blob, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false }).then(function (res) {
      if (res.error) throw res.error;
      return { url: store.getPublicUrl(path).data.publicUrl, path: path };
    });
  }
  // A photo may be removed from Storage only when it was uploaded for one trip. Library photos are shared.
  function removable(path) { return !!path && !/^library\//.test(path); }

  // ── The photo picker ───────────────────────────────────────────────────────────────────────────────────
  function pick(opts) {
    var client = opts.client;
    var folder = 'trips/' + (opts.slug || 'unsorted');
    return new Promise(function (resolve) {
      var d = document.createElement('dialog');
      d.className = 'cms-dialog cms-picker';
      d.setAttribute('aria-labelledby', 'mp-title');
      d.innerHTML = '<div class="cms-head"><h2 id="mp-title">' + esc(opts.title || 'Choose a photo') + '</h2><button type="button" class="cms-x" aria-label="Close">×</button></div>' +
        '<div class="mp-tabs" role="tablist"><button type="button" role="tab" data-tab="trip" aria-selected="true">' + (opts.existing ? 'This Trip' : 'Upload') + '</button><button type="button" role="tab" data-tab="library" aria-selected="false">Courtside Library</button></div>' +
        '<div class="mp-body">' +
        '<div class="mp-panel" data-panel="trip"><div class="cms-drop" tabindex="0" role="button"><span><strong>Upload a photo</strong>Drop one here or click to choose. JPG, PNG or WebP. It is resized for the web.</span></div><input type="file" accept="image/jpeg,image/png,image/webp" hidden class="mp-file">' +
          '<fieldset class="mp-save-lib"><legend><label class="cms-check"><input type="checkbox" class="mp-to-lib"> Also keep it in the Courtside Library</label></legend><div class="mp-tags" hidden>' + TAGS.map(function (t) { return '<label class="mp-tag"><input type="checkbox" value="' + t + '">' + t + '</label>'; }).join('') + '</div></fieldset>' +
          '<p class="cms-file-note" role="status"></p><div class="mp-grid" data-grid="trip"></div></div>' +
        '<div class="mp-panel" data-panel="library" hidden><div class="mp-filter" role="group" aria-label="Filter by tag"><button type="button" data-tag="" aria-pressed="true">All</button>' + TAGS.map(function (t) { return '<button type="button" data-tag="' + t + '" aria-pressed="false">' + t + '</button>'; }).join('') + '</div><div class="mp-grid" data-grid="library"><p class="mp-empty">Loading…</p></div></div>' +
        '</div><div class="cms-foot"><span class="cms-error" role="alert"></span><button type="button" class="cms-btn ghost cms-cancel">Cancel</button></div>';
      document.body.appendChild(d);
      var note = d.querySelector('.cms-file-note');
      var file = d.querySelector('.mp-file');
      var drop = d.querySelector('.cms-drop');
      var toLib = d.querySelector('.mp-to-lib');
      var library = [];
      var busy = false;
      function done(value) { if (busy && !value) return; d.close(); d.remove(); resolve(value || null); }
      function thumb(item) { return '<button type="button" class="mp-thumb" data-url="' + esc(item.url) + '" data-path="' + esc(item.path || '') + '" data-alt="' + esc(item.alt || '') + '" data-shared="' + (item.shared ? '1' : '') + '" title="' + esc(item.alt || '') + '"><img src="' + esc(item.url) + '" alt="' + esc(item.alt || '') + '" loading="lazy">' + (item.tags && item.tags.length ? '<span>' + esc(item.tags.join(' · ')) + '</span>' : '') + '</button>'; }
      function showLibrary(tag) {
        var items = library.filter(function (m) { return !tag || (m.tags || []).indexOf(tag) >= 0; });
        d.querySelector('[data-grid="library"]').innerHTML = items.length ? items.map(function (m) { return thumb({ url: m.url, path: m.path, alt: m.alt, tags: m.tags, shared: true }); }).join('') : '<p class="mp-empty">No photos with that tag yet.</p>';
      }
      function take(f) {
        note.className = 'cms-file-note'; note.textContent = 'Preparing the photo…'; busy = true;
        var tags = [].slice.call(d.querySelectorAll('.mp-tags input:checked')).map(function (i) { return i.value; });
        var shared = toLib.checked;
        prepare(f).then(function (p) {
          note.textContent = 'Uploading…';
          return upload(client, p.blob, shared ? 'library' : folder);
        }).then(function (up) {
          var alt = String(f.name || '').replace(/\.[a-z0-9]+$/i, '').replace(/[-_]+/g, ' ').slice(0, 120);
          if (!shared) return { url: up.url, path: up.path, alt: alt };
          return client.from('media').insert({ url: up.url, path: up.path, alt: alt, tags: tags }).then(function (res) {
            if (res.error) throw res.error;
            return { url: up.url, path: null, alt: alt }; // a library photo is shared: nothing that uses it may delete it
          });
        }).then(function (chosen) { busy = false; done(chosen); }).catch(function (err) {
          busy = false; note.className = 'cms-file-note error'; note.textContent = err.code || err.statusCode ? friendly(err) : (err.message || 'That photo could not be used.');
        });
        file.value = '';
      }
      d.querySelector('.cms-x').addEventListener('click', function () { done(null); });
      d.querySelector('.cms-cancel').addEventListener('click', function () { done(null); });
      d.addEventListener('cancel', function (e) { e.preventDefault(); done(null); });
      drop.addEventListener('click', function () { file.click(); });
      drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
      file.addEventListener('change', function () { if (file.files[0]) take(file.files[0]); });
      ['dragenter', 'dragover'].forEach(function (n) { d.addEventListener(n, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
      ['dragleave', 'drop'].forEach(function (n) { d.addEventListener(n, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
      d.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) take(f); });
      toLib.addEventListener('change', function () { d.querySelector('.mp-tags').hidden = !toLib.checked; });
      d.addEventListener('click', function (e) {
        var tab = e.target.closest('[data-tab]');
        if (tab) {
          var name = tab.getAttribute('data-tab');
          [].forEach.call(d.querySelectorAll('[data-tab]'), function (b) { b.setAttribute('aria-selected', String(b === tab)); });
          [].forEach.call(d.querySelectorAll('[data-panel]'), function (p) { p.hidden = p.getAttribute('data-panel') !== name; });
          return;
        }
        var chip = e.target.closest('.mp-filter [data-tag]');
        if (chip) { [].forEach.call(d.querySelectorAll('.mp-filter [data-tag]'), function (b) { b.setAttribute('aria-pressed', String(b === chip)); }); showLibrary(chip.getAttribute('data-tag')); return; }
        var t = e.target.closest('.mp-thumb');
        if (t) done({ url: t.getAttribute('data-url'), path: t.getAttribute('data-shared') ? null : (t.getAttribute('data-path') || null), alt: t.getAttribute('data-alt') || '' });
      });
      d.showModal();
      client.from('media').select('id,url,path,alt,tags').order('created_at', { ascending: false }).then(function (res) { library = res.data || []; showLibrary(''); });
      // This trip's own uploads, so a photo used once can be used again.
      if (opts.existing && opts.slug) { // only a saved trip has a folder of its own to show
        var store = client.storage.from(BUCKET);
        store.list(folder, { limit: 60, sortBy: { column: 'created_at', order: 'desc' } }).then(function (res) {
          var files = (res.data || []).filter(function (f) { return /\.(jpe?g|png|webp)$/i.test(f.name); });
          d.querySelector('[data-grid="trip"]').innerHTML = files.map(function (f) { var p = folder + '/' + f.name; return thumb({ url: store.getPublicUrl(p).data.publicUrl, path: p, alt: '' }); }).join('');
        });
      }
    });
  }

  // ── Quick Add / quick edit ─────────────────────────────────────────────────────────────────────────────
  function open(opts) {
    var client = opts.client;
    var trip = opts.trip || null;
    var isNew = !trip;
    var photo = trip ? { url: trip.image_url, path: trip.image_path || null, alt: trip.image_alt || '' } : null;
    var original = trip ? trip.image_path || null : null;
    var dirty = false, busy = false, size = 'desktop';
    var d = document.createElement('dialog');
    d.className = 'cms-dialog cms-quick';
    d.setAttribute('aria-labelledby', 'cms-title');
    function field(name, label, value, max, o) {
      o = o || {};
      var hint = o.hint ? ' <small>' + esc(o.hint) + '</small>' : '';
      var attrs = ' id="cms-' + name + '" name="' + name + '" maxlength="' + max + '"';
      return '<label for="cms-' + name + '">' + esc(label) + hint + '</label>' + (o.area ? '<textarea' + attrs + ' rows="3">' + esc(value) + '</textarea>' : '<input type="text"' + attrs + ' value="' + esc(value) + '" autocomplete="off">');
    }
    d.innerHTML = '<form class="cms-form" novalidate>' +
      '<div class="cms-head"><h2 id="cms-title">' + (isNew ? 'Float a trip' : 'Edit trip card') + '</h2><button type="button" class="cms-x" aria-label="Close">×</button></div>' +
      '<div class="cms-cols"><div class="cms-fields">' +
        (isNew ? '<p class="cms-lede">A teaser card to gauge demand and capture emails. No dates, pricing or itinerary needed.</p>' : '') +
        '<div class="cms-drop cms-photo-btn" tabindex="0" role="button"><span class="cms-thumb"></span><span><strong>' + (isNew ? 'Add a photo' : 'Change the photo') + '</strong>Upload one, or pick from the Courtside Library.</span></div>' +
        field('title', 'Title', trip ? trip.title : '', 60) +
        field('location', 'Location', trip ? trip.location : '', 60, { hint: 'the small line above the title' }) +
        field('description', 'Short description', trip ? trip.description : '', 220, { area: true, hint: 'about 90 characters · the card shows two lines' }) +
        '<p class="cms-count" id="cms-desc-count" aria-live="polite"></p>' +
        field('dates_text', 'Dates', trip ? (trip.dates_text || '') : '', 80, { hint: 'optional, e.g. May 3 – 9, 2027' }) +
        (trip && trip.slug ? '<p class="cms-more"><a href="/admin/trips/' + esc(trip.slug) + '">Open Studio →</a> for the trip page, pricing, host and launch.</p>' : '') +
      '</div><div class="cms-preview-col">' +
        '<div class="cms-preview-head"><span>Live preview</span><div class="cms-sizes" role="group" aria-label="Preview size"><button type="button" data-size="desktop" aria-pressed="true">Desktop</button><button type="button" data-size="phone" aria-pressed="false">Phone</button></div></div>' +
        '<div class="cms-preview" inert></div><p class="cms-hint">This is the card exactly as it will appear on the homepage.</p>' +
      '</div></div>' +
      '<div class="cms-foot"><span class="cms-error" role="alert"></span><button type="button" class="cms-btn ghost cms-cancel">Cancel</button><button type="submit" class="cms-btn cms-save">' + (isNew ? 'Float this trip' : 'Save Changes') + '</button></div></form>';
    document.body.appendChild(d);
    var form = d.querySelector('form');
    var preview = d.querySelector('.cms-preview');
    var error = d.querySelector('.cms-error');

    function values() {
      var f = form.elements;
      var v = function (n) { return String(f[n].value || '').trim(); };
      return { title: v('title'), location: v('location'), description: String(f.description.value || '').replace(/\r/g, '').replace(/^\s+|\s+$/g, ''), dates_text: v('dates_text') };
    }
    function liveWidth() {
      var c = document.querySelector('[data-trips-section] [data-trips] .card');
      var w = c ? c.getBoundingClientRect().width : 0;
      return w > 200 ? w : 402;
    }
    function renderPreview() {
      var v = values();
      var live = trip && T.isLive(trip);
      var phone = !window.matchMedia('(max-width:800px)').matches && size === 'phone';
      preview.className = 'cms-preview' + (phone ? ' phone' : '');
      preview.style.width = Math.min(phone ? 351 : liveWidth(), preview.parentNode.clientWidth - 10) + 'px';
      // The same fields the database will set for this stage (supabase/migrations: trips_stage_sync).
      var shown = trip && trip.page_kind === 'custom' ? Object.assign({}, trip) : { stage: trip ? trip.stage : 'teaser', whole_card_link: !!live, badge: live ? trip.badge : 'COMING SOON', footer_note: v.dates_text || (live ? 'Dates on request' : 'Register your interest'), cta_label: live ? 'Explore the trip ↗' : 'Keep me posted ↗', inquiry_url: live ? trip.inquiry_url : '#/waitlist' };
      preview.innerHTML = T.card(Object.assign(shown, { slug: trip ? trip.slug : 'preview', title: v.title || 'Trip title', location: v.location, description: v.description, image_url: photo ? photo.url : '', image_alt: v.title }), { preview: true });
      d.querySelector('.cms-thumb').style.backgroundImage = photo ? 'url("' + photo.url + '")' : '';
      // Guidance, not a limit: the card holds two lines (about 90 characters) and trims the rest with an ellipsis.
      var n = v.description.length, count = d.querySelector('#cms-desc-count');
      count.textContent = n ? n + ' characters' + (n > 90 ? ' · the card will trim this to two lines' : '') : '';
      count.className = 'cms-count' + (n > 90 ? ' over' : '');
    }
    function close(force) {
      if (busy) return;
      if (!force && dirty && !window.confirm('Discard your changes?')) return;
      d.close(); d.remove();
    }
    function fail(text, name) {
      error.textContent = text || '';
      [].forEach.call(form.querySelectorAll('[aria-invalid]'), function (el) { el.removeAttribute('aria-invalid'); });
      if (name && form.elements[name]) { form.elements[name].setAttribute('aria-invalid', 'true'); form.elements[name].focus(); }
    }
    function setBusy(on, label) {
      busy = on;
      var save = d.querySelector('.cms-save');
      save.disabled = on; d.querySelector('.cms-cancel').disabled = on;
      save.textContent = on ? label : (isNew ? 'Float this trip' : 'Save Changes');
    }
    function choosePhoto() {
      var v = values();
      pick({ client: client, slug: trip ? trip.slug : slugify(v.title || 'new-trip'), existing: !!trip, title: 'Choose the card photo' }).then(function (chosen) {
        if (!chosen) return;
        photo = chosen; dirty = true; renderPreview();
      });
    }
    function insertWithSlug(row, base, attempt) {
      row.slug = attempt ? base.slice(0, 55) + '-' + Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, 'x').padEnd(4, '0') : base;
      return client.from('trips').insert(row).select('id,slug').single().then(function (res) {
        if (res.error && (res.error.code === '23505' || /duplicate key/i.test(res.error.message || '')) && attempt < 3) return insertWithSlug(row, base, attempt + 1);
        return res;
      });
    }
    function save() {
      var v = values();
      if (!photo || !photo.url) return fail('Add a photo first.');
      if (!v.title) return fail('Give the trip a title.', 'title');
      fail('');
      setBusy(true, 'Saving…');
      var row = { title: v.title, location: v.location, description: v.description, dates_text: v.dates_text, image_url: photo.url, image_path: photo.path || null, image_alt: v.title };
      var step;
      if (isNew) {
        var orders = T.list().map(function (t) { return Number(t.display_order) || 0; });
        row.status = 'published'; row.stage = 'teaser';
        row.display_order = Math.max(opts.lastOrder || 0, orders.length ? Math.max.apply(null, orders) : 0) + 10;
        step = insertWithSlug(row, slugify(v.title), 0);
      } else {
        step = client.from('trips').update(row).eq('id', trip.id).select('id,slug').single();
      }
      step.then(function (res) {
        if (res.error) throw res.error;
        var jobs = [];
        // A photo uploaded for this card and now replaced is unused: remove it. Shared and site photos are left alone.
        if (!isNew && removable(original) && original !== row.image_path) jobs.push(client.storage.from(BUCKET).remove([original]).then(function () {}, function () {}));
        if (isNew) jobs.push(notify(client, 'created', res.data.id));
        return Promise.all(jobs).then(function () { return T.refresh(); }).then(function () {
          busy = false; close(true);
          if (opts.onSaved) opts.onSaved({ id: res.data.id, slug: res.data.slug, isNew: isNew });
        });
      }).catch(function (err) {
        // A new card that was refused: do not leave the photo uploaded for it behind.
        var tidy = isNew && removable(photo.path) ? client.storage.from(BUCKET).remove([photo.path]).then(function () {}, function () {}) : Promise.resolve();
        tidy.then(function () { setBusy(false); fail(friendly(err)); });
      });
    }
    // A wired trip (the Spanish Offseason): its name and dates are connected to the Sheet and the emails. The
    // first attempt to type in either asks first; "Go back" leaves the field untouched.
    var unlocked = {};
    form.addEventListener('beforeinput', function (e) {
      var key = e.target.name === 'title' ? 'title' : e.target.name === 'dates_text' ? 'dates' : '';
      if (!key || unlocked[key] || !isWired(trip)) return;
      e.preventDefault();
      var el = e.target;
      guard(WIRED_FIELDS[key]).then(function (ok) { if (ok) { unlocked[key] = true; el.focus(); } else el.blur(); });
    });
    form.addEventListener('input', function () { dirty = true; renderPreview(); });
    form.addEventListener('submit', function (e) { e.preventDefault(); if (!busy) save(); });
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(false); });
    d.querySelector('.cms-x').addEventListener('click', function () { close(false); });
    d.querySelector('.cms-cancel').addEventListener('click', function () { close(false); });
    var btn = d.querySelector('.cms-photo-btn');
    btn.addEventListener('click', choosePhoto);
    btn.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choosePhoto(); } });
    [].forEach.call(d.querySelectorAll('.cms-sizes button'), function (b) {
      b.addEventListener('click', function () { size = b.getAttribute('data-size'); [].forEach.call(d.querySelectorAll('.cms-sizes button'), function (x) { x.setAttribute('aria-pressed', String(x === b)); }); renderPreview(); });
    });
    d.showModal();
    renderPreview();
    form.elements.title.focus();
  }

  // Tells the team about a milestone (a trip created, or a trip gone live). Best effort: a failed email never
  // undoes the save. The server checks again that the caller is an admin.
  function notify(client, event, tripId) {
    return client.auth.getSession().then(function (res) {
      var token = res.data && res.data.session && res.data.session.access_token;
      if (!token) return false;
      return fetch('/api/studio-notify', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ event: event, tripId: tripId }) }).then(function (r) { return r.ok; });
    }).catch(function () { return false; });
  }

  // ── The guard for fields that are wired to the Google Sheet and the automated emails ───────────────────
  // Some things about the Spanish Offseason are written, separately, into its request form, the Sheet behind it
  // and the emails it sends. Changing them here does not change those, so before the first edit of such a field
  // the admin is told, and has to mean it: "Keep going" becomes "Click again to confirm" and only accepts that
  // second click after three seconds. "Go back" (or Escape) leaves everything as it was.
  //   courtsideGuard.confirm({ what, why }) → Promise<boolean>
  var GUARD_DELAY_MS = 3000;
  function guard(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var old = document.querySelector('dialog.cms-guard');
      if (old) old.remove();
      var d = document.createElement('dialog');
      d.className = 'cms-dialog cms-confirm cms-guard';
      d.setAttribute('aria-labelledby', 'cms-guard-title');
      d.setAttribute('aria-describedby', 'cms-guard-text');
      d.innerHTML = '<div class="cms-body"><div class="eyebrow">CONNECTED TO LIVE BOOKINGS</div><strong id="cms-guard-title">' + esc(opts.title || (opts.what || 'This field') + ' is wired to the Google Sheet and the emails.') + '</strong>' +
        '<p id="cms-guard-text">' + esc(opts.why || 'Changing it here can break the site’s connection to the Google Sheets backend or disrupt the automated emails.') + '</p>' +
        '<p>Changing it here does not change the request form, the Sheet or the emails. They can stop matching the site, and a guest may see one thing and be emailed another.</p></div>' +
        '<div class="cms-foot"><button type="button" class="cms-btn ghost cms-guard-back">Go back</button><button type="button" class="cms-btn danger cms-guard-go" data-stage="first">Keep going</button></div>';
      document.body.appendChild(d);
      var go = d.querySelector('.cms-guard-go');
      var timer = null;
      function done(ok) { clearTimeout(timer); d.close(); d.remove(); resolve(ok); }
      d.querySelector('.cms-guard-back').addEventListener('click', function () { done(false); });
      d.addEventListener('cancel', function (e) { e.preventDefault(); done(false); });
      go.addEventListener('click', function () {
        var stage = go.getAttribute('data-stage');
        if (stage === 'first') {
          // First click: say what the second one means, and refuse it for three seconds.
          go.setAttribute('data-stage', 'waiting');
          go.textContent = 'Click again to confirm';
          go.setAttribute('aria-disabled', 'true');
          go.classList.add('is-waiting');
          timer = setTimeout(function () { go.setAttribute('data-stage', 'armed'); go.removeAttribute('aria-disabled'); go.classList.remove('is-waiting'); }, GUARD_DELAY_MS);
          return;
        }
        if (stage === 'armed') done(true); // a click while 'waiting' does nothing
      });
      d.showModal();
      d.querySelector('.cms-guard-back').focus();
    });
  }
  // The connected fields of a wired trip, and why each matters. Keys are what Studio and the quick dialog use.
  var WIRED_FIELDS = {
    title: { what: 'The trip’s name', why: 'The confirmation and team emails, and the rows in the Google Sheet, call this trip “The Spanish Offseason”. Renaming it here leaves them saying the old name.' },
    dates: { what: 'The dates', title: 'The dates are wired to the Google Sheet and the emails.', why: 'These dates are written into the confirmation emails and the Sheet’s Weeks tab, which decide which weeks a guest can ask for.' },
    host: { what: 'The host', why: 'The request form, the confirmation emails and the team alerts are written around Katie as the host.' },
    stage: { what: 'The trip’s stage', why: 'Taking this trip out of Live removes its card and page from the site while the request form, the Sheet and the emails keep running.' },
  };
  function isWired(trip) { return !!(trip && (trip.page_kind === 'custom' || (window.courtsideTripPage && window.courtsideTripPage.WIRED && window.courtsideTripPage.WIRED[trip.slug]))); }
  window.courtsideGuard = { confirm: guard, FIELDS: WIRED_FIELDS, isWired: isWired, DELAY_MS: GUARD_DELAY_MS };

  window.courtsideMedia = { pick: pick, prepare: prepare, upload: upload, removable: removable, TAGS: TAGS, BUCKET: BUCKET };
  window.courtsideQuickAdd = { open: open, notify: notify, friendly: friendly, slugify: slugify };
})();
