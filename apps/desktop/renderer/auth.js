/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus renderer — the sign-in surface.
//
// It is a PAGE, not an overlay. A `position:fixed; inset:0; z-index:9999` overlay would cover
// the frameless window's own — □ ✕: you could not close the app from the login screen.
// This builds into #page-auth inside #main, so #topbar (grid-row 1) cannot be covered BY CONSTRUCTION
// — no stacking context to get wrong, no bar height hardcoded a third time. See the comment on
// #page-auth in index.html for why the three obvious alternatives are each worse.
//
// Structure and colour live in styles.css, keyed off `#app[data-auth]`. Nothing here writes
// element.style: inline properties with hardcoded hexes are the pipeline-discipline violation the
// design system exists to prevent.
//
// WHAT THIS SURFACE DELIBERATELY DOES NOT SHOW:
//   · No recovery link. Naming the local reset command would hand the exact procedure for
//     changing the owner's password to anyone who could see the login screen — on the one screen you
//     are guaranteed to reach without being authenticated. Recovery needs a real
//     mechanism behind it (an identity check), not a printed instruction.
//   · No connection panel. The sidecar/build facts are READ
//     (below) to tell "the service is down" apart from "wrong password", but they are only shown when
//     something has actually gone wrong. Standing state that is almost always fine is noise.
//   · No app menu. index.html hides ≡ pre-auth — its dropdowns are the post-login navigation.
//   · No topbar mark. The card below carries the wordmark; the bar
//     saying it again five centimetres above is duplication, not identity.
//   · A "Sign in" HEADING is not drawn, but the h1 is still in the DOM, visually hidden. The submit
//     button carries the words on screen; the h1 carries the page's accessible name (#page-auth is
//     aria-labelledby="auth-h") and is its only heading. A button is not a heading.
//
// The tokens still live in main under safeStorage; the renderer only calls window.neleus.auth.* and
// never touches the JWT.

const el = (tag, cls, txt) => { const n = document.createElement(tag); if (cls) n.className = cls; if (txt != null) n.textContent = txt; return n; };
const app = () => document.getElementById('app');

// Set at module load so the shell is in its pre-auth state for the FIRST paint — CSS hides the work
// menus, the identity menu, the app menu and the chat furniture off this attribute. The window
// controls and the drag region stay live: closing and moving the window is the whole point.
app().dataset.auth = 'pending';

/** The one place the surface is declared authenticated. */
function signedIn(user) {
  app().dataset.auth = 'in';
  return user;
}

// Resolve once the operator has a valid session. If a stored session exists we refresh it (validates
// it + gets a fresh access token); otherwise we draw the sign-in page.
export async function ensureAuth() {
  try {
    const s = await window.neleus.auth?.status?.();
    if (s?.loggedIn) {
      const r = await window.neleus.auth.refresh();
      if (r?.ok) return signedIn(s.user);
      // A transient refresh failure (sidecar not up yet / timeout) must NOT force a re-login — the
      // stored session is still valid; proceed and let per-request 401-refresh recover once :3001
      // answers. Only a real rejection (r.ok false, not transient) falls through to login.
      if (r?.transient) return signedIn(s.user);
    }
  } catch { /* fall through to login */ }
  return showLogin();
}

/** Where is the sidecar, and is it answering? Read silently; surfaced only inside a failure. */
async function probeSidecar() {
  let port = 3001;
  try {
    const info = await window.neleus.sidecar?.info?.();
    if (info?.sidecarPort) port = info.sidecarPort;
  } catch { /* keep the default — the port only ever appears inside an error message */ }
  let up = false;
  try { up = !!(await window.neleus.sidecar?.health?.()); } catch { up = false; }
  return { up, port };
}

/** The lowercase wordmark as six stroked paths. Built node by node: no markup string is parsed. */
const WORDMARK_PATHS = [
  'M 0 200 V 92 M 0 122 A 30 30 0 0 1 60 122 V 200',
  'M 95.15 150 H 174.85 A 40 46 0 0 0 95 154 A 40 46 0 0 0 135 200 C 157 200 168.7 194.75 175 184',
  'M 210 44 V 200',
  'M 245.15 150 H 324.85 A 40 46 0 0 0 245 154 A 40 46 0 0 0 285 200 C 307 200 318.7 194.75 325 184',
  'M 360 108 V 170 A 30 30 0 0 0 420 170 M 420 108 V 200',
  'M 519 124 C 512.7 113.25 504.6 108 487 108 A 32 23 0 0 0 487 154 A 32 23 0 0 1 487 200 C 469.4 200 461.3 194.75 455 184',
];
function wordmark() {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  const attrs = {
    viewBox: '-16.5 27.5 552 189', fill: 'none', stroke: 'currentColor', 'stroke-width': '21',
    'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true', focusable: 'false',
  };
  for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
  for (const d of WORDMARK_PATHS) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', d);
    svg.appendChild(p);
  }
  return svg;
}

function showLogin() {
  return new Promise((resolve) => {
    const host = document.getElementById('page-auth');
    host.textContent = '';

    // The container carries the `.auth-overlay` class purely as a stable test hook — e2e harnesses
    // drive `.auth-overlay input[type=...]`. It is not an overlay in any other sense.
    const shell = el('div', 'auth-overlay');
    const card = el('form', 'auth-card');
    card.noValidate = true;

    // The wordmark is the drawn logo, not set type: an inline SVG in currentColor, so its colour is
    // the stylesheet's. role=img with a label, because the drawing has no text for a screen reader.
    const word = el('div', 'auth-word');
    word.setAttribute('role', 'img');
    word.setAttribute('aria-label', 'Neleus');
    word.appendChild(wordmark());
    const heading = el('h1', 'auth-h', 'Sign in');
    heading.id = 'auth-h'; // #page-auth is aria-labelledby="auth-h"

    const emailField = el('div', 'auth-field');
    const emailLabel = el('label', 'auth-label', 'Email');
    emailLabel.htmlFor = 'auth-email';
    const email = el('input', 'auth-input');
    email.type = 'email'; email.id = 'auth-email'; email.required = true;
    email.autocomplete = 'username'; email.autocapitalize = 'none'; email.spellcheck = false;
    emailField.append(emailLabel, email);

    const passField = el('div', 'auth-field');
    const passLabel = el('label', 'auth-label', 'Password');
    passLabel.htmlFor = 'auth-password';
    const pwwrap = el('div', 'auth-pwwrap');
    const pass = el('input', 'auth-input');
    pass.type = 'password'; pass.id = 'auth-password'; pass.required = true;
    pass.autocomplete = 'current-password';
    // A real button with aria-pressed, not a glyph with a click handler.
    const show = el('button', 'auth-show', 'Show');
    show.type = 'button';
    show.setAttribute('aria-pressed', 'false');
    show.setAttribute('aria-label', 'Show password');
    show.addEventListener('click', () => {
      const on = pass.type === 'password';
      pass.type = on ? 'text' : 'password';
      show.setAttribute('aria-pressed', String(on));
      show.textContent = on ? 'Hide' : 'Show';
      show.setAttribute('aria-label', on ? 'Hide password' : 'Show password');
      pass.focus();
    });
    pwwrap.append(pass, show);
    passField.append(passLabel, pwwrap);

    // Persistent and initially EMPTY, so filling it is what gets announced.
    const err = el('p', 'auth-err');
    err.id = 'auth-error';
    err.setAttribute('role', 'alert');

    const btn = el('button', 'auth-submit', 'Sign in');
    btn.type = 'submit';
    btn.id = 'auth-submit';               // the stable hook the e2e harnesses drive
    btn.dataset.testid = 'auth-submit';

    // Quick sign-in: Windows Hello, shown only on a device that has enrolled. The
    // password form stays in the DOM (hidden, never removed) — "Use password instead" brings it back,
    // and the harnesses' profiles have no enrolment, so they always see the form.
    const welcome = el('p', 'auth-welcome');
    const hello = el('button', 'auth-submit auth-hello', 'Sign in with Windows Hello');
    hello.type = 'button';
    hello.id = 'auth-hello';
    const usePassword = el('button', 'auth-alt', 'Use password instead');
    usePassword.type = 'button';
    for (const n of [welcome, hello, usePassword]) n.hidden = true;

    card.append(word, heading, welcome, hello, emailField, passField, err, btn, usePassword);
    shell.append(card);
    host.append(shell);
    email.focus();

    const setQuick = (on) => {
      for (const n of [welcome, hello, usePassword]) n.hidden = !on;
      for (const n of [emailField, passField, btn]) n.hidden = on;
      (on ? hello : (email.value ? pass : email)).focus();
    };
    usePassword.addEventListener('click', () => { setError(''); setQuick(false); });
    window.neleus.auth?.passkeyAvailable?.().then((q) => {
      if (!q?.enrolled || inFlight || email.value !== '') return; // never yank the form from someone typing
      if (q.email) email.value = q.email;
      welcome.textContent = q.name ? `Welcome back, ${q.name}` : 'Welcome back';
      setQuick(true);
    }).catch(() => { /* no quick sign-in: the password form is already up */ });

    hello.addEventListener('click', async () => {
      if (inFlight) return;
      inFlight = true;
      setError('');
      hello.setAttribute('aria-disabled', 'true');
      hello.textContent = 'Waiting for Windows Hello…';
      let r;
      try { r = await window.neleus.auth.passkeyLogin(); } catch { r = null; }
      hello.setAttribute('aria-disabled', 'false');
      hello.textContent = 'Sign in with Windows Hello';
      inFlight = false;
      if (r?.ok) { signedIn(r.user); resolve(r.user); return; }
      if (r?.cancelled) { hello.focus(); return; } // the person closed the prompt: not an error
      if (r?.status === 429) { setError('Too many sign-in attempts. Wait a few minutes, then try again.'); return; }
      if (r?.rejected) {
        setError("This device's quick sign-in no longer works. Sign in with your password, then set it up again.");
        setQuick(false);
        return;
      }
      const { up, port } = await probeSidecar();
      setError(up
        ? "Windows Hello isn't available right now. Use your password."
        : `Can't reach the Neleus service on 127.0.0.1:${port}. It may still be starting.`);
    });

    const setError = (node) => {
      err.textContent = '';
      if (typeof node === 'string') err.textContent = node;
      else if (node) err.append(...node);
    };
    const markInvalid = (on) => {
      for (const i of [email, pass]) {
        if (on) { i.setAttribute('aria-invalid', 'true'); i.setAttribute('aria-describedby', 'auth-error'); }
        else { i.removeAttribute('aria-invalid'); i.removeAttribute('aria-describedby'); }
      }
    };
    // aria-disabled, NOT disabled: `disabled` removes the element from the focus order and dumps the
    // user to <body> mid-task. Inert but still focusable.
    const busy = (on) => {
      btn.setAttribute('aria-disabled', String(on));
      btn.textContent = on ? 'Signing in…' : 'Sign in';
    };

    let inFlight = false;
    card.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (inFlight) return;                       // aria-disabled does not block activation — this does
      inFlight = true;
      setError(''); markInvalid(false); busy(true);

      let r;
      try { r = await window.neleus.auth.login(email.value.trim(), pass.value); }
      catch { r = null; }

      if (r?.ok) { busy(false); inFlight = false; signedIn(r.user); resolve(r.user); return; }

      // Which failure is this? Ask the machine rather than guess from an error string. A service that
      // is not up is NOT a credential problem, and conflating them would make "Sign-in failed" mean
      // nothing — on an offline-capable tool "the sidecar isn't up yet" is the most common real
      // failure, and it must not be indistinguishable from a wrong password.
      // Rate limited, not rejected. Telling someone their password is wrong when the server simply
      // refused to look at it is the worst kind of wrong message: it is the one that sends them to
      // reset a credential that was right all along.
      if (r?.status === 429) {
        setError('Too many sign-in attempts. Wait a few minutes, then try again.');
        busy(false);
        inFlight = false;
        return;
      }

      const { up, port } = await probeSidecar();
      if (!up) {
        const retry = el('button', 'auth-retry', 'Try again');
        retry.type = 'button';
        retry.addEventListener('click', () => { setError(''); email.focus(); });
        setError([
          document.createTextNode(`Can't reach the Neleus service on 127.0.0.1:${port}. It may still be starting.`),
          retry,
        ]);
      } else {
        // ONE message for every credential failure, including a deactivated account. Anything that
        // distinguishes "no such user" from "wrong password" from "deactivated" is an enumeration
        // oracle. (authService returns a distinct "Account is deactivated" and authController passes
        // error.message straight through — so r.error is deliberately NOT shown here.)
        setError('Email or password is incorrect.');
        markInvalid(true);
        pass.focus(); pass.select();
      }
      busy(false);
      inFlight = false;
    });
  });
}
