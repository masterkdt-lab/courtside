// lib/email-studio.js — the emails Courtside Studio sends (lib/studio.js), through the existing mailer
// (lib/email.js sendEmail). Same palette and build as the other Courtside emails: tables, inline styles,
// web-safe fonts, 600px, with a plain-text twin. Pure functions: nothing here sends anything.
//   clubInquiryTeam(row)         to the team, the moment the short Club Courtside form is sent
//   privateInquiryGuest(row)     to the guest, at the same moment (their welcome)
//   privateInquiryTeam(row)      to the team, if the guest adds the optional details (with the tier)
//   privateInquiryFollowup(row)  to the guest, about 48 hours later, if nobody has marked them Contacted (two variants)
//   changeRequestEmail(row)      to the team and the developer, when an admin files a change request
//   tripRequestTeam(row) / tripRequestGuest(row)   when someone finishes "Request your place" on a Studio trip page
//   tripMilestone({...})         to the team, when a trip is created in Studio or goes live

import { SITE, TEAM_EMAIL } from './studio-config.js';

const C = { paper: '#f8f6f0', card: '#fffdf8', ink: '#302c24', muted: '#777368', line: '#dedbd1', green: '#344c3b', rust: '#a45b3c' };
const SERIF = "Georgia,'Times New Roman',serif";
const SANS = 'Helvetica,Arial,sans-serif';
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const has = (v) => String(v ?? '').trim() !== '';
export const TIER_LABEL = Object.freeze({ A: 'Tier A', B: 'Tier B', C: 'Tier C' });

// One shell for every Studio email: wordmark, a serif headline, body blocks, the footer.
function shell({ preheader, eyebrow, headline, blocks }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"><title>${esc(headline)}</title></head>
<body style="margin:0;padding:0;background:${C.paper};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;color:${C.paper};">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.paper};"><tr><td align="center" style="padding:28px 14px;">
<table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:100%;max-width:600px;">
<tr><td align="center" style="padding:6px 0 22px;font:italic 400 30px/1 ${SERIF};color:${C.ink};letter-spacing:-1px;">Courtside<div style="font:400 9px/1 ${SANS};letter-spacing:3px;color:${C.ink};padding-top:8px;font-style:normal;">TRAVEL CO.</div></td></tr>
<tr><td style="background:${C.card};border:1px solid ${C.line};border-radius:4px;padding:34px 32px 30px;">
${eyebrow ? `<div style="font:700 10px/1.4 ${SANS};letter-spacing:2px;text-transform:uppercase;color:${C.green};padding-bottom:14px;">${esc(eyebrow)}</div>` : ''}
<div style="font:400 28px/1.18 ${SERIF};color:${C.ink};letter-spacing:-.4px;padding-bottom:16px;">${esc(headline)}</div>
${blocks.join('\n')}
</td></tr>
<tr><td align="center" style="padding:20px 10px 4px;font:400 11px/1.6 ${SANS};color:${C.muted};">Courtside Travel Co. · <a href="${SITE}" style="color:${C.muted};">courtsidetravel.co</a></td></tr>
</table></td></tr></table></body></html>`;
}
const para = (html) => `<p style="margin:0 0 14px;font:400 15px/1.65 ${SANS};color:${C.ink};">${html}</p>`;
const quiet = (html) => `<p style="margin:0 0 14px;font:400 13px/1.6 ${SANS};color:${C.muted};">${html}</p>`;
const table = (rows) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:6px 0 16px;">${rows.filter(([, v]) => has(v)).map(([k, v]) => `
<tr><td style="padding:11px 16px 11px 0;border-top:1px solid ${C.line};font:600 13px/1.45 ${SANS};color:${C.muted};width:40%;vertical-align:top;">${esc(k)}</td><td style="padding:11px 0;border-top:1px solid ${C.line};font:400 15px/1.45 ${SANS};color:${C.ink};vertical-align:top;">${esc(v)}</td></tr>`).join('')}</table>`;
const button = (label, href) => `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 6px;"><tr><td style="background:${C.green};border-radius:3px;"><a href="${esc(href)}" style="display:inline-block;padding:13px 22px;font:600 13px/1 ${SANS};color:#ffffff;text-decoration:none;letter-spacing:.3px;">${esc(label)}</a></td></tr></table>`;

// "Europe", or "Open to anywhere" (the open_to_anywhere flag), or '' when not answered.
export const continentLabel = (row) => (row.open_to_anywhere ? 'Open to anywhere' : row.continent || '');
// yes | no | unsure, in words.
export const is2027Label = (row) => ({ yes: 'Yes', no: 'No', unsure: 'Not sure yet' }[row.is_2027] || '');

export function inquiryAnswers(row) {
  return [
    ['Name', row.first_name], ['Email', row.email], ['Where', row.destination], ['Continent', continentLabel(row)], ['For 2027?', is2027Label(row)], // continent: older inquiries only
    ['Total group size', row.group_size], ['Ready to explore this', row.committed], ['Note', row.note], ['Came from', row.source],
  ];
}

// "[Tier A] Private Trip Inquiry — Ana (Patagonia · 4+ locked in)"
export function privateInquiryTeam(row) {
  const tier = TIER_LABEL[row.intent_tier] || 'Tier C';
  const subject = `[${tier}] Private Trip Inquiry — ${row.first_name} (${row.destination} · ${row.committed})`;
  const answers = inquiryAnswers(row);
  const admin = `${SITE}/admin`;
  const text = [`${tier} · private trip inquiry`, '', ...answers.filter(([, v]) => has(v)).map(([k, v]) => `${k}: ${v}`), '', `Open the queue: ${admin}`, '', 'Reply to this email to reach them directly.', '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: `${row.first_name} · ${row.destination} · ${row.committed}`, eyebrow: `${tier} · Private trip inquiry`, headline: `${row.first_name} added details for ${row.destination}.`,
    blocks: [table(answers), button('Open the inquiries queue', admin), quiet('Reply to this email to reach them directly. Mark them Contacted in the queue and the 48-hour follow-up will not be sent.')] });
  return { to: TEAM_EMAIL, subject, text, html, replyTo: row.email };
}

// The moment the short form (where, first name, email) is sent: the team hears about it at once, with no tier
// yet, because the extra details are optional and may never come.
export function clubInquiryTeam(row) {
  const subject = `[New] Club Courtside Inquiry — ${row.first_name} (${row.destination})`;
  const answers = [['Name', row.first_name], ['Email', row.email], ['Where', row.destination], ['Came from', row.source]];
  const admin = `${SITE}/admin`;
  const text = ['New Club Courtside inquiry', '', ...answers.filter(([, v]) => has(v)).map(([k, v]) => `${k}: ${v}`), '', 'They have not added the extra details (2027, group size, how many are ready). If they do, a second email follows with their tier.', '', `Open the queue: ${admin}`, '', 'Reply to this email to reach them directly.', '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: `${row.first_name} · ${row.destination}`, eyebrow: 'Club Courtside · New inquiry', headline: `${row.first_name} is thinking about ${row.destination}.`,
    blocks: [table(answers), quiet('They have not added the extra details yet. If they do, a second email follows with their tier.'), button('Open the inquiries queue', admin), quiet('Reply to this email to reach them directly. Mark them Contacted in the queue and the 48-hour follow-up will not be sent.')] });
  return { to: TEAM_EMAIL, subject, text, html, replyTo: row.email };
}

// The guest's welcome, sent with the short form. row: { first_name, email, destination }.
export function privateInquiryGuest(row) {
  const subject = `Welcome to Club Courtside, ${row.first_name}`;
  const lines = [
    `Thank you for telling us about ${row.destination}.`,
    'Club Courtside is our off-menu side: private weeks shaped around one group, anywhere in the world. We take on a limited number each year, so every inquiry is read by a person.',
    'There is nothing more you need to do. If your week is one we can take on, one of us will write to you personally to talk it through. If anything changes in the meantime, just reply to this email.',
  ];
  const text = [`${row.first_name},`, '', ...lines.flatMap((l) => [l, '']), 'Warmly,', 'The Courtside team', '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: 'We take on a limited number of private weeks each year.', eyebrow: 'Club Courtside', headline: `Welcome to Club Courtside, ${row.first_name}.`,
    blocks: [...lines.map((l) => para(esc(l))), table([['Where', row.destination]]), para('Warmly,<br>The Courtside team')] });
  return { to: row.email, subject, text, html, replyTo: TEAM_EMAIL };
}

// The link in the follow-up that opens the extra-details view for this inquiry. It carries only the inquiry's id
// and its one-time token (no name, no email); the site reads it, opens the form and removes it from the address.
export const detailsLink = (row) => `${SITE}/?club=${encodeURIComponent(`${row.id}.${row.token}`)}`;

// About 48 hours after the inquiry, to anyone not yet marked Contacted. Two notes:
//   has_details  they already added the extra trip details: thank them for it; nothing more is asked.
//   otherwise    their inquiry is still under review; a green link invites them to add a little more (row.token).
export function privateInquiryFollowup(row) {
  const detailed = row.has_details === true || !row.token;
  const subject = detailed ? `Your Club Courtside inquiry: ${row.destination}` : `A little more about ${row.destination}?`;
  const link = detailed ? '' : detailsLink(row);
  const lines = detailed
    ? [
      `Thank you for filling out the extra trip information when you first wrote to us about ${row.destination}.`,
      'It makes a real difference: the more we know about a group, the easier it is to see the week, and that gives you more opportunity to be selected for one of the limited private weeks we take on each year.',
      'Your inquiry is with the team. If there is anything you would like to add, just reply to this email.',
    ]
    : [
      `Thank you for your request about ${row.destination}.`,
      'If you have not heard from our staff yet, your inquiry to take part in a private Club Courtside experience is still under review. We take on a limited number of private weeks each year and read every one.',
    ];
  const ask = 'In the meantime, see if you can give us a little more information. A few details about your group help us picture the week, and improve your chances in the curation process.';
  const text = [`${row.first_name},`, '', ...lines.flatMap((l) => [l, '']), ...(detailed ? [] : [ask, '', `Add a few details: ${link}`, '']), 'Warmly,', 'The Courtside team', '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: detailed ? 'Thank you for the extra details. Your inquiry is with the team.' : 'Your inquiry is still under review. A few more details help.', eyebrow: 'Club Courtside', headline: detailed ? 'Thank you for the extra detail.' : 'Your inquiry is still with us.',
    blocks: [para(`${esc(row.first_name)},`), ...lines.map((l) => para(esc(l))),
      ...(detailed ? [] : [para(`In the meantime, <a href="${esc(link)}" style="color:${C.green};font-weight:700;text-decoration:underline;">see if you can give us a little more information</a>. A few details about your group help us picture the week, and improve your chances in the curation process.`)]),
      para('Warmly,<br>The Courtside team')] });
  return { to: row.email, subject, text, html, replyTo: TEAM_EMAIL };
}

// ── "Request a Change" (admins) ────────────────────────────────────────────────────────────────────────────
export const CHANGE_REQUEST_TO = `${TEAM_EMAIL}, kc@nextwave.bet`;
// row: the change_requests row. Sent to the team and to the developer the moment it is filed.
export function changeRequestEmail(row) {
  const urgent = row.priority === 'Urgent';
  const subject = `${urgent ? '[Urgent] ' : ''}Change request — ${row.category}${has(row.context) ? ` · ${row.context}` : ''}`;
  const facts = [['Category', row.category], ['Page / trip', row.context], ['Priority', row.priority], ['From', row.created_by_email]];
  const admin = `${SITE}/admin`;
  const text = ['A change was requested in Courtside Studio.', '', ...facts.filter(([, v]) => has(v)).map(([k, v]) => `${k}: ${v}`), '', 'WHAT THEY ASKED FOR', String(row.description || ''), '', ...(has(row.screenshot_url) ? [`Screenshot: ${row.screenshot_url}`, ''] : []), `Open the log: ${admin}`, '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: String(row.description || '').slice(0, 110), eyebrow: `Change request${urgent ? ' · Urgent' : ''}`, headline: row.category,
    blocks: [table(facts), `<div style="font:700 10px/1.4 ${SANS};letter-spacing:2px;text-transform:uppercase;color:${C.green};padding:6px 0 8px;">What they asked for</div>`,
      para(esc(row.description).replace(/\n/g, '<br>')), ...(has(row.screenshot_url) ? [para(`<a href="${esc(row.screenshot_url)}" style="color:${C.green};font-weight:700;">View the screenshot</a>`)] : []), button('Open the change log', admin)] });
  return { to: CHANGE_REQUEST_TO, subject, text, html, ...(has(row.created_by_email) ? { replyTo: row.created_by_email } : {}) };
}

// ── "Request your place" on a Studio trip page ─────────────────────────────────────────────────────────────
// row: what trip_request_complete returns { name, email, party, players, note, trip_title, trip_slug, dates_text }.
export function tripRequestTeam(row) {
  const subject = `[Request] ${row.trip_title} — ${row.name} (${row.party} · ${row.players} ${row.players === '1' ? 'player' : 'players'})`;
  const answers = [['Trip', row.trip_title], ['Dates', row.dates_text], ['Name', row.name], ['Email', row.email], ['Coming', row.party], ['Players', row.players], ['Note', row.note]];
  const studio = `${SITE}/admin/trips/${row.trip_slug}#ops`;
  const text = [`A request for ${row.trip_title}`, '', ...answers.filter(([, v]) => has(v)).map(([k, v]) => `${k}: ${v}`), '', `Open the roster: ${studio}`, '', 'Reply to this email to reach them directly.', '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: `${row.name} · ${row.party} · ${row.players}`, eyebrow: `Request · ${row.trip_title}`, headline: `${row.name} would like a place.`,
    blocks: [table(answers), button('Open the roster', studio), quiet('Reply to this email to reach them directly. Their deposit status is tracked on the trip’s roster in Studio.')] });
  return { to: TEAM_EMAIL, subject, text, html, replyTo: row.email };
}
export function tripRequestGuest(row) {
  const subject = `Your request for ${row.trip_title}`;
  const lines = [
    `Thank you for asking about ${row.trip_title}${has(row.dates_text) ? ` (${row.dates_text})` : ''}.`,
    'Nothing is booked or charged yet. One of us will write to you personally with availability and a first proposal, usually within a couple of days.',
    'If anything changes in the meantime, just reply to this email.',
  ];
  const text = [`${row.name},`, '', ...lines.flatMap((l) => [l, '']), 'Warmly,', 'The Courtside team', '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: 'We’ll write to you personally with availability and a first proposal.', eyebrow: row.trip_title, headline: `We have your request, ${row.name}.`,
    blocks: [...lines.map((l) => para(esc(l))), table([['Coming', row.party], ['Players', row.players]]), para('Warmly,<br>The Courtside team')] });
  return { to: row.email, subject, text, html, replyTo: TEAM_EMAIL };
}

// event: 'created' | 'live'. checklist: [{ label, done }]. link: Studio (created) or the public page (live).
export function tripMilestone({ event, trip, checklist = [], link, by = '' }) {
  const live = event === 'live';
  const title = String(trip.title || 'Untitled trip');
  const subject = live ? `Now live: ${title}` : `New trip in Studio: ${title}`;
  const facts = [['Trip', title], ['Location', trip.location], ['Stage', live ? 'Live' : String(trip.stage || 'teaser').replace('_', ' ')], ['Dates', trip.dates_text], ['Price per player', trip.price_per_player != null ? `$${Number(trip.price_per_player).toLocaleString('en-US')}` : ''], ['Host', trip.host_name], [live ? 'Published by' : 'Created by', by]];
  const done = checklist.filter((c) => c.done).length;
  const text = [live ? `${title} is live.` : `${title} was created in Studio.`, '', ...facts.filter(([, v]) => has(v)).map(([k, v]) => `${k}: ${v}`), '',
    `LAUNCH CHECKLIST (${done} of ${checklist.length})`, ...checklist.map((c) => `${c.done ? '[x]' : '[ ]'} ${c.label}`), '', `${live ? 'Live page' : 'Open in Studio'}: ${link}`, '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const list = `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:4px 0 16px;">${checklist.map((c) => `
<tr><td style="padding:8px 0;border-top:1px solid ${C.line};font:400 14px/1.45 ${SANS};color:${c.done ? C.ink : C.muted};"><span style="display:inline-block;width:22px;color:${c.done ? C.green : C.rust};font-weight:700;">${c.done ? '✓' : '–'}</span>${esc(c.label)}</td></tr>`).join('')}</table>`;
  const html = shell({ preheader: `${done} of ${checklist.length} launch checks complete`, eyebrow: live ? 'Trip published' : 'New trip in Studio', headline: live ? `${title} is live.` : `${title} was added to Studio.`,
    blocks: [table(facts), `<div style="font:700 10px/1.4 ${SANS};letter-spacing:2px;text-transform:uppercase;color:${C.green};padding:6px 0 4px;">Launch checklist · ${done} of ${checklist.length}</div>`, list, button(live ? 'View the live page' : 'Open in Studio', link)] });
  return { to: TEAM_EMAIL, subject, text, html };
}
