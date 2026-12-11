// public/cms/edit-mode.js — Edit Mode for the homepage trip cards (IMPLEMENTATION_PLAN.md, Phase 3).
// Fetched only by a browser that holds a sign-in from /admin (public/cms/trips.js), and does nothing unless that
// user's role is admin. Hiding these controls is a convenience, not the protection: every write below is checked
// again by the database (Row Level Security in supabase/migrations), which refuses anyone who is not an admin.
//
// Homepage only (path "/"). Off: the page is what visitors see. On: each card gets Edit and Delete, a "+" tile
// ends the grid, and the add/edit dialog previews the card with courtsideTrips.card(), the same function that
// writes the published card.
(function () {
  'use strict';
  var auth = window.courtsideAuth;
  var T = window.courtsideTrips;
  if (!auth || !T || !T.on || window.courtsideEditMode) return;
  window.courtsideEditMode = true;

  var BUCKET = 'trip-images';
  var MAX_WIDTH = 1440;                 // uploaded photos are resized to this width
  var MIN_WIDTH = 400;
  var MAX_SOURCE_BYTES = 30 * 1024 * 1024;
  var MAX_UPLOAD_BYTES = 5 * 1024 * 1024; // the bucket's own limit
  var TYPES = /^image\/(jpeg|png|webp)$/;
  var DEFAULTS = { badge: 'COMING SOON', footer_note: 'Register your interest', cta_label: 'Keep me posted ↗', inquiry_url: '#/waitlist', whole_card_link: false };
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
      '<span class="cms-bar-msg" role="status" aria-live="polite"></span><button type="button" class="cms-logout">Log out</button>';
    document.body.appendChild(bar);
    bar.querySelector('#cms-toggle').addEventListener('change', function (e) { setEditing(e.target.checked); });
    bar.querySelector('.cms-logout').addEventListener('click', logOut);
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
    add.innerHTML = '<span class="cms-plus" aria-hidden="true">+</span><span>Add Trip</span>';
    grid.insertBefore(add, grid.querySelector('[data-trip-fixed]')); // after the last trip, before the permanent private-trip card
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

  // ── Photos ─────────────────────────────────────────────────────────────────────────────────────────────
  // Checks the file, then redraws it at most 1440px wide as a JPEG. The crop on the card is CSS and is not
  // touched here; this only keeps a 9 MB phone photo from becoming a 9 MB homepage download.
  function preparePhoto(file) {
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

  function slugify(title) {
    var base = String(title || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '') || 'trip';
    return base + '-' + Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, 'x').padEnd(4, '0');
  }
  function uuid() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === 'x' ? r : (r & 3 | 8)).toString(16); });
  }

  // ── Add / Edit dialog ──────────────────────────────────────────────────────────────────────────────────
  function field(name, label, value, opts) {
    opts = opts || {};
    var hint = opts.hint ? ' <small>' + esc(opts.hint) + '</small>' : '';
    var common = ' id="cms-' + name + '" name="' + name + '" maxlength="' + (opts.max || 80) + '"' + (opts.required ? ' required' : '');
    if (opts.area) return '<label for="cms-' + name + '">' + esc(label) + hint + '</label><textarea' + common + ' rows="' + (opts.rows || 2) + '">' + esc(value) + '</textarea>';
    return '<label for="cms-' + name + '">' + esc(label) + hint + '</label><input type="' + (opts.type || 'text') + '"' + common + ' value="' + esc(value) + '" autocomplete="off">';
  }

  function openEditor(trip) {
    var isNew = !trip;
    var start = isNew ? Object.assign({ title: '', location: '', description: '', image_url: '', image_path: null, image_alt: '', host_name: '' }, DEFAULTS) : Object.assign({}, trip);
    var photo = null;       // { blob, url } once a new photo is chosen
    var internal = { fora_url: '', internal_notes: '' };
    var hadInternal = false;
    var dirty = false;
    var busy = false;
    var size = 'desktop';

    var d = document.createElement('dialog');
    d.className = 'cms-dialog';
    d.setAttribute('aria-labelledby', 'cms-title');
    d.innerHTML = '<form class="cms-form" novalidate>' +
      '<div class="cms-head"><h2 id="cms-title">' + (isNew ? 'Add a trip' : 'Edit trip') + '</h2><button type="button" class="cms-x" aria-label="Close">×</button></div>' +
      '<div class="cms-cols"><div class="cms-fields">' +
        '<div class="cms-drop" tabindex="0" role="button" aria-describedby="cms-file-note"><span class="cms-thumb"></span><span><strong>' + (isNew ? 'Add a photo' : 'Replace the photo') + '</strong>Drop one here or click to choose. JPG, PNG or WebP.</span></div>' +
        '<input type="file" id="cms-file" accept="image/jpeg,image/png,image/webp" hidden>' +
        '<p class="cms-file-note" id="cms-file-note" role="status"></p>' +
        field('title', 'Title', start.title, { max: 60, required: true }) +
        field('location', 'Location', start.location, { max: 60, hint: 'the small line above the title' }) +
        field('description', 'Short description', start.description, { max: 220, area: true, rows: 3, hint: 'press Enter for a new line' }) +
        '<details class="cms-details"><summary>Card details</summary>' +
          field('badge', 'Badge on the photo', start.badge, { max: 30 }) +
          field('footer_note', 'Footer note', start.footer_note, { max: 80 }) +
          field('cta_label', 'Link text', start.cta_label, { max: 40 }) +
          field('inquiry_url', 'Link goes to', start.inquiry_url, { max: 300, hint: '/a-page, #/waitlist or https://…' }) +
          '<label class="cms-check"><input type="checkbox" name="whole_card_link"' + (start.whole_card_link ? ' checked' : '') + '> The whole card is the link</label>' +
          field('image_alt', 'Photo description', start.image_alt, { max: 160, hint: 'read aloud by screen readers' }) +
          field('host_name', 'Host', start.host_name || '', { max: 80, hint: 'optional' }) +
        '</details>' +
        '<details class="cms-details"><summary>Internal · never shown on the site</summary>' +
          field('fora_url', 'Fora link', '', { max: 500, type: 'url', hint: 'https://…' }) +
          field('internal_notes', 'Internal notes', '', { max: 4000, area: true, rows: 3 }) +
        '</details>' +
      '</div><div class="cms-preview-col">' +
        '<div class="cms-preview-head"><span>Live preview</span><div class="cms-sizes" role="group" aria-label="Preview size"><button type="button" data-size="desktop" aria-pressed="true">Desktop</button><button type="button" data-size="phone" aria-pressed="false">Phone</button></div></div>' +
        '<div class="cms-preview" inert></div>' +
        '<p class="cms-hint">This is the card exactly as it will appear on the homepage.</p>' +
      '</div></div>' +
      '<div class="cms-foot"><span class="cms-error" role="alert"></span><button type="button" class="cms-btn ghost cms-cancel">Cancel</button><button type="submit" class="cms-btn cms-save">' + (isNew ? 'Confirm &amp; Publish' : 'Save Changes') + '</button></div>' +
      '</form>';
    document.body.appendChild(d);
    var form = d.querySelector('form');
    var preview = d.querySelector('.cms-preview');
    var note = d.querySelector('.cms-file-note');
    var error = d.querySelector('.cms-error');
    var fileInput = d.querySelector('#cms-file');
    var drop = d.querySelector('.cms-drop');
    var thumb = d.querySelector('.cms-thumb');

    function values() {
      var f = form.elements;
      var v = function (n) { return String(f[n].value || '').trim(); };
      return {
        title: v('title'), location: v('location'), description: String(f.description.value || '').replace(/\r/g, '').replace(/^\s+|\s+$/g, ''),
        badge: v('badge'), footer_note: v('footer_note'), cta_label: v('cta_label'), inquiry_url: v('inquiry_url'),
        whole_card_link: f.whole_card_link.checked, image_alt: v('image_alt'), host_name: v('host_name'),
        fora_url: v('fora_url'), internal_notes: String(f.internal_notes.value || '').trim(),
      };
    }
    // The width of a real card on the page behind the dialog, so the preview crops exactly as the homepage does.
    function liveWidth() {
      var c = document.querySelector('[data-trips-section] [data-trips] .card');
      var w = c ? c.getBoundingClientRect().width : 0;
      return w > 200 ? w : 410;
    }
    function renderPreview() {
      var v = values();
      var narrow = window.matchMedia('(max-width:800px)').matches;
      var phone = !narrow && size === 'phone';
      preview.className = 'cms-preview' + (phone ? ' phone' : '');
      preview.style.width = (phone ? 351 : liveWidth()) + 'px';
      preview.innerHTML = T.card({
        slug: start.slug || 'preview', title: v.title || 'Trip title', location: v.location, description: v.description,
        badge: v.badge, footer_note: v.footer_note, cta_label: v.cta_label, inquiry_url: v.inquiry_url, whole_card_link: v.whole_card_link,
        image_url: photo ? photo.url : start.image_url, image_alt: v.image_alt,
      }, { preview: true });
      thumb.style.backgroundImage = (photo || start.image_url) ? 'url("' + (photo ? photo.url : start.image_url) + '")' : '';
    }
    function takeFile(file) {
      note.className = 'cms-file-note';
      note.textContent = 'Preparing the photo…';
      preparePhoto(file).then(function (p) {
        if (photo) URL.revokeObjectURL(photo.url);
        photo = { blob: p.blob, url: URL.createObjectURL(p.blob) };
        dirty = true;
        note.textContent = 'Ready: ' + p.width + ' × ' + p.height + ', ' + Math.max(1, Math.round(p.blob.size / 1024)) + ' KB.';
        renderPreview();
      }).catch(function (err) {
        note.className = 'cms-file-note error';
        note.textContent = err.message || 'That photo could not be used.';
      });
      fileInput.value = '';
    }
    function close(force) {
      if (busy) return;
      if (!force && dirty && !window.confirm('Discard your changes?')) return;
      if (photo) URL.revokeObjectURL(photo.url);
      d.close();
      d.remove();
    }
    function fail(text, name) {
      error.textContent = text;
      var all = form.querySelectorAll('[aria-invalid]');
      for (var i = 0; i < all.length; i++) all[i].removeAttribute('aria-invalid');
      if (name && form.elements[name]) {
        var el = form.elements[name];
        var det = el.closest('details');
        if (det) det.open = true;
        el.setAttribute('aria-invalid', 'true');
        el.focus();
      }
    }
    function setBusy(on, label) {
      busy = on;
      var save = d.querySelector('.cms-save');
      save.disabled = on;
      d.querySelector('.cms-cancel').disabled = on;
      save.textContent = on ? label : (isNew ? 'Confirm & Publish' : 'Save Changes');
      form.setAttribute('aria-busy', on ? 'true' : 'false');
    }

    function save() {
      var v = values();
      if (!photo && !start.image_url) return fail('Add a photo first.');
      if (!v.title) return fail('Give the trip a title.', 'title');
      if (!v.inquiry_url) v.inquiry_url = DEFAULTS.inquiry_url;
      if (T.safeLink(v.inquiry_url) !== v.inquiry_url) return fail('The link must start with /, #/ or https://', 'inquiry_url');
      if (v.fora_url && !/^https:\/\/\S+$/.test(v.fora_url)) return fail('The Fora link must start with https://', 'fora_url');
      fail('');
      setBusy(true, photo ? 'Uploading photo…' : 'Saving…');
      var store = client.storage.from(BUCKET);
      var uploaded = null;
      var image = { url: start.image_url, path: start.image_path || null };

      var step = Promise.resolve();
      if (photo) {
        var path = uuid() + '.jpg';
        step = store.upload(path, photo.blob, { contentType: 'image/jpeg', cacheControl: '31536000', upsert: false }).then(function (res) {
          if (res.error) throw res.error;
          uploaded = path;
          image = { url: store.getPublicUrl(path).data.publicUrl, path: path };
        });
      }
      step.then(function () {
        setBusy(true, 'Saving…');
        var row = {
          title: v.title, location: v.location, description: v.description, badge: v.badge, footer_note: v.footer_note, cta_label: v.cta_label,
          inquiry_url: v.inquiry_url, whole_card_link: v.whole_card_link, image_url: image.url, image_path: image.path,
          image_alt: v.image_alt || v.title, host_name: v.host_name || null,
        };
        if (isNew) {
          var orders = T.list().map(function (t) { return Number(t.display_order) || 0; });
          row.slug = slugify(v.title);
          row.status = 'published';
          row.display_order = (orders.length ? Math.max.apply(null, orders) : 0) + 10;
          return client.from('trips').insert(row).select('id').single();
        }
        return client.from('trips').update(row).eq('id', start.id).select('id').single();
      }).then(function (res) {
        if (res.error) throw res.error;
        var id = res.data.id;
        var jobs = [];
        // Admin-only fields live in their own table (see the migration). A failure here does not undo the card.
        if (v.fora_url || v.internal_notes || hadInternal) {
          jobs.push(client.from('trip_internal').upsert({ trip_id: id, fora_url: v.fora_url || null, internal_notes: v.internal_notes || null }).then(function (r) { return r.error ? 'internal' : ''; }));
        }
        // The photo this one replaced is no longer used by anything: remove it. Site assets (no path) are left alone.
        if (uploaded && start.image_path && start.image_path !== uploaded) jobs.push(store.remove([start.image_path]).then(function () { return ''; }, function () { return ''; }));
        return Promise.all(jobs).then(function (notes) {
          return T.refresh().then(function () {
            busy = false;
            close(true);
            reveal(id);
            say(notes.indexOf('internal') >= 0 ? 'Published, but the internal notes did not save.' : (isNew ? 'Published.' : 'Saved.'));
          });
        });
      }).catch(function (err) {
        // The row was refused: do not leave the photo we just uploaded behind.
        var tidy = uploaded ? store.remove([uploaded]).then(function () {}, function () {}) : Promise.resolve();
        tidy.then(function () { setBusy(false); fail(friendly(err)); });
      });
    }

    form.addEventListener('input', function () { dirty = true; renderPreview(); });
    form.addEventListener('change', function () { renderPreview(); });
    form.addEventListener('submit', function (e) { e.preventDefault(); if (!busy) save(); });
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(false); });
    d.querySelector('.cms-x').addEventListener('click', function () { close(false); });
    d.querySelector('.cms-cancel').addEventListener('click', function () { close(false); });
    drop.addEventListener('click', function () { fileInput.click(); });
    drop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', function () { if (fileInput.files[0]) takeFile(fileInput.files[0]); });
    ['dragenter', 'dragover'].forEach(function (n) { d.addEventListener(n, function (e) { e.preventDefault(); drop.classList.add('over'); }); });
    ['dragleave', 'drop'].forEach(function (n) { d.addEventListener(n, function (e) { e.preventDefault(); drop.classList.remove('over'); }); });
    d.addEventListener('drop', function (e) { var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0]; if (f) takeFile(f); });
    var sizes = d.querySelectorAll('.cms-sizes button');
    for (var i = 0; i < sizes.length; i++) sizes[i].addEventListener('click', function (e) {
      size = e.currentTarget.getAttribute('data-size');
      for (var k = 0; k < sizes.length; k++) sizes[k].setAttribute('aria-pressed', String(sizes[k] === e.currentTarget));
      renderPreview();
    });

    renderPreview();
    d.showModal();
    form.elements.title.focus();
    if (!isNew) {
      client.from('trip_internal').select('fora_url, internal_notes').eq('trip_id', start.id).maybeSingle().then(function (res) {
        if (!res.data || dirty) { hadInternal = !!res.data; return; }
        hadInternal = true;
        internal = res.data;
        form.elements.fora_url.value = internal.fora_url || '';
        form.elements.internal_notes.value = internal.internal_notes || '';
      });
    }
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
        var tidy = trip.image_path ? client.storage.from(BUCKET).remove([trip.image_path]).then(function () {}, function () {}) : Promise.resolve();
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
      try { editing = window.sessionStorage.getItem(EDIT_KEY) === '1'; } catch (e) { editing = false; }
      sync();
      if (editing) T.refresh();
    });
  }).catch(function () { /* no connection: the page stays as visitors see it */ });
})();
