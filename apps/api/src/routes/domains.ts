/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Domain Routes
 * API endpoints for Layered Domain Architecture
 */

import { Router, Request, Response } from 'express';
import { CompanySize } from '@prisma/client';
import { createPrismaClient } from '../lib/prismaFactory';
import domainService from '../services/domainService';
import { floorAvailable } from '../config/capabilities';
import { authenticate } from '../middleware/authMiddleware';

const router = Router();
const _prisma = createPrismaClient();

// The catalogue describes how this installation is organised: it is for a signed-in caller, not for anyone
// who can reach the port.
router.use(authenticate);

/** A floor this install cannot use is not in the catalogue either (can() refuses its data). */
const inEdition = (d: { floor?: string | null } | null | undefined) => !!d && floorAvailable(d.floor);

// ============================================
// DOMAIN DEFINITIONS (Read-only for clients)
// ============================================

/**
 * GET /api/domains
 * List all active domain definitions
 */
router.get('/', async (req: Request, res: Response) => {
  try {
    const domains = (await domainService.getAllDomains()).filter(inEdition);
    res.json({ domains });
  } catch (error) {
    console.error('Error fetching domains:', error);
    res.status(500).json({ error: 'Failed to fetch domains' });
  }
});

/**
 * GET /api/domains/:code
 * Get a single domain by code with its layer definitions and templates
 */
router.get('/:code', async (req: Request, res: Response) => {
  try {
    const { code } = req.params;
    const domain = await domainService.getDomainByCode(code.toUpperCase());

    if (!inEdition(domain)) {
      return res.status(404).json({ error: 'Domain not found' });
    }

    res.json({ domain });
  } catch (error) {
    console.error('Error fetching domain:', error);
    res.status(500).json({ error: 'Failed to fetch domain' });
  }
});

/**
 * GET /api/domains/:code/layers
 * Get predefined layer definitions for a domain
 */
router.get('/:code/layers', async (req: Request, res: Response) => {
  try {
    const { code } = req.params;
    const domain = await domainService.getDomainByCode(code.toUpperCase());

    if (!domain) {
      return res.status(404).json({ error: 'Domain not found' });
    }

    res.json({ layers: domain.layerDefinitions });
  } catch (error) {
    console.error('Error fetching layer definitions:', error);
    res.status(500).json({ error: 'Failed to fetch layer definitions' });
  }
});

// ============================================
// TEMPLATES
// ============================================

/**
 * GET /api/domains/:code/templates
 * Get all templates for a domain
 */
router.get('/:code/templates', async (req: Request, res: Response) => {
  try {
    const { code } = req.params;
    const templates = await domainService.getTemplatesForDomain(code.toUpperCase());
    res.json({ templates });
  } catch (error) {
    console.error('Error fetching templates:', error);
    res.status(500).json({ error: 'Failed to fetch templates' });
  }
});

/**
 * GET /api/domains/:code/templates/recommended
 * Get recommended templates based on company size
 */
router.get('/:code/templates/recommended', async (req: Request, res: Response) => {
  try {
    const { code } = req.params;
    const { size } = req.query;

    if (!size || !['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'].includes(size as string)) {
      return res.status(400).json({ error: 'Valid size parameter required (STARTUP, SME, MID_MARKET, CORPORATE, ENTERPRISE, MULTINATIONAL)' });
    }

    const templates = await domainService.getRecommendedTemplates(
      code.toUpperCase(),
      size as CompanySize
    );
    res.json({ templates });
  } catch (error) {
    console.error('Error fetching recommended templates:', error);
    res.status(500).json({ error: 'Failed to fetch recommended templates' });
  }
});

/**
 * GET /api/templates/:id
 * Get a specific template by ID
 */
router.get('/templates/:id', async (req: Request, res: Response) => {
  try {
    const { id } = req.params;
    const template = await domainService.getTemplateById(id);

    if (!template) {
      return res.status(404).json({ error: 'Template not found' });
    }

    res.json({ template });
  } catch (error) {
    console.error('Error fetching template:', error);
    res.status(500).json({ error: 'Failed to fetch template' });
  }
});

export default router;
