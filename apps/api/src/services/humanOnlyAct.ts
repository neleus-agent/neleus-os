/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * humanOnlyAct.ts — acts no agent may EXECUTE, the main agent included.
 * It may prepare them; a human performs them.
 *
 *   GRANT_OR_SEAT    changing any grant, seat, role, steward or a user's standing
 *   GOVERNED_CLOSE   closing / ratifying / approving a governed record
 *   PUBLISH          releases (performed outside the API)
 *   DELETE           permanent and evidence deletes (archive is not a delete)
 *
 * agentSignal() reads RAW HEADERS, never req fields set by auth: it must work before a
 * router authenticates, and the brain sends X-API-Key AND a Bearer together, so req.apiKey is never set
 * on its calls. Every signal can only REFUSE its caller, so a spoofed header cannot escalate anything.
 *
 * KNOWN RESIDUAL (audited and detectable today; a step-up factor is the later fix): a bare Bearer token
 * carries no signal, so a script holding the owner's session is indistinguishable from the owner here.
 * Its audit rows carry the user-agent and token id for the detection; the fix is a step-up factor.
 */
import type { Request, Response } from 'express';
import { isHumanTerminalStatus } from './node/statusConstants';

export type HumanOnlyActClass = 'GRANT_OR_SEAT' | 'GOVERNED_CLOSE' | 'PUBLISH' | 'DELETE';

/** Why this request reads as an agent's, or null for a human-direct request. */
export function agentSignal(req: Request): string | null {
  const h = req.headers ?? {};
  if (h['x-api-key']) return 'api-key';
  if (String(h['authorization'] ?? '').toLowerCase().startsWith('apikey ')) return 'api-key';
  if (h['x-acting-agent-id']) return 'acting-agent';
  if (h['x-delegation-token']) return 'delegation';
  // PRESENCE, not the value: 'TRUE' or '1' slipped past an exact 'true' compare. A signal
  // can only refuse, so reading any X-AI-Generated value as an agent's is the safe direction.
  if (h['x-ai-generated'] != null || h['x-ai-model'] || h['x-ai-session-id']) return 'ai-provenance';
  if ((req as any).apiKey) return 'api-key';
  if ((req as any).actingAgentId) return 'acting-agent';
  return null;
}

/** Raised by a service seam (grantService, domainPrincipalService) so the refusal holds below the route. */
export class HumanOnlyActError extends Error {
  constructor(public act: HumanOnlyActClass, public signal: string) {
    super(`HUMAN_ONLY_ACT: ${act} is performed by a human, never an agent (signal: ${signal})`);
    this.name = 'HumanOnlyActError';
  }
}

/** Route guard: answers 403 HUMAN_ONLY_ACT and returns true when the caller is an agent. */
export function refuseHumanOnly(req: Request, res: Response, act: HumanOnlyActClass): boolean {
  const signal = agentSignal(req);
  if (!signal) return false;
  res.status(403).json({ error: `${act} is a human-only act: an agent may prepare it, never perform it`, reason: 'HUMAN_ONLY_ACT', act, signal });
  return true;
}

/**
 * The DELETEs an agent may still send (the DELETE class; archive is not a delete).
 * Matched on the FULL path, anchored, never a prefix: `/nodes/bulk` must not admit
 * `/nodes/bulk/permanent`. Each entry is restorable or working state, never a record's removal:
 *   - node archive, single and bulk (soft, restorable at POST /nodes/:id/restore)
 *   - a link between nodes (the relationship, not either record)
 *   - a UI preference
 *   - revoking a delegation (it only narrows authority)
 * An installed extension adds the working-state DELETEs of its own routes with allowAgentDelete().
 * Not a DELETE route, classified here so it is not missed: POST attachment prune tombstones
 * evidence, and stays agent-driven because it already requires a single-use verifier attestation,
 * which is the independent check.
 */
const agentDeleteAllowlist: RegExp[] = [
  /^\/nodes\/bulk$/,
  /^\/nodes\/[^/]+$/,
  /^\/nodes\/[^/]+\/links\/[^/]+$/,
  /^\/preferences\/[^/]+$/,
  /^\/omnivault\/delegations\/[^/]+$/,
];
export const AGENT_DELETE_ALLOWLIST: readonly RegExp[] = agentDeleteAllowlist;

/** Admit one more agent DELETE, from an extension's register(). The pattern must be anchored at both ends
 *  (the full path, never a prefix), and must name restorable or working state, never a record's removal. */
export function allowAgentDelete(pattern: RegExp): void {
  if (!pattern.source.startsWith('^') || !pattern.source.endsWith('$')) {
    throw new Error(`an agent DELETE pattern must be anchored at both ends: ${pattern}`);
  }
  if (!agentDeleteAllowlist.some((re) => re.source === pattern.source)) agentDeleteAllowlist.push(pattern);
}

/** The proviso on "archive is not a delete": an agent may not archive a governed record whose
 *  archival would quietly hide a human decision: a policy, a RUN, or any node in a human-owned terminal
 *  state (CLOSED / RISK_ACCEPTED). Null when the agent may archive it. */
export function agentArchiveRefusal(node: { domainCode: string; layerCode?: string | null; statusValue?: string | null }): string | null {
  if (node.domainCode === 'PLCY') return 'a policy';
  if (node.layerCode === 'RUN') return 'a RUN record';
  if (isHumanTerminalStatus(node.statusValue)) return `a node in the human-owned terminal state ${node.statusValue}`;
  return null;
}

/** Router-level guard, mounted right after extractAiContext and before every router, so a
 *  DELETE route added later is human-only by default. */
export function agentDeleteGuard(req: Request, res: Response, next: () => void) {
  if (req.method !== 'DELETE') return next();
  const path = req.path.replace(/\/+$/, '') || '/';
  if (agentDeleteAllowlist.some((re) => re.test(path))) return next();
  if (!refuseHumanOnly(req, res, 'DELETE')) next();
}

/** Express middleware form of refuseHumanOnly. Tagged with its act class so a route-table walk can prove
 *  which routes carry it (humanOnlyRoutes.test.ts). */
export const humanOnly = (act: HumanOnlyActClass) => {
  const mw = (req: Request, res: Response, next: () => void) => {
    if (!refuseHumanOnly(req, res, act)) next();
  };
  return Object.assign(mw, { humanOnlyAct: act });
};
