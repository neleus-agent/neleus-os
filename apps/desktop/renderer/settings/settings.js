/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Settings — the organisation, its people, and the credentials that let machines act on
 * its behalf. The whole point of this page is that
 * nothing on it may be a control that cannot fire. So every button here is either wired to an
 * endpoint that answers today, or rendered visibly disabled with the reason written on it.
 *
 * Vanilla page module, no framework and no build step — imported lazily by app.js via dynamic
 * import() and handed { api, root }. Same idiom as any extension page; it reuses the
 * shared CSS vocabulary (.gl-* / .btn-sm / .card)
 * and introduces NO new class names, because styles.css is not ours to edit and an unstyled class
 * would ship as broken chrome.
 *
 * Views — reached from ≡ ▸ Settings, one click each:
 *   company · domains · apikeys · brains, plus whatever installed extensions add
 *   (The Settings group has no second-bar entries: the burger already routes to every view in a
 *   single click, so a row under the top bar would only repeat it. The heading is a breadcrumb —
 *   see paintCrumb — because it is the only thing that can say which view you are on.)
 *   (`company` is the organisation, reached from ≡ ▸ Settings ▸ Organisation. The person is NOT a
 *   view here: "Your account" is its own page — renderer/account/account.js, #page-account,
 *   addressed as `account`, reached by clicking the 👤 icon. This module
 *   EXPORTS the pieces that page uses: el / field / addRow / note / dash / when / msg / section.)
 *   (Users are not a settings view — they live on Principals → People. `brains` needs ctx.brain —
 *   the desktop bridge app.js passes in.)
 *
 * Structure: every view is a list of SECTIONS. A section is a card that loads its own data and
 * paints its own body, so one endpoint failing paints only that body red — the rest of the page
 * stays live. No innerHTML with server data anywhere: createElement + textContent only.
 *
 * Secrets discipline: an API key's plaintext is returned by the server ONCE, at creation. It is
 * held in a local variable, shown in a reveal box, and dropped the moment the section reloads. Everywhere else a key is identified by its keyPrefix. Nothing on
 * this surface ever reconstructs, stores or echoes a full secret.
 */

// ── tiny DOM helpers (app.js's `el` is module-private; this is the same three lines) ───────────
// EXPORTED for one consumer: renderer/account/account.js, the Your-account page.
// They are exported rather than copied so the two surfaces can
// only ever drift together — `field()` in particular decides what a label/value line looks like
// everywhere in this app's settings-shaped chrome. This module imports nothing back; the arrow is
// one-way (account → settings) and there is no cycle to reason about.
export const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined && text !== null) n.textContent = String(text);
  return n;
};
export const msg = (e) => (e && e.message) || String(e);
export const when = (iso) => (iso ? new Date(iso).toLocaleString() : '—');
export const dash = (v) => (v === null || v === undefined || v === '' ? '—' : String(v));

/** label + value line, e.g. "VAT number   NL0000.00.000.B01". */
export function field(label, value) {
  const row = el('div', 'gl-row');
  row.append(el('span', 'gl-lbl', label));
  row.append(el('span', 'gl-text', dash(value)));
  return row;
}

/**
 * Append a row of children to `parent` and return the row.
 *
 * ⚠ THIS EXISTS BECAUSE `Node.append()` RETURNS undefined. The tempting one-liner
 *     parent.append(el('div', 'gl-row')).append(child)
 * throws `Cannot read properties of undefined (reading 'append')` — the second call is made on the
 * first call's void return, not on the new row. The mistake is invisible while the loop body it
 * sits in never executes (an empty list), and blanks the card with a render error on the first row.
 */
export function addRow(parent, ...kids) {
  const r = el('div', 'gl-row');
  if (kids.length) r.append(...kids);
  parent.append(r);
  return r;
}

/** small uppercase chip — scopes, events, roles, counts. */
function chip(text) { return el('span', 'gl-cat', text); }

/** green (ok) / red (bad) one-line state marker. */
export function note(text, bad) { return el('span', bad ? 'gl-note err' : 'gl-note', text); }

/** muted explanatory line — used to state, in the open, why something is missing or disabled. */
function say(text) { return el('p', 'gl-card-desc', text); }

/**
 * A destructive action always asks first. Two-step INLINE — no window.confirm(), which
 * blocks the whole renderer and reads as a browser alert.
 */
function confirmAction(label, confirmLabel, run) {
  const wrap = el('span', 'gl-actions');
  const arm = el('button', 'btn-sm ghost', label);
  arm.addEventListener('click', () => {
    wrap.textContent = '';
    const yes = el('button', 'btn-sm', confirmLabel);
    const no = el('button', 'btn-sm ghost', 'Cancel');
    yes.addEventListener('click', () => { yes.disabled = true; no.disabled = true; run(); });
    no.addEventListener('click', () => { wrap.textContent = ''; wrap.append(arm); });
    wrap.append(yes, no);
  });
  wrap.append(arm);
  return wrap;
}

/**
 * The one-time reveal box. The server hands a plaintext secret back exactly once; this shows it,
 * says so, and lets the operator select it. There is no Copy button: clipboard access is not
 * guaranteed in this renderer, and a Copy that silently does nothing is precisely the inert control
 * this page refuses to carry. Click-to-select-all is a control we know fires.
 */
function revealOnce(caption, secret, onDone) {
  const box = el('div', 'gl-section');
  box.append(el('div', 'gl-section-head', caption));
  box.append(note('Shown once. It is not stored in the app and cannot be shown again. Copy it now.', true));
  const input = el('input', 'gl-input');
  input.type = 'text';
  input.readOnly = true;
  input.value = secret;
  input.addEventListener('focus', () => input.select());
  input.addEventListener('click', () => input.select());
  box.append(input);
  const row = el('div', 'gl-row');
  const done = el('button', 'btn-sm', 'Done, I have stored it');
  done.addEventListener('click', onDone);
  row.append(done);
  box.append(row);
  return box;
}

/**
 * A titled card that owns its own loading, its own errors and its own reload. `load` returns the
 * data; `paint(body, data, reload)` fills the body. A throw from either lands as an inline error
 * INSIDE this card and nowhere else (one dead endpoint must not blank the page).
 *
 * At module scope and exported: it reads nothing from initSettings' closure (only `el` and `msg`),
 * and the Your-account page module needs
 * exactly this card; exporting the one that exists is how the two surfaces keep looking alike, and
 * a second copy is how they stop.
 */
export function section(title, subtitle, load, paint) {
  const card = el('div', 'gl-card');
  const head = el('div', 'gl-card-head');
  head.append(el('span', 'gl-card-name', title));
  if (subtitle) head.append(el('span', 'gl-meta', subtitle));
  card.append(head);
  const body = el('div', 'gl-form');
  card.append(body);

  const reload = async () => {
    body.textContent = '';
    body.append(el('div', 'gl-empty', 'Loading…'));
    let data;
    try {
      data = await load();
    } catch (e) {
      body.textContent = '';
      const hint = /(401|session expired|sign)/i.test(msg(e)) ? '. Sign in again.' : '';
      body.append(el('div', 'gl-error', title + ' unavailable: ' + msg(e) + hint));
      return;
    }
    body.textContent = '';
    try {
      paint(body, data, reload);
    } catch (e) {
      body.textContent = '';
      body.append(el('div', 'gl-error', title + ' failed to render: ' + msg(e)));
    }
  };
  reload();
  return { card, reload };
}

// ── the page ──────────────────────────────────────────────────────────────────────────────────
// The views. VIEW_NAMES[0] is the default this page opens on, and app.js's loadSettings() passes
// the same 'company' explicitly — two statements of one fact, kept in step by hand. Each entry
// carries the two strings the page HEAD needs: the breadcrumb leaf, and the one-line description
// under it. They live together because they are the same fact said twice at two lengths; splitting
// them is how they drift apart.
//
// ORDER: Organisation · Domains · API keys · Brain · Licences, then whatever installed extensions add.
// This is the burger submenu's order and the breadcrumb's order,
// because they are the same list and a list that reads differently in two places is two lists.
// DOMAINS carries the Ownership section, read-only.
// Layers and status options live in the OmniVault island.
const VIEWS = {
  company: {
    label: 'Organisation',
    desc: 'The organisation this vault belongs to: its profile, its legal representatives and its documents.',
  },
  domains: {
    label: 'Domains',
    desc: 'Who holds each domain: its accountable human owner, a human secondary, and the agents seated on it.',
  },
  apikeys: {
    label: 'API keys',
    desc: 'The credentials machines use to act on this vault, and the scopes each one carries.',
  },
  brains: {
    label: 'Brain',
    desc: 'Brain health, the defaults a new chat starts from, and restart. One local brain process serves every chat.',
  },
  licences: {
    label: 'Licences',
    desc: 'This installation\'s Install ID, the licence state of each paid module, and the import of a licence file.',
  },
  // `account` is NOT in this map. "Your account" is its own page — renderer/account/account.js,
  // its own #page-account section, reached from the 👤 icon — so its heading can read just
  // "Your account" without asserting a Settings view; ≡ ▸ Settings does not offer it.
};
const VIEW_NAMES = Object.keys(VIEWS);
// Views an installed extension adds (ctx.views, from the shell): { name, label, desc, load }. `load` resolves to
// the view's render function, which is called with the kit below.

/**
 * The page heading, as a breadcrumb: Settings › Organisation.
 *
 * The Settings group has no second bar (every view is one click from ≡ ▸ Settings), so the
 * heading is the only thing that can
 * say where you are. It is ONE real <h1> — the trail is spans inside it, never styled divs,
 * so the page keeps exactly one heading and assistive tech reads "Settings Organisation".
 *
 * It writes OUTSIDE ctx.root on purpose: the heading is the page's own chrome in index.html
 * (.page-head, a sibling of #settings-root). Nothing else writes these two nodes, and a surface that does not carry them (the
 * hosted build) simply gets no crumb rather than an error.
 */
function paintCrumb(view) {
  const meta = VIEWS[view];
  if (!meta) return;
  const h = document.getElementById('settings-crumb');
  if (h) {
    h.textContent = '';
    h.append(el('span', 'crumb-root', 'Settings'));
    const sep = el('span', 'crumb-sep', '›');
    sep.setAttribute('aria-hidden', 'true'); // decorative punctuation, not a word in the page's name
    h.append(sep, el('span', 'crumb-leaf', meta.label));
  }
  const p = document.getElementById('settings-crumb-desc');
  if (p) p.textContent = meta.desc;
}

export function initSettings(ctx) {
  const api = ctx.api;
  const root = ctx.root;
  const brain = ctx.brain; // desktop-only bridge { health, tierStatus, setDefaultTier, restart, defaultDriver, setDefaultDriver, harnessLane }

  const state = {
    view: null,
    sections: [],   // the sections currently on screen — refresh() reloads each in place
    mePromise: null, // the signed-in principal, memoised: several sections gate on the signed-in role
  };

  /**
   * The signed-in principal — { id, email, firstName, lastName, role, isPlatformStaff, groupId,
   * groupName }: a memoised promise of that object, or of null.
   *
   * ⚠ IT COMES FROM THE SHELL, NOT FROM THE NETWORK.
   *     api('GET', '/api/auth/me')
   * is a call the desktop refuses outright. ctx.api routes to window.neleus.sidecar.request →
   * ipcMain.handle('sidecar:request'), and main.cjs matches every /api/auth/* path against
   * AUTH_PATH and THROWS: "the auth surface is reachable only through the typed auth:* channels,
   * never the generic passthrough." That wall is deliberate (the renderer supplies the path and
   * main attaches the operator's bearer), so this reads the session the shell already resolved
   * through the typed channel (ensureAuth → auth:status / auth:login) instead of asking again.
   *
   * NOTE the one field this does NOT carry: `departmentNodeId`. The login/status principal is built
   * by authService.login, which omits it; only accountService.getUserById (behind /api/auth/me)
   * includes it. The account page therefore reads the department from GET /api/users/:id, which is
   * NOT behind the wall — it is never guessed here.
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

  // ══ COMPANY ═════════════════════════════════════════════════════════════════════════════════
  // GET /api/groups/current returns the group WITH its legal representatives and documents, so the
  // whole view is two calls: the group and its usage counters.
  function viewCompany() {
    mount([
      {
        title: 'Company profile',
        load: async () => {
          const [r, who] = await Promise.all([api('GET', '/api/groups/current'), me()]);
          return { group: (r && r.group) || null, me: who };
        },
        paint: paintCompanyProfile,
      },
      {
        title: 'Usage',
        subtitle: 'what this organisation holds',
        load: () => api('GET', '/api/groups/current/stats'),
        paint: (body, r) => {
          const s = (r && r.stats) || {};
          const row = el('div', 'gl-row');
          row.append(chip(`${dash(s.users)} users`));
          row.append(chip(`${dash(s.nodes)} nodes`));
          row.append(chip(`${dash(s.documents)} documents`));
          row.append(chip(`${dash(s.enabledDomains)} domains enabled`));
          body.append(row);
        },
      },
      {
        title: 'Legal representatives',
        load: () => api('GET', '/api/groups/current'),
        paint: (body, r) => {
          const reps = (r && r.group && r.group.legalRepresentatives) || [];
          if (!reps.length) body.append(el('div', 'gl-empty', 'No legal representatives recorded.'));
          for (const p of reps) {
            const row = el('div', 'gl-row');
            row.append(el('span', 'gl-text', p.name));
            if (p.role) row.append(chip(p.role));
            if (p.isPrimary) row.append(note('primary'));
            row.append(el('span', 'gl-meta', [p.email, p.phone].filter(Boolean).join(' · ') || '—'));
            body.append(row);
          }
          // Add / edit / remove are OMITTED here on purpose: the endpoints exist
          // (POST|PUT|DELETE /api/groups/current/legal-reps) but the company view has a
          // single write path — the profile form above. Read-only is the honest rendering.
          body.append(say('Read-only on this surface: representatives are maintained where they are appointed.'));
        },
      },
      {
        title: 'Company documents',
        load: () => api('GET', '/api/groups/current'),
        paint: (body, r) => {
          const docs = (r && r.group && r.group.documents) || [];
          if (!docs.length) body.append(el('div', 'gl-empty', 'No company documents uploaded.'));
          for (const d of docs) {
            const row = el('div', 'gl-row');
            row.append(el('span', 'gl-text', d.fileName));
            row.append(chip(d.category));
            row.append(el('span', 'gl-meta', when(d.createdAt)));
            body.append(row);
          }
          // No Download and no Upload button. Downloading needs a native save path (main fetches the
          // bytes and offers a dialog); Settings has none, and a
          // Download that cannot produce a file is exactly the inert control this page refuses to carry.
          body.append(say('Listed only. Files cannot be downloaded or uploaded from this page.'));
        },
      },
      // (This view is the ORGANISATION only. The person is its own page:
      // renderer/account/account.js, reached from the 👤 icon.)
    ]);
  }

  function paintCompanyProfile(body, data, reload) {
    const g = data.group;
    if (!g) { body.append(el('div', 'gl-empty', 'No group is attached to this session.')); return; }
    const isAdmin = data.me && data.me.role === 'ADMIN';

    const view = el('div', 'gl-section');
    view.append(field('Name', g.name));
    view.append(field('Description', g.description));
    view.append(field('Primary contact', g.primaryContact));
    view.append(field('Contact email', g.contactEmail));
    view.append(field('Contact phone', g.contactPhone));
    view.append(field('Address', [g.streetAddress, g.postalCode, g.city, g.country].filter(Boolean).join(', ')));
    view.append(field('VAT number', g.vatNumber));
    view.append(field('Registration no.', g.registrationNumber));
    view.append(field('LEI code', g.leiCode));
    view.append(field('Jurisdiction', g.jurisdiction));
    view.append(field('Regulatory body', g.regulatoryBody));
    view.append(field('Incorporated', g.incorporationDate ? new Date(g.incorporationDate).toLocaleDateString() : null));
    if (g.isSubsidiary) {
      view.append(field('Parent company', g.parentCompanyName));
      view.append(field('Parent reg. no.', g.parentCompanyRegNo));
      view.append(field('Relationship', g.parentRelationship));
    }
    body.append(view);

    // Identity keys — deliberately outside the edit form: PUT /api/groups/current does not accept
    // them, and omnitrexIdPrefix is immutable once minted. Showing them as read-only is the truth.
    const ids = el('div', 'gl-row');
    ids.append(el('span', 'gl-lbl', 'Identity'));
    ids.append(chip(dash(g.code)));
    ids.append(chip(dash(g.omnitrexIdPrefix)));
    ids.append(el('span', 'gl-meta', 'code and ID prefix are not editable: they key every record in the vault'));
    body.append(ids);

    const actions = el('div', 'gl-row');
    const edit = el('button', 'btn-sm', 'Edit profile…');
    if (!isAdmin) {
      // The server answers PUT /api/groups/current with 403 for anyone but an ADMIN, so the
      // button is disabled WITH the reason rather than left to fail on click.
      edit.disabled = true;
      edit.title = 'Admin access required. You are signed in as ' + dash(data.me && data.me.role);
      actions.append(edit);
      actions.append(el('span', 'gl-meta', edit.title));
    } else {
      edit.addEventListener('click', () => { edit.disabled = true; body.append(companyForm(g, reload)); });
      actions.append(edit);
    }
    body.append(actions);
  }

  /** The edit form — only fields PUT /api/groups/current actually assigns. */
  function companyForm(g, reload) {
    const FIELDS = [
      ['name', 'Name'], ['description', 'Description'], ['primaryContact', 'Primary contact'],
      ['contactEmail', 'Contact email'], ['contactPhone', 'Contact phone'],
      ['streetAddress', 'Street'], ['postalCode', 'Postal code'], ['city', 'City'], ['country', 'Country'],
      ['vatNumber', 'VAT number'], ['registrationNumber', 'Registration no.'], ['leiCode', 'LEI code'],
      ['jurisdiction', 'Jurisdiction'], ['regulatoryBody', 'Regulatory body'],
    ];
    const form = el('div', 'gl-section');
    form.append(el('div', 'gl-section-head', 'Edit company profile'));
    const inputs = new Map();
    for (const [key, label] of FIELDS) {
      const row = el('div', 'gl-row');
      row.append(el('label', 'gl-lbl', label));
      const input = el('input', 'gl-input');
      input.type = 'text';
      input.value = g[key] == null ? '' : String(g[key]);
      row.append(input);
      inputs.set(key, input);
      form.append(row);
    }
    const err = el('div', 'gl-error');
    form.append(err);
    const row = el('div', 'gl-row');
    const save = el('button', 'btn-sm', 'Save');
    const cancel = el('button', 'btn-sm ghost', 'Cancel');
    save.addEventListener('click', async () => {
      err.textContent = '';
      save.disabled = true; cancel.disabled = true;
      const payload = {};
      for (const [key, input] of inputs) payload[key] = input.value.trim() || null;
      if (!payload.name) { err.textContent = 'Name is required.'; save.disabled = false; cancel.disabled = false; return; }
      try {
        await api('PUT', '/api/groups/current', payload);
        reload();
      } catch (e) {
        err.textContent = 'Save refused: ' + msg(e);
        save.disabled = false; cancel.disabled = false;
      }
    });
    cancel.addEventListener('click', () => reload());
    row.append(save, cancel);
    form.append(row);
    return form;
  }

  // ══ USERS — NOT HERE ════════════════════════════════════════════════════════════════════════
  // Users live on Principals → People, which carries the stats strip, the full paged
  // roster (excludeTerminated=false — the NULL-status trap is documented there) and the per-account
  // detail. Settings keeps only what is settings-shaped: the organisation and machine credentials.

  // ══ DOMAINS ═════════════════════════════════════════════════════════════════════════════════
  // The four ownership seats of every domain, read-only for everyone. A seat names people, so the
  // read is floored to EDITOR/ADMIN server-side; a VIEWER is told why instead of being shown
  // a refusal per domain. Changing a seat is an ADMIN act that needs a reason (PUT …/principals); there
  // is no editor for it here, so no control is drawn that could not fire.
  function viewDomains() {
    mount([
      {
        title: 'Ownership',
        subtitle: 'the people accountable for each domain',
        load: async () => {
          const [d, who] = await Promise.all([api('GET', '/api/domains'), me()]);
          const domains = (d && d.domains) || [];
          // Same floor as the server's canReadDomainPrincipals.
          const canRead = !!who && (who.isPlatformStaff || who.role === 'ADMIN' || who.role === 'EDITOR');
          if (!canRead) return { domains, who, seats: null };
          // One read for every domain: one request per domain tripped the API-key rate limit.
          const all = await api('GET', '/api/omnivault/domain-principals')
            .then((r) => ({ v: (r && r.data && r.data.principals) || {} }), (e) => ({ e: msg(e) }));
          const seats = domains.map((x) => (all.e ? { e: all.e } : { v: all.v[x.code] || null }));
          return { domains, who, seats };
        },
        paint: paintOwnership,
      },
    ]);
  }

  function paintOwnership(body, r) {
    const domains = (r && r.domains) || [];
    if (!r.who) { body.append(say('Your sign-in could not be read, so seats are not shown. Sign in again.')); return; }
    if (!r.seats) {
      body.append(say('Seats name the people accountable for each domain, so only Editors and Admins can see them. Your role is Viewer. An Admin of this organisation can change your role if you need access.'));
      return;
    }
    if (!domains.length) { body.append(el('div', 'gl-empty', 'The domain catalogue is empty.')); return; }
    if (r.seats.every((x) => x.e)) { body.append(el('div', 'gl-error', 'Seats unavailable: ' + r.seats[0].e)); return; }
    body.append(say(r.who.role === 'ADMIN'
      ? 'Read-only here. Holding a seat gives read access to that domain, never write access; write is granted separately.'
      : 'Read-only. Only an Admin can change a seat. Holding a seat gives read access to that domain, never write access.'));

    const person = (s) => (s ? s.name : 'None seated');
    const agent = (s) => (s ? s.name + (s.status !== 'live' ? ` (${s.status}, not live)` : '') : 'None seated');
    const table = el('table', 'reg-table');
    const hr = el('tr');
    for (const h of ['Domain', 'Human owner', 'Human secondary', 'Agentic primary', 'Agentic secondary']) {
      const th = el('th', null, h);
      th.scope = 'col';
      hr.append(th);
    }
    const thead = el('thead');
    thead.append(hr);
    const tbody = el('tbody');
    domains.forEach((d, i) => {
      const got = r.seats[i] || {};
      const tr = el('tr');
      const dom = el('td');
      dom.append(chip(d.code), document.createTextNode(' ' + (d.name || d.code)));
      if (got.v && got.v.rationale) dom.append(say('Rationale: ' + got.v.rationale));
      tr.append(dom);
      if (got.e || !got.v) {
        const td = el('td', got.e ? 'gl-error' : null, got.e ? 'Seat unavailable: ' + got.e : 'No seats assigned yet.');
        td.colSpan = 4;
        tr.append(td);
      } else {
        tr.append(el('td', null, person(got.v.humanOwner)), el('td', null, person(got.v.humanSecondary)),
          el('td', null, agent(got.v.agenticPrimary)), el('td', null, agent(got.v.agenticSecondary)));
      }
      tbody.append(tr);
    });
    table.append(thead, tbody);
    body.append(table);
  }

  // ══ API KEYS ════════════════════════════════════════════════════════════════════════════════
  function viewApiKeys() {
    mount([
      {
        title: 'API keys',
        subtitle: 'keys that let other programs sign in to this organisation',
        load: () => api('GET', '/api/api-keys'),
        paint: paintApiKeys,
      },
      {
        title: 'Create a key',
        load: () => api('GET', '/api/api-keys/scopes'),
        paint: paintApiKeyForm,
      },
    ]);
  }

  function paintApiKeys(body, r, reload) {
    const keys = (r && r.data && r.data.apiKeys) || [];
    if (!keys.length) body.append(el('div', 'gl-empty', 'No active API keys.'));
    for (const k of keys) {
      const card = el('div', 'gl-section');
      const head = el('div', 'gl-row');
      head.append(el('span', 'gl-text', k.name));
      // The prefix is all the server keeps in the clear — the key itself was shown once, at creation.
      head.append(chip(dash(k.keyPrefix) + '…'));
      head.append(k.isActive ? note('active') : note('inactive', true));
      head.append(confirmAction('Revoke', 'Yes, revoke this key', async () => {
        try {
          await api('DELETE', `/api/api-keys/${k.id}`);
          reload();
        } catch (e) {
          card.append(el('div', 'gl-error', 'Revoke refused: ' + msg(e)));
        }
      }));
      card.append(head);
      const scopes = el('div', 'gl-row');
      scopes.append(el('span', 'gl-lbl', 'Scopes'));
      for (const s of k.scopes || []) scopes.append(chip(s));
      card.append(scopes);
      const meta = el('div', 'gl-row');
      meta.append(el('span', 'gl-meta',
        `created ${when(k.createdAt)} · last used ${when(k.lastUsedAt)} · expires ${k.expiresAt ? when(k.expiresAt) : 'never'}`
        + (k.agentType && k.agentType !== 'NONE' ? ` · ${k.agentType}` : '')));
      card.append(meta);
      if (k.description) card.append(say(k.description));
      body.append(card);
    }
    body.append(say('These are the keys issued to your own account. The server scopes this list to its owner.'));
  }

  function paintApiKeyForm(body, r, reload) {
    const scopes = (r && r.data && r.data.scopes) || [];
    if (!scopes.length) { body.append(el('div', 'gl-empty', 'The scope catalogue is empty. A key cannot be minted without at least one scope.')); return; }

    const nameRow = el('div', 'gl-row');
    nameRow.append(el('label', 'gl-lbl', 'Name'));
    const name = el('input', 'gl-input');
    name.type = 'text';
    name.placeholder = 'what this key is for, e.g. reporting-export';
    nameRow.append(name);
    body.append(nameRow);

    const descRow = el('div', 'gl-row');
    descRow.append(el('label', 'gl-lbl', 'Description'));
    const desc = el('input', 'gl-input');
    desc.type = 'text';
    desc.placeholder = 'optional';
    descRow.append(desc);
    body.append(descRow);

    const expRow = el('div', 'gl-row');
    expRow.append(el('label', 'gl-lbl', 'Expires in'));
    const days = el('input', 'gl-input');
    days.type = 'number';
    days.min = '1';
    days.max = '365';
    days.placeholder = 'days (1 to 365), blank means it never expires';
    expRow.append(days);
    body.append(expRow);

    const scopeBox = el('div', 'gl-section');
    scopeBox.append(el('div', 'gl-section-head', 'Scopes (at least one)'));
    const boxes = [];
    for (const s of scopes) {
      const row = el('div', 'gl-row');
      const cb = el('input');
      cb.type = 'checkbox';
      cb.value = s.value;
      const label = el('label', 'gl-text', s.label || s.value);
      label.prepend(cb);
      row.append(label);
      row.append(chip(s.value));
      if (s.description) row.append(el('span', 'gl-meta', s.description));
      boxes.push(cb);
      scopeBox.append(row);
    }
    body.append(scopeBox);

    const err = el('div', 'gl-error');
    body.append(err);
    const actions = el('div', 'gl-row');
    const create = el('button', 'btn-sm', 'Create key');
    actions.append(create);
    body.append(actions);
    // agentType is not offered: it is an optional server-side enum with no catalogue endpoint, so a
    // hardcoded dropdown would silently rot. Omitted rather than guessed; the server default stands.

    create.addEventListener('click', async () => {
      err.textContent = '';
      const picked = boxes.filter((b) => b.checked).map((b) => b.value);
      // Mirror the server's zod rules locally: a 400 from validateBody arrives as the opaque string
      // "Validation failed", so catching the obvious cases here is what keeps the message useful.
      if (!name.value.trim()) { err.textContent = 'Name is required.'; return; }
      if (name.value.trim().length > 100) { err.textContent = 'Name must be 100 characters or less.'; return; }
      if (!picked.length) { err.textContent = 'Pick at least one scope.'; return; }
      const payload = { name: name.value.trim(), scopes: picked };
      if (desc.value.trim()) payload.description = desc.value.trim();
      if (days.value.trim()) {
        const n = Number(days.value);
        if (!Number.isInteger(n) || n < 1 || n > 365) { err.textContent = 'Expiry must be a whole number of days between 1 and 365.'; return; }
        payload.expiresInDays = n;
      }
      create.disabled = true;
      try {
        const res = await api('POST', '/api/api-keys', payload);
        const secret = res && res.data && res.data.key;
        body.textContent = '';
        if (secret) {
          body.append(revealOnce('New API key: ' + payload.name, secret, () => reload()));
        } else {
          // The key was created but the plaintext did not come back; say so rather than pretend.
          body.append(el('div', 'gl-error', 'Key created, but the server did not return the plaintext. Revoke it and mint a new one.'));
          body.append(el('div', 'gl-row')).append?.(null);
        }
      } catch (e) {
        err.textContent = 'Create refused: ' + msg(e);
        create.disabled = false;
      }
    });
  }

  // ══ BRAINS ══════════════════════════════════════════════════════════════════════════════════
  // The chat brains as a settings surface: health, the model the brain drives (provider row, model, endpoint and
  // encrypted key), the defaults a NEW chat starts from, and restart.
  // Everything here drives the ctx.brain bridge (desktop main → brain server) — there is no sidecar
  // endpoint behind this view, so on a surface without the bridge it says so instead of pretending.
  function viewBrains() {
    if (!brain) {
      mount([{ title: 'Brains', subtitle: 'desktop only', load: async () => null,
        paint: (body) => body.append(say('Brain controls are not available on this surface: they need the desktop bridge.')) }]);
      return;
    }
    mount([
      {
        title: 'Brain',
        subtitle: 'one local process',
        load: () => brain.health(),
        paint: (body, healthy) => {
          addRow(body, el('span', 'gl-lbl', 'Status'), note(healthy ? 'online' : 'offline, check the app console', !healthy));
          body.append(say(brain.harnessLane
            ? 'One brain process drives two lanes: ' + brain.laneLabel(brain.harnessLane) + ' and the governed lane. Each chat picks its lane when it starts and can switch mid-chat from its pane bar.'
            : 'One brain process drives every chat, on the model you configure below.'));
        },
      },
      {
        title: 'Model',
        subtitle: 'a model server on this machine, or a provider you hold a key for',
        load: async () => {
          const [info, cfg] = await Promise.all([
            brain.info ? brain.info().catch(() => null) : null,
            brain.config ? brain.config.get().catch(() => null) : null,
          ]);
          return { info: info && !info.error ? info : null, cfg };
        },
        paint: (body, { info, cfg } = {}) => {
          if (!brain.config) { body.append(say('Model configuration needs the desktop bridge.')); return; }
          const current = info && info.sovereignProvider;
          body.append(field('Drives', current ? current.label + ' (' + (current.jurisdiction || 'Not stated') + ') · ' + current.model
            : (info ? 'nothing yet: a turn refuses until a model is configured' : 'unknown (the brain is not answering)')));
          if (info) body.append(field('Provider scope', info.providerScope === 'all' ? 'all providers' : 'EU providers and this machine only'));
          body.append(say('You choose where your prompts and the records the agents read are sent: a model server on this machine, or a hosted provider. '
            + '"Use EU providers only" limits the choice to providers based in the EU.'));
          if (brain.config.euOnly) {
            const euCb = el('input'); euCb.type = 'checkbox'; euCb.checked = !!(cfg && cfg.euOnly);
            const euLabel = el('label', 'gl-text', 'Use EU providers only');
            euLabel.prepend(euCb);
            const euOut = note('');
            euCb.addEventListener('change', async () => {
              euCb.disabled = true; euOut.className = 'gl-note'; euOut.textContent = 'saving…';
              try {
                const res = await brain.config.euOnly(euCb.checked);
                if (res && res.error) { euOut.className = 'gl-note err'; euOut.textContent = res.error; euCb.checked = !euCb.checked; return; }
                euOut.textContent = 'saved: the brain restarts with ' + (euCb.checked ? 'EU providers and this machine only' : 'every provider') + '; reopen this view to see the list it allows';
              } catch (e) { euOut.className = 'gl-note err'; euOut.textContent = msg(e); euCb.checked = !euCb.checked; }
              finally { euCb.disabled = false; }
            });
            addRow(body, euLabel, euOut);
          }
          const rows = (info && Array.isArray(info.providers)) ? info.providers : [];
          if (!rows.length) { body.append(say('The provider list comes from the running brain; start it, then reopen this view.')); return; }

          const provSel = el('select', 'gl-input');
          for (const r of rows) {
            const o = new Option(r.label + ' (' + (r.jurisdiction || 'Not stated') + ')' + (r.allowed ? '' : ' (not EU: EU providers only is on)'), r.slug);
            o.disabled = !r.allowed;
            provSel.append(o);
          }
          const initial = (cfg && cfg.provider) || (current && current.slug) || 'local';
          provSel.value = rows.some((r) => r.slug === initial) ? initial : 'local';
          const endpoint = el('input', 'gl-input'); endpoint.type = 'text'; endpoint.spellcheck = false;
          const key = el('input', 'gl-input'); key.type = 'password'; key.autocomplete = 'off';
          const model = el('input', 'gl-input'); model.type = 'text'; model.spellcheck = false;
          const listId = 'brain-model-options';
          const datalist = el('datalist'); datalist.id = listId; model.setAttribute('list', listId);
          addRow(body, el('span', 'gl-lbl', 'Provider'), provSel);
          const endpointRow = addRow(body, el('span', 'gl-lbl', 'Endpoint'), endpoint);
          const keyRow = addRow(body, el('span', 'gl-lbl', 'API key'), key);
          addRow(body, el('span', 'gl-lbl', 'Model'), model, datalist);
          const row = () => rows.find((r) => r.slug === provSel.value) || {};
          const sync = (first) => {
            const r = row();
            const local = r.flag === 'local';
            endpointRow.hidden = !(local || r.named);
            endpoint.placeholder = local ? 'http://127.0.0.1:11434/v1' : 'https://<endpoint-host>/v1';
            if (first && cfg && cfg.provider === r.slug && cfg.baseUrl) endpoint.value = cfg.baseUrl;
            else if (!first) endpoint.value = '';
            keyRow.hidden = local;
            key.value = '';
            key.placeholder = (cfg && cfg.provider === r.slug && cfg.hasKey) ? 'stored encrypted; type a new key to replace it' : 'the key the provider gave you';
            const prefix = r.slug + '/';
            datalist.textContent = '';
            for (const m of (info.drivable || []).filter((x) => x.startsWith(prefix))) datalist.append(new Option(m.slice(prefix.length)));
            model.value = (cfg && cfg.provider === r.slug && cfg.model) ? cfg.model : (r.defaultModel || '');
            model.placeholder = local ? 'the model id your server lists (e.g. its /v1/models)' : 'the provider\'s model id';
          };
          sync(true);
          provSel.addEventListener('change', () => sync(false));

          const out = note('');
          const save = el('button', 'btn-sm', 'Save and restart the brain');
          const forget = el('button', 'btn-sm ghost', 'Forget this configuration');
          save.addEventListener('click', async () => {
            out.className = 'gl-note'; out.textContent = 'saving…'; save.disabled = true;
            try {
              const r = row();
              const res = await brain.config.set({
                provider: r.slug, model: model.value.trim(),
                baseUrl: endpointRow.hidden ? '' : endpoint.value.trim(),
                key: keyRow.hidden ? '' : key.value,
              });
              key.value = '';
              if (res && res.error) { out.className = 'gl-note err'; out.textContent = res.error; return; }
              out.textContent = 'saved: the brain restarts onto ' + r.slug + '/' + model.value.trim() + ' (it still checks the provider scope and the endpoint before a turn runs). ' + (r.destination || '');
            } catch (e) { out.className = 'gl-note err'; out.textContent = msg(e); }
            finally { save.disabled = false; }
          });
          forget.addEventListener('click', async () => {
            try {
              const res = await brain.config.set({ clear: true });
              out.className = res && res.error ? 'gl-note err' : 'gl-note';
              out.textContent = res && res.error ? res.error : 'forgotten: the brain restarts with what the installation configures, if anything';
            } catch (e) { out.className = 'gl-note err'; out.textContent = msg(e); }
          });
          addRow(body, save, forget, out);
          if (cfg && cfg.keystore === false) body.append(note('This system offers no encrypted store, so an API key cannot be saved here; a model server on this machine needs none.', true));
          body.append(say('A model server on this machine: any OpenAI-compatible server (Ollama, llama.cpp, vLLM, LM Studio, mlx_lm.server); '
            + 'the brain only ever talks to it over loopback. '
            + ((cfg && cfg.governedList === 'installation')
              ? 'The model must be on the governed list of local models this installation provides.'
              : 'The model you name is added to this machine\'s governed list of local models.')));
          body.append(say('A hosted provider: the key is stored encrypted by the operating system and never shown again. '
            + 'Whether a provider may drive is still decided by the brain: the provider scope, and the endpoint\'s host.'));
        },
      },
      {
        title: 'Defaults for new chats',
        subtitle: 'existing chats keep their own choices',
        load: () => brain.tierStatus(),
        paint: (body, tierInfo) => {
          // Default brain — stored locally (the renderer owns lane choice; each chat then persists its own).
          const driverSel = el('select', 'gl-input');
          driverSel.append(new Option(brain.laneLabel('neleus'), 'neleus'));
          if (brain.harnessLane) driverSel.append(new Option(brain.laneLabel(brain.harnessLane), brain.harnessLane)); // offered only where that lane is installed
          driverSel.value = brain.defaultDriver();
          const driverNote = note('');
          driverSel.addEventListener('change', () => {
            const applied = brain.setDefaultDriver(driverSel.value);
            driverSel.value = applied;
            driverNote.textContent = 'saved: new chats start on ' + (applied === 'neleus' ? 'the governed brain' : brain.laneLabel(applied));
          });
          addRow(body, el('span', 'gl-lbl', 'Default brain'), driverSel, driverNote);
          body.append(say('Stored on this machine. A new chat opens on this brain'
            + (brain.harnessLane ? ' (the pane still offers both brains before its first turn).' : '; it is the only brain this install has.')));

          // Default autonomy tier — held by the RUNNING brain (broker memory), so say that honestly.
          if (tierInfo && tierInfo.error) { body.append(note('Autonomy default unavailable: ' + tierInfo.error, true)); return; }
          const tierSel = el('select', 'gl-input');
          for (const [v, label] of [['guarded', 'Guarded'], ['balanced', 'Balanced'], ['autonomous', 'Autonomous']]) tierSel.append(new Option(label, v));
          const current = (tierInfo && (tierInfo.userDefault || tierInfo.factory)) || 'guarded';
          tierSel.value = current;
          const tierNote = note('');
          const tierRow = addRow(body, el('span', 'gl-lbl', 'Default autonomy'), tierSel, tierNote);
          const commitTier = async (t) => {
            try {
              const r = await brain.setDefaultTier(t);
              if (r && r.error) { tierNote.className = 'gl-note err'; tierNote.textContent = r.error; tierSel.value = current; return; }
              tierNote.className = 'gl-note'; tierNote.textContent = 'saved: new chats start ' + t;
            } catch (e) { tierNote.className = 'gl-note err'; tierNote.textContent = msg(e); tierSel.value = current; }
          };
          tierSel.addEventListener('change', () => {
            const t = tierSel.value;
            if (t !== 'autonomous') { commitTier(t); return; }
            // Autonomous auto-approves without asking — same explicit consent gate the pane select has,
            // inline (no window.confirm: it blocks the whole renderer).
            tierSel.value = current;
            tierRow.querySelectorAll('button').forEach((b) => b.remove());
            const yes = el('button', 'btn-sm', 'Make Autonomous the default');
            const no = el('button', 'btn-sm ghost', 'Cancel');
            yes.addEventListener('click', () => { yes.remove(); no.remove(); tierSel.value = 'autonomous'; commitTier('autonomous'); });
            no.addEventListener('click', () => { yes.remove(); no.remove(); });
            tierRow.append(yes, no);
            tierNote.className = 'gl-note err';
            tierNote.textContent = brain.harnessLane
              ? 'On the governed lane every edit, command and web fetch still asks for your approval. On other lanes Autonomous chats auto-approve them without asking (hard limits still apply).'
              : 'In this install every edit, command and web fetch still asks for your approval, in every mode.';
          });
          body.append(say('Held by the running brain: a brain restart returns this to the factory default (Guarded). '
            + 'Autonomous additionally reverts to Guarded per chat on every app reload until re-asserted.'));
        },
      },
      {
        title: 'Restart brains',
        subtitle: 'Ctrl+Shift+B does the same',
        load: async () => null,
        paint: (body) => {
          const out = note('');
          const btn = el('button', 'btn-sm ghost', 'Restart brains');
          btn.addEventListener('click', async () => {
            btn.disabled = true; out.textContent = 'restarting…';
            try {
              const r = await brain.restart();
              if (r && r.error) { out.className = 'gl-note err'; out.textContent = r.error; }
              else out.textContent = 'restart requested: the chat page shows progress';
            }
            catch (e) { out.className = 'gl-note err'; out.textContent = msg(e); }
            finally { btn.disabled = false; }
          });
          addRow(body, btn, out);
          body.append(say('Restarts the brain process' + (brain.harnessLane ? ': every lane shares one process tree, so there is no per-lane restart' : '')
            + '. Any in-flight turn is interrupted (the pane says so); conversations resume from their persisted '
            + 'sessions on the next message.'));
        },
      },
    ]);
  }

  // ══ LICENCES ════════════════════════════════════════════════════════════════════════════════
  // GET /api/entitlements answers inst and, per module code, state, exp, lic and the notice the banner
  // shows (the same text the administrators get by e-mail). Importing a licence file is POST
  // /api/entitlements/licences, ADMIN only (the server refuses anyone else; the form is not offered to them).
  // Offline by design: nothing here calls out; a licence file arrives by e-mail and is read from disk or pasted.
  const STATE_WORD = { active: 'active', grace: 'grace period', readonly: 'read-only', none: 'no licence' };
  function viewLicences() {
    mount([
      {
        title: 'This installation',
        subtitle: 'the ID a publisher needs to issue a licence',
        load: () => api('GET', '/api/entitlements'),
        paint: (body, r) => {
          const d = (r && r.data) || {};
          body.append(field('Install ID', d.inst));
          body.append(say('Give this Install ID to the module’s publisher or your partner when you order or renew a module. '
            + 'It identifies this installation, not a person or a machine. Neleus sends nothing to the publisher by itself.'));
        },
      },
      {
        title: 'Modules',
        subtitle: 'licence state per module',
        load: () => api('GET', '/api/entitlements'),
        paint: (body, r) => {
          const mods = ((r && r.data && r.data.modules) || []).filter((m) => m.licenceRequired || m.lic);
          if (!mods.length) { body.append(el('div', 'gl-empty', 'No paid module is installed, and no licence file has been imported.')); return; }
          for (const m of mods) {
            const card = el('div', 'gl-section');
            const head = el('div', 'gl-row');
            head.append(el('span', 'gl-text', m.code));
            head.append(note(STATE_WORD[m.state] || m.state, m.state === 'readonly' || m.state === 'none'));
            card.append(head);
            card.append(field('Licence', m.lic));
            card.append(field('Paid term ends', m.exp ? new Date(new Date(m.exp).getTime() - 86400000).toISOString().slice(0, 10) : null));
            if (m.notice) card.append(say(m.notice.text));
            body.append(card);
          }
          body.append(say('A module whose licence has ended stays installed and readable: you can always view and export its data '
            + '(npm run module -- export <code>). Nothing is deleted.'));
        },
      },
      {
        title: 'Import a licence file',
        subtitle: 'administrators only',
        load: () => me(),
        paint: (body, who) => {
          if (!who || who.role !== 'ADMIN') { body.append(say('Only an administrator of this organisation can import a licence file.')); return; }
          const file = el('input', 'gl-input');
          file.type = 'file';
          file.accept = '.licence,.txt';
          const text = el('textarea', 'gl-input');
          text.rows = 4;
          text.placeholder = 'or paste the contents of the licence file here';
          const out = note('');
          const go = el('button', 'btn-sm', 'Import');
          file.addEventListener('change', async () => {
            const f = file.files && file.files[0];
            if (!f) return;
            if (f.size > 64 * 1024) { out.className = 'gl-note err'; out.textContent = 'That file is too large to be a licence file.'; return; }
            text.value = (await f.text()).trim();
          });
          go.addEventListener('click', async () => {
            if (!text.value.trim()) { out.className = 'gl-note err'; out.textContent = 'Choose a licence file or paste its contents first.'; return; }
            go.disabled = true; out.className = 'gl-note'; out.textContent = 'importing…';
            try {
              const r = await api('POST', '/api/entitlements/licences', { token: text.value.trim() });
              out.textContent = (r && r.message) || 'Licence imported.';
              text.value = '';
              if (state.view === 'licences') for (const s of state.sections.slice(0, 2)) s.reload();
              if (ctx.licencesChanged) ctx.licencesChanged();
            } catch (e) { out.className = 'gl-note err'; out.textContent = msg(e); }
            finally { go.disabled = false; }
          });
          addRow(body, file);
          addRow(body, text);
          addRow(body, go, out);
          body.append(say('The licence file comes from the module’s publisher or your partner by e-mail. Importing it is checked here, '
            + 'offline: it must be signed by the publisher’s licence key and name this Install ID. Every import is recorded in the audit trail.'));
        },
      },
    ]);
  }

  // ── the contract ────────────────────────────────────────────────────────────────────────────
  const RENDER = {
    company: viewCompany,
    domains: viewDomains,
    brains: viewBrains,
    apikeys: viewApiKeys,
    licences: viewLicences,
    // (account is not a view here — it is
    // its own page, renderer/account/account.js, and the 👤 icon routes straight to it.)
  };

  // Views from installed extensions join the same two maps the core views use.
  const kit = { api, me, mount, root, el, msg, when, dash, field, addRow, chip, note, say, confirmAction, revealOnce, section, setView };
  for (const v of ctx.views || []) {
    VIEWS[v.name] = { label: v.label, desc: v.desc };
    RENDER[v.name] = () => {
      root.textContent = '';
      v.load().then((render) => { if (state.view === v.name) render(kit); })
        .catch((e) => { root.textContent = ''; root.append(el('div', 'gl-empty', `${v.label} failed to load: ${msg(e)}`)); });
    };
  }

  /**
   * Switch sub-surface. Called by the shell's second bar. An unknown name is ignored rather than
   * blanking the page; re-selecting the view already on screen is a no-op (use refresh() to reload).
   */
  function setView(name, force) {
    if (!RENDER[name]) return;
    if (state.view === name && !force) return;
    state.view = name;
    paintCrumb(name); // BEFORE the render: the heading must be right while the sections load, not after
    RENDER[name]();
  }

  /** Reload every section of the view on screen, in place. */
  function refresh() {
    state.mePromise = null; // the signed-in role may have changed under us
    if (!state.view) { setView(VIEW_NAMES[0]); return; }
    for (const s of state.sections) s.reload();
  }

  setView(VIEW_NAMES[0]); // paint something immediately; the shell's setView() takes over from here
  return { setView, refresh };
}
