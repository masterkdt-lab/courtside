// public/cms/trip-page.js — the trip page template: /trips/<slug> for every trip built in Studio.
// It writes the same markup, with the same classes, as the hand-built Spanish Offseason page (public/pages.js
// trip()): title block, three-photo mosaic, three quick facts, "The experience", the day-by-day rhythm, the five
// questions and the sticky price card. All spacing and typography come from the site's stylesheets; nothing is
// styled here. Studio's page builder renders this same function with edit:true, so the editor is the page.
//
//   courtsideTripPage.render(trip, content, host, { edit })  → HTML
//   courtsideTripPage.defaults(trip)                         → starting content for a new page
//   courtsideTripPage.merge(trip, content)                   → content with every missing piece filled in
//   courtsideTripPage.faq(hostFirstName)                     → the five locked questions
//   courtsideTripPage.load(slug)                             → Promise<{ trip, content, host } | null>  (live trips only)
(function () {
  'use strict';
  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }
  function safeImage(u) { u = String(u == null ? '' : u); return /^(\/assets\/|https:\/\/|blob:)/.test(u) && !/[\s"'<>]/.test(u) ? u : ''; }
  function safeLink(u) { u = String(u == null ? '' : u); return /^(\/($|[^\/\\])|https:\/\/)/.test(u) && !/[\s"'<>]/.test(u) ? u : ''; }
  function money(n) { return '$' + Number(n).toLocaleString('en-US'); }
  function place(trip) { var l = String(trip.location || '').trim(); return l ? l.toLowerCase().replace(/(^|[\s,·-])([a-z])/g, function (m, a, b) { return a + b.toUpperCase(); }) : ''; }

  // Character limits the editor shows and the page respects (headlines stay short).
  var LIMITS = { eyebrow: 40, title: 60, subline: 70, dateline: 90, 'stat.strong': 28, 'stat.text': 44, 'experience.heading': 70, 'experience.paragraph': 420, 'rhythm.heading': 50, 'day.label': 12, 'day.title': 60, 'day.text': 110, 'pricing.eyebrow': 34, 'pricing.tagline': 80, 'pricing.notice': 160 };

  // Trips whose request flow is wired to the Google Sheet and the automated emails (today: the Spanish Offseason).
  // Their "Request your place" button keeps its own address, and Studio warns before the connected fields change.
  var WIRED = { 'spanish-offseason': { requestHref: '#/start' } };
  // The hand-built Spanish Offseason page (public/pages.js trip()), word for word, as page content: what Studio
  // shows for it until someone edits it.
  var PRESETS = { 'spanish-offseason': {
    eyebrow: 'TRAVEL WITH KATIE', subline: 'Costa Blanca, Spain · Six nights', dateline: 'Soft launch · January 10 – March 6, 2027. Weeks are forming.',
    photos: [{ url: '/assets/hero.webp', alt: 'A tennis player serving on a sunlit clay court' }, { url: '/assets/katie.jpg', alt: 'Katie on a clay court in Spain' }, { url: '/assets/spain.jpg', alt: 'Alicante castle and the Mediterranean' }],
    stats: [{ strong: '6 nights', text: 'Sunday to Saturday' }, { strong: '4–12 players', text: 'Private groups' }, { strong: 'Your kind of tennis', text: 'Time to play. Room to breathe.' }],
    experience: { heading: 'A place she knows.\nA week you’ll remember.', paragraphs: ['Join Katie on Spain’s Costa Blanca. Play at Club de Tenis Almoradí, settle into La Finca Resort and make time for the coast, good food and each other.', 'Katie enjoys the week with you. Courtside handles the planning and coordination, so everyone can be present.'] },
    rhythm: { heading: 'Your Sunday–Saturday rhythm.', days: [
      { label: 'SUNDAY', title: 'Arrive, exhale, meet the table.', text: 'Settle in and join the group for a welcome dinner.' },
      { label: 'MON–TUE', title: 'Clay mornings. Open afternoons.', text: 'Tennis with Katie, then the coast or your own pace.' },
      { label: 'WED', title: 'A little less scheduled.', text: 'Golf, spa, exploring or absolutely nothing.' },
      { label: 'THU–FRI', title: 'A few more hits. One great last dinner.', text: 'More tennis, shared moments and a relaxed finale.' },
      { label: 'SATURDAY', title: 'Until next time.', text: 'Breakfast and departure.' },
    ] },
    pricing: { eyebrow: 'YOUR WEEK IN SPAIN', tagline: 'Come with your people.\nOr meet them here.', notice: 'Final package, occupancy, extras and availability are confirmed in your personal proposal.' },
  } };

  function defaults(trip) {
    trip = trip || {};
    if (PRESETS[trip.slug]) return JSON.parse(JSON.stringify(PRESETS[trip.slug]));
    var where = place(trip) || 'your destination';
    var nights = trip.nights || 6;
    return {
      eyebrow: 'A HOSTED TENNIS WEEK',
      subline: (place(trip) ? place(trip) + ' · ' : '') + nights + ' nights',
      dateline: trip.dates_text || 'Dates to be announced.',
      photos: [{ url: trip.image_url || '', alt: trip.image_alt || trip.title || '' }, { url: '', alt: '' }, { url: '', alt: '' }],
      stats: [{ strong: nights + ' nights', text: 'Arrive, settle in, play' }, { strong: (trip.max_guests ? 'Up to ' + trip.max_guests + ' guests' : '4–12 players'), text: 'A small, good group' }, { strong: 'Your kind of tennis', text: 'Time to play. Room to breathe.' }],
      experience: { heading: 'A place worth the trip.\nA week you’ll remember.', paragraphs: [trip.description ? String(trip.description).replace(/\n/g, ' ') : 'Tennis in the morning, the place itself in the afternoon, and long dinners with good people.', 'Your host enjoys the week with you. Courtside handles the planning and coordination, so everyone can be present.'] },
      rhythm: { heading: 'Your rhythm.', days: [
        { label: 'DAY 1', title: 'Arrive, exhale, meet the table.', text: 'Settle in and join the group for a welcome dinner.' },
        { label: 'DAYS 2–3', title: 'Morning tennis. Open afternoons.', text: 'Play with your host, then explore or keep your own pace.' },
        { label: 'DAY 4', title: 'A little less scheduled.', text: 'A day for the place: wander, rest, or do absolutely nothing.' },
        { label: 'DAYS 5–6', title: 'A few more hits. One great last dinner.', text: 'More tennis, shared moments and a relaxed finale.' },
        { label: 'LAST DAY', title: 'Until next time.', text: 'Breakfast and departure.' },
      ] },
      pricing: { eyebrow: 'YOUR WEEK IN ' + String(where).toUpperCase(), tagline: 'Come with your people.\nOr meet them here.', notice: 'Final package, occupancy, extras and availability are confirmed in your personal proposal.' },
    };
  }
  // Fill every gap in saved content from the defaults, so an old or partial page always renders whole.
  function merge(trip, content) {
    var d = defaults(trip);
    var c = content && typeof content === 'object' ? content : {};
    function arr(a, n, fill) { a = Array.isArray(a) ? a.slice(0, n) : []; while (a.length < n) a.push(fill(a.length)); return a; }
    var out = {
      eyebrow: c.eyebrow != null ? c.eyebrow : d.eyebrow,
      subline: c.subline != null ? c.subline : d.subline,
      dateline: c.dateline != null ? c.dateline : d.dateline,
      photos: arr(c.photos, 3, function (i) { return d.photos[i]; }).map(function (p, i) { p = p || {}; return { url: p.url || (i === 0 && !c.photos ? d.photos[0].url : p.url) || '', alt: p.alt || '' }; }),
      stats: arr(c.stats, 3, function (i) { return d.stats[i]; }).map(function (s) { return { strong: (s && s.strong) || '', text: (s && s.text) || '' }; }),
      experience: { heading: c.experience && c.experience.heading != null ? c.experience.heading : d.experience.heading, paragraphs: c.experience && Array.isArray(c.experience.paragraphs) ? c.experience.paragraphs.slice(0, 4) : d.experience.paragraphs },
      rhythm: { heading: c.rhythm && c.rhythm.heading != null ? c.rhythm.heading : d.rhythm.heading, days: c.rhythm && Array.isArray(c.rhythm.days) ? c.rhythm.days.slice(0, 10).map(function (x) { return { label: (x && x.label) || '', title: (x && x.title) || '', text: (x && x.text) || '' }; }) : d.rhythm.days },
      pricing: { eyebrow: c.pricing && c.pricing.eyebrow != null ? c.pricing.eyebrow : d.pricing.eyebrow, tagline: c.pricing && c.pricing.tagline != null ? c.pricing.tagline : d.pricing.tagline, notice: c.pricing && c.pricing.notice != null ? c.pricing.notice : d.pricing.notice },
    };
    return out;
  }

  // The five questions are the same on every trip. Only the host's name in the third one changes.
  function faq(hostFirst) {
    var who = String(hostFirst || '').trim() || 'the tennis pro';
    var helper = String(hostFirst || '').trim() ? esc(hostFirst) + ' and Courtside help' : 'Courtside helps';
    return [
      { q: 'Can I come on my own?', a: 'Yes. Tell us when you request your place. ' + helper + ' shape a compatible group around your timing and tennis.' },
      { q: 'Can my partner come without playing?', a: 'Yes. Let us know who may join. Non-playing partner pricing and arrangements are confirmed in your proposal.' },
      { q: 'How much time will we spend with ' + esc(who) + '?', a: 'Every trip is tailored to the preferences of the group: shared tennis, selected meals and time of your own are shaped around what your people want, and your personal proposal sets out host time and free time. Don’t see exactly what you want? <a href="/private-groups" data-private-modal="trip-faq">Curate a private experience here.</a>' },
      { q: 'Is my place reserved when I send a request?', a: 'No. Courtside checks availability and prepares a proposal. Your place is confirmed only after the required booking steps.' },
      { q: 'What are the payment and cancellation terms?', a: 'Payment and cancellation terms are coming soon, and you’ll see them before any commitment.' },
    ];
  }

  function render(trip, content, host, opts) {
    opts = opts || {};
    trip = trip || {};
    var c = merge(trip, content);
    var edit = !!opts.edit;
    // In Studio every editable piece carries data-edit (where it is saved) and data-limit (its character limit).
    function e(path, limitKey, multiline) { return edit ? ' data-edit="' + path + '" data-limit="' + (LIMITS[limitKey] || 120) + '"' + (multiline ? ' data-multiline' : '') : ''; }
    function br(s) { return String(s == null ? '' : s).split(/\r?\n/).map(esc).join('<br>'); }
    function photo(i, cls) {
      var p = c.photos[i] || {};
      var src = safeImage(p.url);
      var inner = src ? '<img src="' + esc(src) + '" alt="' + esc(p.alt) + '">' : (edit ? '' : '<img src="/assets/court.jpg" alt="">');
      if (!edit) return inner;
      return '<div class="tp-slot' + (src ? '' : ' empty') + (cls ? ' ' + cls : '') + '" data-photo="' + i + '">' + inner + '<button type="button" class="tp-swap" data-photo-btn="' + i + '">' + (src ? 'Swap photo' : '+ Add photo') + '</button></div>';
    }
    var first = host && host.first_name ? host.first_name : '';
    var hostLink = host ? safeLink(host.profile_url) : '';
    var hostBlock = '';
    if (host && first) {
      var shot = safeImage(host.headshot_url);
      var inner = (shot ? '<img src="' + esc(shot) + '" alt="' + esc(host.name || first) + '">' : '') + '<span>Hosted by ' + esc(first) + (hostLink ? '<br><u>Meet your host ↗</u>' : '') + '</span>';
      hostBlock = hostLink && !edit ? '<a href="' + esc(hostLink) + '" class="hostinline">' + inner + '</a>' : '<div class="hostinline">' + inner + '</div>';
    }
    var price = trip.price_per_player != null && trip.price_per_player !== '' ? money(trip.price_per_player) : '';
    var priceLine = price ? price + ' per player for the tennis experience, paid to Courtside.' + (trip.fora_estimate != null && trip.fora_estimate !== '' ? ' Lodging and travel are booked separately through Fora, about ' + money(trip.fora_estimate) + ' per guest.' : ' Lodging and travel are booked separately.') : 'Pricing is being finalised. Request your place and we’ll send it with your proposal.';
    var title = esc(trip.title || 'Untitled trip');

    var days = c.rhythm.days.map(function (d, i) {
      return '<div class="day" data-day="' + i + '"><span' + e('rhythm.days.' + i + '.label', 'day.label') + '>' + esc(d.label) + '</span><div><strong' + e('rhythm.days.' + i + '.title', 'day.title') + '>' + esc(d.title) + '</strong><br><span class="tp-daytext"' + e('rhythm.days.' + i + '.text', 'day.text') + '>' + esc(d.text) + '</span>' +
        (edit ? '<button type="button" class="tp-row-x" data-remove-day="' + i + '" aria-label="Remove this row">Remove</button>' : '') + '</div></div>';
    }).join('');
    var paragraphs = c.experience.paragraphs.map(function (p, i) { return '<p' + e('experience.paragraphs.' + i, 'experience.paragraph', true) + '>' + br(p) + '</p>'; }).join('');
    var questions = faq(first).map(function (f) { return '<details><summary>' + f.q + '</summary><p>' + f.a + '</p></details>'; }).join('');

    return '<div class="triptitle"><div class="breadcrumb"><a href="/">Courtside</a> / <a href="/trips">Trips</a> / ' + title + '</div><div class="row"><div>' +
      '<div class="eyebrow"' + e('eyebrow', 'eyebrow') + '>' + esc(c.eyebrow) + '</div><h1' + (edit ? ' data-edit="@title" data-limit="' + LIMITS.title + '"' : '') + '>' + title + '</h1>' +
      '<p class="muted small"' + e('subline', 'subline') + '>' + esc(c.subline) + '</p><p class="muted small" style="margin-top:6px"' + e('dateline', 'dateline') + '>' + esc(c.dateline) + '</p></div>' + hostBlock + '</div></div>' +
      '<div class="mosaic">' + photo(0) + '<div class="side">' + photo(1) + photo(2) + '</div></div>' +
      '<section class="wrap tripbody"><div><div class="facts">' + c.stats.map(function (s, i) { return '<div><strong' + e('stats.' + i + '.strong', 'stat.strong') + '>' + esc(s.strong) + '</strong><span' + e('stats.' + i + '.text', 'stat.text') + '>' + esc(s.text) + '</span></div>'; }).join('') + '</div>' +
      '<section class="content-section"><div class="eyebrow">THE EXPERIENCE</div><h2' + e('experience.heading', 'experience.heading', true) + '>' + br(c.experience.heading) + '</h2>' + paragraphs + '</section>' +
      '<section class="content-section"><h2' + e('rhythm.heading', 'rhythm.heading') + '>' + esc(c.rhythm.heading) + '</h2>' + days + (edit ? '<button type="button" class="tp-add-row" data-add-day>+ Add a row</button>' : '') + '</section>' +
      '<section class="content-section"><h2>A few good questions.</h2>' + questions + (edit ? '<p class="tp-locked">These five questions are the same on every trip. The host’s name fills in by itself.</p>' : '') + '</section></div>' +
      '<aside class="sticky"><div class="eyebrow"' + e('pricing.eyebrow', 'pricing.eyebrow') + '>' + esc(c.pricing.eyebrow) + '</div>' +
      (price ? '<div><span class="price">' + price + '</span><span class="small muted"> per player</span></div>' : '<div><span class="price">On request</span></div>') +
      '<p class="small muted">' + esc(priceLine) + '</p><div class="divider"></div><p style="margin:0;font-size:14px"' + e('pricing.tagline', 'pricing.tagline', true) + '>' + br(c.pricing.tagline) + '</p>' +
      (WIRED[trip.slug] ? '<a class="btn full" href="' + WIRED[trip.slug].requestHref + '" style="margin-top:22px">Request your place ↗</a>' : '<a class="btn full" href="mailto:team@courtsidetravel.co" data-trip-request style="margin-top:22px">Request your place ↗</a>') + '<p class="small muted" style="text-align:center">A conversation starts here. No payment.</p><div class="divider"></div>' +
      '<div class="notice"' + e('pricing.notice', 'pricing.notice', true) + '>' + br(c.pricing.notice) + '</div><a class="back full" style="display:block;text-align:center" href="mailto:team@courtsidetravel.co">Have a question? Email Courtside ↗</a></aside></section>';
  }

  // A live trip, its published page and its host, in one request with the public key. null when there is no such
  // live trip (the database does not show visitors a page that is not live).
  function load(slug) {
    var cfg = window.COURTSIDE_SUPABASE || {};
    var base = String(cfg.url || '').replace(/\/+$/, '');
    if (!/^https:\/\//.test(base) || !cfg.anonKey || !/^[a-z0-9-]{1,80}$/.test(String(slug || ''))) return Promise.resolve(null);
    var select = 'id,slug,title,location,description,image_url,image_alt,stage,page_kind,dates_text,nights,price_per_player,fora_estimate,max_guests,host:hosts(name,first_name,headshot_url,profile_url),page:trip_pages(content)';
    return fetch(base + '/rest/v1/trips?slug=eq.' + slug + '&stage=eq.live&status=eq.published&select=' + select, { headers: { apikey: cfg.anonKey, authorization: 'Bearer ' + cfg.anonKey, accept: 'application/json' }, cache: 'no-store' })
      .then(function (res) { if (!res.ok) throw new Error('trip ' + res.status); return res.json(); })
      .then(function (rows) {
        var t = Array.isArray(rows) ? rows[0] : null;
        if (!t) return null; // (a hand-built page is returned too: its published content, if any, replaces the hand-built copy)
        var page = Array.isArray(t.page) ? t.page[0] : t.page;
        return { trip: t, content: page ? page.content : null, host: Array.isArray(t.host) ? t.host[0] : t.host };
      });
  }

  window.courtsideTripPage = { render: render, defaults: defaults, merge: merge, faq: faq, load: load, LIMITS: LIMITS, WIRED: WIRED };
})();
