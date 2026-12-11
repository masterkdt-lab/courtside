// lib/email-studio.js — the emails Courtside Studio sends (lib/studio.js), through the existing mailer
// (lib/email.js sendEmail). Same palette and build as the other Courtside emails: tables, inline styles,
// web-safe fonts, 600px, with a plain-text twin. Pure functions: nothing here sends anything.
//   privateInquiryTeam(row)      to the team, the moment a private inquiry is completed
//   privateInquiryGuest(row)     to the guest, at the same moment
//   privateInquiryFollowup(row)  to the guest, about 48 hours later, if nobody has marked them Contacted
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
    ['Name', row.first_name], ['Email', row.email], ['Where', row.destination], ['Continent', continentLabel(row)], ['For 2027?', is2027Label(row)],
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
  const html = shell({ preheader: `${row.first_name} · ${row.destination} · ${row.committed}`, eyebrow: `${tier} · Private trip inquiry`, headline: `${row.first_name} is thinking about ${row.destination}.`,
    blocks: [table(answers), button('Open the inquiries queue', admin), quiet('Reply to this email to reach them directly. Mark them Contacted in the queue and the 48-hour follow-up will not be sent.')] });
  return { to: TEAM_EMAIL, subject, text, html, replyTo: row.email };
}

export function privateInquiryGuest(row) {
  const subject = `We have your note, ${row.first_name}`;
  const lines = [
    `Thank you for telling us about ${row.destination}.`,
    'Jeff and the team are looking at your plans and your group now. One of us will write to you personally, usually within a couple of days, with a first idea of how the week could come together.',
    'There is nothing more you need to do. If something changes in the meantime, just reply to this email.',
  ];
  const text = [`${row.first_name},`, '', ...lines.flatMap((l) => [l, '']), 'Warmly,', 'The Courtside team', '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: 'Jeff and the team are reviewing your plans and will reach out personally.', eyebrow: 'Your private experience', headline: `We have your note, ${row.first_name}.`,
    blocks: [...lines.map((l) => para(esc(l))), table([['Where', row.destination], ['Continent', continentLabel(row)], ['Group size', row.group_size]]), para('Warmly,<br>The Courtside team')] });
  return { to: row.email, subject, text, html, replyTo: TEAM_EMAIL };
}

export function privateInquiryFollowup(row) {
  const subject = `Still thinking about ${row.destination}?`;
  const lines = [
    `A quiet follow-up on ${row.destination}. We did not want your note to sit.`,
    // Only someone who said the trip is for 2027 is told about the 2027 calendar; otherwise no year is assumed.
    row.is_2027 === 'yes'
      ? 'We keep our 2027 bespoke calendar deliberately small: a handful of private weeks, each planned by hand. That is what lets us give every group our full attention.'
      : 'We keep our bespoke calendar deliberately small: a handful of private weeks each year, each planned by hand. That is what lets us give every group our full attention, whenever the right moment for yours turns out to be.',
    'If you would like to talk it through, reply to this email and we will find fifteen minutes with Jeff. No preparation needed; a rough idea is plenty to start from.',
  ];
  const text = [`${row.first_name},`, '', ...lines.flatMap((l) => [l, '']), 'Warmly,', 'The Courtside team', '', 'Courtside Travel Co. · courtsidetravel.co'].join('\n');
  const html = shell({ preheader: 'Reply to find fifteen minutes with Jeff.', eyebrow: 'Your private experience', headline: `Still thinking about ${row.destination}?`,
    blocks: [para(`${esc(row.first_name)},`), ...lines.map((l) => para(esc(l))), para('Warmly,<br>The Courtside team')] });
  return { to: row.email, subject, text, html, replyTo: TEAM_EMAIL };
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
