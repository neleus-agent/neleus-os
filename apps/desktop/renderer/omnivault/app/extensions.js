/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The extension seam of the vault island.
 *
 * The island knows its own views and nothing else. Whatever is INSTALLED beside the app is bundled in at build
 * time (tools/build-omnivault.mjs adds each installed extension's island entry to the bundle) and registers what
 * it brings here, before the island mounts. With nothing installed every registry below is empty and the island
 * renders only its own views.
 *
 * What an extension can bring:
 *   registerView(view, Component, { publishesNav })  a whole page view, mounted when the shell locks `view`
 *   registerSlot(name, Component)                    a component rendered at a named place in a core view
 *   registerDomainView(domainCode, { label, node })  a bespoke third view for one domain
 *   registerColumn(column)                           an extra column for the records table
 *   registerClient(({ req, qs, api }) => methods)    extra methods on the island's api client
 *   registerStyles(css)                              its own CSS, injected with the island's
 *   registerGrantTarget(code)                        a grant target the domain catalogue cannot supply
 *   registerStatusHue(status, hue)                   a board column accent for one of its own statuses
 *   registerSearchMode({ id, label, anchored, hint, Explainer, explainCsv, Banner })
 *                                                    a search mode the server serves only with the extension
 *   on(event, handler)                               be told when the core does something (see emit calls)
 *
 * Slots the core renders today (props in brackets):
 *   domains:toolbar      [client, domain, tile]      extra actions on the records toolbar
 *   node-tile:lead       [client, node]              in front of a tile's name
 *   node-tile:badges     [client, node]              under a tile's name
 *   node-panel:sections  [client, node, nodeId, onChanged]  extra sections of the record panel
 *   workingdoc:toolbar   [client, node, body]        extra actions on a record's working document
 */
import React from 'react';

const views = new Map();
const slots = new Map();
const domainViews = new Map();
const columns = [];
const handlers = new Map();
const clients = [];
const styles = [];
const searchModes = [];

export function registerView(view, Component, { publishesNav = false } = {}) {
  views.set(view, { Component, publishesNav });
}
export function viewFor(view) {
  return views.get(view) || null;
}

export function registerSlot(name, Component) {
  slots.set(name, [...(slots.get(name) || []), Component]);
}
export function hasSlot(name) {
  return (slots.get(name) || []).length > 0;
}
/** Render everything registered for a slot; nothing when nothing is. Each one renders inside its own boundary. */
export function Slot({ name, ...props }) {
  const list = slots.get(name) || [];
  if (!list.length) return null;
  return <>{list.map((C, i) => <ExtensionBoundary key={i} where={`slot ${name}`}><C {...props} /></ExtensionBoundary>)}</>;
}

/** An extension component that throws while rendering shows one error line, not an unmounted island. */
export class ExtensionBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(error) { return { error }; }
  componentDidCatch(error) { console.warn(`[omnivault] an extension ${this.props.where} failed to render`, error); }
  render() {
    if (this.state.error) return <div className="ov-error">An extension {this.props.where} failed to render: {String(this.state.error?.message || this.state.error)}</div>;
    return this.props.children;
  }
}

export function registerDomainView(domainCode, spec) {
  domainViews.set(domainCode, spec);
}
export function domainViewFor(domainCode) {
  return domainViews.get(domainCode) || null;
}

export function registerColumn(column) {
  columns.push(column);
}
export function extraColumns() {
  return columns;
}

export function registerClient(factory) {
  clients.push(factory);
}
/** The client methods of every installed extension, built against the island's own request helpers. */
export function extensionClientMethods(tools) {
  return Object.assign({}, ...clients.map((f) => f(tools)));
}

const grantTargets = [];
export function registerGrantTarget(code) {
  grantTargets.push(code);
}
export function extraGrantTargets() {
  return grantTargets;
}

const statusHues = new Map();
/** A board column accent for a status value the core does not colour. A core hue always wins. */
export function registerStatusHue(status, hue) {
  statusHues.set(status, hue);
}
export function extraStatusHue(status) {
  return statusHues.get(status) || null;
}

export function registerStyles(css) {
  styles.push(css);
}
export function extensionStyles() {
  return styles.join('\n');
}

export function on(event, handler) {
  handlers.set(event, [...(handlers.get(event) || []), handler]);
}
/** Tell the installed extensions something happened. A failing handler never breaks the core. */
export function emit(event, payload) {
  for (const h of handlers.get(event) || []) {
    try { h(payload); } catch (e) { console.warn(`[omnivault] a "${event}" handler threw`, e); }
  }
}

/** A search mode the extension brings: offered in the mode picker after the core's own, with its explainer
 *  (Explainer, explainCsv) and an optional Banner rendered over the results ([mode, data]). */
export function registerSearchMode(spec) {
  if (!spec?.id || searchModes.some((m) => m.id === spec.id)) throw new Error(`search mode ${spec?.id} is registered twice or has no id`);
  searchModes.push(spec);
}
export function extraSearchModes() {
  return [...searchModes];
}

/** Names of what is registered (for the shell's diagnostics and the chunk tests): never the components. */
export function registrySummary() {
  return {
    views: [...views.keys()], slots: [...slots.keys()], domainViews: [...domainViews.keys()],
    grantTargets: [...grantTargets], searchModes: searchModes.map((m) => m.id), columns: columns.length, clients: clients.length, styles: styles.length,
  };
}
