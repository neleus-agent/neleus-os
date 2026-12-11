/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * statusConstants.ts — the SINGLE source of truth for "human-owned terminal statuses".
 *
 * CLOSED / RISK_ACCEPTED are the two states a human consciously seals a governed record into:
 * "this finding/risk is closed" or "this risk is accepted". The invariant across the estate is that
 * an AGENT may never silently move a node OUT of one of these — the ingest services skip them
 * ("never auto-touched") and the node write path refuses an agent-context flip that leaves them.
 * This is the one home for the set, shared by the ingest services and the write path, so the
 * rule cannot drift between hand-copied lists.
 *
 * DELETED is the third: a tombstone. The record stays (hash, size, approval in the audit trail) and the
 * bytes it described are gone, so no agent may move it anywhere else.
 */
export const HUMAN_TERMINAL_STATUSES = ['CLOSED', 'RISK_ACCEPTED', 'DELETED'] as const;

export function isHumanTerminalStatus(status: string | null | undefined): boolean {
  return status != null && (HUMAN_TERMINAL_STATUSES as readonly string[]).includes(status);
}

/**
 * Statuses that are a human decision for a layer of the given extension type, whatever the tenant's
 * StatusConfig rows say: accepting a risk, accepting the risk of a finding, and declaring a control
 * effective. An agent or API key may not move a node INTO one.
 * This is a floor under the data-driven `requiresClosureAct` flag: a tenant can add human decisions, not
 * remove these. The ceremony routes (closure act, status-close token) are unaffected.
 */
export const HUMAN_DECISION_BY_EXTENSION_TYPE: Readonly<Record<string, readonly string[]>> = {
  RISK: ['ACCEPTED'],
  FINDING: ['RISK_ACCEPTED'],
  CONTROL: ['EFFECTIVE'],
};

export function isHumanDecisionForType(
  extensionType: string | null | undefined,
  status: string | null | undefined,
): boolean {
  if (!extensionType || status == null) return false;
  return (HUMAN_DECISION_BY_EXTENSION_TYPE[extensionType] ?? []).includes(status);
}

/**
 * The terminal-state decision, as a pure function so it is unit-testable without the Express handler.
 * Returns true when an agent-context write would move the node OUT of a human-owned terminal state
 * (and must therefore be refused). A missing new status (not a status flip), an idempotent same-status
 * write, or a non-terminal current status all return false (allowed).
 */
export function agentFlipLeavesTerminalState(args: {
  currentStatus: string | null | undefined;
  newStatus: string | null | undefined;
}): boolean {
  const { currentStatus, newStatus } = args;
  if (newStatus == null) return false; // not a status flip
  if (!isHumanTerminalStatus(currentStatus)) return false; // not sealed by a human
  return newStatus !== currentStatus; // leaving the terminal state
}
