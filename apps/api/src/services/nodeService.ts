/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Service
 * Handles CRUD operations for Nodes in the Layered Domain Architecture.
 *
 * Facade: the implementation is split into ./node/* sub-modules (all sharing the single
 * Prisma client in ./node/client). This file re-exports the full surface so existing
 * consumers keep working unchanged — both `import nodeService from '.../nodeService'`
 * (the default object below) and `import * as nodeService from '.../nodeService'`
 * (the named re-exports).
 */
export * from './node/types';
export * from './node/helpers';
export * from './node/hierarchy';
export * from './node/paths';
export * from './node/query';
export * from './node/crud';
export * from './node/lifecycle';
export * from './node/audit';

import { generateOmnitrexId } from './node/helpers';
import { getNodeAncestors, getNodeDescendants, getHierarchyOptions } from './node/hierarchy';
import { getOrgNodeAndDescendants, getOrgRootId } from './node/paths';
import { getNodeById, getNodeByOmnitrexId, listNodes, countNodes } from './node/query';
import { createNode, updateNode } from './node/crud';
import {
  archiveNode,
  restoreNode,
  hardDeleteNode,
  hardDeleteNodes,
  getDeleteCascadePreview,
  getDeleteCascadePreviewMany,
  moveNode,
  updateNodeExtension,
} from './node/lifecycle';
import { getNodeAuditLog } from './node/audit';

export default {
  generateOmnitrexId,
  createNode,
  getNodeById,
  getNodeByOmnitrexId,
  listNodes,
  countNodes,
  updateNode,
  archiveNode,
  restoreNode,
  hardDeleteNode,
  hardDeleteNodes,
  getDeleteCascadePreview,
  getDeleteCascadePreviewMany,
  moveNode,
  updateNodeExtension,
  getNodeAncestors,
  getNodeDescendants,
  getNodeAuditLog,
  getHierarchyOptions,
  getOrgNodeAndDescendants,
  getOrgRootId,
};
