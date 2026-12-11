/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Group Routes (User-Scoped)
 * API endpoints for Company Page - allows users to manage their own group
 */

import { Router, Request, Response, NextFunction } from 'express';
import { Role, GroupDocumentCategory } from '@prisma/client';
import { createPrismaClient } from '../lib/prismaFactory';
import { authenticate } from '../middleware/authMiddleware';
import { keepRlsContext } from '../middleware/rlsContextMiddleware';
import { createSystemAuditLog, extractAuditContext } from '../services/auditService';
import multer from 'multer';
import os from 'os';
import fs from 'fs';
import { randomBytes } from 'crypto';
import { storage } from '../services/storage';
import { uploadEncryptedMulterFile, downloadDecryptedFile, isEncryptionEnabled } from '../services/storage/encryptedStorage';
import type { EncryptedFileMetadata } from '../services/encryptionService';

const router = Router();
const prisma = createPrismaClient();

// Apply authentication to all routes
router.use(authenticate);

// ============================================
// HELPERS
// ============================================

interface AuthUser {
  userId: string;
  groupId: string;
  role: Role;
  email: string;
}

function getAuthUser(req: Request): AuthUser | null {
  const user = (req as any).user;
  if (!user?.userId || !user?.groupId) return null;
  return {
    userId: user.userId,
    groupId: user.groupId,
    role: user.role || 'VIEWER',
    email: user.email || '',
  };
}

function isAdmin(role: Role): boolean {
  return role === 'ADMIN';
}

// Multer for file uploads (temp directory). The temp name is random and carries nothing of the uploaded
// file's own name: it cannot be guessed, and a name the caller chose never becomes part of a path.
const multerStorage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, os.tmpdir()),
  filename: (_req, _file, cb) => cb(null, `upload-${randomBytes(16).toString('hex')}`),
});

/**
 * Before the upload is read: only an administrator may add a group document, so anyone else is answered
 * here and no byte of the request body is written to disk.
 */
export function groupDocumentAdminOnly(req: Request, res: Response, next: NextFunction): void {
  const user = getAuthUser(req);
  if (!user) { res.status(401).json({ error: 'Authentication required' }); return; }
  if (!isAdmin(user.role)) { res.status(403).json({ error: 'Admin access required' }); return; }
  next();
}

/** Remove an upload's temp file; it is gone already when storage took it, and that is fine. */
export async function dropTempUpload(file: { path?: string } | undefined): Promise<void> {
  if (!file?.path) return;
  try { await fs.promises.unlink(file.path); } catch { /* already removed */ }
}

/** A type the group-document lane does not take: the caller's to correct, so it is told which. */
class UploadTypeRefused extends Error {}

const DOCUMENT_MAX_BYTES = 25 * 1024 * 1024;

const upload = multer({
  storage: multerStorage,
  limits: { fileSize: DOCUMENT_MAX_BYTES },
  fileFilter: (_req, file, cb) => {
    const allowed = [
      'application/pdf',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/vnd.ms-excel',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'image/jpeg',
      'image/png',
    ];
    if (allowed.includes(file.mimetype)) cb(null, true);
    else cb(new UploadTypeRefused(`File type ${file.mimetype} not allowed`));
  },
});

/**
 * The one-file document upload, answering its own refusals: 415 for a type the lane does not take, 413 for a
 * file over the ceiling. Any other error goes on to the application's error handler unchanged.
 */
export function uploadGroupDocument(req: Request, res: Response, next: NextFunction): void {
  // keepRlsContext: multer calls next() from a stream event, outside the request's RLS context.
  keepRlsContext(upload.single('file'))(req, res, (err?: unknown) => {
    if (err instanceof UploadTypeRefused) {
      res.status(415).json({ error: err.message });
    } else if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      res.status(413).json({ error: `File too large: the limit is ${DOCUMENT_MAX_BYTES / (1024 * 1024)} MB` });
    } else {
      next(err);
    }
  });
}

// ============================================
// GROUP PROFILE
// ============================================

/**
 * GET /api/groups/current
 * Get the current user's group (company) details
 */
router.get('/current', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const group = await prisma.group.findUnique({
      where: { id: user.groupId },
      include: {
        legalRepresentatives: {
          orderBy: [{ isPrimary: 'desc' }, { createdAt: 'asc' }],
        },
        documents: {
          orderBy: { createdAt: 'desc' },
          include: {
            uploadedBy: {
              select: { id: true, firstName: true, lastName: true },
            },
          },
        },
        _count: {
          select: { users: true, nodes: true },
        },
      },
    });

    if (!group) {
      return res.status(404).json({ error: 'Group not found' });
    }

    res.json({ group });
  } catch (error: any) {
    console.error('Error fetching group:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch group' });
  }
});

/**
 * PUT /api/groups/current
 * Update the current user's group profile
 * Requires ADMIN role
 */
router.put('/current', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!isAdmin(user.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const {
      // Profile
      name,
      description,
      primaryContact,
      contactEmail,
      contactPhone,
      logoUrl,
      // Address
      streetAddress,
      postalCode,
      city,
      country,
      // Legal
      vatNumber,
      registrationNumber,
      leiCode,
      jurisdiction,
      regulatoryBody,
      incorporationDate,
      // Parent Company
      isSubsidiary,
      parentCompanyName,
      parentCompanyRegNo,
      parentRelationship,
    } = req.body;

    const group = await prisma.group.update({
      where: { id: user.groupId },
      data: {
        // Profile
        ...(name !== undefined && { name }),
        ...(description !== undefined && { description }),
        ...(primaryContact !== undefined && { primaryContact }),
        ...(contactEmail !== undefined && { contactEmail }),
        ...(contactPhone !== undefined && { contactPhone }),
        ...(logoUrl !== undefined && { logoUrl }),
        // Address
        ...(streetAddress !== undefined && { streetAddress }),
        ...(postalCode !== undefined && { postalCode }),
        ...(city !== undefined && { city }),
        ...(country !== undefined && { country }),
        // Legal
        ...(vatNumber !== undefined && { vatNumber }),
        ...(registrationNumber !== undefined && { registrationNumber }),
        ...(leiCode !== undefined && { leiCode }),
        ...(jurisdiction !== undefined && { jurisdiction }),
        ...(regulatoryBody !== undefined && { regulatoryBody }),
        ...(incorporationDate !== undefined && {
          incorporationDate: incorporationDate ? new Date(incorporationDate) : null
        }),
        // Parent Company
        ...(isSubsidiary !== undefined && { isSubsidiary }),
        ...(parentCompanyName !== undefined && { parentCompanyName }),
        ...(parentCompanyRegNo !== undefined && { parentCompanyRegNo }),
        ...(parentRelationship !== undefined && { parentRelationship }),
      },
    });

    // Audit: system log for group update
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('UPDATE_GROUP', { userId: ctx.userId, groupId: user.groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'Group', user.groupId, { changes: Object.keys(req.body) });

    res.json({ group });
  } catch (error: any) {
    console.error('Error updating group:', error);
    res.status(500).json({ error: error.message || 'Failed to update group' });
  }
});

/**
 * GET /api/groups/current/stats
 * Get usage statistics for the current group
 */
router.get('/current/stats', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const group = await prisma.group.findUnique({
      where: { id: user.groupId },
      select: {
        _count: {
          select: { users: true, nodes: true, documents: true },
        },
      },
    });

    if (!group) {
      return res.status(404).json({ error: 'Group not found' });
    }

    // Get enabled domains count
    const enabledDomains = await prisma.groupDomainConfig.count({
      where: {
        group: { id: user.groupId },
        isEnabled: true,
      },
    });

    res.json({
      stats: {
        users: group._count.users,
        nodes: group._count.nodes,
        documents: group._count.documents,
        enabledDomains,
      },
    });
  } catch (error: any) {
    console.error('Error fetching group stats:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch stats' });
  }
});

// ============================================
// LEGAL REPRESENTATIVES
// ============================================

/**
 * POST /api/groups/current/legal-reps
 * Add a legal representative
 */
router.post('/current/legal-reps', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!isAdmin(user.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { name, email, phone, role, isPrimary } = req.body;

    if (!name) {
      return res.status(400).json({ error: 'Name is required' });
    }

    // If setting as primary, unset other primaries first
    if (isPrimary) {
      await prisma.groupLegalRepresentative.updateMany({
        where: { groupId: user.groupId, isPrimary: true },
        data: { isPrimary: false },
      });
    }

    const rep = await prisma.groupLegalRepresentative.create({
      data: {
        groupId: user.groupId,
        name,
        email: email || null,
        phone: phone || null,
        role: role || null,
        isPrimary: isPrimary || false,
      },
    });

    res.status(201).json({ representative: rep });
  } catch (error: any) {
    console.error('Error creating legal representative:', error);
    res.status(500).json({ error: error.message || 'Failed to create representative' });
  }
});

/**
 * PUT /api/groups/current/legal-reps/:id
 * Update a legal representative
 */
router.put('/current/legal-reps/:id', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!isAdmin(user.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;
    const { name, email, phone, role, isPrimary } = req.body;

    // Verify the rep belongs to this group
    const existing = await prisma.groupLegalRepresentative.findFirst({
      where: { id, groupId: user.groupId },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Representative not found' });
    }

    // If setting as primary, unset other primaries first
    if (isPrimary && !existing.isPrimary) {
      await prisma.groupLegalRepresentative.updateMany({
        where: { groupId: user.groupId, isPrimary: true },
        data: { isPrimary: false },
      });
    }

    const rep = await prisma.groupLegalRepresentative.update({
      where: { id },
      data: {
        ...(name !== undefined && { name }),
        ...(email !== undefined && { email }),
        ...(phone !== undefined && { phone }),
        ...(role !== undefined && { role }),
        ...(isPrimary !== undefined && { isPrimary }),
      },
    });

    res.json({ representative: rep });
  } catch (error: any) {
    console.error('Error updating legal representative:', error);
    res.status(500).json({ error: error.message || 'Failed to update representative' });
  }
});

/**
 * DELETE /api/groups/current/legal-reps/:id
 * Remove a legal representative
 */
router.delete('/current/legal-reps/:id', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!isAdmin(user.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;

    // Verify the rep belongs to this group
    const existing = await prisma.groupLegalRepresentative.findFirst({
      where: { id, groupId: user.groupId },
    });

    if (!existing) {
      return res.status(404).json({ error: 'Representative not found' });
    }

    await prisma.groupLegalRepresentative.delete({ where: { id } });

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting legal representative:', error);
    res.status(500).json({ error: error.message || 'Failed to delete representative' });
  }
});

// ============================================
// DOCUMENTS
// ============================================

/**
 * GET /api/groups/current/documents
 * List all documents for the group
 */
router.get('/current/documents', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { category } = req.query;

    const documents = await prisma.groupDocument.findMany({
      where: {
        groupId: user.groupId,
        ...(category && { category: category as GroupDocumentCategory }),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        uploadedBy: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    res.json({ documents });
  } catch (error: any) {
    console.error('Error fetching documents:', error);
    res.status(500).json({ error: error.message || 'Failed to fetch documents' });
  }
});

/**
 * POST /api/groups/current/documents
 * Upload a document
 */
router.post('/current/documents', groupDocumentAdminOnly, uploadGroupDocument, async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!isAdmin(user.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'No file uploaded' });
    }

    const { category = 'OTHER', description, expiryDate } = req.body;

    // Validate category
    const validCategories: GroupDocumentCategory[] = ['CONTRACT', 'AMENDMENT', 'NDA', 'SLA', 'POLICY', 'OTHER'];
    if (!validCategories.includes(category as GroupDocumentCategory)) {
      return res.status(400).json({ error: 'Invalid category' });
    }

    // Upload to storage with encryption if enabled
    let documentData: any;

    if (isEncryptionEnabled()) {
      const encResult = await uploadEncryptedMulterFile(file, 'group-documents', user.groupId);
      documentData = {
        groupId: user.groupId,
        fileName: encResult.fileName,
        fileType: encResult.fileType,
        fileSize: encResult.fileSize,
        storagePath: encResult.storagePath,
        category: category as GroupDocumentCategory,
        description: description || null,
        expiryDate: expiryDate ? new Date(expiryDate) : null,
        uploadedById: user.userId,
        encryptionMetadata: encResult.encryptionMetadata as any,
        isEncrypted: true,
      };
    } else {
      const uploadResult = await storage.uploadMulterFile(file, 'group-documents');
      documentData = {
        groupId: user.groupId,
        fileName: uploadResult.fileName,
        fileType: uploadResult.fileType,
        fileSize: uploadResult.fileSize,
        storagePath: uploadResult.storagePath,
        category: category as GroupDocumentCategory,
        description: description || null,
        expiryDate: expiryDate ? new Date(expiryDate) : null,
        uploadedById: user.userId,
      };
    }

    // Create document record
    const document = await prisma.groupDocument.create({
      data: documentData,
      include: {
        uploadedBy: {
          select: { id: true, firstName: true, lastName: true },
        },
      },
    });

    res.status(201).json({ document });
  } catch (error: any) {
    console.error('Error uploading document:', error);
    res.status(500).json({ error: error.message || 'Failed to upload document' });
  } finally {
    // Every way out of this handler (stored, refused, failed) leaves no temp file behind.
    await dropTempUpload(req.file);
  }
});

/**
 * GET /api/groups/current/documents/:id/download
 * Download a document
 */
router.get('/current/documents/:id/download', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    const { id } = req.params;

    const document = await prisma.groupDocument.findFirst({
      where: { id, groupId: user.groupId },
    });

    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    const exists = await storage.exists(document.storagePath);
    if (!exists) {
      return res.status(404).json({ error: 'File not found in storage' });
    }

    // Download file — decrypt if encrypted
    let fileBuffer: Buffer;
    if (document.isEncrypted && document.encryptionMetadata) {
      fileBuffer = await downloadDecryptedFile(
        document.storagePath,
        document.encryptionMetadata as unknown as EncryptedFileMetadata,
        user.groupId
      );
    } else {
      const result = await storage.download(document.storagePath);
      fileBuffer = result.buffer;
    }

    res.setHeader('Content-Type', document.fileType);
    res.setHeader('Content-Length', fileBuffer.length);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(document.fileName)}"`);
    res.send(fileBuffer);
  } catch (error: any) {
    console.error('Error downloading document:', error);
    res.status(500).json({ error: error.message || 'Failed to download document' });
  }
});

/**
 * DELETE /api/groups/current/documents/:id
 * Delete a document
 */
router.delete('/current/documents/:id', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) {
      return res.status(401).json({ error: 'Authentication required' });
    }

    if (!isAdmin(user.role)) {
      return res.status(403).json({ error: 'Admin access required' });
    }

    const { id } = req.params;

    const document = await prisma.groupDocument.findFirst({
      where: { id, groupId: user.groupId },
    });

    if (!document) {
      return res.status(404).json({ error: 'Document not found' });
    }

    // Delete from storage
    await storage.delete(document.storagePath);

    // Delete from database
    await prisma.groupDocument.delete({ where: { id } });

    res.json({ success: true });
  } catch (error: any) {
    console.error('Error deleting document:', error);
    res.status(500).json({ error: error.message || 'Failed to delete document' });
  }
});

// ============================================
// TENANT SETTINGS (Default Paths, Branding)
// ============================================

/**
 * GET /api/groups/settings
 * Returns the tenant settings JSON
 */
router.get('/settings', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Authentication required' });

    const group = await prisma.group.findUnique({
      where: { id: user.groupId },
      select: { settings: true },
    });

    res.json({ success: true, data: group?.settings ?? {} });
  } catch (error: any) {
    console.error('Error fetching group settings:', error);
    res.status(500).json({ error: 'Failed to fetch settings' });
  }
});

/**
 * The PATCH body merged into a tenant's settings: a plain object of at most 50 keys, each a plain name (so no
 * `__proto__`/`constructor`), at most 16 KB as JSON. Returns the refusal, or null when the body is acceptable.
 */
export function groupSettingsBodyProblem(body: unknown): string | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return 'settings must be a JSON object';
  const keys = Object.keys(body);
  if (keys.length === 0) return 'settings must name at least one key';
  if (keys.length > 50) return 'settings may carry at most 50 keys';
  const bad = keys.find((k) => !/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(k));
  if (bad !== undefined) return `settings key ${JSON.stringify(bad.slice(0, 64))} is not a plain name`;
  if (JSON.stringify(body).length > 16 * 1024) return 'settings may be at most 16 KB';
  return null;
}

/**
 * PATCH /api/groups/settings
 * Merge-update the tenant settings JSON. Admin only.
 */
router.patch('/settings', async (req: Request, res: Response) => {
  try {
    const user = getAuthUser(req);
    if (!user) return res.status(401).json({ error: 'Authentication required' });
    if (user.role !== 'ADMIN') return res.status(403).json({ error: 'Admin access required' });
    const problem = groupSettingsBodyProblem(req.body);
    if (problem) return res.status(400).json({ error: problem });

    const currentGroup = await prisma.group.findUnique({
      where: { id: user.groupId },
      select: { settings: true },
    });

    const currentSettings = (currentGroup?.settings as Record<string, unknown>) ?? {};
    const mergedSettings = { ...currentSettings, ...req.body };

    const updated = await prisma.group.update({
      where: { id: user.groupId },
      data: { settings: mergedSettings },
      select: { settings: true },
    });

    // Audit: system log for settings update
    const ctx = extractAuditContext(req);
    await createSystemAuditLog('UPDATE_GROUP', { userId: ctx.userId, groupId: user.groupId, ipAddress: ctx.ipAddress, userAgent: ctx.userAgent }, 'Group', user.groupId, { changes: Object.keys(req.body), section: 'settings' });

    res.json({ success: true, data: updated.settings });
  } catch (error: any) {
    console.error('Error updating group settings:', error);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

export default router;
