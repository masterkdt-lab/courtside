# Trip cards: Supabase-backed inline CMS ("Edit Mode")

Branch: `feat/supabase-trip-cms` (cut from `concept-02-frontend` @ f251608). Status: **Phases 2 and 3 built and verified (2026-12-10). On branch `feat/supabase-trip-cms` for preview testing; not merged to production.** Sections 3–4 below are the Phase 1 proposal; where Phase 2 differs, section 7 is right.

## 1. What renders the cards today

- **Stack:** vanilla JS single-page app, plain CSS, no framework, no build step, no Tailwind. Vercel Hobby, 11 of 12 functions used. There is no React, so `<TripCard />` becomes one JS function, `tripCard(trip)`, returning the same HTML string.
- **Renderer:** `tripcard(type)` at the top of `public/pages.js`. All copy is hardcoded inside it.
- **Where it is used (4 places):**
  - Home `/` and `/spain` (same view): Spain, Mallorca, Charleston in `<div class="grid">`.
  - `/trips`: the same three cards (`public/app.js`, `pages` map).
  - `/hosts/katie`: the Spain card alone, in a 390px wrapper.
- **Two card shapes exist**, and the data model must cover both:
  - Spain: the whole card is a link; badge "HOSTED BY KATIE"; footer is two text spans; image zooms on hover.
  - Mallorca / Charleston: not a link; badge "COMING SOON"; footer is "Register your interest" + a "Keep me posted ↗" link to `#/waitlist`.
- **Not live, but related:** `public/js/trips.js` (7 trips) is only read server-side by `lib/lineup.js` for the waitlist. The waitlist dropdown's "Mallorca · future idea" / "Charleston · future idea" options are hardcoded in `app.js`.
- **Static copies:** `scripts/make-pages.js` writes `<noscript>` summaries and meta text naming the three trips.

## 2. Image container and cropping CSS (extracted verbatim)

Markup: `<div class="card-image"><img src alt><span class="tag image-tag">…</span></div>`

```css
/* styles.css */
img{display:block;width:100%;height:100%;object-fit:cover}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:25px}
.card{border:1px solid var(--line);background:#fffdf8;border-radius:4px;overflow:hidden}
.card>img,.card-image{height:245px;position:relative;overflow:hidden}
.card a img{transition:transform .4s}
.card a:hover img{transform:scale(1.025)}
.image-tag{position:absolute;top:15px;left:15px;background:var(--paper)}
/* v2.css */
.card-image img{object-position:center 35%}
/* <=800px (styles.css sets 280px, v2.css loads later and wins) */
.grid{grid-template-columns:1fr}
.card-image{height:260px}
```

So the crop is: fixed-height box (245px desktop, 260px at ≤800px), full column width, `object-fit:cover`, focal point `center 35%` for every card, 4px radius from the card's `overflow:hidden`. No aspect-ratio and no per-card position. None of this CSS changes. The preview modal renders `tripCard()` inside a real `.grid`-width column using the same stylesheets, so it is the same pixels.

## 3. Database

```sql
create type public.user_role  as enum ('admin','host','viewer');
create type public.trip_status as enum ('draft','published');

create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text, full_name text,
  role public.user_role not null default 'viewer',
  created_at timestamptz not null default now()
);
-- trigger on auth.users insert -> profiles row with role 'viewer'

create table public.trips (
  id uuid primary key default gen_random_uuid(),
  slug text unique not null,
  title text not null check (char_length(title) between 1 and 60),
  location text not null default '',          -- eyebrow, e.g. COSTA BLANCA, SPAIN
  description text not null default '',       -- newline = line break; max 200
  badge text not null default 'COMING SOON',  -- tag over the image
  footer_note text not null default 'Register your interest',
  cta_label text not null default 'Keep me posted ↗',
  inquiry_url text not null default '#/waitlist'
    check (inquiry_url ~ '^(/|#/|https://)'), -- blocks javascript: links
  whole_card_link boolean not null default false,  -- Spain-style card
  image_url text not null,                    -- /assets/… or a Storage public URL
  image_path text,                            -- Storage object path; null for seeded site assets
  image_alt text not null default '',
  host_name text, host_id uuid references public.profiles(id) on delete set null,
  status public.trip_status not null default 'published',
  display_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),   -- trigger-maintained
  updated_by uuid references auth.users(id)
);

create function public.is_admin() returns boolean
  language sql stable security definer set search_path = public as
  $$ select exists (select 1 from profiles where id = auth.uid() and role = 'admin') $$;
```

**RLS (enabled on both tables):**

| Table | Operation | Who |
|---|---|---|
| trips | select | anyone where `status = 'published'`; admins all rows |
| trips | insert / update / delete | `is_admin()` only (both `using` and `with check`) |
| profiles | select | own row; admins all rows |
| profiles | insert / update / delete | no client policy at all, so nobody can promote themselves; roles are set in the SQL editor |

**Storage:** bucket `trip-images`, public read, 5 MB limit, `image/jpeg|png|webp` only (enforced by the bucket, not just the browser). `storage.objects` policies: insert / update / delete only when `bucket_id = 'trip-images' and is_admin()`.

**Auth settings:** public sign-ups off; Jeff's and KC's users created in the dashboard, then promoted to `admin` by SQL. The browser only ever holds the anon key. The service-role key is not used anywhere, including the server.

**Seed:** three rows reproducing today's cards exactly, pointing at the existing `/assets/katie.jpg`, `mallorca.jpg`, `charleston.jpg` (`image_path` null, so deleting a seeded trip never touches site assets).

## 4. File changes

| File | Change |
|---|---|
| `supabase/migrations/0001_trip_cms.sql`, `supabase/seed.sql` | schema, RLS, bucket, seed |
| `public/trip-card.js` (new) | `tripCard(trip)`, the one renderer; every field HTML-escaped |
| `public/trips-data.js` (new) | reads published trips with a plain `fetch` to Supabase REST (no SDK for visitors); built-in copy of the three seeded trips as fallback; last good result cached in localStorage |
| `public/supabase-config.js` (new) | project URL + anon key (public by design) |
| `public/pages.js`, `public/app.js` | grids on `/`, `/spain`, `/trips`, `/hosts/katie` call `tripCard()` over the data |
| `public/admin.html` + `public/admin.js` (new) | `/admin` sign-in page: noindex, not in the nav or sitemap, disallowed in robots.txt |
| `public/edit-mode.js` + `public/edit-mode.css` (new) | toolbar, hover controls, `+` tile, add/edit modal with live preview, delete confirm. Loaded only when a session exists, so visitors download none of it |
| `public/vendor/supabase.js` (new) | pinned, self-hosted supabase-js; loaded only on `/admin` and for signed-in admins |
| `scripts/dev-server.js`, `scripts/make-pages.js` | serve/write the new files |
| `scripts/verify-rls.js` (new) | Phase 3: proves each permission boundary against the real project as anonymous, viewer and admin |
| `tests/`, `tests/e2e/` | card renders identically from data (HTML compared with today's); edit-mode flows with Supabase stubbed |

No new Vercel function, no new env var on Vercel.

## 5. Edge cases

- **Supabase slow, down or paused** (free projects pause after a week with no requests): cards paint immediately from the cached/built-in copy, then refresh. The homepage is never empty.
- **Huge phone photos:** the browser resizes to 1440px wide JPEG before upload, so a 9 MB photo becomes ~200 KB. The crop is unaffected. HEIC that the browser cannot decode gets a clear message.
- **Image swap / delete order:** upload new → save row → remove old file. A failure midway leaves a harmless orphan file, never a card with a missing image.
- **Zero or 4+ trips:** the grid wraps to further rows of three; with none, the section heading hides. Needs a look in Phase 3 for 4, 5 and 7 cards.
- **Deleting Spain:** the Katie page hides its "Katie's collection" block rather than showing an empty box.
- **Session expiry mid-edit:** the save fails with "Sign in again", form contents kept.
- **Two admins at once:** last save wins.
- **Viewer / host signs in:** no toolbar, and the database refuses writes regardless.
- **Not updated by the CMS in V1:** the waitlist dropdown options, the `<noscript>`/search-engine text and the Spain trip page itself. If Jeff deletes Mallorca, "Mallorca · future idea" still appears in the waitlist form until changed in code.
- **Not in V1:** drag-to-reorder (new trips append; `display_order` is there for later), a drafts UI, host self-service.

## 6. Decisions (KC, 2026-12-10)

- No Supabase project existed; it is created from the CLI once KC runs `npx supabase login`.
- Email + password, public sign-ups off. Roles: `admin`, `host`, `captain`, `guest` (default). KC and Jeff are `admin`; Katie is `host`.
- `/`, `/spain`, `/trips` and `/hosts/katie` read the same trips; Edit Mode controls on the homepage only.
- Modal: Image, Title, Location, Description, plus a collapsed "Card details" group defaulting to COMING SOON.
- `fora_url` and `internal_notes` for V2 ops, admin-only.
- The waitlist dropdown, the Google Sheet, Drive and every automated email are not touched. Supabase is additive.

## 7. Phase 2 as built

- `supabase/migrations/20261210000000_trip_cms.sql`: everything in section 3 with these changes:
  - Role enum is `admin | host | captain | guest`.
  - `fora_url` and `internal_notes` are in their own table, `trip_internal` (admin-only for every operation), not columns of `trips`. Row Level Security hides rows, not columns, so as columns of `trips` every visitor could have read them.
  - `inquiry_url` and `image_url` are checked by the table (no `javascript:`, `http:`, `//host` or quote characters), so a bad link is refused even from an admin.
  - `updated_by` is set by the database from the signed-in user.
  - Table privileges are granted explicitly; no client has any write privilege on `profiles`.
- `supabase/seed.sql` (the three cards, re-runnable) and `supabase/assign-roles.sql` (promote by email, after invitations).
- `public/admin.html`, `public/cms/admin.js`, `public/cms/auth.js`, `public/cms/supabase-config.js` (empty until the project exists; while empty the CMS is off and nothing changes for visitors), `public/cms/vendor/supabase-2.119.2.js` (pinned).
- `/admin` is noindex and linked from nowhere. It is deliberately **not** listed in robots.txt, which would advertise the address.
- Accounts are created by invitation: each person sets their own password from the email link. Nobody else ever handles it.
- Tests: `tests/supabase.rls.test.js` runs the real migration and seed in an in-process Postgres and tries every boundary as anonymous, guest, host, captain and admin (10 tests). `tests/e2e/admin.test.js` drives `/admin` in a browser against a stand-in for Supabase (8 tests).

## 8. Audit: the organizer / private-group pages (for the Captain Trip Hub; nothing modified)

Two separate things exist.

**A. The organizer hub (built in Concept 02 Wave 2, hidden from guests since the soft launch).**
- Pages: hash routes of the SPA, rendered in `public/app.js`: `#/group` (organizer's page), `#/join/CSM-…` (personal link), `#/join-group/CSG-…` (shared link), `#/preferences`, `#/proposal`, `#/payment`, `#/trip-home`, `#/arrival`. They are in `SOFT_HIDDEN`, so guests are sent to the Spain page; `?demo=1` still opens them.
- Identity: a signed `cs_member` cookie set by `POST /api/inquiry` (group path) or `POST /api/member` (`open` / `join`); checked by `requireMember()` in `lib/access.js`. No passwords, no accounts.
- Routes: `api/inquiry.js` (creates the request, the group and the organizer's member row), `api/group.js`, `api/member.js`, `api/concierge.js`, `api/proposal.js`, `api/payments.js`.
- How it writes to the Sheet: every route calls the facade `lib/store.js`, which forwards to `lib/store.sheets.js` (service account, `lib/store.sheets.client.js`) or `lib/store.mock.js` in tests. Tabs: Requests, Groups, GroupMembers, ConciergeRequests, Proposals, Payments, Settings (`lib/store.columns.js`). Rows are appended or patched by id (`CSG-`, `CSM-`…); nothing is deleted (`removed` = TRUE).

**B. The live "Build your own tennis camp" form (the current private-group intake).**
- Page `/private-groups` and `#/build-your-camp`; `POST /api/private-groups` (served by `api/lineup.js` through a rewrite) → `lib/private-groups.js` → `store.upsertPrivateGroup()` → the "Private Groups" tab, one row per `PG-…` id, saved step by step; reminder and team-alert emails hang off the same file.

**Where a dual-write would go:** `lib/store.js` is the single seam. Each write function there (`appendGroup`, `updateGroup`, `appendMember`, `updateMember`, `upsertPrivateGroup`, …) can, after the Sheet write succeeds, hand the same row to a Supabase mirror that is not awaited and whose failure is only logged, so the Sheet stays the source of truth and a Supabase outage cannot fail a request. That mirror runs on the server and would be the first use of a server-only key (a Vercel environment variable, never in `public/`). The captain role and `profiles` are already in the schema; the hub's tables (`groups`, `group_members`, …) are a later migration.

## 9. Supabase project (created 2026-12-10)

- Project `courtside`, ref `blpemkpfkqfutzdbuezy`, region us-east-1, in the `nextwave` organization. Dashboard: https://supabase.com/dashboard/project/blpemkpfkqfutzdbuezy
- Applied from this repo with the CLI: the migration (`supabase db push`), `seed.sql`, `assign-roles.sql`, and the Auth settings in `supabase/config.jsonc` (`supabase config push`): sign-ups off, 10-character passwords, email links valid 24 hours, redirects limited to `/admin` on production, this branch's preview and localhost.
- `public/cms/supabase-config.js` holds the project address and the publishable key. The database password is in `.env` (git-ignored) as `SUPABASE_DB_PASSWORD`. No secret key is stored anywhere in the repo or on Vercel.
- Accounts: kc@nextwave.bet, jk@nextwave.bet and katie.dellich@gmail.com are `admin`; team@courtsidetravel.co is `host`. They are created without passwords (invite in the dashboard; the profile row arrives as `guest`); each person chooses a password of at least 10 characters from the one-time link, then `supabase/assign-roles.sql` raises the role. The script does not create the auth user.

## 10. Phase 3 as built

- `public/cms/trips.js`: `courtsideTrips.card()` is the only place a trip card is written. Home, `/spain`, `/trips`, Katie's page and the Edit Mode preview all call it. `tests/trip-card.test.js` proves it writes the same HTML the hand-written cards had (fixture captured before the change).
- Visitors: one plain request to Supabase per page load (no library). Cards come from the last good answer kept in the browser, else the built-in copy; a first visit holds the cards invisible for at most 1.5 s so nobody sees a built-in card swap. Supabase down: built-in cards.
- `public/cms/edit-mode.js` + `.css`: fetched only by a browser holding a sign-in, active only for `admin`, homepage only. Toolbar (Edit Mode switch, Log out); pencil and red trash on hover; a card-sized `+` tile; add/edit dialog with a live preview at the real card width (Desktop / Phone switch); delete confirmation naming the trip.
- Photos are resized in the browser to 1440px wide JPEG before upload. Replacing or deleting removes the old file from the bucket; images that are site assets are never deleted.
- Verified: `tests/e2e/trip-cms.test.js` (13 browser tests against a stand-in), `scripts/verify-rls.js` (15 anonymous checks against the live project), and one full live round trip with a temporary account (guest refused everywhere; as admin: add with photo, edit, replace photo, delete; storage left empty; account removed).

## 11. Known limits

- Password-reset and invitation **emails** use Supabase's built-in mailer, which only delivers to members of the Supabase organization and is rate-limited. Until a mail provider (SMTP) is added in the dashboard, "Forgot your password?" will not reach Jeff or Katie; set-password links are generated by hand instead.
- The browser now contacts `supabase.co` on pages with trip cards. The privacy page's list of services does not mention it yet.
- Not driven by the CMS: the waitlist dropdown, the `<noscript>`/search-engine summaries, the Spain trip page.
- No drag-to-reorder and no drafts screen in V1 (`display_order` and `status` exist).

## 12. Homepage row and the private-trip card (KC, 2026-12-10)

- The homepage (and `/spain`) show the trips in **one row that scrolls sideways** (`courtsideTrips.row()`; CSS in `public/v2.css`): flex, scroll-snap, each card `(row − 2 gaps) / 3` wide, which is the width the three-column grid gave it; one card wide at ≤800px. The row runs into the page's right margin so the next card peeks in. Round arrow buttons appear only when there is more to scroll in that direction (not on phones, where it is swiped). `/trips` and Katie's page are unchanged.
- A permanent **"Make your own private trip"** card ends the row for every visitor. It is not in Supabase: it is defined in `public/cms/trips.js` and written by the same `card()`; image `public/assets/private-trip.jpg` (1080px wide, from the photo KC supplied); the whole card links to `/private-groups`. It has no edit or delete controls.
- Edit Mode puts the `+ Add Trip` tile after the last database trip and before the private card; a saved trip is scrolled into view.

## 13. Carousel polish, card hierarchy and trip interest (KC, 2026-12-10)

Supersedes the row details in section 12 where they differ.

- **Full-bleed row.** The track spans the visible window; the first card starts under the "Good company." heading (`--inset`) and cards scroll on to the window's left edge. Card width is unchanged: (content − 2 gaps) / 3, one card on phones. `--trip-vw` (set by `trips.js`) is the window width without a classic scrollbar, so the page never scrolls sideways.
- **Edge fades** in the page colour: right while more remains, left only after the row has moved.
- **Arrows** are round ← → buttons in the section header beside "Explore the collection"; hidden when everything fits, faded and disabled at either end; not shown on phones. Nothing floats over the photos.
- **Order on the homepage row:** live trips (`whole_card_link = true`) by `display_order` → the private-trip card → Coming Soon trips (`whole_card_link = false`) by `display_order`. `/trips` keeps plain database order. Edit Mode's `+ Add Trip` tile is last.
- **Hierarchy** (`data-kind` on each card, CSS in `public/v2.css`), on every page that shows cards: live and private cards are full colour, dark pill badge, lift and 1.03 zoom on hover; Coming Soon cards have a softened photo, a quiet pill, a recessed surface and no zoom.
- **Interest dialog.** With Edit Mode off, a click anywhere on a Coming Soon card opens a dialog for that trip (photo, location, title, first name + email, confirmation). With Edit Mode on the card is inert. If the CMS is off or the database was not reached, the card's own link works as before.
- **`trip_interest`** (`supabase/migrations/20261211000000_trip_interest.sql`): `id, trip_id, trip_title, name, email, created_at`. Anyone may insert for a published trip (those four columns only); admins alone select and delete; nobody updates. A repeat for the same trip and address is stored once and answered the same way; 300 sign-ups an hour is the ceiling. The Google Sheet waitlist is not involved.
- Sign-ups are read in the Supabase dashboard (Table editor → `trip_interest`). They do not email the team and do not appear in the Sheet.

## 14. Courtside Studio (KC, 2026-12-10) — branch `feat/courtside-studio`

**Guardrail.** `/spain`, `/private-groups`, the Sheet store (`lib/store.js`) and the mailer (`lib/email.js`) are as they were; the new server code only calls `sendEmail`. One existing route file changed, by four added lines: `api/lineup.js` now also hands three Studio addresses to `lib/studio.js`, exactly as it already hands `/api/private-groups` to `lib/private-groups.js`. That is forced by the Hobby plan: it allows 12 functions and the middleware counts as one, so a twelfth route file fails to deploy (the first Studio build did). `vercel.json` gained rewrites and one cron; the existing ones are unchanged. New files: `lib/studio.js`, `lib/studio-config.js`, `lib/email-studio.js`.

**Database** (`supabase/migrations/20261211010000_studio.sql`, applied):
- `trips.stage` (`teaser` / `in_progress` / `live` / `archived`) drives the card through a trigger: live template trips link to `/trips/<slug>` with the host's badge; everything else is Coming Soon; archived is hidden from visitors. Also `page_kind` (`custom` for the hand-built Spain page), `host_ref`, `dates_text`, `nights`, `price_per_player`, `fora_estimate`, `max_guests`.
- `hosts` (public read; Katie seeded). `media`, the Courtside Library, with seven tags (public read; eight site photos seeded).
- `trip_page_drafts` (admins only) and `trip_pages` (public only while the trip is live). Two tables because row security cannot hide a column.
- `private_inquiries`: no visitor access. Written through `private_inquiry_start` (saves the partial row, returns id + token) and `private_inquiry_complete` (needs the token, once; sets the tier: 4+ locked in = A, 2–3 committed = B, just me = C). Admins read, and may change `status` only.
- `server_tokens` + `private_followups_due` / `private_followup_sent`: what the daily job is allowed to do, and nothing else.
- `trip_interest.kind` (`interest` / `request`).

**Server** (`lib/studio.js`, reached through `api/lineup.js`):
- `POST /api/private-inquiry` step 1 and step 2; step 2 sends the team email (`[Tier A] Private Trip Inquiry — Name (Destination · Locked-in)`) and the guest's confirmation.
- `GET /api/private-inquiry-followups`, daily at 17:30 UTC (Vercel Hobby crons are daily, production only): the 48-hour note, for finished inquiries still New, once each. So it lands 48–72 hours after the inquiry.
- `POST /api/studio-notify`: "created" and "live" emails to team@courtsidetravel.co, after asking the database whether the caller is an admin.
- No database secret anywhere. **At merge, production needs one new Vercel variable, `STUDIO_SERVER_TOKEN`,** whose SHA-256 goes in `server_tokens`; until then the follow-up job answers "not configured" and sends nothing. It also uses the existing `CRON_SECRET`.

**Front end**
- `public/cms/trip-page.js`: the trip page template (Spain's markup and CSS) at `/trips/<slug>`; the five questions are fixed, the third carries the host's first name (or "the tennis pro") and the link that opens the private-experience modal. "Request your place" saves name + email to `trip_interest` as a `request`.
- `public/cms/private-modal.js`: the two-step modal with the three-segment progress line; opened by the private-trip card and the trip-page link. If its file cannot load, those links go to `/private-groups` as before.
- `/admin` → `public/cms/command-center.js`: Quick Add (lineup + "Float a trip"), Trip Pipeline (by stage, interest count, four readiness dots, Open Studio), Private Inquiries (Tier A first, one-click status).
- `/admin/trips/<slug>` → `public/admin/studio.html` + `public/cms/studio.js`: Page Builder (edit on the page, character counters, photo slots with This Trip / Courtside Library, autosave, the always-clickable Save Draft) and Ops & Roster (offer, host, sign-ups, Launch Gate).
- `public/cms/quick-add.js`: the four-field dialog and the photo picker, shared by `/admin`, Studio and the homepage's Edit Mode (which lost its implementation fields).

**Known limits**
- Studio-built trip pages are rendered in the browser: search engines and link previews get the homepage's title and description for them, not the trip's.
- A new trip has no booking pipeline; its "Request your place" is a name-and-email request, read in Studio.
- A live trip's public page changes only on "Publish changes"; its price, dates and host (the trip's own row) change as soon as they are saved.
- Hosts are managed in the database for now (no screen to add a pro).
- Verified: 23 database permission tests, 11 server tests, 12 new browser tests, and one live round trip with a temporary admin (float → build → launch → public page → request → private inquiry → queue), cleaned up afterwards.

## 15. Card layout and Club Courtside (KC, 2026-12-11)

- Nothing sits on the photo any more. The badge (status or host) reads in the eyebrow after the place: `COSTA BLANCA, SPAIN · HOSTED BY KATIE`, `THE MEDITERRANEAN · COMING SOON`. The private card's eyebrow is `BESPOKE · ANYWHERE YOU WANT`.
- Every card is a column with its footer at the bottom; footers are one height (room for a two-line note), so the divider and the action row are level across a row. Descriptions hold to two lines with an ellipsis; titles are one size and wrap rather than shrink. CSS only (`public/v2.css`), on every page that shows cards and in the Quick Add preview.
- Coming Soon photos stay softened at rest and return to full colour on hover, press or keyboard focus. No blur.
- Quick Add notes "about 90 characters · the card shows two lines" and counts as you type; it is guidance, not a limit.
- The private card is titled **Club Courtside** with the two-sentence description. The modal it opens is unchanged.
- No server, Sheets or email file was touched in this pass.

## 16. Private Experience modal, step 2 refresh (KC, 2026-12-11)

- Step 2 now asks: **Which continent are you hoping to play on?** (a 3×2 grid of North America, Europe, South America, Africa, Asia, Oceania, with a full-width "Open to anywhere" beneath), **Is this trip for 2027?** (Yes / No / a quieter "I don't know yet", each with a circle that fills green), then the unchanged group size, readiness and optional note. "Rough timing" is gone. Subhead: "Share a few details so Jeff can map out tailored options and follow up with next steps."
- Database (`supabase/migrations/20261211020000_private_inquiry_step2.sql`, applied): `private_inquiries` gains `continent`, `open_to_anywhere` and `is_2027` (`yes` / `no` / `unsure`); `private_inquiry_complete` takes them. "Open to anywhere" stores the flag and no continent. The old `timing` column stays and is no longer written.
- `POST /api/private-inquiry` step 2 payload: `{ continent | openToAnywhere, is2027, groupSize, committed, note }`. The team email lists "Continent" and "For 2027?"; the guest's confirmation shows the continent. The `/admin` queue shows the continent under the destination and a "For 2027?" column in place of Timing.
- Coming Soon photos now resaturate over 0.3s.
- Changed for this: `lib/studio.js`, `lib/email-studio.js` (both Studio's own), the modal, the queue and CSS. No Sheets or mailer file, no new function.
- Coming Soon cards fade as one: the photo's saturation, the card surface (beige to the standard ivory, with its border) and the title colour all use the same `0.3s ease` (`--soon-fade`) on hover, press and keyboard focus, and return together.

## 17. Request your place, the guest roster and deposits (KC, 2026-12-11)

- **Follow-up email:** the 48-hour note names "our 2027 bespoke calendar" only when the inquiry said the trip is for 2027; for "no" or "not sure" it says "our bespoke calendar" with no year. (`private_followups_due` now returns `is_2027`.)
- **Private Experience modal, step 2 subhead** is the Club Courtside description.
- **Request your place** on a Studio trip page is a two-step modal (`public/cms/request-modal.js`) in the private modal's look: the progress line with step 1 filled, first name + email saved at once, then "Who's coming?" (Just me / With a partner / With a group), "How many players in total?" (1 / 2 / 3–4 / 5+) and an optional note. It posts to `POST /api/trip-request` (in `lib/studio.js`, reached through the existing `api/lineup.js` by a rewrite; no new function), which saves through `trip_request_start` / `trip_request_complete` into `trip_interest` and emails the team (`[Request] Trip — Name (Party · N players)`) and the guest. If the modal's file cannot load, the earlier one-step dialog takes the request. The Spanish Offseason keeps its own Sheets flow.
- **Roster** (`supabase/migrations/20261211030000_trip_requests.sql`, applied): `trip_interest` gains `party`, `players`, `note`, `completion_status` and `deposit_status` (`none` / `requested` / `paid`). One person has one row per trip: a "keep me posted" becomes a request. Admins may change the deposit status and nothing else; visitors still cannot read the table.
- **Studio → Ops & Roster:** a Guest roster card under the Launch Gate, beside the offer: a tally (requests, deposits paid, deposits requested, keeping posted, max guests), requests first with party and a one-click deposit status (No deposit → Deposit requested → Deposit paid), then the people keeping posted.
- Deposit status is a manual marker. Nothing here takes or checks a payment.

## 18. Club Courtside flow, the two follow-up notes, and Request a Change (KC, 2026-12-11)

**Club Courtside modal** (`public/cms/private-modal.js`), four views in one dialog:
1. *Form*: Where in the world are you thinking? · First name · Email. Continue saves the inquiry (`private_inquiry_start`), emails the team (`[New] Club Courtside Inquiry — Name (Destination)`) and welcomes the guest by email.
2. *Welcome to Club Courtside* (photo stays on top): limited places each year, and a green "Share a few more details" link.
3. *Details* (optional): Is this trip for 2027? · Total group size · How many are 100% ready? · a note. Sending them completes the inquiry (`private_inquiry_complete`), sets the tier, and sends the team a second email (`[Tier A] Private Trip Inquiry — …`).
4. *Thank you*.
The continent grid and "Open to anywhere" are gone; their columns stay for old rows. An inquiry without details is a full inquiry, shown in the `/admin` queue as "No details yet".

**48-hour follow-up** (`private_followups_due`, the daily job): now every inquiry still New after 48 hours, with or without details. Two notes:
- *has details*: thanks them for the extra trip information, which gives them more opportunity to be selected. No link.
- *no details*: their inquiry is still under review, with a forest-green link, "see if you can give us a little more information", to `https://courtsidetravel.co/?club=<id>.<token>`. The site opens the modal at the details view for that inquiry and removes the token from the address. The link carries no name or email; the token completes that one inquiry, once. Neither note mentions a year.

**Request a Change** (admins only; `public/cms/change-request.js`, table `change_requests`):
- A terracotta "Request a Change" button in the site header on every page when an admin is signed in (added by `edit-mode.js`, which only loads for a stored sign-in and only acts for an admin), in the `/admin` top bar and beside the change log, and in the Studio bar (which fills in the trip and the tab).
- The form: Category (Copy / Page Content, Photos / Media, Feature / Layout, Other), Page or trip, What should change, How soon (Whenever / This week / Urgent), optional screenshot (resized, stored under `change-requests/` in the image bucket).
- Saved with the admin's own sign-in; the database stamps who asked. Then `POST /api/studio-notify { event: 'change', changeId }` emails it to team@courtsidetravel.co and kc@nextwave.bet.
- The log on `/admin` lists them newest first with a one-click status: New → In progress → Done.

Changed files are Studio's own (`lib/studio.js`, `lib/email-studio.js`), front-end files and one migration (`20261211040000_club_flow_and_change_requests.sql`, applied). No Sheets or mailer file, no new function, no new address.

## 19. Wide screens: header only (KC, 2026-12-11)

The 1280px page frame tried earlier the same day was rolled back at KC's request: the hero, its photo's bleed to the window edge, the cards, the newsletter band and the footer are exactly as they were at every width. One rule remains (`public/v2.css`): from 1600px up the header's logo and navigation come in from the window's edges to the bounds of the full-width sections, so the logo sits above the section headings and the navigation above the section links. The header's background and rule still span the window. Below 1600px the header is unchanged, so a 14-inch laptop at 1512px looks exactly as it did.

## 20. Footer "Dashboard" link (KC, 2026-12-11)

The footer's utility links now read About Courtside · Privacy · Dashboard · Cookie settings on every page; Dashboard goes to `/admin` (sign-in, then Studio) and is marked `rel="nofollow"`. This replaces the earlier choice to link `/admin` from nowhere: the address is now visible to visitors. `/admin` itself is still noindex, absent from the sitemap and the navigation, and still shows nothing but a sign-in to anyone who is not an admin.

## 21. The Spanish Offseason in Studio, and the guard for its wired fields (KC, 2026-12-11)

- **Full preview.** `/admin/trips/spanish-offseason` now opens the same Page Builder as any trip, filled with the hand-built page's own words and photos (`PRESETS` in `public/cms/trip-page.js`). Copy, photos, price, Fora link and notes edit and autosave like anywhere else.
- **Wired fields ask first** (`courtsideGuard` in `public/cms/quick-add.js`). For a wired trip (today only this one), the first attempt to change the trip's name, its dates (the dates line on the page and the Dates field in Ops), its host or its stage opens a modal before anything changes, explaining that the field is connected to the Google Sheet and the emails and that changing it here does not change those. "Go back" (or Escape) leaves the field exactly as it was. The red "Keep going" becomes "Click again to confirm" and ignores clicks for three seconds; the second click after that unlocks that one field for the rest of the Studio session. The quick card editor guards the name and dates the same way.
- **Why those four:** the emails and the Sheet's rows carry the name as text; the dates are written into the confirmation emails and the Sheet's Weeks tab; the request flow and emails are written around Katie; and taking the trip out of Live removes its card and page while the form, Sheet and emails keep running. None of that code reads Supabase, so an edit here cannot break it, but it can make the site disagree with it.
- **The live page.** `/trips/spanish-offseason` is still the hand-built page unless an admin presses Publish in Studio. Then the published copy is drawn by the shared template, with this trip's own "Request your place" link to the Sheet-backed flow (`#/start`), never the Studio request modal. With the CMS off, Supabase unreachable or nothing published, the hand-built page shows. Its five questions become the standard locked five when published.
- No Sheets, mailer or route file changed; no new function.

## 22. "Request a Change" in the site header follows Edit Mode (KC, 2026-12-14)

On the public site the header's "Request a Change" button now shows only while a signed-in admin has Edit Mode switched on (and stays as they move between pages with it on). With Edit Mode off, a signed-in admin's site looks exactly like a visitor's. The buttons on `/admin` and in Studio are unchanged: those screens are admin-only already.
