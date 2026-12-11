/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * the org-unit WRITE guard must scope by the target's OWNING org unit, not the target's
 * own id. `allowed` holds ORG-unit ids, so testing a non-ORG node's own id against it would deny every
 * non-ORG write (FINDING, RISK and so on) for any org-scoped user. This proves the decision both ways.
 */
import { describe, it, expect } from 'vitest';
import { nodeInOrgScope } from '../../routes/nodes/orgScope';

const ALLOWED = ['org-root', 'org-child-a', 'org-child-b']; // the caller's org-unit subtree (ORG ids)

describe('org-scope write guard', () => {
  it('a non-ORG node whose owning unit is in scope is ALLOWED', () => {
    // A finding owned by org-child-a. Its own id is NOT an ORG id, so the owning unit decides.
    expect(nodeInOrgScope({ allowed: ALLOWED, nodeId: 'finding-1', nodeOrgUnitId: 'org-child-a', isOrgNode: false })).toBe(true);
  });

  it('denies a non-ORG node whose owning unit is OUTSIDE the caller subtree', () => {
    expect(nodeInOrgScope({ allowed: ALLOWED, nodeId: 'finding-2', nodeOrgUnitId: 'org-other', isOrgNode: false })).toBe(false);
  });

  it('denies a non-ORG node with no owning org unit (unassigned)', () => {
    expect(nodeInOrgScope({ allowed: ALLOWED, nodeId: 'finding-3', nodeOrgUnitId: null, isOrgNode: false })).toBe(false);
  });

  it('allows editing an ORG node that IS one of the allowed units', () => {
    expect(nodeInOrgScope({ allowed: ALLOWED, nodeId: 'org-child-b', nodeOrgUnitId: null, isOrgNode: true })).toBe(true);
  });

  it('denies editing an ORG node OUTSIDE the allowed subtree', () => {
    expect(nodeInOrgScope({ allowed: ALLOWED, nodeId: 'org-foreign', nodeOrgUnitId: null, isOrgNode: true })).toBe(false);
  });

  it('does not block when scope is unresolved (allowed undefined)', () => {
    expect(nodeInOrgScope({ allowed: undefined, nodeId: 'x', nodeOrgUnitId: 'y', isOrgNode: false })).toBe(true);
  });

  it('the target own id is not what decides: it is absent from the ORG-id set, yet the write is allowed', () => {
    // finding-1's own id is not in the ORG-id set; its owning unit is.
    expect(ALLOWED.includes('finding-1')).toBe(false);
    expect(nodeInOrgScope({ allowed: ALLOWED, nodeId: 'finding-1', nodeOrgUnitId: 'org-child-a', isOrgNode: false })).toBe(true);
  });
});
