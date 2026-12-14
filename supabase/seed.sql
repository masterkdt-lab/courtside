-- The three cards on the homepage today (public/pages.js tripcard()), word for word, pointing at the images
-- already on the site. image_path is null, so deleting one of these never removes a site asset.
-- Safe to run again: existing slugs are left as they are.
insert into public.trips
  (slug, title, location, description, badge, footer_note, cta_label, inquiry_url, whole_card_link,
   image_url, image_alt, host_name, status, display_order)
values
  ('spanish-offseason', 'The Spanish Offseason', 'COSTA BLANCA, SPAIN',
   E'Six nights. Real clay courts. Long lunches.\nA week with the people you love to play with.',
   'HOSTED BY KATIE', 'Soft launch · January 10 – March 6, 2027. Weeks are forming.', 'Explore the week ↗',
   '/trips/spanish-offseason', true,
   '/assets/katie.jpg', 'Katie celebrating on a clay court in Spain', 'Katie', 'published', 10),
  ('mallorca', 'A little more Mallorca', 'THE MEDITERRANEAN',
   E'A future Courtside experience.\nHosts, dates and details coming soon.',
   'COMING SOON', 'Register your interest', 'Keep me posted ↗', '#/waitlist', false,
   '/assets/mallorca.jpg', 'Coastal landscape in Mallorca', null, 'published', 20),
  ('charleston', 'Courtside in Charleston', 'SOUTH CAROLINA',
   E'A future Courtside experience.\nHosts, dates and details coming soon.',
   'COMING SOON', 'Register your interest', 'Keep me posted ↗', '#/waitlist', false,
   '/assets/charleston.jpg', 'Moss-draped trees in Charleston', null, 'published', 30)
on conflict (slug) do nothing;
