/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * What a failed Postgres connection attempt means, in words a user can act on. Setup's readiness probe used to
 * say "no database" for every failure, including a running server that simply had no database named after the
 * role, which sent the user looking for a server that was up.
 */
export function describePgError(e, { host, port, database }) {
  const msg = String(e?.message || e || 'unknown error');
  if (e?.code === 'ECONNREFUSED' || /ECONNREFUSED/.test(msg)) return `nothing listens on ${host}:${port}`;
  if (e?.code === 'ENOTFOUND' || e?.code === 'EAI_AGAIN') return `the host ${host} does not resolve`;
  if (e?.code === '3D000') return `the server on ${host}:${port} answers but has no database "${database}"`;
  if (e?.code === '57P03' || /starting up|shutting down/.test(msg)) return `the server on ${host}:${port} is not ready yet (${msg})`;
  return `the server on ${host}:${port} refused the connection: ${msg}`;
}
