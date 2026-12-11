/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Storage Routes
 * Handles file downloads for the storage abstraction layer
 * Works with all storage providers (local disk, S3, Cloudflare R2)
 *
 * SECURITY: All routes verify tenant isolation before serving files
 */

import { Router, Request, Response } from 'express';
import { createPrismaClient } from '../lib/prismaFactory';
import { storage } from '../services/storage';
import { authenticate } from '../middleware/authMiddleware';
import { extractAuditContext } from '../services/auditService';
import { readVerifiedAttachment, EvidenceLifecycleError } from '../services/evidenceLifecycleService';
import { EvidenceIntegrityError, EvidenceShreddedError } from '../services/evidenceErrors';
import { evidenceServeGate, type PathClass } from './storageServeGate';
import { denyUnreadableDomain } from './nodes/shared';
import { nodeHiddenFromReader } from './nodes/readGate';

const router = Router();
const prisma = createPrismaClient();

// Apply authentication to all storage routes
router.use(authenticate);

/**
 * Get user's groupId from the authenticated request
 */
function getGroupId(req: Request): string | null {
  const user = (req as any).user;
  return user?.groupId || null;
}

/**
 * Classify a storage path within the caller's tenant.
 *
 * A generic storage route that serves raw bytes for ANY owned path would bypass the
 * verify-on-read choke point, the quarantine fail-fast and the crypto-shred 410, and would even serve
 * superseded rows. Any path that resolves to a NodeAttachment must therefore be forced through
 * `readVerifiedAttachment` (download) or rejected (presigned URL — a URL can't run verify-on-read), and
 * superseded/quarantined records excluded. A GroupDocument's bytes may be stored encrypted, so they are
 * served only by the group documents route, which decrypts them; here the gate answers 400 and names it.
 */
async function classifyStoragePath(storagePath: string, groupId: string): Promise<PathClass> {
  // deletedAt: null — soft-deleted (detached/pruned) evidence must NOT be downloadable via this generic
  // route; only a controlled restore path may reach it.
  const attachment = await prisma.nodeAttachment.findFirst({
    where: { storagePath, deletedAt: null, node: { groupId } },
    select: { id: true, fileName: true, fileType: true, supersededById: true, quarantine: { select: { id: true } }, node: { select: { id: true, domainCode: true, orgUnitNodeId: true } } },
  });
  if (attachment) {
    return {
      kind: 'attachment',
      attachmentId: attachment.id,
      fileName: attachment.fileName,
      fileType: attachment.fileType,
      superseded: attachment.supersededById != null,
      quarantined: !!attachment.quarantine,
      domainCode: attachment.node.domainCode,
      node: attachment.node,
    };
  }

  const document = await prisma.groupDocument.findFirst({ where: { storagePath, groupId }, select: { id: true } });
  if (document) return { kind: 'document' };

  return null;
}

/**
 * GET /api/storage/download/:storagePath
 * Download a file from storage
 * The storagePath is URL-encoded
 */
router.get('/download/*path', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    // Get the storage path from the URL (everything after /download/)
    const storagePath = decodeURIComponent(req.params.path);

    if (!storagePath) {
      return res.status(400).json({ error: 'Storage path required' });
    }

    // SECURITY: classify the path and force NodeAttachments through the verified-read choke point.
    const cls = await classifyStoragePath(storagePath, groupId);
    // an attachment's bytes are its node's domain data; tenant alone is not enough. Before the
    // serve gate, so a refused caller does not learn whether the record is superseded or quarantined.
    // The owning node's private-floor and org-unit walls (./nodes/readGate), as on the by-id download.
    if (cls?.kind === 'attachment' && cls.node && (await nodeHiddenFromReader(req, groupId, cls.node))) {
      return res.status(404).json({ error: 'File not found' });
    }
    if (cls?.kind === 'attachment' && (await denyUnreadableDomain(req, res, cls.domainCode ?? ''))) return;
    const gate = evidenceServeGate(cls, 'download');
    if (!gate.ok) {
      return res.status(gate.status).json({ error: gate.error, code: gate.code });
    }

    const disposition = req.query.disposition === 'inline' ? 'inline' : 'attachment';

    if (gate.verify) {
      try {
        const { buffer } = await readVerifiedAttachment(gate.verify.attachmentId, extractAuditContext(req));
        const fileName = (req.query.filename as string) || gate.verify.fileName || 'download';
        res.setHeader('Content-Type', gate.verify.fileType);
        res.setHeader('Content-Length', buffer.length);
        res.setHeader('Content-Disposition', `${disposition}; filename="${encodeURIComponent(fileName)}"`);
        return res.send(buffer);
      } catch (err) {
        if (err instanceof EvidenceIntegrityError) {
          return res.status(409).json({ error: 'Evidence integrity check failed — record quarantined', code: err.code, attachmentId: err.attachmentId });
        }
        if (err instanceof EvidenceShreddedError) {
          return res.status(410).json({ error: 'Evidence was crypto-shredded and is permanently unreadable', code: err.code, attachmentId: err.attachmentId });
        }
        if (err instanceof EvidenceLifecycleError && err.reason === 'NOT_FOUND') {
          return res.status(404).json({ error: 'File not found' });
        }
        throw err;
      }
    }

    // Not reached for a GroupDocument: the gate above refuses it and names the group documents route.
    const exists = await storage.exists(storagePath);
    if (!exists) {
      return res.status(404).json({ error: 'File not found' });
    }
    const fileName = (req.query.filename as string) || storagePath.split('/').pop() || 'download';
    const result = await storage.download(storagePath);
    res.setHeader('Content-Type', result.contentType);
    res.setHeader('Content-Length', result.buffer.length);
    res.setHeader('Content-Disposition', `${disposition}; filename="${encodeURIComponent(fileName)}"`);
    res.send(result.buffer);
  } catch (error: any) {
    console.error('Error downloading file:', error);
    res.status(500).json({ error: error.message || 'Failed to download file' });
  }
});

/**
 * GET /api/storage/metadata/:storagePath
 * Get file metadata without downloading
 */
router.get('/metadata/*path', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const storagePath = decodeURIComponent(req.params.path);

    if (!storagePath) {
      return res.status(400).json({ error: 'Storage path required' });
    }

    // SECURITY: don't expose metadata for superseded/quarantined evidence via the generic route.
    const cls = await classifyStoragePath(storagePath, groupId);
    // an attachment's bytes are its node's domain data; tenant alone is not enough. Before the
    // serve gate, so a refused caller does not learn whether the record is superseded or quarantined.
    // The owning node's private-floor and org-unit walls (./nodes/readGate), as on the by-id download.
    if (cls?.kind === 'attachment' && cls.node && (await nodeHiddenFromReader(req, groupId, cls.node))) {
      return res.status(404).json({ error: 'File not found' });
    }
    if (cls?.kind === 'attachment' && (await denyUnreadableDomain(req, res, cls.domainCode ?? ''))) return;
    const gate = evidenceServeGate(cls, 'metadata');
    if (!gate.ok) {
      return res.status(gate.status).json({ error: gate.error, code: gate.code });
    }

    const metadata = await storage.getMetadata(storagePath);

    if (!metadata) {
      return res.status(404).json({ error: 'File not found' });
    }

    res.json({ metadata });
  } catch (error: any) {
    console.error('Error getting file metadata:', error);
    res.status(500).json({ error: error.message || 'Failed to get metadata' });
  }
});

/**
 * GET /api/storage/url/:storagePath
 * Get a download URL for a file
 * Useful when you need the URL without downloading
 */
router.get('/url/*path', async (req: Request, res: Response) => {
  try {
    const groupId = getGroupId(req);
    if (!groupId) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const storagePath = decodeURIComponent(req.params.path);

    if (!storagePath) {
      return res.status(400).json({ error: 'Storage path required' });
    }

    // SECURITY: a presigned URL bypasses verify-on-read entirely — evidence attachments are rejected
    // here and redirected to the verified download endpoint. A GroupDocument is refused too (its stored bytes
    // may be ciphertext) and pointed at the group documents route.
    const cls = await classifyStoragePath(storagePath, groupId);
    // an attachment's bytes are its node's domain data; tenant alone is not enough. Before the
    // serve gate, so a refused caller does not learn whether the record is superseded or quarantined.
    // The owning node's private-floor and org-unit walls (./nodes/readGate), as on the by-id download.
    if (cls?.kind === 'attachment' && cls.node && (await nodeHiddenFromReader(req, groupId, cls.node))) {
      return res.status(404).json({ error: 'File not found' });
    }
    if (cls?.kind === 'attachment' && (await denyUnreadableDomain(req, res, cls.domainCode ?? ''))) return;
    const gate = evidenceServeGate(cls, 'url');
    if (!gate.ok) {
      return res.status(gate.status).json({ error: gate.error, code: gate.code });
    }

    const exists = await storage.exists(storagePath);
    if (!exists) {
      return res.status(404).json({ error: 'File not found' });
    }

    const disposition = req.query.disposition === 'inline' ? 'inline' : 'attachment';
    const fileName = req.query.filename as string;
    const expiresIn = parseInt(req.query.expiresIn as string) || 3600;

    const url = await storage.getDownloadUrl(storagePath, {
      disposition: disposition as 'inline' | 'attachment',
      fileName,
      expiresIn,
    });

    res.json({ url });
  } catch (error: any) {
    console.error('Error getting download URL:', error);
    res.status(500).json({ error: error.message || 'Failed to get download URL' });
  }
});

export default router;
