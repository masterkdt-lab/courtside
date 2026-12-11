// public/cms/command-center.js — the /admin Command Center ("Courtside Studio"), shown to a signed-in admin by
// public/cms/admin.js. Three zones: Quick Add (the homepage lineup and "+ Float a trip"), the Trip Pipeline
// (trips by stage, with interest counts and readiness), and the Private Inquiries queue (Tier A first, with a
// one-click status). Everything is read and written with the admin's own sign-in; the database decides what
// that sign-in may do.
(function () {
  'use strict';
  if (window.courtsideCommandCenter) return;
  var T = window.courtsideTrips;
  var STAGES = [['live', 'Live'], ['in_progress', 'In Progress'], ['teaser', 'Teasers'], ['archived', 'Archived']];
  var STATUS = [['new', 'New'], ['contacted', 'Contacted'], ['proposal_sent', 'Proposal Sent']];
  var TIER_ORDER = { A: 0, B: 1, C: 2 };
  var Y2027 = { yes: 'Yes', no: 'No', unsure: 'Not sure yet' };
  var TRIP_SELECT = 'id,slug,title,location,description,stage,status,page_kind,display_order,dates_text,price_per_player,image_url,image_path,image_alt,badge,footer_note,cta_label,inquiry_url,whole_card_link,host_ref,host:hosts(first_name,name),internal:trip_internal(fora_url),draft:trip_page_drafts(content)';
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function one(x) { return Array.isArray(x) ? x[0] : x; }

  // The four readiness dots. Page Ready: a hand-built page, or a Studio page that has been started and has its hero photo.
  function readiness(t) {
    var draft = one(t.draft);
    var hero = draft && draft.content && draft.content.photos && draft.content.photos[0] && draft.content.photos[0].url;
    return [['Host', !!t.host_ref], ['Dates', !!String(t.dates_text || '').trim()], ['Pricing', t.price_per_player != null], ['Page Ready', t.page_kind === 'custom' || !!hero]];
  }

  function mount(root, client, profile) {
    var state = { trips: [], counts: {}, inquiries: [] };
    root.hidden = false;
    root.className = 'cc';
    root.innerHTML = '<div class="cc-top"><a class="cc-brand" href="/admin">Courtside<small>Studio</small></a><button type="button" class="cms-change-btn" data-change-open>Request a Change</button><span class="cc-who">' + esc(profile.email) + '</span><a class="cc-link" href="/">View site</a><button type="button" class="cc-link" data-signout>Log out</button></div>' +
      '<div class="cc-main">' +
      '<section class="cc-zone" data-zone="quick"><div class="eyebrow">QUICK ADD</div><h2>Test a destination</h2><p class="cc-sub">Publish a teaser card to gauge demand and capture emails—no dates, pricing, or full itinerary required.</p><div class="cc-cards" data-cc-cards></div></section>' +
      '<section class="cc-zone" data-zone="pipeline"><div class="eyebrow">TRIP PIPELINE</div><h2>Where every trip stands</h2><div data-cc-pipeline><p class="cc-empty">Loading…</p></div></section>' +
      '<section class="cc-zone" data-zone="inquiries"><div class="eyebrow">PRIVATE INQUIRIES</div><h2>Who’s asking for their own week</h2><p class="cc-sub">Tier A first. Mark someone Contacted and their 48-hour follow-up will not be sent.</p><div data-cc-inquiries><p class="cc-empty">Loading…</p></div></section>' +
      '<section class="cc-zone" data-zone="changes" id="changes"><div class="cc-zone-head"><div><div class="eyebrow">CHANGE REQUESTS</div><h2>What you’ve asked us to change</h2><p class="cc-sub">Everything filed with “Request a Change”, newest first, with where it stands.</p></div><button type="button" class="cms-change-btn" data-change-open>Request a Change</button></div><div data-cc-changes></div></section>' +
      '<p class="cc-msg" role="alert"></p></div>';
    var changeLog = window.courtsideChangeRequest ? window.courtsideChangeRequest.mountLog(root.querySelector('[data-cc-changes]'), client) : null;
    function msg(t) { root.querySelector('.cc-msg').textContent = t || ''; }

    function renderCards() {
      var shown = state.trips.filter(function (t) { return t.stage !== 'archived' && t.status === 'published'; });
      var live = shown.filter(function (t) { return T.isLive(t); });
      var soon = shown.filter(function (t) { return !T.isLive(t); });
      root.querySelector('[data-cc-cards]').innerHTML = live.concat(soon).map(function (t) { return T.card(t); }).join('') +
        '<button type="button" class="cms-add" data-float><span class="cms-plus" aria-hidden="true">+</span><span>Float a trip</span></button>';
    }
    function renderPipeline() {
      var html = STAGES.map(function (s) {
        var rows = state.trips.filter(function (t) { return t.stage === s[0]; });
        if (!rows.length && (s[0] === 'archived' || s[0] === 'in_progress')) return '';
        return '<div class="cc-group" data-stage="' + s[0] + '"><h3>' + s[1] + ' <span>' + rows.length + '</span></h3>' + (rows.length ? rows.map(function (t) {
          var n = state.counts[t.id] || 0;
          return '<div class="cc-row" data-trip-row="' + esc(t.slug) + '"><div><div class="cc-name">' + esc(t.title) + '</div><div class="cc-loc">' + esc(t.location || '—') + '</div></div>' +
            '<div class="cc-count"><strong>' + n + '</strong>' + (n === 1 ? 'interested' : 'interested') + '</div>' +
            '<div class="cc-dots">' + readiness(t).map(function (r) { return '<span class="cc-dot' + (r[1] ? ' on' : '') + '" title="' + r[0] + (r[1] ? ': done' : ': not yet') + '"><i></i>' + r[0] + '</span>'; }).join('') + '</div>' +
            '<a class="cc-open" href="/admin/trips/' + esc(t.slug) + '">Open Studio →</a></div>';
        }).join('') : '<p class="cc-empty">Nothing here yet.</p>') + '</div>';
      }).join('');
      root.querySelector('[data-cc-pipeline]').innerHTML = html || '<p class="cc-empty">No trips yet. Float one above.</p>';
    }
    function renderInquiries() {
      var rows = state.inquiries.slice().sort(function (a, b) {
        var ta = a.intent_tier in TIER_ORDER ? TIER_ORDER[a.intent_tier] : 3, tb = b.intent_tier in TIER_ORDER ? TIER_ORDER[b.intent_tier] : 3;
        return ta - tb || String(b.created_at).localeCompare(String(a.created_at));
      });
      if (!rows.length) { root.querySelector('[data-cc-inquiries]').innerHTML = '<p class="cc-empty">No private inquiries yet. They arrive from the “Make your own private trip” card and the trip pages.</p>'; return; }
      root.querySelector('[data-cc-inquiries]').innerHTML = '<table class="cc-table"><thead><tr><th>Name</th><th>Destination</th><th>For 2027?</th><th>Group size</th><th>Locked in</th><th>Tier</th><th>Status</th></tr></thead><tbody>' + rows.map(function (r) {
        var label = (STATUS.filter(function (s) { return s[0] === r.status; })[0] || STATUS[0])[1];
        var next = STATUS[(STATUS.map(function (s) { return s[0]; }).indexOf(r.status) + 1) % STATUS.length];
        var partial = r.completion_status !== 'complete';
        var place = r.open_to_anywhere ? 'Open to anywhere' : (r.continent || '');
        return '<tr data-inquiry="' + esc(r.id) + '"><td class="cc-person"><strong>' + esc(r.first_name) + '</strong><a href="mailto:' + esc(r.email) + '">' + esc(r.email) + '</a></td>' +
          '<td data-l="Destination">' + esc(r.destination) + (place ? '<div class="cc-note">' + esc(place) + '</div>' : '') + (r.note ? '<div class="cc-note">' + esc(r.note) + '</div>' : '') + '</td><td data-l="For 2027?">' + esc(Y2027[r.is_2027] || '—') + '</td><td data-l="Group size">' + esc(r.group_size || '—') + '</td><td data-l="Locked in">' + esc(r.committed || '—') + '</td>' +
          '<td><span class="cc-tier ' + (partial ? 'partial' : esc(r.intent_tier)) + '">' + (partial ? 'No details yet' : 'Tier ' + esc(r.intent_tier)) + '</span></td>' +
          '<td><button type="button" class="cc-status" data-status="' + esc(r.status) + '" data-next="' + next[0] + '" aria-label="Status: ' + label + '. Click to mark ' + next[1] + '.">' + label + '</button></td></tr>';
      }).join('') + '</tbody></table>';
    }
    function render() { renderCards(); renderPipeline(); renderInquiries(); }

    function load() {
      return Promise.all([
        client.from('trips').select(TRIP_SELECT).order('display_order', { ascending: true }),
        client.from('trip_interest').select('trip_id'),
        client.from('private_inquiries').select('id,first_name,email,destination,continent,open_to_anywhere,is_2027,group_size,committed,note,completion_status,intent_tier,status,created_at').order('created_at', { ascending: false }).limit(300),
      ]).then(function (res) {
        if (res[0].error) throw res[0].error;
        state.trips = res[0].data || [];
        state.counts = {};
        (res[1].data || []).forEach(function (r) { if (r.trip_id) state.counts[r.trip_id] = (state.counts[r.trip_id] || 0) + 1; });
        state.inquiries = res[2].data || [];
        render();
      }).catch(function (err) { msg(window.courtsideQuickAdd ? window.courtsideQuickAdd.friendly(err) : 'Could not load. Try again.'); });
    }

    root.addEventListener('click', function (e) {
      if (e.target.closest('[data-change-open]')) { window.courtsideChangeRequest.open({ client: client, context: 'Studio home (/admin)', onSaved: function () { if (changeLog) changeLog.reload(); } }); return; }
      if (e.target.closest('[data-signout]')) { window.courtsideAuth.signOut().then(function () { window.location.href = '/admin'; }); return; }
      var card = e.target.closest('[data-cc-cards] .card');
      var float = e.target.closest('[data-float]');
      if (card || float) {
        e.preventDefault();
        var trip = card ? state.trips.filter(function (t) { return t.id === card.getAttribute('data-trip-id'); })[0] : null;
        var last = state.trips.reduce(function (m, t) { return Math.max(m, Number(t.display_order) || 0); }, 0);
        window.courtsideQuickAdd.open({ client: client, trip: trip, lastOrder: last, onSaved: function () { load(); } });
        return;
      }
      var b = e.target.closest('[data-inquiry] .cc-status'); // the inquiries queue only; the change log handles its own
      if (b) {
        var id = b.closest('[data-inquiry]').getAttribute('data-inquiry');
        var next = b.getAttribute('data-next');
        b.disabled = true;
        client.from('private_inquiries').update({ status: next }).eq('id', id).select('id,status').then(function (res) {
          if (res.error || !res.data || res.data.length !== 1) { b.disabled = false; msg('That status did not save. Try again.'); return; }
          state.inquiries.forEach(function (r) { if (r.id === id) r.status = next; });
          msg(''); renderInquiries();
          var again = root.querySelector('[data-inquiry="' + id + '"] .cc-status');
          if (again) again.focus();
        });
      }
    });
    return load();
  }
  window.courtsideCommandCenter = { mount: mount, readiness: readiness };
})();
