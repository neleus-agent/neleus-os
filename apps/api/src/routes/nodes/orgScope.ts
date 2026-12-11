/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * orgScope.ts — the org-unit WRITE-scope decision, as a PURE function so it is unit-testable
 * without an Express request / DB.
 *
 * `allowed` is the set of ORG-hierarchy node ids in the caller's org-unit subtree
 * (nodeService.getOrgNodeAndDescendants). The trap to avoid: testing whether the TARGET
 * node's own id is in that set — an operational node (FINDING/RISK/…) is never itself an ORG id,
 * so every non-ORG write would be denied for any org-scoped user (a guard that reads as enforced but
 * blocks everything). The correct test is the node's OWNING org unit:
 *   • an ORG node is in scope if the ORG node itself is one of the allowed units;
 *   • any other node is in scope if its owning org unit (orgUnitNodeId) is one of the allowed units.
 */
export function nodeInOrgScope(args: {
  /** The allowed ORG-unit id set; undefined = scope could not be resolved → do not block. */
  allowed: string[] | undefined;
  /** The target node's own id. */
  nodeId: string;
  /** The target node's owning org unit (Node.orgUnitNodeId), or null if unassigned. */
  nodeOrgUnitId: string | null | undefined;
  /** Whether the target is itself an ORG-hierarchy node (domainCode === 'ORG'). */
  isOrgNode: boolean;
}): boolean {
  const { allowed, nodeId, nodeOrgUnitId, isOrgNode } = args;
  if (!allowed) return true; // scope unresolved → don't block (fail open to the tenant)
  if (isOrgNode) return allowed.includes(nodeId); // editing an org unit itself
  return nodeOrgUnitId != null && allowed.includes(nodeOrgUnitId); // node's owning unit is in scope
}
