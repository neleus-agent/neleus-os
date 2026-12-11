/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The vault island's shell. ONE island, several pages: the desktop shell mounts this same bundle once per page
 * with a locked `view`:
 *   'humans'   the people half of the principals roster
 *   'agents'   the agents half, the agent detail and the two-lock grant admin
 *   'domains'  the governed domains: List / Tile / Board and the layer ladder
 *   'grants'   the read-only two-lock authority matrix
 *   'audit'    the tamper-evident audit trail
 *   'more'     the link to the product website
 * Any other view is one an installed extension registered (app/extensions.js); with none installed it renders
 * nothing. Data comes from the sidecar through the injected `api`.
 */
import React, { useEffect, useMemo } from 'react';
import { usePublishNav } from './nav.js';
import { injectStyles } from './styles.js';
import { makeClient } from './api.js';
import { DomainsView } from './DomainsView.jsx';
import { Principals } from './Principals.jsx';
import { AuditView } from './AuditTrail.jsx';
import { GrantsOverview } from './GrantsOverview.jsx';
import { MorePage } from './MorePage.jsx';
import { viewFor, ExtensionBoundary } from './extensions.js';
import { islandChunkState } from './chunks.js';

const CORE_VIEWS = new Set(['humans', 'agents', 'domains', 'grants', 'audit', 'more']);

// Views that publish their own nav model (app/nav.js). Anything else has NO sub-nav, so the app root publishes
// the empty model rather than let the shell's second bar go stale on the previous page's. A view an installed
// extension registers says for itself whether it publishes.
const NAV_PUBLISHERS = new Set(['humans', 'agents', 'domains']);
const EMPTY_NAV = { back: null, title: null, groups: [] };

export function OmniVaultApp({ api, onNavigate, view }) {
  const client = useMemo(() => makeClient(api), [api]);

  useEffect(() => { injectStyles(); }, []);

  // null → stay silent and let the view below publish (its effects run first, being deeper).
  const extension = viewFor(view);
  const refused = islandChunkState().refused; // prebuilt extension chunks the island would not load (app/chunks.js)
  usePublishNav(NAV_PUBLISHERS.has(view) || extension?.publishesNav ? null : EMPTY_NAV, null);

  return (
    <div className="ov-root">
      {refused.length > 0 && (
        <div className="ov-chunk-notice" role="alert">
          {refused.map((r) => <div key={r.id}>Extension {r.id} is installed but its vault views were not loaded: {r.reason}.</div>)}
        </div>
      )}
      <div className="ov-body">
        {view === 'humans' && <Principals client={client} kind="human" />}
        {view === 'agents' && <Principals client={client} kind="agent" />}
        {view === 'domains' && <DomainsView client={client} />}
        {view === 'grants' && <GrantsOverview client={client} />}
        {view === 'audit' && <AuditView client={client} />}
        {view === 'more' && <MorePage />}
        {extension && <ExtensionBoundary key={view} where={`view ${view}`}><extension.Component client={client} onNavigate={onNavigate} /></ExtensionBoundary>}
        {!extension && view && !CORE_VIEWS.has(view) && <div className="ov-error">This page belongs to an extension whose vault views are not loaded.</div>}
      </div>
    </div>
  );
}
