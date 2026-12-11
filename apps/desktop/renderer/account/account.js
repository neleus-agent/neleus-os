/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Your account — the person, as the system records them.
 *
 * A PAGE, not a settings view. The heading reads just "Your account" rather than
 * "Settings › Your account" — and a breadcrumb that drops its root while the page still lives inside
 * Settings would be a heading that disagrees with the address. So the address matches the heading:
 * `account` is a page id, #page-account is its section, this is its module, and the 👤 icon in the
 * top bar is its one route. ≡ ▸ Settings does not offer it.
 *
 * The page carries two ids the shell reaches by selector (#who, #logout) and their wiring.
 * The card chrome and the DOM helpers are IMPORTED from settings.js rather
 * than copied, so the two surfaces can only drift together.
 *
 * ctx — { api, root, principal, showWho, signOut }, handed by app.js's loadPageModule.
 */

import { el, field, addRow, note, dash, when, msg, section } from '../settings/settings.js';
import { PASSWORD_RULES, changeProblem, refusalText, CHANGED_TEXT } from './password-rules.js';

export function initAccount(ctx) {
  const api = ctx.api;
  const root = ctx.root;
  const signOut = ctx.signOut; // the shell's sign-out (local token death first, then reload); absent on a surface without the bridge

  const state = {
    sections: [],
    mePromise: null,
  };

  /**
   * The signed-in principal — { id, email, firstName, lastName, role, isPlatformStaff, groupId,
   * groupName }, memoised.
   *
   * ⚠ IT COMES FROM THE SHELL, NOT FROM THE NETWORK. api('GET', '/api/auth/me') is a call
   * the desktop refuses outright: ctx.api routes to window.neleus.sidecar.request →
   * ipcMain.handle('sidecar:request'), and main.cjs matches every /api/auth/* path against AUTH_PATH
   * and THROWS ("the auth surface is reachable only through the typed auth:* channels, never the
   * generic passthrough"). That wall is deliberate, so this reads the session
   * the shell already resolved through the typed channel (ensureAuth → auth:status / auth:login).
   *
   * NOTE the one field it does NOT carry: `departmentNodeId`. The login/status principal is built by
   * authService.login, which omits it; only accountService.getUserById (behind /api/auth/me)
   * includes it. The department therefore comes from GET /api/users/:id below, which is NOT behind
   * the wall — it is never guessed here.
   */
  function me() {
    if (!state.mePromise) {
      state.mePromise = Promise.resolve((ctx.principal && ctx.principal()) || null);
    }
    return state.mePromise;
  }

  /** Mount a fresh set of sections, replacing whatever the page was showing. */
  function mount(defs) {
    root.textContent = '';
    state.sections = [];
    for (const def of defs) {
      const s = section(def.title, def.subtitle, def.load, def.paint);
      state.sections.push(s);
      root.append(s.card);
    }
  }

  // ══ YOUR ACCOUNT ══════════════════════════════════════════════════════════════════════════════
  function paint() {
    mount([
      {
        title: 'Your account',
        subtitle: 'the account you are signed in with',
        load: async () => {
          const who = await me();
          if (!who || !who.id) return { who, detail: null, detailError: null };
          // The employment facts the principal does not carry — department (resolved to its node
          // NAME server-side), job title, employee id, manager, last sign-in. This route is NOT on
          // the auth wall, and requireScope() is a pass-through for a JWT session, so any signed-in
          // operator can read their own row. It is fetched SEPARATELY from the identity above and
          // its failure is carried, not thrown: losing the department must not blank the four facts
          // the shell already knows for certain.
          try {
            const r = await api('GET', `/api/users/${encodeURIComponent(who.id)}`);
            return { who, detail: (r && r.user) || null, detailError: null };
          } catch (e) {
            return { who, detail: null, detailError: msg(e) };
          }
        },
        paint: paintYourAccount,
      },
    ]);
  }

  function paintYourAccount(body, data) {
    const who = data.who;
    const d = data.detail;
    if (!who) { body.append(el('div', 'gl-empty', 'No signed-in account: the session did not resolve.')); return; }

    const view = el('div', 'gl-section');
    // The signed-in identity. This node IS #who,
    // and the shell owns what it says: showWho() is the ONE place that decides how the
    // identity line reads, including the case of a session restored without a user record (it says
    // so out loud).
    const emailRow = field('Email', '');
    const emailVal = emailRow.querySelector('.gl-text');
    emailVal.id = 'who';
    view.append(emailRow);
    view.append(field('Name', [who.firstName, who.lastName].filter(Boolean).join(' ')));
    view.append(field('Role', who.role));
    view.append(field('Group', who.groupName));
    // The employment facts, from GET /api/users/:id.
    //
    // Department is ALWAYS drawn when the read succeeded, even when it is empty —
    // "not recorded" is an answer and a missing row is not. It shows
    // the node NAME the server resolved from departmentNodeId; the raw id is never shown, because
    // an id is not information to a person. Everything after it is drawn only when the server
    // actually holds it: an empty "Employee ID —" row asserts a field this estate does not use.
    if (d) {
      view.append(field('Department', d.department && d.department.name));
      if (d.jobTitle) view.append(field('Job title', d.jobTitle));
      if (d.employeeId) view.append(field('Employee ID', d.employeeId));
      if (d.manager) view.append(field('Manager', [d.manager.firstName, d.manager.lastName].filter(Boolean).join(' ') || d.manager.email));
      if (d.startDate) view.append(field('Started', new Date(d.startDate).toLocaleDateString()));
      if (d.lastLoginAt) view.append(field('Last sign-in', when(d.lastLoginAt)));
    }
    body.append(view);
    // AFTER the append, not before: showWho() reaches the node by `document.querySelector('#who')`,
    // so calling it while the row is still detached would find nothing and paint nowhere.
    if (ctx.showWho) ctx.showWho(who); else emailVal.textContent = dash(who.email);

    // The employment read failing is a fact about THIS card, not a reason to blank it — the four
    // lines above came from the session and are still true. Say which half is missing and why.
    if (data.detailError) body.append(note('Employment details unavailable: ' + data.detailError, true));

    // WHAT THIS PAGE DOES NOT CARRY, and why.
    // The personal page is deliberately limited: name, profile, email, department — basic
    // deterministic facts available from within the system. One control is absent on purpose:
    //   · Sign out everywhere — POST /api/auth/logout-all
    // It would go through ctx.api → window.neleus.sidecar.request, and main.cjs refuses EVERY
    // /api/auth/* path on that channel by design (AUTH_PATH), so it cannot succeed on
    // the desktop; an inert control is worse than none. Adding it means a new TYPED channel
    // (preload + main + sidecar-client), as "Change password" below has: the
    // sanctioned way through that wall — never widening the passthrough.

    paintChangePassword(body);
    paintQuickSignIn(body);

    // The way out — the shell's own sign-out, passed through ctx. On a surface without the bridge
    // the button is disabled with the reason written on it, never left to fail silently.
    // This button IS #logout, on the page that says whose account it ends.
    const out = el('button', 'btn-sm ghost', 'Sign out');
    out.id = 'logout';
    out.title = 'Sign out of this Neleus session';
    const outRow = addRow(body, out);
    if (signOut) {
      out.addEventListener('click', () => { out.disabled = true; signOut(); });
    } else {
      out.disabled = true;
      out.title = 'Sign out is not bridged on this surface.';
      outRow.append(el('span', 'gl-meta', out.title));
    }
  }

  /**
   * Change password: current password, the new one twice. Through the TYPED auth:changePassword channel only.
   * The rules are shown before anything is typed, and the form checks them itself before it sends. A change
   * signs the account out everywhere (this session too) and removes its passkeys; the form says so first, and
   * afterwards offers the one thing left to do here: sign in again.
   */
  function paintChangePassword(body) {
    const auth = window.neleus && window.neleus.auth;
    if (!auth || !auth.changePassword) return;
    const box = el('div', 'gl-section');
    box.id = 'change-password';
    body.append(box);

    function closed() {
      box.textContent = '';
      const open = el('button', 'btn-sm', 'Change password');
      open.addEventListener('click', form);
      addRow(box, el('span', 'gl-lbl', 'Password'), open);
    }

    function form() {
      box.textContent = '';
      const input = (label, autocomplete) => {
        const i = el('input', 'gl-input');
        i.type = 'password';
        i.autocomplete = autocomplete;
        i.setAttribute('aria-label', label);
        addRow(box, el('span', 'gl-lbl', label), i);
        return i;
      };
      const current = input('Current password', 'current-password');
      const next = input('New password', 'new-password');
      const again = input('New password again', 'new-password');
      addRow(box, note(PASSWORD_RULES));
      addRow(box, note('Changing your password signs you out here, ends this account\'s other sessions within an hour, and removes its quick sign-in.'));
      const go = el('button', 'btn-sm', 'Change password');
      const cancel = el('button', 'btn-sm ghost', 'Cancel');
      const actions = addRow(box, go, cancel);
      const result = el('span', 'gl-note err', '');
      result.setAttribute('role', 'alert');
      actions.append(result);
      const run = async () => {
        const problem = changeProblem(current.value, next.value, again.value);
        if (problem) { result.textContent = problem; return; }
        go.disabled = true; cancel.disabled = true; result.textContent = '';
        const r = await auth.changePassword(current.value, next.value).catch((e) => ({ ok: false, error: msg(e) }));
        current.value = ''; next.value = ''; again.value = '';
        if (r && r.ok) { done(); return; }
        go.disabled = false; cancel.disabled = false;
        result.textContent = refusalText(r);
        current.focus();
      };
      go.addEventListener('click', run);
      for (const i of [current, next, again]) i.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
      cancel.addEventListener('click', closed);
      current.focus();
    }

    function done() {
      box.textContent = '';
      const said = note(CHANGED_TEXT);
      said.setAttribute('role', 'status');
      addRow(box, said);
      const again = el('button', 'btn-sm', 'Sign in again');
      if (signOut) again.addEventListener('click', () => { again.disabled = true; signOut(); });
      else again.disabled = true;
      addRow(box, again);
      again.focus();
    }

    closed();
  }

  /**
   * Quick sign-in with Windows Hello. Through the TYPED auth:passkey* channels only —
   * the generic passthrough refuses /api/auth/*
   * (see above). Drawn only where Windows Hello is usable; elsewhere the row is simply absent.
   * Set-up asks for the current password first. Turning it off revokes the passkey, and the
   * server then signs out every session — said on the button before it happens.
   */
  function paintQuickSignIn(body) {
    const auth = window.neleus && window.neleus.auth;
    if (!auth || !auth.passkeyAvailable) return;
    const row = addRow(body);
    row.id = 'quick-signin';
    auth.passkeyAvailable().then(async (q) => {
      if (!q || !q.available) { row.remove(); return; }
      const list = await auth.passkeyList().catch(() => null);
      // THIS device's passkey, by the id main remembered at enrolment — never "the newest one".
      const mine = q.enrolled && list && list.ok ? list.passkeys.find((p) => p.id === q.passkeyId) : null;
      if (mine) drawOn(mine); else drawOff();
      // Every OTHER live passkey is shown too, each removable — a key this device does not know
      // about (another machine, a lost quick-file, or one planted by someone else) must never be
      // invisible to its owner.
      const others = list && list.ok ? list.passkeys.filter((p) => !mine || p.id !== mine.id) : [];
      let anchor = row;
      for (const p of others) { const r = paintOther(p); anchor.after(r); anchor = r; }
    }).catch(() => row.remove());

    function paintOther(passkey) {
      const r = document.createElement('div');
      r.className = row.className;
      const added = passkey.createdAt ? new Date(passkey.createdAt).toLocaleDateString() : '';
      const draw = (message, bad) => {
        r.textContent = '';
        r.append(el('span', 'gl-lbl', 'Other passkey'),
          el('span', 'gl-text', (passkey.label || 'Passkey') + (added ? ' (added ' + added + ')' : '')));
        const rm = el('button', 'btn-sm ghost', 'Remove');
        rm.addEventListener('click', () => {
          const wrap = el('span', 'gl-actions');
          const yes = el('button', 'btn-sm', 'Remove and sign out everywhere');
          const no = el('button', 'btn-sm ghost', 'Cancel');
          yes.addEventListener('click', async () => {
            yes.disabled = true; no.disabled = true;
            const res = await auth.passkeyRevoke(passkey.id).catch((e) => ({ ok: false, error: msg(e) }));
            if (res && res.ok) { if (signOut) signOut(); else { r.remove(); } return; }
            draw('Could not remove it. ' + ((res && res.error) || ''), true);
          });
          no.addEventListener('click', () => draw());
          rm.replaceWith(wrap);
          wrap.append(yes, no);
          yes.focus();
        });
        r.append(rm);
        if (message) r.append(note(message, bad));
      };
      draw();
      return r;
    }

    function drawOff(message, bad) {
      row.textContent = '';
      row.append(el('span', 'gl-lbl', 'Quick sign-in'), el('span', 'gl-text', 'Off'));
      const setUp = el('button', 'btn-sm ghost', 'Set up Windows Hello');
      setUp.addEventListener('click', askPassword);
      row.append(setUp);
      if (message) row.append(note(message, bad));
    }

    function askPassword() {
      row.textContent = '';
      row.append(el('span', 'gl-lbl', 'Quick sign-in'));
      const pw = el('input', 'gl-input');
      pw.type = 'password';
      pw.autocomplete = 'current-password';
      pw.placeholder = 'Current password';
      pw.setAttribute('aria-label', 'Current password');
      const go = el('button', 'btn-sm', 'Continue');
      const cancel = el('button', 'btn-sm ghost', 'Cancel');
      const run = async () => {
        if (!pw.value) { pw.focus(); return; }
        go.disabled = true; cancel.disabled = true;
        go.textContent = 'Waiting for Windows Hello…';
        const r = await auth.passkeyRegister(pw.value, 'This device').catch((e) => ({ ok: false, error: msg(e) }));
        pw.value = '';
        if (r && r.ok) { drawOn(r.passkey, 'Windows Hello is on for this device.'); return; }
        if (r && r.cancelled) { drawOff(); return; }
        if (r && r.status === 403) { drawOff('That password is incorrect.', true); return; }
        if (r && r.status === 429) { drawOff('Too many attempts. Wait a few minutes, then try again.', true); return; }
        drawOff('Windows Hello could not be set up. ' + ((r && r.error) || ''), true);
      };
      go.addEventListener('click', run);
      pw.addEventListener('keydown', (e) => { if (e.key === 'Enter') run(); });
      cancel.addEventListener('click', () => drawOff());
      row.append(pw, go, cancel);
      pw.focus();
    }

    function drawOn(passkey, message) {
      row.textContent = '';
      row.append(el('span', 'gl-lbl', 'Quick sign-in'), el('span', 'gl-text', 'Windows Hello'));
      const off = el('button', 'btn-sm ghost', 'Turn off');
      off.addEventListener('click', () => {
        const wrap = el('span', 'gl-actions');
        const yes = el('button', 'btn-sm', 'Turn off and sign out everywhere');
        const no = el('button', 'btn-sm ghost', 'Cancel');
        yes.addEventListener('click', async () => {
          yes.disabled = true; no.disabled = true;
          const r = await auth.passkeyRevoke(passkey.id).catch((e) => ({ ok: false, error: msg(e) }));
          if (r && r.ok) { if (signOut) signOut(); else drawOff('Turned off. You have been signed out.'); return; }
          drawOn(passkey);
          row.append(note('Could not turn it off. ' + ((r && r.error) || ''), true));
        });
        no.addEventListener('click', () => drawOn(passkey));
        off.replaceWith(wrap);
        wrap.append(yes, no);
        yes.focus();
      });
      row.append(off);
      if (message) row.append(note(message));
    }
  }

  /**
   * Reload the card in place. Called by loadPageModule on every RE-visit, so returning to the page
   * re-reads both halves — the memoised principal is dropped first, because the session under us may
   * have changed (a different operator signed in) and a stale identity here is the one lie this page
   * must never tell.
   *
   * There is no setView(): this page has one surface. setPageView() checks for the export and simply
   * does nothing when it is absent, which is why no view machinery is needed here.
   */
  function refresh() {
    state.mePromise = null;
    if (!state.sections.length) { paint(); return; }
    for (const s of state.sections) s.reload();
  }

  paint();
  return { refresh };
}
