// public/cms/studio.js — the Studio page for one trip: /admin/trips/<slug> (admins only).
//
// Page Builder: the trip page itself, drawn by courtsideTripPage.render() with edit:true, so what is edited is
// what will be published. Click a headline, paragraph, fact or itinerary row and type; type size, colour and
// spacing stay the site's own. Every photo slot has a Swap button (this trip's uploads, or the Courtside Library).
// Ops & Roster: price, Fora estimate, guests, dates, nights, Fora link, the host, this trip's sign-ups and the
// Launch Gate (stage + checklist).
//
// Saving: edits are autosaved about a second after typing stops, to the trip's DRAFT (trip_page_drafts) and to
// the trip's own row. Visitors see a page only when the trip is Live, and then only the PUBLISHED copy
// (trip_pages), which changes when "Go live" or "Publish changes" is pressed. The database enforces all of it.
(function () {
  'use strict';
  var auth = window.courtsideAuth, TP = window.courtsideTripPage, QA = window.courtsideQuickAdd, Media = window.courtsideMedia;
  var slug = (/^\/admin\/trips\/([a-z0-9][a-z0-9-]{0,79})\/?$/.exec(window.location.pathname) || [])[1] || '';
  var $ = function (id) { return document.getElementById(id); };
  var AUTOSAVE_MS = 1000;
  var CHECKLIST = ['Hero photo', 'Price', 'Host', 'Dates', 'Fora link'];
  var STAGES = [['teaser', 'Teaser'], ['in_progress', 'In Progress'], ['live', 'Live'], ['archived', 'Archived']];
  var client = null;
  var S = { trip: null, hosts: [], draft: null, internal: { fora_url: '', ops_notes: '' }, signups: [], hadPublished: false };
  var dirty = { draft: false, trip: {}, internal: null };
  var timer = null, saving = null, counter = null;

  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function host() { for (var i = 0; i < S.hosts.length; i++) if (S.hosts[i].id === S.trip.host_ref) return S.hosts[i]; return null; }
  // A wired trip (the Spanish Offseason) is edited like any other, but a few of its fields are connected to the
  // Google Sheet and the automated emails. Before the first edit of one of those, courtsideGuard asks.
  var Guard = window.courtsideGuard;
  var unlocked = {};
  function wired() { return Guard.isWired(S.trip); }
  var WIRED_EDITS = { '@title': 'title', dateline: 'dates' };          // on the page
  var WIRED_OPS = { dates_text: 'dates', host_ref: 'host' };            // in Ops & Roster
  function needsGuard(key) { return !!key && wired() && !unlocked[key]; }
  function askGuard(key) { return Guard.confirm(Guard.FIELDS[key]).then(function (ok) { if (ok) unlocked[key] = true; return ok; }); }
  function checklist() {
    var hero = !!(S.draft.photos[0] && S.draft.photos[0].url);
    return [hero, S.trip.price_per_player != null, !!S.trip.host_ref, !!String(S.trip.dates_text || '').trim(), /^https:\/\/\S+$/.test(String(S.internal.fora_url || ''))];
  }

  // ── Saving ─────────────────────────────────────────────────────────────────────────────────────────────
  function pill(text, cls) { var p = $('st-pill'); p.textContent = text; p.className = 'st-pill' + (cls ? ' ' + cls : ''); }
  function isDirty() { return dirty.draft || Object.keys(dirty.trip).length > 0 || !!dirty.internal; }
  function touch() { pill('Saving…', 'saving'); clearTimeout(timer); timer = setTimeout(flush, AUTOSAVE_MS); }
  function flush() {
    clearTimeout(timer);
    if (saving) return saving.then(flush);
    if (!isDirty()) return Promise.resolve(true);
    var work = { draft: dirty.draft, trip: dirty.trip, internal: dirty.internal };
    dirty = { draft: false, trip: {}, internal: null };
    pill('Saving…', 'saving');
    var jobs = [];
    if (work.draft) jobs.push(client.from('trip_page_drafts').upsert({ trip_id: S.trip.id, content: S.draft }).then(function (r) { if (r.error) throw r.error; }));
    if (Object.keys(work.trip).length) jobs.push(client.from('trips').update(work.trip).eq('id', S.trip.id).select('id,badge,footer_note,cta_label,inquiry_url,whole_card_link,stage').single().then(function (r) { if (r.error) throw r.error; Object.assign(S.trip, r.data); }));
    if (work.internal) jobs.push(client.from('trip_internal').upsert({ trip_id: S.trip.id, fora_url: S.internal.fora_url || null, ops_notes: S.internal.ops_notes || null }).then(function (r) { if (r.error) throw r.error; }));
    saving = Promise.all(jobs).then(function () {
      saving = null;
      if (isDirty()) return flush();
      pill('Saved');
      return true;
    }, function (err) {
      saving = null;
      // Put the unsaved work back so the next try sends it.
      dirty.draft = dirty.draft || work.draft; dirty.trip = Object.assign({}, work.trip, dirty.trip); dirty.internal = dirty.internal || work.internal;
      pill('Not saved', 'error');
      $('st-pill').title = QA.friendly(err);
      return false;
    });
    return saving;
  }
  // Always clickable. If there is something to save it saves; either way the button goes grey, says
  // "Saving…", then "Saved!" for a second, then rests on "Saved", so pressing it always answers.
  function saveDraftClick() {
    var b = $('st-save');
    if (b.classList.contains('is-busy')) return;
    b.classList.add('is-busy'); b.setAttribute('aria-disabled', 'true'); b.textContent = 'Saving…';
    var started = Date.now();
    flush().then(function (ok) {
      setTimeout(function () {
        b.textContent = ok ? 'Saved!' : 'Not saved';
        setTimeout(function () { b.classList.remove('is-busy'); b.removeAttribute('aria-disabled'); b.textContent = ok ? 'Saved' : 'Save Draft'; }, 1000);
      }, Math.max(0, 500 - (Date.now() - started)));
    });
  }
  function publish() { // copy the draft to the page visitors read (and make sure the draft itself is stored)
    dirty.draft = true;
    return flush().then(function (ok) {
      if (!ok) return false;
      return client.from('trip_pages').upsert({ trip_id: S.trip.id, content: S.draft }).then(function (r) { if (r.error) throw r.error; S.hadPublished = true; return true; });
    });
  }

  // ── Page Builder ───────────────────────────────────────────────────────────────────────────────────────
  function setPath(path, value) {
    if (path === '@title') { S.trip.title = value; dirty.trip.title = value; $('st-title').textContent = value || 'Untitled trip'; return; }
    var parts = path.split('.');
    var o = S.draft;
    for (var i = 0; i < parts.length - 1; i++) o = o[parts[i]];
    o[parts[parts.length - 1]] = value;
    dirty.draft = true;
  }
  function renderPage() {
    var main = $('main');
    var y = window.scrollY;
    main.innerHTML = TP.render(S.trip, S.draft, host(), { edit: true });
    var nodes = main.querySelectorAll('[data-edit]');
    for (var i = 0; i < nodes.length; i++) {
      nodes[i].setAttribute('contenteditable', 'plaintext-only');
      if (nodes[i].contentEditable !== 'plaintext-only') nodes[i].setAttribute('contenteditable', 'true');
      nodes[i].setAttribute('spellcheck', 'true');
      nodes[i].setAttribute('role', 'textbox');
      nodes[i].setAttribute('aria-label', 'Edit: ' + nodes[i].getAttribute('data-edit').replace(/[.@]/g, ' ').trim());
      if (wired() && WIRED_EDITS[nodes[i].getAttribute('data-edit')]) { nodes[i].setAttribute('data-wired', ''); nodes[i].title = 'Connected to the Google Sheet and the emails'; }
    }
    window.scrollTo(0, y);
  }
  function textOf(el) {
    var multi = el.hasAttribute('data-multiline');
    var t = String(el.innerText || '').replace(/ /g, ' ').replace(/\r/g, '');
    return multi ? t.replace(/\n{3,}/g, '\n\n').replace(/^\n+|\n+$/g, '') : t.replace(/\s*\n+\s*/g, ' ');
  }
  function caretToEnd(el) { var r = document.createRange(); r.selectNodeContents(el); r.collapse(false); var sel = window.getSelection(); sel.removeAllRanges(); sel.addRange(r); }
  function showCounter(el) {
    if (!counter) { counter = document.createElement('div'); counter.className = 'st-counter'; counter.setAttribute('aria-hidden', 'true'); document.body.appendChild(counter); }
    var limit = Number(el.getAttribute('data-limit')) || 120;
    var n = textOf(el).length;
    var r = el.getBoundingClientRect();
    counter.textContent = n + ' / ' + limit;
    counter.className = 'st-counter' + (n >= limit * 0.9 ? ' near' : '');
    // Beside the text when there is room, otherwise just under it: never on top of the words being typed.
    var beside = r.right + 78 < window.innerWidth;
    counter.style.left = (beside ? r.right + 10 : Math.max(8, r.left)) + 'px';
    counter.style.top = (beside ? Math.max(64, r.top + 2) : r.bottom + 6) + 'px';
    counter.hidden = false;
  }
  function wirePage() {
    var main = $('main');
    // A connected field asks before its first change; "Go back" leaves the words exactly as they were.
    main.addEventListener('beforeinput', function (e) {
      var el = e.target.closest && e.target.closest('[data-edit]');
      var key = el ? WIRED_EDITS[el.getAttribute('data-edit')] : '';
      if (!needsGuard(key)) return;
      e.preventDefault();
      askGuard(key).then(function (ok) { if (ok) { el.focus(); caretToEnd(el); } else el.blur(); });
    });
    main.addEventListener('input', function (e) {
      var el = e.target.closest && e.target.closest('[data-edit]');
      if (!el) return;
      var limit = Number(el.getAttribute('data-limit')) || 120;
      var v = textOf(el);
      if (v.length > limit) { v = v.slice(0, limit); el.textContent = v; caretToEnd(el); }
      setPath(el.getAttribute('data-edit'), v);
      showCounter(el);
      touch();
    });
    main.addEventListener('keydown', function (e) {
      var el = e.target.closest && e.target.closest('[data-edit]');
      if (el && e.key === 'Enter' && !el.hasAttribute('data-multiline')) { e.preventDefault(); el.blur(); }
    });
    main.addEventListener('paste', function (e) {
      var el = e.target.closest && e.target.closest('[data-edit]');
      if (!el || el.contentEditable === 'plaintext-only') return;
      e.preventDefault();
      document.execCommand('insertText', false, (e.clipboardData || window.clipboardData).getData('text'));
    });
    main.addEventListener('focusin', function (e) { var el = e.target.closest && e.target.closest('[data-edit]'); if (el) showCounter(el); });
    main.addEventListener('focusout', function (e) {
      if (counter) counter.hidden = true;
      var el = e.target.closest && e.target.closest('[data-edit]');
      if (el && !el.hasAttribute('data-multiline') && el.innerHTML !== esc(textOf(el))) el.textContent = textOf(el); // tidy stray markup
    });
    window.addEventListener('scroll', function () { if (counter) counter.hidden = true; }, { passive: true });
    main.addEventListener('click', function (e) {
      var photo = e.target.closest('[data-photo-btn]');
      if (photo) {
        var i = Number(photo.getAttribute('data-photo-btn'));
        Media.pick({ client: client, slug: S.trip.slug, existing: true, title: i === 0 ? 'Choose the hero photo' : 'Choose a photo' }).then(function (chosen) {
          if (!chosen) return;
          S.draft.photos[i] = { url: chosen.url, alt: chosen.alt || S.trip.title };
          dirty.draft = true; renderPage(); renderOps(); touch();
        });
        return;
      }
      if (e.target.closest('[data-add-day]')) {
        if (S.draft.rhythm.days.length >= 10) return;
        S.draft.rhythm.days.push({ label: 'DAY ' + (S.draft.rhythm.days.length + 1), title: 'A new moment.', text: 'What happens here.' });
        dirty.draft = true; renderPage(); touch(); return;
      }
      var x = e.target.closest('[data-remove-day]');
      if (x) { S.draft.rhythm.days.splice(Number(x.getAttribute('data-remove-day')), 1); dirty.draft = true; renderPage(); touch(); return; }
      if (e.target.closest('a, [data-trip-request]')) e.preventDefault(); // links on the page do nothing while editing
    });
  }

  // ── Ops & Roster ───────────────────────────────────────────────────────────────────────────────────────
  function renderOps() {
    var t = S.trip, h = host(), checks = checklist(), ready = checks.every(Boolean);
    var num = function (v) { return v == null ? '' : String(v); };
    var panel = document.querySelector('[data-panel="ops"]');
    var focused = document.activeElement && document.activeElement.name;
    panel.innerHTML = '<div class="st-ops"><div>' +
      '<div class="st-card"><h2>The offer</h2><p class="cc-sub">These fill the price card and the facts on the trip page.</p><div class="st-fields">' +
        '<div><label for="op-price">Price per player <small>USD</small></label><input id="op-price" name="price_per_player" inputmode="numeric" value="' + esc(num(t.price_per_player)) + '"></div>' +
        '<div><label for="op-fora">Fora estimate <small>per guest, USD</small></label><input id="op-fora" name="fora_estimate" inputmode="numeric" value="' + esc(num(t.fora_estimate)) + '"></div>' +
        '<div><label for="op-dates">Dates' + (wired() ? ' <small class="st-wired">connected to the Sheet and emails</small>' : '') + '</label><input id="op-dates" name="dates_text" maxlength="80" placeholder="May 3 – 9, 2027" value="' + esc(t.dates_text || '') + '"></div>' +
        '<div><label for="op-nights">Nights</label><input id="op-nights" name="nights" inputmode="numeric" value="' + esc(num(t.nights)) + '"></div>' +
        '<div><label for="op-guests">Max guests</label><input id="op-guests" name="max_guests" inputmode="numeric" value="' + esc(num(t.max_guests)) + '"></div>' +
        '<div class="wide"><label for="op-foraurl">Fora booking link <small>internal · never shown on the site</small></label><input id="op-foraurl" name="fora_url" type="url" maxlength="500" placeholder="https://…" value="' + esc(S.internal.fora_url || '') + '"></div>' +
        '<div class="wide"><label for="op-notes">Internal notes <small>never shown on the site</small></label><textarea id="op-notes" name="ops_notes" rows="3" maxlength="4000">' + esc(S.internal.ops_notes || '') + '</textarea></div>' +
      '</div></div>' +
      '<div class="st-card"><h2>Assigned host</h2><p class="cc-sub">Choosing a pro fills in their badge on the card, their photo on the page and their name in the questions.</p>' +
        '<label for="op-host">Host' + (wired() ? ' <small class="st-wired">connected to the Sheet and emails</small>' : '') + '</label><select id="op-host" name="host_ref"><option value="">No host yet</option>' + S.hosts.map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === t.host_ref ? ' selected' : '') + '>' + esc(x.name) + '</option>'; }).join('') + '</select>' +
        (h ? '<div class="st-host">' + (h.headshot_url ? '<img src="' + esc(h.headshot_url) + '" alt="">' : '') + '<span>Badge: <strong>' + esc(h.badge_text || 'NOW BOOKING') + '</strong><br>Question 3 reads “How much time will we spend with ' + esc(h.first_name) + '?”</span></div>' : '<div class="st-host"><span>Question 3 reads “How much time will we spend with the tennis pro?”</span></div>') +
      '</div>' +
      '</div>' +
      '<div><div class="st-card" data-gate><h2>Launch Gate</h2><p class="cc-sub">A trip can go Live only when all five are in place.' + (wired() ? ' <span class="st-wired">This trip’s stage is connected to the Sheet and emails.</span>' : '') + '</p>' +
        '<ul class="st-check">' + CHECKLIST.map(function (label, i) { return '<li class="' + (checks[i] ? 'on' : '') + '" data-check="' + label + '"><i>' + (checks[i] ? '✓' : '') + '</i>' + label + '</li>'; }).join('') + '</ul>' +
        '<div class="st-stages" role="group" aria-label="Stage">' + STAGES.map(function (s) { var blocked = s[0] === 'live' && !ready && t.stage !== 'live'; return '<button type="button" data-stage="' + s[0] + '" aria-pressed="' + (t.stage === s[0]) + '"' + (blocked ? ' disabled title="Complete the checklist first"' : '') + '>' + s[1] + '</button>'; }).join('') + '</div>' +
        '<p class="st-gate-msg" role="status">' + (t.stage === 'live' ? 'Live at /trips/' + esc(t.slug) + '.' : ready ? 'Ready to go live.' : 'Not ready: ' + CHECKLIST.filter(function (l, i) { return !checks[i]; }).join(', ') + '.') + '</p>' +
      '</div>' +
      '<div class="st-card st-roster-card" data-roster>' + rosterHtml() + '</div></div></div>';
    if (focused && panel.querySelector('[name="' + focused + '"]')) panel.querySelector('[name="' + focused + '"]').focus();
  }
  // ── The guest roster ───────────────────────────────────────────────────────────────────────────────────
  // Everyone on this trip's list in one table: requests for a place first (with who is coming, how many players
  // and a one-click deposit status), then the people who only asked to be kept posted.
  var DEPOSIT = [['none', 'No deposit'], ['requested', 'Deposit requested'], ['paid', 'Deposit paid']];
  function rosterHtml() {
    var requests = S.signups.filter(function (r) { return r.kind === 'request'; });
    var interest = S.signups.filter(function (r) { return r.kind !== 'request'; });
    var paid = requests.filter(function (r) { return r.deposit_status === 'paid'; }).length;
    var asked = requests.filter(function (r) { return r.deposit_status === 'requested'; }).length;
    var day = function (r) { return esc(new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })); };
    var head = '<h2>Guest roster</h2><p class="cc-sub">Who has requested a place, where their deposit stands, and who asked to be kept posted.</p>' +
      '<div class="st-tally"><span><strong>' + requests.length + '</strong> ' + (requests.length === 1 ? 'request' : 'requests') + '</span><span><strong>' + paid + '</strong> deposit' + (paid === 1 ? '' : 's') + ' paid</span><span><strong>' + asked + '</strong> requested</span><span><strong>' + interest.length + '</strong> keeping posted</span>' +
      (S.trip.max_guests ? '<span><strong>' + S.trip.max_guests + '</strong> max guests</span>' : '') + '</div>';
    if (!S.signups.length) return head + '<p class="cc-empty" style="margin-top:14px">Nobody yet. Requests arrive from “Request your place” on the trip page; “keep me posted” sign-ups arrive from the card.</p>';
    var rows = requests.map(function (r) {
      var dep = DEPOSIT.filter(function (x) { return x[0] === r.deposit_status; })[0] || DEPOSIT[0];
      var next = DEPOSIT[(DEPOSIT.map(function (x) { return x[0]; }).indexOf(dep[0]) + 1) % DEPOSIT.length];
      var partial = r.completion_status !== 'complete';
      return '<tr data-guest="' + esc(r.id) + '"><td class="cc-person"><strong>' + esc(r.name) + '</strong><a href="mailto:' + esc(r.email) + '">' + esc(r.email) + '</a><span class="st-when">' + day(r) + '</span></td>' +
        '<td data-l="Party">' + (partial ? '<span class="cc-tier partial">Step 1 only</span>' : esc(r.party || '—') + ' · ' + esc(r.players || '—') + (r.players === '1' ? ' player' : ' players')) + (r.note ? '<div class="cc-note">' + esc(r.note) + '</div>' : '') + '</td>' +
        '<td><button type="button" class="cc-status st-deposit" data-deposit="' + dep[0] + '" data-next="' + next[0] + '" aria-label="' + dep[1] + '. Click to mark ' + next[1] + '.">' + dep[1] + '</button></td></tr>';
    }).join('');
    var others = interest.map(function (r) {
      return '<tr><td class="cc-person"><strong>' + esc(r.name) + '</strong><a href="mailto:' + esc(r.email) + '">' + esc(r.email) + '</a><span class="st-when">' + day(r) + '</span></td><td data-l="Party"><span class="cc-tier C">Keep me posted</span></td><td></td></tr>';
    }).join('');
    return head + '<table class="cc-table st-roster"><thead><tr><th>Guest</th><th>Party</th><th>Deposit</th></tr></thead><tbody>' + rows + others + '</tbody></table><p class="st-gate-msg st-roster-msg" role="alert"></p>';
  }
  function setDeposit(id, next, button) {
    button.disabled = true;
    client.from('trip_interest').update({ deposit_status: next }).eq('id', id).select('id,deposit_status').then(function (res) {
      var msg = document.querySelector('.st-roster-msg');
      if (res.error || !res.data || res.data.length !== 1) { button.disabled = false; if (msg) { msg.textContent = 'That did not save. Try again.'; msg.className = 'st-gate-msg st-roster-msg error'; } return; }
      S.signups.forEach(function (r) { if (r.id === id) r.deposit_status = next; });
      document.querySelector('[data-roster]').innerHTML = rosterHtml();
      var again = document.querySelector('[data-guest="' + id + '"] .st-deposit');
      if (again) again.focus();
    });
  }

  function wireOps() {
    var panel = document.querySelector('[data-panel="ops"]');
    function intOrNull(v) { v = String(v).replace(/[^0-9]/g, ''); return v === '' ? null : Number(v); }
    panel.addEventListener('beforeinput', function (e) {
      var key = WIRED_OPS[e.target.name];
      if (e.target.tagName === 'SELECT' || !needsGuard(key)) return;
      e.preventDefault();
      var el = e.target;
      askGuard(key).then(function (ok) { if (ok) el.focus(); else el.blur(); });
    });
    panel.addEventListener('input', function (e) {
      var n = e.target.name, v = e.target.value;
      if (!n) return;
      // The host of a wired trip: put the old choice back, ask, and only then apply the new one.
      if (n === 'host_ref' && needsGuard('host')) {
        var select = e.target, wanted = v;
        select.value = S.trip.host_ref || '';
        askGuard('host').then(function (ok) { if (!ok) return; select.value = wanted; select.dispatchEvent(new Event('input', { bubbles: true })); select.dispatchEvent(new Event('change', { bubbles: true })); });
        return;
      }
      if (n === 'fora_url' || n === 'ops_notes') { S.internal[n] = v.trim(); dirty.internal = true; }
      else if (n === 'dates_text') { S.trip[n] = v.trim(); dirty.trip[n] = v.trim(); }
      else if (n === 'host_ref') { S.trip.host_ref = v || null; dirty.trip.host_ref = v || null; }
      else { var num = intOrNull(v); S.trip[n] = num; dirty.trip[n] = num; }
      touch();
      refreshGate();
    });
    panel.addEventListener('change', function (e) {
      if (e.target.name === 'host_ref') { renderOps(); renderPage(); }
      if (['price_per_player', 'fora_estimate', 'nights', 'max_guests', 'dates_text'].indexOf(e.target.name) >= 0) renderPage();
    });
    panel.addEventListener('click', function (e) {
      var dep = e.target.closest('.st-deposit');
      if (dep) { setDeposit(dep.closest('[data-guest]').getAttribute('data-guest'), dep.getAttribute('data-next'), dep); return; }
      var b = e.target.closest('[data-stage]');
      if (!b || b.disabled) return;
      setStage(b.getAttribute('data-stage'));
    });
  }
  // The checklist and the Live button follow what is typed, without redrawing the fields being typed in.
  function refreshGate() {
    var gate = document.querySelector('[data-gate]');
    if (!gate) return;
    var checks = checklist(), ready = checks.every(Boolean);
    CHECKLIST.forEach(function (label, i) { var li = gate.querySelector('[data-check="' + label + '"]'); li.className = checks[i] ? 'on' : ''; li.querySelector('i').textContent = checks[i] ? '✓' : ''; });
    var live = gate.querySelector('[data-stage="live"]');
    live.disabled = !ready && S.trip.stage !== 'live';
    if (S.trip.stage !== 'live') gate.querySelector('.st-gate-msg').textContent = ready ? 'Ready to go live.' : 'Not ready: ' + CHECKLIST.filter(function (l, i) { return !checks[i]; }).join(', ') + '.';
  }
  function gateMsg(text, error) { var m = document.querySelector('.st-gate-msg'); if (m) { m.textContent = text; m.className = 'st-gate-msg' + (error ? ' error' : ''); } }
  function setStage(next) {
    if (next === S.trip.stage) return;
    if (needsGuard('stage')) { askGuard('stage').then(function (ok) { if (ok) setStage(next); }); return; }
    var goingLive = next === 'live';
    if (goingLive && !checklist().every(Boolean)) { gateMsg('Complete the checklist first.', true); return; }
    gateMsg(goingLive ? 'Publishing…' : 'Saving…');
    var before = goingLive ? publish() : flush();
    before.then(function (ok) {
      if (!ok) throw new Error('not saved');
      return client.from('trips').update({ stage: next }).eq('id', S.trip.id).select('id,stage,badge,footer_note,cta_label,inquiry_url,whole_card_link').single();
    }).then(function (r) {
      if (r.error) throw r.error;
      Object.assign(S.trip, r.data);
      header(); renderOps();
      if (goingLive) QA.notify(client, 'live', S.trip.id);
      window.courtsideTrips.refresh();
    }).catch(function (err) { gateMsg(err && err.code ? QA.friendly(err) : 'That did not save. Try again.', true); });
  }

  function header() {
    $('st-title').textContent = S.trip.title || 'Untitled trip';
    document.title = (S.trip.title || 'Trip') + ' — Studio';
    var st = $('st-stage');
    st.hidden = false; st.textContent = (STAGES.filter(function (s) { return s[0] === S.trip.stage; })[0] || STAGES[0])[1]; st.className = 'st-stage' + (S.trip.stage === 'live' ? ' live' : '');
    var live = S.trip.stage === 'live';
    $('st-publish').hidden = !live;
    $('st-view').hidden = !live; $('st-view').href = '/trips/' + S.trip.slug;
  }
  function showTab(name) {
    [].forEach.call(document.querySelectorAll('.st-tabs [data-tab]'), function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-tab') === name)); });
    [].forEach.call(document.querySelectorAll('.st-panel'), function (p) { p.hidden = p.getAttribute('data-panel') !== name; });
    if (counter) counter.hidden = true;
    if (name === 'ops') renderOps();
    window.scrollTo(0, 0);
  }
  function fatal(title, text) { $('st-title').textContent = title; $('main').innerHTML = '<div class="st-note"><h1 style="font-size:40px">' + esc(title) + '</h1><p>' + esc(text) + '</p><p><a class="st-link" href="/admin">Back to Studio</a></p></div>'; }

  // ── Start ──────────────────────────────────────────────────────────────────────────────────────────────
  if (!auth || !auth.configured || !slug) { window.location.replace('/admin'); return; }
  auth.profile().then(function (p) {
    if (!p || p.role !== 'admin') { window.location.replace('/admin'); return null; }
    return auth.client();
  }).then(function (c) {
    if (!c) return;
    client = c;
    return Promise.all([
      client.from('trips').select('*').eq('slug', slug).maybeSingle(),
      client.from('hosts').select('id,slug,name,first_name,badge_text,headshot_url,profile_url').order('name'),
    ]).then(function (res) {
      if (res[0].error) throw res[0].error;
      if (!res[0].data) { fatal('No such trip', 'There is no trip at this address.'); return; }
      S.trip = res[0].data; S.hosts = res[1].data || [];
      return Promise.all([
        client.from('trip_page_drafts').select('content').eq('trip_id', S.trip.id).maybeSingle(),
        client.from('trip_pages').select('content').eq('trip_id', S.trip.id).maybeSingle(),
        client.from('trip_internal').select('fora_url,ops_notes').eq('trip_id', S.trip.id).maybeSingle(),
        client.from('trip_interest').select('id,name,email,kind,party,players,note,completion_status,deposit_status,created_at').eq('trip_id', S.trip.id).order('created_at', { ascending: false }),
      ]).then(function (r) {
        var saved = (r[0].data && r[0].data.content) || (r[1].data && r[1].data.content) || null;
        S.hadPublished = !!r[1].data;
        S.draft = TP.merge(S.trip, saved);
        S.internal = { fora_url: (r[2].data && r[2].data.fora_url) || '', ops_notes: (r[2].data && r[2].data.ops_notes) || '' };
        S.signups = r[3].data || [];
        header(); renderPage(); renderOps(); wirePage(); wireOps();
        [].forEach.call(document.querySelectorAll('.st-tabs [data-tab]'), function (b) { b.addEventListener('click', function () { showTab(b.getAttribute('data-tab')); }); });
        $('st-save').addEventListener('click', saveDraftClick);
        // "Request a Change", already knowing which trip and which tab it is about.
        $('st-change').addEventListener('click', function () {
          var tab = document.querySelector('.st-tabs [aria-selected=true]');
          window.courtsideChangeRequest.open({ client: client, tripId: S.trip.id, context: 'Trip: ' + S.trip.title + ' · ' + (tab ? tab.textContent : 'Studio') + ' (/admin/trips/' + S.trip.slug + ')' });
        });
        $('st-publish').addEventListener('click', function () {
          var b = $('st-publish'); b.disabled = true; b.textContent = 'Publishing…';
          publish().then(function (ok) { b.textContent = ok ? 'Published' : 'Not published'; setTimeout(function () { b.disabled = false; b.textContent = 'Publish changes'; }, 1400); }, function () { b.disabled = false; b.textContent = 'Publish changes'; pill('Not saved', 'error'); });
        });
        window.addEventListener('beforeunload', function (e) { if (isDirty() || saving) { flush(); e.preventDefault(); e.returnValue = ''; } });
        if (window.location.hash === '#ops') showTab('ops');
        window.courtsideStudio = { state: S, flush: flush };
      });
    });
  }).catch(function () { fatal('Could not load', 'Check your connection and reload.'); });
})();
