// lib/studio-config.js — the Supabase project the server talks to (lib/studio.js).
// The same two public values as public/cms/supabase-config.js (tests/api.studio.test.js checks they match). The
// publishable key only does what the database's Row Level Security allows; no secret key is used by this site.
export const SUPABASE_URL = 'https://blpemkpfkqfutzdbuezy.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_KOIXFphcZQWoIuv7ecIQkg_mh7muIOK';
export const SITE = 'https://courtsidetravel.co';
export const TEAM_EMAIL = 'team@courtsidetravel.co';
