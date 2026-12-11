// public/cms/private-modal.js — the two-step "private experience" modal (IMPLEMENTATION_PLAN.md section 14).
// Opened from the "Make your own private trip" card and from the link in every trip page's third question
// (public/cms/trips.js loads this file on the first such click). Step 1 (first name, email, where) is saved the
// moment Continue is pressed; step 2 (timing, group size, how many are ready, an optional note) completes the
// same inquiry. Both go to POST /api/private-inquiry, which stores them in Supabase and sends the emails.
// The /private-groups page and its form are a separate thing and are not involved.
(function () {
  'use strict';
  if (window.courtsidePrivateModal) return;
  var EMAIL = /^[^@\s<>]+@[^@\s<>]+\.[^@\s<>.]{2,}$/;
  var QUESTIONS = [
    { name: 'timing', legend: 'Rough timing', options: ['Spring 2027', 'Summer 2027', 'Fall 2027', 'Flexible'] },
    { name: 'groupSize', legend: 'Total group size', options: ['4–6', '7–10', '11+'] },
    { name: 'committed', legend: 'How many are 100% ready to explore this?', options: ['Just me so far', '2–3 committed', '4+ locked in'] },
  ];
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function send(body) {
    return fetch('/api/private-inquiry', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (res) { return res.json().catch(function () { return {}; }).then(function (data) { return { status: res.status, data: data || {} }; }); });
  }

  function open(source) {
    var old = document.querySelector('dialog.pm');
    if (old) old.remove();
    var d = document.createElement('dialog');
    if (!d.showModal) return false;
    d.className = 'pm';
    d.setAttribute('aria-labelledby', 'pm-title');
    var inquiry = null; // { id, token } once step 1 is saved
    var firstName = '';
    d.innerHTML = '<div class="pm-progress" role="progressbar" aria-label="Progress" aria-valuemin="1" aria-valuemax="3" aria-valuenow="1"><span class="on"></span><span></span><span></span></div>' +
      '<button type="button" class="pm-x" aria-label="Close">×</button>' +
      '<div class="pm-scroll">' +
      '<section class="pm-step" data-step="1"><div class="pm-photo"><img src="/assets/private-trip.jpg" alt="Friends sharing a long outdoor dinner table at dusk"></div><div class="pm-body">' +
        '<div class="eyebrow">A PRIVATE EXPERIENCE</div><h2 id="pm-title">Your people.<br>Your place.</h2><p class="pm-lede">Tell us where you’re dreaming of. We’ll shape the courts, the pro and the stay around your group.</p>' +
        '<form class="pm-form" data-form="1" novalidate>' +
        '<label for="pm-name">First name</label><input id="pm-name" name="firstName" autocomplete="given-name" maxlength="80" required>' +
        '<label for="pm-email">Email</label><input id="pm-email" name="email" type="email" autocomplete="email" inputmode="email" autocapitalize="none" spellcheck="false" maxlength="254" required>' +
        '<label for="pm-where">Where in the world are you thinking?</label><input id="pm-where" name="destination" maxlength="160" placeholder="Mallorca, Patagonia, somewhere with clay…" required>' +
        '<input class="hp" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">' +
        '<p class="form-status" role="alert"></p><button class="btn full" type="submit">Continue →</button>' +
        '<p class="pm-note">Two quick steps. No payment, no commitment. <a href="/privacy" target="_blank" rel="noopener">Privacy</a></p></form></div></section>' +
      '<section class="pm-step" data-step="2" hidden><div class="pm-body">' +
        '<div class="eyebrow">ALMOST THERE</div><h2 tabindex="-1" class="pm-h2">A little about your group.</h2><p class="pm-lede">Three taps, so we come back with the right idea.</p>' +
        '<form class="pm-form" data-form="2" novalidate>' +
        QUESTIONS.map(function (q) {
          return '<fieldset class="soft-choice"><legend>' + esc(q.legend) + '</legend><div class="options pm-options">' + q.options.map(function (o) {
            return '<label class="option"><input type="radio" name="' + q.name + '" value="' + esc(o) + '">' + esc(o) + '</label>';
          }).join('') + '</div></fieldset>';
        }).join('') +
        '<label for="pm-note">Anything else? <span class="muted">· optional</span></label><input id="pm-note" name="note" maxlength="300" placeholder="A birthday, a must-play club, a date to work around…">' +
        '<p class="form-status" role="alert"></p><button class="btn full" type="submit">Send to Courtside</button></form></div></section>' +
      '<section class="pm-step" data-step="3" hidden><div class="pm-body pm-done">' +
        '<div class="eyebrow">RECEIVED</div><h2 tabindex="-1" class="pm-h2 pm-done-title">Thank you.</h2><p class="pm-lede">Jeff and the team are looking at your timing and your group. One of us will write to you personally, and a confirmation is on its way to your inbox.</p>' +
        '<button type="button" class="btn full pm-close">Done</button></div></section>' +
      '</div>';
    document.body.appendChild(d);

    var bar = d.querySelector('.pm-progress');
    function show(step) {
      var steps = d.querySelectorAll('.pm-step');
      for (var i = 0; i < steps.length; i++) steps[i].hidden = Number(steps[i].getAttribute('data-step')) !== step;
      var segs = bar.children;
      for (var k = 0; k < segs.length; k++) segs[k].className = k < step ? 'on' : '';
      bar.setAttribute('aria-valuenow', String(step));
      d.querySelector('.pm-scroll').scrollTop = 0;
      var focus = step === 1 ? d.querySelector('#pm-name') : d.querySelector('.pm-step[data-step="' + step + '"] .pm-h2');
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

    // A message about a missing answer goes away as soon as something is answered.
    d.addEventListener('input', function (e) { var f = e.target.closest && e.target.closest('form'); if (f) f.querySelector('.form-status').textContent = ''; });
    d.addEventListener('change', function (e) { var f = e.target.closest && e.target.closest('form'); if (f) f.querySelector('.form-status').textContent = ''; });

    d.querySelector('[data-form="1"]').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.currentTarget;
      var v = { firstName: f.elements.firstName.value.trim(), email: f.elements.email.value.trim(), destination: f.elements.destination.value.trim() };
      if (!v.firstName) return fail(f, 'Add your first name.', 'firstName');
      if (!EMAIL.test(v.email)) return fail(f, 'Check your email address.', 'email');
      if (!v.destination) return fail(f, 'Tell us where you’re thinking, even roughly.', 'destination');
      fail(f, '');
      busy(f, true, 'Saving…');
      send({ step: 1, firstName: v.firstName, email: v.email, destination: v.destination, source: source || '', website: f.elements.website.value || '' }).then(function (r) {
        busy(f, false, 'Continue →');
        if (r.status === 200 && r.data.ok) { inquiry = { id: r.data.id, token: r.data.token }; firstName = v.firstName; show(2); return; }
        if (r.status === 400 && r.data.errors) { var k = Object.keys(r.data.errors)[0]; return fail(f, r.data.errors[k], k); }
        fail(f, r.status === 429 ? 'Too many tries. Wait a minute and try again.' : 'That didn’t save. Try again.');
      }).catch(function () { busy(f, false, 'Continue →'); fail(f, 'No connection. Check your internet and try again.'); });
    });

    d.querySelector('[data-form="2"]').addEventListener('submit', function (e) {
      e.preventDefault();
      var f = e.currentTarget;
      var pick = function (n) { var el = f.querySelector('input[name="' + n + '"]:checked'); return el ? el.value : ''; };
      var v = { timing: pick('timing'), groupSize: pick('groupSize'), committed: pick('committed'), note: f.elements.note.value.trim() };
      if (!v.timing) return fail(f, 'Choose a rough timing.');
      if (!v.groupSize) return fail(f, 'Choose a group size.');
      if (!v.committed) return fail(f, 'Tell us how many are ready.');
      fail(f, '');
      busy(f, true, 'Sending…');
      send({ step: 2, id: inquiry.id, token: inquiry.token, timing: v.timing, groupSize: v.groupSize, committed: v.committed, note: v.note }).then(function (r) {
        busy(f, false, 'Send to Courtside');
        if (r.status === 200 && r.data.ok) {
          d.querySelector('.pm-done-title').textContent = 'Thank you, ' + firstName + '.';
          show(3);
          try { if (window.courtsideAnalytics && window.courtsideAnalytics.lead) window.courtsideAnalytics.lead('private_inquiry'); } catch (err) { /* analytics is optional */ }
          return;
        }
        fail(f, r.status === 409 ? 'This form has expired. Close it and start again.' : r.status === 429 ? 'Too many tries. Wait a minute and try again.' : 'That didn’t send. Try again.');
      }).catch(function () { busy(f, false, 'Send to Courtside'); fail(f, 'No connection. Check your internet and try again.'); });
    });

    d.showModal();
    show(1);
    return true;
  }
  window.courtsidePrivateModal = { open: open };
})();
