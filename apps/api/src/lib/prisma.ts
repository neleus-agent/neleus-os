/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Prisma, PrismaClient } from '@prisma/client';
import { createPrismaClient as buildClient } from './prismaFactory';

// Prevent multiple instances of Prisma Client in development
declare global {
   
  var prisma: PrismaClient | undefined;
}

function createPrismaClient() {
  // Prisma 7: the connection is supplied via a driver adapter (pg) instead of
  // a datasource `url` in schema.prisma. See https://pris.ly/d/prisma7-client-config
  // Built by the shared factory, which adds the RLS lookup rewrite.
  const log: Prisma.PrismaClientOptions['log'] =
    process.env.NODE_ENV === 'development' ? ['query', 'error', 'warn'] : ['error'];

  // Record fields are not field-encrypted.
  // They are protected by database access control and disk encryption. The key still encrypts
  // evidence files and working docs (services/storage/encryptedStorage.ts).
  if (!process.env.MASTER_ENCRYPTION_KEY && process.env.NODE_ENV === 'production') {
    console.warn(
      '[SECURITY WARNING] MASTER_ENCRYPTION_KEY is not set. ' +
      'Evidence files and working docs will NOT be encrypted.'
    );
  }

  return buildClient({ log });
}

export const prisma = global.prisma || createPrismaClient();

if (process.env.NODE_ENV !== 'production') {
  global.prisma = prisma;
}

export default prisma;
