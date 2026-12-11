/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Shared Prisma client for the node service sub-modules.
 *
 * IMPORTANT: this is the SINGLE node-service Prisma instance — every node/* module
 * imports it from here so there is exactly one client.
 * Do NOT call `new PrismaClient()` in the sub-modules. (Node fields are not field-encrypted.)
 */
import { createPrismaClient } from '../../lib/prismaFactory';

export const prisma = createPrismaClient();
