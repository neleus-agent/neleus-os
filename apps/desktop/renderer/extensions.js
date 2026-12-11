/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The extension seam of the app shell (the renderer half of main/extensions.cjs).
 *
 * The shell draws the core: chat, the vault pages and settings. Whatever is INSTALLED beside the app brings its
 * own entries: the preload lists each installed extension's `ui/shell.js` on window.neleus.extensions, this
 * module imports them once at start-up, and each one's `register(shell)` adds what it brings. With nothing
 * installed the list is empty and the shell is exactly the markup in index.html.
 *
 * What `shell` offers an extension:
 *   addNavItem({ menu, page, label, title, view?, nav?, group? })
 *        a row in a top-bar menu ('principals', 'domains', 'modules', 'insights', 'settings', 'custom').
 *        A menu the core does not draw is created the first time something is added to it.
 *   addPage({ page, group?, html?, island?, module?, onShow? })
 *        a page. `html` is its markup (a vanilla page) or `island` names the vault-island view to mount there.
 *        `module` is the code of the module that must be switched on for the tenant, or the page is removed.
 *        `onShow(ctx)` runs every time the page is shown.
 *   addMenuHtml(menu, html)        an action row in a menu (not a page link); the extension wires it
 *   addSubnavSet(set, html)        a static second-bar set for a page group
 *   addHtml(selector, where, html) markup next to an existing element (insertAdjacentHTML positions)
 *   addStylesheet(href)            the extension's own stylesheet (a URL beside its entry script:
 *                                  new URL('./x.css', import.meta.url).href). The core sheet carries only
 *                                  the shared .gl-* vocabulary; every other class an extension uses is its own.
 *   addSettingsView({ name, label, desc, title?, load })
 *        a view of the Settings page and its row in the Settings menu. `load()` resolves to render(kit).
 *   extendVaultApi(obj)            extra methods on the api object the vault island receives
 *   provide(name, value)           a named feature the core looks up (see the feature() calls in app.js)
 *   onSignedIn(fn)                 run once after sign-in, with ctx
 *
 * `ctx` (handed to onShow / onSignedIn / feature factories) is built by app.js: see shellContext() there.
 */
const state = {
  pages: new Map(),      // page -> { group, island, module, onShow }
  features: new Map(),
  vaultApi: {},
  settingsViews: [],     // { name, label, desc, load } — see settings/settings.js
  signedIn: [],
  loaded: [],
};

const MENUS = {
  modules: { label: 'Modules', title: 'Modules: the working surfaces installed here' },
  insights: { label: 'Insights', title: 'Insights: state, structure and the record' },
  custom: { label: 'Custom', title: 'This install only', inAppMenu: true },
};

function menuPop(menu) {
  if (menu === 'settings') return document.querySelector('.tb-appmenu .submenu-pop[aria-label="Settings"]');
  let pop = document.querySelector(`.menu[data-menu="${menu}"] > .menu-pop`) || document.querySelector(`.submenu[data-menu="${menu}"] > .submenu-pop`);
  if (pop) return pop;
  const spec = MENUS[menu];
  if (!spec) throw new Error(`unknown menu "${menu}"`);
  if (spec.inAppMenu) {
    // a nested group of the application menu, placed above the separator
    const sep = document.querySelector('.tb-appmenu > .menu-pop > .menu-sep');
    sep.insertAdjacentHTML('beforebegin', `<div class="submenu" role="none" data-menu="${menu}"><button class="sub-parent" role="menuitem" aria-haspopup="menu" aria-expanded="false">${spec.label}<span class="sub-caret" aria-hidden="true">›</span></button><div class="menu-pop submenu-pop" role="menu" aria-label="${spec.label}"></div></div>`);
    return document.querySelector(`.submenu[data-menu="${menu}"] > .submenu-pop`);
  }
  const host = document.querySelector('#topnav .tb-nav-items');
  // keep the bar's order: Modules before Insights, both before More
  const before = (menu === 'modules' && host.querySelector('.menu[data-menu="insights"]')) || host.querySelector('.nav-item[data-page="more"]');
  const html = `<div class="menu tb-dd" data-menu="${menu}"><button class="menu-btn tb-head" title="${spec.title}" aria-haspopup="menu" aria-expanded="false">${spec.label}</button><div class="menu-pop" role="menu" aria-label="${spec.label}"></div></div>`;
  if (before) before.insertAdjacentHTML('beforebegin', html); else host.insertAdjacentHTML('beforeend', html);
  return document.querySelector(`.menu[data-menu="${menu}"] > .menu-pop`);
}

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

const shell = {
  addNavItem({ menu, page, label, title = '', view, nav, group }) {
    const pop = menuPop(menu);
    const b = document.createElement('button');
    b.className = 'nav-item';
    if (menu === 'settings' || MENUS[menu]?.inAppMenu) b.setAttribute('role', 'menuitem');
    b.dataset.page = page;
    b.dataset.group = group || state.pages.get(page)?.group || page;
    if (view) b.dataset.view = view;
    if (nav) b.dataset.nav = nav;
    b.title = title;
    b.textContent = label;
    // a menu is a list of peers: alphabetical, so a new entry joins without a discussion (settings keeps its own order)
    const rows = [...pop.querySelectorAll(':scope > .nav-item')];
    const after = menu === 'settings' ? null : rows.find((r) => r.textContent.localeCompare(label) > 0);
    if (after) pop.insertBefore(b, after); else pop.append(b);
    return b;
  },
  addPage({ page, group, html, island, module, onShow }) {
    if (document.getElementById(`page-${page}`)) throw new Error(`page "${page}" already exists`);
    const section = document.createElement('section');
    section.className = 'page';
    section.id = `page-${page}`;
    if (html) section.innerHTML = html;
    document.getElementById('system-toast').before(section);
    state.pages.set(page, { group: group ?? page, island: island || null, module: module || null, onShow: onShow || null });
  },
  /** A row that is not a page link (an action) in a menu; the extension wires it itself. */
  addMenuHtml(menu, html) { menuPop(menu).insertAdjacentHTML('beforeend', html); },
  addSubnavSet(set, html) {
    document.getElementById('subnav-island').insertAdjacentHTML('beforebegin', `<div class="subnav-set" data-set="${esc(set)}" hidden>${html}</div>`);
  },
  addHtml(selector, where, html) {
    const at = document.querySelector(selector);
    if (!at) throw new Error(`no element matches ${selector}`);
    at.insertAdjacentHTML(where, html);
  },
  addSettingsView({ name, label, desc, title, load }) {
    state.settingsViews.push({ name, label, desc, load });
    shell.addNavItem({ menu: 'settings', page: 'settings', group: 'settings', view: name, label, title: title || desc });
  },
  extendVaultApi(obj) { Object.assign(state.vaultApi, obj); },
  provide(name, value) { state.features.set(name, value); },
  addStylesheet(href) {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.append(link);
  },
  onSignedIn(fn) { state.signedIn.push(fn); },
  /** What the preload says is switched on for this install (window.neleus.capabilities). */
  capability(name) { return window.neleus?.capabilities?.[name] === true; },
};

/** Import and register every installed extension. Awaited before the shell binds anything to the DOM. */
export async function loadShellExtensions() {
  for (const x of window.neleus?.extensions || []) {
    try {
      const mod = await import(x.url);
      if (typeof mod.register !== 'function') throw new Error('no register(shell) export');
      mod.register(shell);
      state.loaded.push(`${x.kind}/${x.name}`);
    } catch (e) {
      // One broken extension must not take the app down with it; say so where it will be read.
      console.error(`[neleus] extension ${x.kind}/${x.name} failed to load:`, e);
    }
  }
  return state;
}

export const shellExtensions = state;
/** A named feature an installed extension provides, or null. */
export const feature = (name) => state.features.get(name) ?? null;
