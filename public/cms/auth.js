// public/cms/auth.js — the one place the site talks to Supabase Auth (IMPLEMENTATION_PLAN.md).
// Loaded by /admin and, on the public pages, only asked for a client when this browser already holds a
// session, so ordinary visitors never download the Supabase library.
//   courtsideAuth.configured          false until public/cms/supabase-config.js is filled in
//   courtsideAuth.hasStoredSession()  cheap check, no network, no library
//   courtsideAuth.client()            -> Promise<SupabaseClient> (loads the pinned library on first call)
//   courtsideAuth.profile()           -> Promise<{ user, role, fullName, email } | null>
//   courtsideAuth.signOut()
// The role returned here only decides what the page shows. What a user may read or write is decided by
// the database (Row Level Security), never by this file.
(function () {
  'use strict';
  var cfg = window.COURTSIDE_SUPABASE || {};
  var url = String(cfg.url || '').replace(/\/+$/, '');
  var anonKey = String(cfg.anonKey || '');
  var configured = /^https:\/\/[a-z0-9.-]+$/i.test(url) && anonKey.length > 20;
  var STORAGE_KEY = 'courtside-auth';
  var SDK = '/cms/vendor/supabase-2.119.2.js';
  var ROLES = ['admin', 'host', 'captain', 'guest'];
  var clientPromise = null;

  function hasStoredSession() {
    try { return configured && !!window.localStorage.getItem(STORAGE_KEY); } catch (e) { return false; }
  }

  function loadSdk() {
    if (window.supabase && window.supabase.createClient) return Promise.resolve();
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = SDK;
      s.onload = function () { resolve(); };
      s.onerror = function () { reject(new Error('The sign-in library did not load.')); };
      document.head.appendChild(s);
    });
  }

  function client() {
    if (!configured) return Promise.reject(new Error('Supabase is not configured.'));
    if (!clientPromise) {
      clientPromise = loadSdk().then(function () {
        return window.supabase.createClient(url, anonKey, {
          auth: { storageKey: STORAGE_KEY, persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
        });
      });
      clientPromise.catch(function () { clientPromise = null; });
    }
    return clientPromise;
  }

  // The signed-in user and their role, or null when nobody is signed in. A user whose profile row cannot
  // be read is treated as a guest.
  function profile() {
    return client().then(function (c) {
      return c.auth.getSession().then(function (res) {
        var session = res.data && res.data.session;
        if (!session) return null;
        return c.from('profiles').select('role, full_name, email').eq('id', session.user.id).maybeSingle().then(function (r) {
          var row = r.data || {};
          var role = ROLES.indexOf(row.role) >= 0 ? row.role : 'guest';
          return { user: session.user, role: role, fullName: row.full_name || '', email: row.email || session.user.email || '' };
        });
      });
    });
  }

  function signOut() {
    return client().then(function (c) { return c.auth.signOut(); }).catch(function () {
      try { window.localStorage.removeItem(STORAGE_KEY); } catch (e) { /* private mode */ }
    });
  }

  window.courtsideAuth = { configured: configured, url: url, anonKey: anonKey, ROLES: ROLES, hasStoredSession: hasStoredSession, client: client, profile: profile, signOut: signOut };
})();
