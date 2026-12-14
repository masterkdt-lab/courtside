// public/cms/request-modal.js — the two-step "Request your place" modal on a Studio-built trip page.
// The same shape as the private-experience modal (public/cms/private-modal.js) and the same styles (.pm in
// public/v2.css): the three-part progress line with the first part filled from the start, ivory surface, serif
// headline, bordered choice cards. Step 1 (first name, email) is saved the moment Continue is pressed; step 2
// (who is coming, how many players, an optional note) completes the same request. Both go to
// POST /api/trip-request, which stores them on the trip's sign-up list in Supabase and sends the emails.
// The Spanish Offseason keeps its own request flow; this is not used there.
(function () {
  'use strict';
  if (window.courtsideRequestModal) return;
  var EMAIL = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>.]{2,}$/;
  var QUESTIONS = [
    { name: 'party', legend: 'Who’s coming?', options: ['Just me', 'With a partner', 'With a group'] },
    { name: 'players', legend: 'How many players in total?', grid: 'pm-four', options: ['1', '2', '3–4', '5+'] },
  ];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function safeImage(u) { u = String(u == null ? '' : u); return /^(\/assets\/|https:\/\/)/.test(u) && !/[\s"'<>]/.test(u) ? u : ''; }
  function send(body) {
    return fetch('/api/trip-request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (data) { return { status: res.status, data: data || {} }; }); });
  }

  // trip: { id, title, location, dates_text }; photo: { url, alt } (the page's hero).
  function open(trip, photo) {
    var old = document.querySelector('dialog.pm');
    if (old) old.remove();
    var d = document.createElement('dialog');
    if (!d.showModal || !trip || !trip.id) return false;
    d.className = 'pm pm-request';
    d.setAttribute('aria-labelledby', 'pm-title');
    var request = null, firstName = '';
    var src = safeImage(photo && photo.url);
    d.innerHTML = '<div class="pm-progress" role="progressbar" aria-label="Progress" aria-valuemin="1" aria-valuemax="3" aria-valuenow="1"><span class="on"></span><span></span><span></span></div>' +
      '<button type="button" class="pm-x" aria-label="Close">×</button>' +
      '<div class="pm-scroll">' +
      '<section class="pm-step" data-step="1">' + (src ? '<div class="pm-photo"><img src="' + esc(src) + '" alt="' + esc((photo && photo.alt) || trip.title) + '"></div>' : '') + '<div class="pm-body">' +
        '<div class="eyebrow">' + esc(trip.title) + '</div><h2 id="pm-title">Request your place.</h2><p class="pm-lede">' + (trip.dates_text ? esc(trip.dates_text) + '. ' : '') + 'Tell us who you are and we’ll write to you personally with availability and a first proposal.</p>' +
        '<form class="pm-form" data-form="1" novalidate>' +
        '<label for="rq-name">First name</label><input id="rq-name" name="firstName" autocomplete="given-name" maxlength="80" required>' +
        '<label for="rq-email">Email</label><input id="rq-email" name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254" required>' +
        '<input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">' +
        '<p class="form-status" role="alert"></p><button class="btn full" type="submit">Continue →</button>' +
        '<p class="pm-note">Two quick steps. No payment, no commitment. <a href="/privacy" target="_blank" rel="noopener">Privacy</a></p></form></div></section>' +
      '<section class="pm-step" data-step="2" hidden><div class="pm-body">' +
        '<div class="eyebrow">ALMOST THERE</div><h2 tabindex="-1" class="pm-h2">A little about your party.</h2><p class="pm-lede">So we hold the right number of places and come back with the right proposal.</p>' +
        '<form class="pm-form" data-form="2" novalidate>' +
        QUESTIONS.map(function (q) {
          return '<fieldset class="soft-choice"><legend>' + esc(q.legend) + '</legend><div class="options pm-options' + (q.grid ? ' ' + q.grid : '') + '">' + q.options.map(function (o) {
            return '<label class="option"><input type="radio" name="' + q.name + '" value="' + esc(o) + '">' + esc(o) + '</label>';
          }).join('') + '</div></fieldset>';
        }).join('') +
        '<label for="rq-note">Anything we should know? <span class="muted">· optional</span></label><input id="rq-note" name="note" maxlength="300" placeholder="Levels, a non-playing partner, dates to work around…">' +
        '<p class="form-status" role="alert"></p><button class="btn full" type="submit">Send my request</button></form></div></section>' +
      '<section class="pm-step" data-step="3" hidden><div class="pm-body pm-done">' +
        '<div class="eyebrow">RECEIVED</div><h2 tabindex="-1" class="pm-h2 pm-done-title">Thank you.</h2><p class="pm-lede">Your request for ' + esc(trip.title) + ' is with us. Nothing is booked or charged yet: one of us will write to you personally, and a confirmation is on its way to your inbox.</p>' +
        '<button type="button" class="btn full pm-close">Done</button></div></section>' +
      '</div>';
    document.body.appendChild(d);

    var bar = d.querySelector('.pm-progress');
    function show(step) {
      var steps = d.querySelectorAll('.pm-step');
      for (var i = 0; i < steps.length; i++) steps[i].hidden = Number(steps[i].getAttribute('data-step')) !== step;
      for (var k = 0; k < bar.children.length; k++) bar.children[k].className = k < step ? 'on' : '';
      bar.setAttribute('aria-valuenow', String(step));
      d.querySelector('.pm-scroll').scrollTop = 0;
      var focus = step === 1 ? d.querySelector('#rq-name') : d.querySelector('.pm-step[data-step="' + step + '"] .pm-h2');
      if (focus) focus.focus();
    }
    function close() { d.close(); d.remove(); }
    function busy(form, on, label) { var b = form.querySelector('button[type=submit]'); b.disabled = on; if (label) b.textContent = label; }
    function fail(form, text, field) {
      form.querySelector('.form-status').textContent = text || '';
      var bad = form.querySelectorAll('[aria-invalid]');
      for (var i = 0; i < bad.length; i++) bad[i].removeAttribute('aria-invalid');
      if (field && form.elements[field] && form.elements[field].focus) { form.elements[field].setAttribute('aria-invalid', 'true'); form.elements[field].focus(); }
    }
    d.querySelector('.pm-x').addEventListener('click', close);
    d.querySelector('.pm-close').addEventListener('click', close);
    d.addEventListener('cancel', function (e) { e.preventDefault(); close(); });
    d.addEventListener('click', function (e) { if (e.target === d) close(); });
    d.addEventListener('input', function (e) { var f = e.target.closest && e.target.closest('form'); if (f) f.querySelector('.form-status').textContent = ''; });
    d.addEventListener('change', function (e) { var f = e.target.closest && e.target.closest('form'); if (f) f.querySelector('.form-status').textContent = ''; });

    d.querySelector('[data-form="1"]').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.currentTarget;
      var v = { firstName: f.elements.firstName.value.trim(), email: f.elements.email.value.trim() };
      if (!v.firstName) return fail(f, 'Add your first name.', 'firstName');
      if (!EMAIL.test(v.email)) return fail(f, 'Check your email address.', 'email');
      fail(f, '');
      busy(f, true, 'Saving…');
      send({ step: 1, tripId: trip.id, firstName: v.firstName, email: v.email, website: f.elements.website.value || '' }).then(function (r) {
        busy(f, false, 'Continue →');
        if (r.status === 200 && r.data.ok) { request = { id: r.data.id, token: r.data.token }; firstName = v.firstName; show(2); return; }
        if (r.data.errors) { var k = Object.keys(r.data.errors)[0]; return fail(f, r.data.errors[k], k); }
        fail(f, r.status === 429 ? 'Too many tries. Wait a minute and try again.' : 'That didn’t save. Try again.');
      }).catch(function () { busy(f, false, 'Continue →'); fail(f, 'No connection. Check your internet and try again.'); });
    });
    d.querySelector('[data-form="2"]').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.currentTarget;
      var pick = function (n) { var el = f.querySelector('input[name="' + n + '"]:checked'); return el ? el.value : ''; };
      var v = { party: pick('party'), players: pick('players'), note: f.elements.note.value.trim() };
      if (!v.party) return fail(f, 'Tell us who’s coming.');
      if (!v.players) return fail(f, 'Choose how many players.');
      fail(f, '');
      busy(f, true, 'Sending…');
      send({ step: 2, id: request.id, token: request.token, party: v.party, players: v.players, note: v.note }).then(function (r) {
        busy(f, false, 'Send my request');
        if (r.status === 200 && r.data.ok) {
          d.querySelector('.pm-done-title').textContent = 'Thank you, ' + firstName + '.';
          show(3);
          try { if (window.courtsideAnalytics && window.courtsideAnalytics.lead) window.courtsideAnalytics.lead('trip_request'); } catch (err) { /* analytics is optional */ }
          return;
        }
        fail(f, r.status === 409 ? 'This form has expired. Close it and start again.' : r.status === 429 ? 'Too many tries. Wait a minute and try again.' : 'That didn’t send. Try again.');
      }).catch(function () { busy(f, false, 'Send my request'); fail(f, 'No connection. Check your internet and try again.'); });
    });
    d.showModal();
    show(1);
    return true;
  }
  window.courtsideRequestModal = { open: open };
})();
