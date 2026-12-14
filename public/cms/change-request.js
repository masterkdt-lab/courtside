// public/cms/change-request.js — "Request a Change", for signed-in admins only (IMPLEMENTATION_PLAN.md section 18).
// One small form, reachable from the site header (when an admin is signed in), the /admin Command Center and
// Studio: Category, the page or trip it is about (filled in from where it was opened), what to change, how soon,
// and an optional screenshot. It is saved to the change_requests table with the admin's own sign-in (the database
// refuses anyone else) and emailed on through POST /api/studio-notify. The Command Center lists them with a status.
(function () {
  'use strict';
  if (window.courtsideChangeRequest) return;
  var CATEGORIES = ['Copy / Page Content', 'Photos / Media', 'Feature / Layout', 'Other'];
  var PRIORITIES = [['Whenever', 'Whenever'], ['This week', 'This week'], ['Urgent', 'Urgent']];
  var STATUS = [['new', 'New'], ['in_progress', 'In progress'], ['done', 'Done']];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function friendly(err) { return window.courtsideQuickAdd ? window.courtsideQuickAdd.friendly(err) : 'That did not save. Try again.'; }
  // A sentence for "where was this opened": the page's title and address, without any query string.
  function hereContext() { return (document.title || 'Page').replace(/\s+[—|-]\s+Courtside.*$/, '').slice(0, 120) + ' (' + window.location.pathname + ')'; }

  // opts: { client, context, tripId, onSaved }
  function open(opts) {
    opts = opts || {};
    var client = opts.client;
    var shot = null; // { blob, url } once a screenshot is chosen
    var busy = false;
    var old = document.querySelector('dialog.cr');
    if (old) old.remove();
    var d = document.createElement('dialog');
    d.className = 'cms-dialog cr';
    d.setAttribute('aria-labelledby', 'cr-title');
    var chips = function (name, items, checked) { return items.map(function (it) { var v = Array.isArray(it) ? it[0] : it, l = Array.isArray(it) ? it[1] : it; return '<label class="cr-chip"><input type="radio" name="' + name + '" value="' + esc(v) + '"' + (v === checked ? ' checked' : '') + '>' + esc(l) + '</label>'; }).join(''); };
    d.innerHTML = '<form class="cms-form" novalidate>' +
      '<div class="cms-head"><h2 id="cr-title">Request a change</h2><button type="button" class="cms-x" aria-label="Close">×</button></div>' +
      '<div class="cr-body">' +
        '<p class="cms-lede">Tell us what should be different. It goes straight to the team that builds the site.</p>' +
        '<fieldset class="cr-set"><legend>What kind of change?</legend><div class="cr-chips">' + chips('category', CATEGORIES, '') + '</div></fieldset>' +
        '<label for="cr-context">Page or trip</label><input type="text" id="cr-context" name="context" maxlength="200" value="' + esc(opts.context || hereContext()) + '" autocomplete="off">' +
        '<label for="cr-description">What should change?</label><textarea id="cr-description" name="description" rows="5" maxlength="4000" placeholder="What you see now, and what you’d like instead."></textarea>' +
        '<fieldset class="cr-set"><legend>How soon?</legend><div class="cr-chips">' + chips('priority', PRIORITIES, 'Whenever') + '</div></fieldset>' +
        '<label for="cr-file">Screenshot <small>optional</small></label>' +
        '<div class="cr-shot"><input type="file" id="cr-file" accept="image/jpeg,image/png,image/webp"><span class="cms-thumb" hidden></span><button type="button" class="cc-link cr-shot-x" hidden>Remove</button></div><p class="cms-file-note" role="status"></p>' +
      '</div>' +
      '<div class="cms-foot"><span class="cms-error" role="alert"></span><button type="button" class="cms-btn ghost cms-cancel">Cancel</button><button type="submit" class="cms-btn cms-save">Send request</button></div></form>';
    document.body.appendChild(d);
    var form = d.querySelector('form');
    var error = d.querySelector('.cms-error');
    var note = d.querySelector('.cms-file-note');
    var file = d.querySelector('#cr-file');
    function close() { if (busy) return; if (shot) URL.revokeObjectURL(shot.url); d.close(); d.remove(); }
    function setShot(next) {
      if (shot) URL.revokeObjectURL(shot.url);
      shot = next;
      var thumb = d.querySelector('.cms-thumb');
      thumb.hidden = !shot; d.querySelector('.cr-shot-x').hidden = !shot;
      thumb.style.backgroundImage = shot ? 'url("' + shot.url + '")' : '';
      if (!shot) { file.value = ''; note.textContent = ''; }
    }
    file.addEventListener('change', function () {
      var f = file.files[0];
      if (!f) return;
      note.className = 'cms-file-note'; note.textContent = 'Preparing…';
      window.courtsideMedia.prepare(f).then(function (p) { setShot({ blob: p.blob, url: URL.createObjectURL(p.blob) }); note.textContent = 'Attached.'; },
        function (err) { setShot(null); note.className = 'cms-file-note error'; note.textContent = err.message || 'That image could not be used.'; });
    });
    d.querySelector('.cr-shot-x').addEventListener('click', function () { setShot(null); });
    d.querySelector('.cms-x').addEventListener('click', close);
    d.querySelector('.cms-cancel').addEventListener('click', close);
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      if (busy) return;
      var pick = function (n) { var el = form.querySelector('input[name="' + n + '"]:checked'); return el ? el.value : ''; };
      var v = { category: pick('category'), context: form.elements.context.value.trim(), description: form.elements.description.value.trim(), priority: pick('priority') || 'Whenever' };
      if (!v.category) { error.textContent = 'Choose what kind of change it is.'; return; }
      if (!v.description) { error.textContent = 'Describe what should change.'; form.elements.description.focus(); return; }
      error.textContent = '';
      busy = true;
      var save = d.querySelector('.cms-save');
      save.disabled = true; save.textContent = shot ? 'Uploading…' : 'Sending…';
      var uploaded = null;
      var step = shot ? window.courtsideMedia.upload(client, shot.blob, 'change-requests').then(function (up) { uploaded = up; }) : Promise.resolve();
      step.then(function () {
        save.textContent = 'Sending…';
        var row = { category: v.category, context: v.context, description: v.description, priority: v.priority };
        if (opts.tripId) row.trip_id = opts.tripId;
        if (uploaded) { row.screenshot_url = uploaded.url; row.screenshot_path = uploaded.path; }
        return client.from('change_requests').insert(row).select('id').single();
      }).then(function (res) {
        if (res.error) throw res.error;
        // Tell the team by email. Best effort: the request is already saved in the log either way.
        return notify(client, res.data.id).then(function () {
          busy = false;
          d.querySelector('.cr-body').innerHTML = '<div class="cr-done"><div class="eyebrow">SENT</div><h3>Request received.</h3><p>It’s in the change log on the Studio home page, where you can follow its status.</p></div>';
          d.querySelector('.cms-foot').innerHTML = '<a class="cms-btn ghost" href="/admin#changes">Open the log</a><button type="button" class="cms-btn cr-ok">Done</button>';
          d.querySelector('.cr-ok').addEventListener('click', close);
          d.querySelector('.cr-ok').focus();
          if (opts.onSaved) opts.onSaved(res.data.id);
        });
      }).catch(function (err) {
        var tidy = uploaded ? client.storage.from(window.courtsideMedia.BUCKET).remove([uploaded.path]).then(function () {}, function () {}) : Promise.resolve();
        tidy.then(function () { busy = false; save.disabled = false; save.textContent = 'Send request'; error.textContent = friendly(err); });
      });
    });
    d.showModal();
    var first = form.querySelector('input[name=category]');
    if (first) first.focus();
    return d;
  }
  function notify(client, id) {
    return client.auth.getSession().then(function (res) {
      var token = res.data && res.data.session && res.data.session.access_token;
      if (!token) return false;
      return fetch('/api/studio-notify', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token }, body: JSON.stringify({ event: 'change', changeId: id }) }).then(function (r) { return r.ok; });
    }).catch(function () { return false; });
  }

  // The log for the Command Center: newest first, each with its status (New → In progress → Done, one click).
  function mountLog(el, client) {
    var rows = [];
    function render() {
      if (!rows.length) { el.innerHTML = '<p class="cc-empty">No change requests yet. Use “Request a Change” whenever something should be different.</p>'; return; }
      el.innerHTML = '<table class="cc-table cr-log"><thead><tr><th>Request</th><th>Page / trip</th><th>Priority</th><th>Filed</th><th>Status</th></tr></thead><tbody>' + rows.map(function (r) {
        var label = (STATUS.filter(function (s) { return s[0] === r.status; })[0] || STATUS[0])[1];
        var next = STATUS[(STATUS.map(function (s) { return s[0]; }).indexOf(r.status) + 1) % STATUS.length];
        return '<tr data-change="' + esc(r.id) + '"><td class="cc-person"><strong>' + esc(r.category) + '</strong><div class="cr-desc">' + esc(r.description) + '</div>' + (r.screenshot_url ? '<a href="' + esc(r.screenshot_url) + '" target="_blank" rel="noopener">Screenshot ↗</a>' : '') + '</td>' +
          '<td data-l="Page / trip">' + esc(r.context || '—') + '</td><td data-l="Priority"><span class="cc-tier ' + (r.priority === 'Urgent' ? 'A' : r.priority === 'This week' ? 'B' : 'C') + '">' + esc(r.priority) + '</span></td>' +
          '<td data-l="Filed">' + esc(new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })) + (r.created_by_email ? '<div class="cc-note">' + esc(r.created_by_email) + '</div>' : '') + '</td>' +
          '<td><button type="button" class="cc-status cr-status" data-status="' + (r.status === 'done' ? 'proposal_sent' : r.status === 'in_progress' ? 'contacted' : 'new') + '" data-next="' + next[0] + '" aria-label="Status: ' + label + '. Click to mark ' + next[1] + '.">' + label + '</button></td></tr>';
      }).join('') + '</tbody></table>';
    }
    function load() {
      return client.from('change_requests').select('id,category,context,description,priority,screenshot_url,status,created_by_email,created_at').order('created_at', { ascending: false }).limit(200).then(function (res) { rows = res.data || []; render(); });
    }
    el.addEventListener('click', function (e) {
      var b = e.target.closest('.cr-status');
      if (!b) return;
      var id = b.closest('[data-change]').getAttribute('data-change'), next = b.getAttribute('data-next');
      b.disabled = true;
      client.from('change_requests').update({ status: next }).eq('id', id).select('id,status').then(function (res) {
        if (res.error || !res.data || res.data.length !== 1) { b.disabled = false; return; }
        rows.forEach(function (r) { if (r.id === id) r.status = next; });
        render();
        var again = el.querySelector('[data-change="' + id + '"] .cr-status');
        if (again) again.focus();
      });
    });
    load();
    return { reload: load };
  }

  window.courtsideChangeRequest = { open: open, mountLog: mountLog, hereContext: hereContext, CATEGORIES: CATEGORIES };
})();
