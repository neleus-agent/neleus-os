/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * egress-floor.mjs — "may this process open a connection to THAT destination?", in one place.
 *
 * WHY THIS EXISTS. An egress survey counted dozens of outbound call sites with NO shared HTTP module
 * between them: each connector declares its own `const doFetch = fetchImpl ?? globalThis.fetch`, the
 * brain has private fetch wrappers, the sidecar has its own. A policy that must be re-implemented at
 * every site gets implemented at one, which
 * is how a check ends up living inside one caller (apps/brain/broker.mjs) while every connector and any
 * sidecar call to a user-supplied URL has none. One definition, imported, is the fix.
 *
 * WHAT IT ANSWERS. Not "is this vendor allowed" (that is a sovereignty/allowlist question each caller
 * still owns) but "does this name LAND somewhere it must never reach": the cloud metadata endpoint, the
 * loopback control plane, the operator's LAN. A hostname allowlist cannot answer that — an IP literal, a
 * redirect or a hostile DNS answer all satisfy a name check.
 *
 * HOW TO USE IT. Call `assertPublicDestination(url)` immediately before you open the connection, and let
 * it throw; or call `resolvedPrivateDestination(host)` when you want the reason rather than an exception.
 * Callers that legitimately talk to loopback BY DESIGN (the sidecar clients, the desktop→brain hops, a
 * local service a connector is built for) must NOT call this — the floor is for destinations a caller does not fully control.
 */
import { lookup as dnsLookupCb } from 'node:dns';
import { promisify } from 'node:util';

const dnsLookup = promisify(dnsLookupCb);

/**
 * Each range carries WHY it is blocked, deliberately: a reject-list without rationale is one nobody can
 * review or safely prune. (NemoClaw's private-networks.yaml enforces the same discipline with a parity
 * test asserting every entry has a non-empty purpose — the pattern is worth the two extra words here.)
 */
export const PRIVATE_V4 = [
  { re: /^127\./,                     why: 'loopback — the brain, the sidecar and every local control plane live here' },
  { re: /^10\./,                      why: 'RFC-1918 private — the operator LAN' },
  { re: /^192\.168\./,                why: 'RFC-1918 private — the operator LAN' },
  { re: /^172\.(1[6-9]|2\d|3[01])\./, why: 'RFC-1918 private — the operator LAN' },
  { re: /^169\.254\./,                why: 'link-local — includes 169.254.169.254, the cloud metadata/credential endpoint' },
  { re: /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./, why: 'CGNAT shared address space (RFC-6598)' },
  { re: /^0\./,                       why: 'this-network — 0.0.0.0/8 resolves to local interfaces on some stacks' },
];

/**
 * The one spelling of an address literal, so the checks below see the address a connection would reach.
 * The URL host parser does what a socket does with odd IPv4 forms (127.1, 2130706433, 0x7f000001, 0177.0.0.1 all
 * become 127.0.0.1) and compresses IPv6; an IPv4-mapped or IPv4-compatible IPv6 address (::ffff:127.0.0.1,
 * ::ffff:a9fe:a9fe) is then read as the IPv4 address it carries. A string the parser refuses is returned as given.
 * @param {string} h lower-cased host, brackets removed
 * @returns {string}
 */
function canonicalHost(h) {
  let c;
  try { c = new URL(`http://${h.includes(':') ? `[${h}]` : h}/`).hostname.replace(/^\[|\]$/g, ''); } catch { return h; }
  const v4 = c.match(/^::(?:ffff:)?([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (!v4) return c;
  const [a, b] = [parseInt(v4[1], 16), parseInt(v4[2], 16)];
  return `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
}

/**
 * Literal check on a host string. Returns a human-readable REASON when the destination is private,
 * or null when it is safe to reach. Never throws, never resolves DNS.
 * @param {string} host
 * @returns {string | null}
 */
export function privateDestination(host) {
  const raw = String(host || '').toLowerCase().trim().replace(/^\[|\]$/g, '');
  if (!raw) return 'no host';
  const h = canonicalHost(raw);
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) return 'a loopback/internal name';
  if (h === '::1' || h === '::') return 'IPv6 loopback';
  if (/^f[cd][0-9a-f]{2}:/i.test(h)) return 'an IPv6 unique-local address (fc00::/7)';
  if (/^fe[89ab][0-9a-f]:/i.test(h)) return 'an IPv6 link-local address (fe80::/10)';
  for (const { re, why } of PRIVATE_V4) if (re.test(h)) return why;
  return null;
}

/**
 * The literal check PLUS the same floor applied to every DNS answer — a public name whose A record points
 * inside (DNS rebinding, or simply a hostile record) is the case a literal-only check cannot see.
 *
 * Resolution FAILURE is deliberately NOT a refusal: an unresolvable host cannot be connected to anyway, so
 * failing closed on a transient DNS blip would break legitimate egress for no security gain.
 * @param {string} host
 * @returns {Promise<string | null>}
 */
export async function resolvedPrivateDestination(host) {
  const literal = privateDestination(host);
  if (literal) return literal;
  let addrs = [];
  try { addrs = await dnsLookup(String(host), { all: true }); } catch { return null; }
  for (const a of addrs) {
    const why = privateDestination(a?.address);
    if (why) return `it resolves to ${a.address} — ${why}`;
  }
  return null;
}

/** Thrown by assertPublicDestination. `reason` is safe to log; it names no credential. */
export class EgressFloorError extends Error {
  constructor(host, reason) {
    super(`Egress to ${host} refused — ${reason}. Private, loopback and link-local destinations are blocked.`);
    this.name = 'EgressFloorError';
    this.code = 'EGRESS_FLOOR';
    this.host = host;
    this.reason = reason;
  }
}

/**
 * Guard for a caller that wants to fail rather than branch. Rejects a non-http(s) scheme outright — a
 * `file://` or `gopher://` target is never a legitimate outbound webhook and is a classic SSRF pivot.
 * @param {string} url
 * @returns {Promise<URL>} the parsed URL, when the destination is safe to reach
 */
export async function assertPublicDestination(url) {
  let parsed;
  try { parsed = new URL(String(url)); } catch { throw new EgressFloorError(String(url), 'it is not a valid URL'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new EgressFloorError(parsed.hostname || String(url), `the ${parsed.protocol} scheme is not permitted (http/https only)`);
  }
  const why = await resolvedPrivateDestination(parsed.hostname);
  if (why) throw new EgressFloorError(parsed.hostname, why);
  return parsed;
}
