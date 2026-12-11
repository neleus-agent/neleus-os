/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * egress-guard.mjs — a PRELOAD that puts the destination floor under every socket a process opens,
 * without that process's code knowing it exists.
 *
 * WHY A PRELOAD AND NOT AN IMPORT. `egress-floor.mjs` is the rule; adopting it requires every caller to
 * remember to call it. The estate has dozens of outbound call sites with no shared HTTP module (each
 * connector declares its own `doFetch`), so "remember to call it" does not hold. Editing every
 * call site would be a control written per site, absent from the next one and from every connector
 * written next year. Loaded with `node --import`, this governs
 * every `fetch`, `http.request` and `https.request` in the process — including code we did not write
 * (vendored code) and code that does not exist yet. It acts only in a process started with it as a
 * preload, and nothing in the core starts one.
 *
 * DEFAULT-DENY WITH A DERIVED ALLOWANCE. Several connectors legitimately talk to loopback: the sidecar
 * (:3001), the brain (:4180), or a local service the connector is built for. Blocking those breaks the product,
 * and a hand-maintained exception list is the drift this whole exercise is about. So the allowance is
 * DERIVED from configuration that already exists: whoever spawns a connector reads the URLs out of its own
 * env and permits exactly those host:port pairs, nothing else. A connector reaching a
 * private address it was never configured for is refused.
 *
 * HONEST SCOPE. `fetch` gets the full check including DNS resolution (rebinding is covered). The
 * `http.request` path gets the LITERAL check only — it returns synchronously and cannot await a lookup —
 * so an IP literal, `localhost`, `.local`/`.internal` are refused there, but a public name resolving
 * inside is not. That is a real limit, stated rather than papered over; `fetch` is the path essentially
 * all our own code uses, and the raw-request path is vendored third-party code reaching fixed LAN hosts.
 */
import http from 'node:http';
import https from 'node:https';
import { privateDestination, resolvedPrivateDestination } from './egress-floor.mjs';

/** Parsed from NELEUS_EGRESS_PRIVATE_ALLOW: exact `host` or `host:port` entries this process may reach. */
const ALLOW = new Set(
  String(process.env.NELEUS_EGRESS_PRIVATE_ALLOW || '')
    .split(',').map((s) => s.trim().toLowerCase()).filter(Boolean)
);

/** Operational kill-switch, mirroring NELEUS_BUILD_DRYRUN's role for the write gate. Off = guard active. */
const DISABLED = process.env.NELEUS_EGRESS_GUARD === 'off';

const norm = (h) => String(h || '').toLowerCase().replace(/^\[|\]$/g, '');
/** An allowance may be given as bare host (any port) or host:port (that port only). */
function allowed(host, port) {
  const h = norm(host);
  if (!h) return false;
  return ALLOW.has(h) || (port != null && ALLOW.has(`${h}:${port}`));
}

export class EgressGuardError extends Error {
  constructor(host, reason) {
    super(`Egress to ${host} refused by the egress guard — ${reason}. This process is not configured to reach that private destination.`);
    this.name = 'EgressGuardError';
    this.code = 'EGRESS_GUARD';
    this.host = host;
  }
}

if (!DISABLED) {
  // ── fetch (the path our own connectors use) — full check, DNS included ──────────────────────────────
  const realFetch = globalThis.fetch;
  if (typeof realFetch === 'function') {
    globalThis.fetch = async function guardedFetch(input, init) {
      let url;
      try {
        url = new URL(typeof input === 'string' ? input : (input?.url ?? String(input)));
      } catch {
        return realFetch.call(this, input, init); // not a URL we can reason about — leave the caller's own error path intact
      }
      if (url.protocol === 'http:' || url.protocol === 'https:') {
        const port = url.port || (url.protocol === 'https:' ? '443' : '80');
        if (!allowed(url.hostname, port)) {
          const why = await resolvedPrivateDestination(url.hostname);
          if (why) throw new EgressGuardError(url.hostname, why);
        }
      }
      return realFetch.call(this, input, init);
    };
  }

  // ── http/https.request + .get — literal check only (synchronous return, cannot await DNS) ───────────
  for (const mod of [http, https]) {
    for (const fn of ['request', 'get']) {
      const real = mod[fn];
      if (typeof real !== 'function') continue;
      mod[fn] = function guardedRequest(...args) {
        let host = '', port = null;
        const a0 = args[0];
        if (typeof a0 === 'string') {
          try { const u = new URL(a0); host = u.hostname; port = u.port || null; } catch { /* opaque — fall through */ }
        } else if (a0 instanceof URL) {
          host = a0.hostname; port = a0.port || null;
        } else if (a0 && typeof a0 === 'object') {
          host = a0.hostname || a0.host || '';
          if (typeof host === 'string' && host.includes(':') && !host.includes('::')) {
            const [h, p] = host.split(':'); host = h; port = p;
          }
          port = a0.port != null ? String(a0.port) : port;
        }
        if (host && !allowed(host, port)) {
          const why = privateDestination(host); // literal only — see HONEST SCOPE above
          if (why) throw new EgressGuardError(host, why);
        }
        return real.apply(this, args);
      };
    }
  }
}

/** Exported for the test harness; reflects what this process actually installed. */
export const guardState = { disabled: DISABLED, allow: [...ALLOW] };
