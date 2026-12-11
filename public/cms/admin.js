// public/cms/admin.js — the /admin page: sign in, reset a password, choose a password from an invitation or
// reset link, and sign out. No sign-up: accounts are created by invitation in the Supabase dashboard.
(function () {
  'use strict';
  var auth = window.courtsideAuth;
  var $ = function (id) { return document.getElementById(id); };
  var VIEWS = ['loading', 'off', 'signin', 'reset', 'password', 'in'];
  var MIN_PASSWORD = 10;
  var ROLE_NOTES = {
    admin: 'You can turn on Edit Mode from the homepage to add, edit and remove trips.',
    host: 'Your host tools are on the way. There is nothing to edit here yet.',
    captain: 'Your trip hub is on the way. There is nothing to edit here yet.',
    guest: 'This account has no team access. Ask Courtside if that looks wrong.',
  };

  function show(name) {
    VIEWS.forEach(function (v) { $('view-' + v).hidden = v !== name; });
    var first = $('view-' + name).querySelector('input');
    if (first) first.focus();
  }
  function status(text, kind) {
    var el = $('status');
    el.textContent = text || '';
    el.className = 'adm-status' + (kind ? ' ' + kind : '');
  }
  function busy(form, on) {
    var b = form.querySelector('button[type=submit]');
    b.disabled = on;
    form.setAttribute('aria-busy', on ? 'true' : 'false');
  }
  // What the visitor is told. Sign-in failures never say whether the email exists.
  function friendly(err) {
    var msg = String((err && err.message) || '');
    if (/invalid login credentials/i.test(msg)) return 'That email and password don’t match.';
    if (/email not confirmed/i.test(msg)) return 'Open the invitation email first, then sign in.';
    if (/rate limit|too many/i.test(msg)) return 'Too many tries. Wait a minute and try again.';
    if (/failed to fetch|network|load failed/i.test(msg)) return 'No connection. Check your internet and try again.';
    if (/should be different/i.test(msg)) return 'Choose a password you haven’t used here before.';
    if (/password/i.test(msg) && /weak|short|characters/i.test(msg)) return 'Choose a longer password (at least ' + MIN_PASSWORD + ' characters).';
    return 'Something went wrong. Try again.';
  }

  function showSignedIn(p) {
    // An admin gets the Command Center (public/cms/command-center.js) in place of this small card.
    if (p.role === 'admin' && window.courtsideCommandCenter && window.courtsideTrips) {
      $('main').hidden = true;
      status('');
      auth.client().then(function (c) { window.courtsideCommandCenter.mount($('cc'), c, p); });
      return;
    }
    $('in-email').textContent = p.email;
    $('in-role').textContent = p.role;
    $('in-note').textContent = ROLE_NOTES[p.role] || ROLE_NOTES.guest;
    $('in-home').hidden = p.role !== 'admin';
    show('in');
  }

  if (!auth || !auth.configured) { show('off'); return; }

  // An invitation or password-reset link lands here with its token in the address. Read the kind before
  // the library consumes it; either way the person must choose a password next.
  var arriving = /[#&?]type=(invite|recovery)\b/.test(window.location.hash + window.location.search);
  var linkError = /[#&?]error(_code|_description)?=/.test(window.location.hash + window.location.search);

  function refresh() {
    return auth.profile().then(function (p) {
      if (!p) { show('signin'); return; }
      if (arriving) { show('password'); return; }
      showSignedIn(p);
    });
  }

  auth.client().then(function (c) {
    c.auth.onAuthStateChange(function (event) {
      if (event === 'PASSWORD_RECOVERY') { arriving = true; show('password'); }
    });
    return refresh().then(function () {
      if (linkError) status('That link has expired or was already used. Ask for a new one below.', 'error');
      if (window.location.hash || window.location.search) window.history.replaceState(null, '', '/admin');
    });
  }).catch(function (err) { show('signin'); status(friendly(err), 'error'); });

  $('form-signin').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var email = form.email.value.trim();
    var password = form.password.value;
    if (!email || !password) { status('Enter your email and password.', 'error'); return; }
    busy(form, true); status('Signing in…');
    auth.client().then(function (c) { return c.auth.signInWithPassword({ email: email, password: password }); })
      .then(function (res) {
        if (res.error) throw res.error;
        form.password.value = '';
        status('');
        return refresh();
      })
      .catch(function (err) { status(friendly(err), 'error'); })
      .then(function () { busy(form, false); });
  });

  $('form-reset').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var email = form.email.value.trim();
    if (!email) { status('Enter your email.', 'error'); return; }
    busy(form, true); status('Sending…');
    auth.client().then(function (c) { return c.auth.resetPasswordForEmail(email, { redirectTo: window.location.origin + '/admin' }); })
      .then(function (res) {
        if (res.error && /rate limit|too many/i.test(res.error.message || '')) throw res.error;
        // Same message whether or not the address has an account.
        status('If that address has an account, a link is on its way.', 'ok');
      })
      .catch(function (err) { status(friendly(err), 'error'); })
      .then(function () { busy(form, false); });
  });

  $('form-password').addEventListener('submit', function (e) {
    e.preventDefault();
    var form = e.currentTarget;
    var password = form.password.value;
    if (password.length < MIN_PASSWORD) { status('Use at least ' + MIN_PASSWORD + ' characters.', 'error'); return; }
    if (password !== form.confirm.value) { status('The two passwords don’t match.', 'error'); return; }
    busy(form, true); status('Saving…');
    auth.client().then(function (c) { return c.auth.updateUser({ password: password }); })
      .then(function (res) {
        if (res.error) throw res.error;
        form.reset();
        arriving = false;
        status('Password saved.', 'ok');
        return refresh();
      })
      .catch(function (err) { status(friendly(err), 'error'); })
      .then(function () { busy(form, false); });
  });

  $('to-reset').addEventListener('click', function () { $('rs-email').value = $('si-email').value; status(''); show('reset'); });
  $('to-signin').addEventListener('click', function () { status(''); show('signin'); });
  $('signout').addEventListener('click', function () {
    status('Signing out…');
    auth.signOut().then(function () { status('You’re signed out.', 'ok'); show('signin'); });
  });
})();
