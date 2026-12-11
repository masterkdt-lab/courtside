// public/cms/supabase-config.js — which Supabase project the trip CMS talks to.
// Both values are public by design: the anon key only ever does what the database's Row Level Security
// allows (supabase/migrations). The service-role key must never appear in this repository.
// While these are empty the CMS is off: the trip cards render from the copy built into the site and
// /admin says sign-in is not set up.
window.COURTSIDE_SUPABASE = { url: '', anonKey: '' };
