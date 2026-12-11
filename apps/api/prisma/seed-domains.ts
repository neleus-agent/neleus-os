/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Seed file for the Layered Domain Architecture (catalog only).
 * Seeds DomainDefinition, LayerDefinition, and DomainTemplate.
 *
 * Notes:
 *   - Reference data only: no credentials, no tenant records. The catalog is global (no groupId).
 *   - CONSENT is a FIELD-LESS STUB: its leaf layer (CSRF) carries no extensionType, so
 *     CONSENT nodes use the generic DEFAULT_NODE_STATUSES.
 *   - Per-domain statuses (`CustomEnumValue NodeStatus_*` rows) are NOT seeded here:
 *     `StatusConfig` is the single status system, seeded per-group via
 *     `statusConfigService.seedAllStatusConfigsForGroup`.
 *
 * Run with: npm run seed:domains   (or: npx tsx prisma/seed-domains.ts)
 */

import { PrismaClient, CompanySize } from '@prisma/client';
import { pgAdapter } from '../src/lib/pgAdapter';
import { loadExtensions } from '../src/extensions';
import { contributedDomainCatalogue, type DomainSeed, type LayerSeed, type TemplateSeed } from '../src/services/domainCatalogue';

const prisma = new PrismaClient({ adapter: pgAdapter() });

// ============================================
// DOMAIN DEFINITIONS
// ============================================

// Seeding order: the core GRC domains, then every domain an installed extension registers (in registration
// order), then the personal floor's domains. Layers follow the same order.
const DOMAINS: DomainSeed[] = [
  {
    code: 'ORG',
    name: 'Organisation',
    pluralName: 'Organisation',
    description: 'Organisational structure - holdings, entities, business units, divisions, departments, teams',
    icon: 'Building2',
    sortOrder: 1,
    isHierarchical: true,
    maxLayers: 7,
    floor: 'GRC',
  },
  {
    code: 'PROC',
    name: 'Process',
    pluralName: 'Processes',
    description: 'Business processes and subprocesses',
    icon: 'Workflow',
    sortOrder: 2,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'ASST',
    name: 'Asset',
    pluralName: 'Assets',
    description: 'IT systems, data stores, physical assets, personnel',
    icon: 'Server',
    sortOrder: 3,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'VNDR',
    name: 'Vendor',
    pluralName: 'Vendors',
    description: 'Third-party vendors and suppliers',
    icon: 'Truck',
    sortOrder: 4,
    isHierarchical: true,
    maxLayers: 2,
    floor: 'GRC',
  },
  {
    code: 'RISK',
    name: 'Risk',
    pluralName: 'Risks',
    description: 'Risk register and risk categories',
    icon: 'AlertTriangle',
    sortOrder: 5,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'CTRL',
    name: 'Control',
    pluralName: 'Controls',
    description: 'Control framework and individual controls',
    icon: 'Shield',
    sortOrder: 6,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'INCD',
    name: 'Incident',
    pluralName: 'Incidents',
    description: 'Incident management and tracking',
    icon: 'Siren',
    sortOrder: 7,
    isHierarchical: true,
    maxLayers: 2,
    floor: 'GRC',
  },
  {
    code: 'AUDT',
    name: 'Audit',
    pluralName: 'Audits',
    description: 'Audit programs, audits, and findings',
    icon: 'ClipboardCheck',
    sortOrder: 8,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'PROD',
    name: 'Product',
    pluralName: 'Products',
    description: 'Product lifecycle management and regulatory classification',
    icon: 'Package',
    sortOrder: 9,
    isHierarchical: true,
    maxLayers: 2,
    floor: 'GRC',
  },
  {
    code: 'CUST',
    name: 'Customer',
    pluralName: 'Customers',
    description: 'Customer management and relationship tracking',
    icon: 'Users',
    sortOrder: 10,
    isHierarchical: true,
    maxLayers: 2,
    floor: 'GRC',
  },
  {
    code: 'PRTF',
    name: 'Portfolio',
    pluralName: 'Portfolios',
    description: 'Project portfolios, programs, and projects',
    icon: 'FolderKanban',
    sortOrder: 11,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'DATA',
    name: 'Data',
    pluralName: 'Data',
    description: 'Data assets, classification, lineage, and governance',
    icon: 'Database',
    sortOrder: 12,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'PLCY',
    name: 'Policy',
    pluralName: 'Policies',
    description: 'Policies, procedures, and standards',
    icon: 'FileText',
    sortOrder: 13,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'TRNG',
    name: 'Training',
    pluralName: 'Trainings',
    description: 'Training programs and courses',
    icon: 'GraduationCap',
    sortOrder: 14,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  {
    code: 'RPTG',
    name: 'Reporting',
    pluralName: 'Reporting',
    description: 'Regulatory and management reports, submission tracking, and report lifecycle',
    icon: 'FileBarChart',
    sortOrder: 15,
    isHierarchical: true,
    maxLayers: 3,
    floor: 'GRC',
  },
  // The two cross-cutting domains, FINDING and INDICATOR, in the catalog so tenants can hold
  // FINDING/INDICATOR nodes.
  {
    code: 'FINDING',
    name: 'Finding',
    pluralName: 'Findings',
    description: 'Cross-cutting findings and issues — control-test, audit, incident, assessment, and code-audit findings with remediation tracking',
    icon: 'Flag',
    sortOrder: 16,
    isHierarchical: true,
    maxLayers: 2,
    floor: 'GRC',
  },
  {
    code: 'INDICATOR',
    name: 'Indicator',
    pluralName: 'Indicators',
    description: 'Cross-cutting indicator records — KRI, KCI, KPI, compliance, policy, SLA, data-quality and maturity indicators, with their owners, definitions and thresholds',
    icon: 'Activity',
    sortOrder: 17,
    isHierarchical: true,
    maxLayers: 2,
    floor: 'GRC',
  },
  // CONSENT. Field-less stub: the CSRF leaf carries no extensionType.
  {
    code: 'CONSENT',
    name: 'Consent',
    pluralName: 'Consents',
    description: 'Records of consent — the surfaces where consent is asked (websites, apps), the purposes it is asked for, and the cookies behind them',
    icon: 'ShieldCheck',
    sortOrder: 18,
    isHierarchical: true,
    maxLayers: 2,
    floor: 'GRC',
  },
];

// The personal floor's domains. Seeded so a fresh install gets them; descriptions are install-neutral.
// The TENANT half (enablement, bucket records, agent grants) is not catalogue and is not seeded here.
const PERSONAL_DOMAINS: DomainSeed[] = [
  {
    code: 'PDOC',
    name: 'Personal Document',
    pluralName: 'Personal Documents',
    description: 'Controlled personal documents on the PERSONAL floor, grouped in categories the owner defines. Documents carry recordClass=CONTROLLED_DOCUMENT: body in the working doc (checkout/checkin), every sent/settled version frozen as a hash-anchored attachment.',
    icon: 'FolderLock',
    sortOrder: 27,
    isHierarchical: true,
    maxLayers: 2,
    isCore: false,
    floor: 'PERSONAL',
  },
];

// ============================================
// LAYER DEFINITIONS
// ============================================

/** Every company size, in the order the enum declares them. */
const ALL_SIZES: CompanySize[] =['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'];

const LAYERS: LayerSeed[] = [
  // ORG Domain - Organization (TEAM is mandatory, others optional)
  { domainCode: 'ORG', level: 1, code: 'HOLD', singularLabel: 'Holding', pluralLabel: 'Holdings', headLabel: 'Holding Head', extensionType: 'LEGAL', recommendedFor: ['ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'ORG', level: 2, code: 'ENTY', singularLabel: 'Legal Entity', pluralLabel: 'Legal Entities', headLabel: 'Entity Head', extensionType: 'LEGAL', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'ORG', level: 3, code: 'BUNT', singularLabel: 'Business Unit', pluralLabel: 'Business Units', headLabel: 'BU Head', recommendedFor: ['ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'ORG', level: 4, code: 'DVSN', singularLabel: 'Division', pluralLabel: 'Divisions', headLabel: 'Division Head', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'ORG', level: 5, code: 'DEPT', singularLabel: 'Department', pluralLabel: 'Departments', headLabel: 'Department Head', recommendedFor: ['SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'ORG', level: 6, code: 'TEAM', singularLabel: 'Team', pluralLabel: 'Teams', headLabel: 'Team Lead', description: 'MANDATORY - Every organization needs teams', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // PROC Domain - Processes (PROC is mandatory, others optional)
  { domainCode: 'PROC', level: 1, code: 'PCAT', singularLabel: 'Process Category', pluralLabel: 'Process Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'PROC', level: 2, code: 'PROC', singularLabel: 'Process', pluralLabel: 'Processes', headLabel: 'Process Owner', extensionType: 'PROCESS', description: 'MANDATORY - Core process records', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'PROC', level: 3, code: 'SUBP', singularLabel: 'Subprocess', pluralLabel: 'Subprocesses', headLabel: 'Subprocess Owner', extensionType: 'PROCESS', recommendedFor: ['MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // ASST Domain - Assets (ASST is mandatory, others optional)
  { domainCode: 'ASST', level: 1, code: 'ACAT', singularLabel: 'Asset Category', pluralLabel: 'Asset Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'ASST', level: 2, code: 'AGRP', singularLabel: 'Asset Group', pluralLabel: 'Asset Groups', headLabel: 'Group Owner', recommendedFor: ['MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'ASST', level: 3, code: 'ASST', singularLabel: 'Asset', pluralLabel: 'Assets', headLabel: 'Asset Owner', extensionType: 'ASSET', description: 'MANDATORY - Core asset records', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // VNDR Domain - Vendors (VNDR is mandatory, category is optional)
  { domainCode: 'VNDR', level: 1, code: 'VCAT', singularLabel: 'Vendor Category', pluralLabel: 'Vendor Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'VNDR', level: 2, code: 'VNDR', singularLabel: 'Vendor', pluralLabel: 'Vendors', headLabel: 'Vendor Manager', extensionType: 'VENDOR', description: 'MANDATORY - Core vendor records', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // PLCY Domain - Policies
  { domainCode: 'PLCY', level: 1, code: 'PCAT', singularLabel: 'Policy Category', pluralLabel: 'Policy Categories', headLabel: 'Category Owner', recommendedFor: ['MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'PLCY', level: 2, code: 'PLCY', singularLabel: 'Policy', pluralLabel: 'Policies', headLabel: 'Policy Owner', extensionType: 'POLICY', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'PLCY', level: 3, code: 'PRCD', singularLabel: 'Procedure', pluralLabel: 'Procedures', headLabel: 'Procedure Owner', recommendedFor: ['MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // RISK Domain - Risks
  { domainCode: 'RISK', level: 1, code: 'RCAT', singularLabel: 'Risk Category', pluralLabel: 'Risk Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'RISK', level: 2, code: 'RGRP', singularLabel: 'Risk Group', pluralLabel: 'Risk Groups', headLabel: 'Group Owner', recommendedFor: ['ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'RISK', level: 3, code: 'RISK', singularLabel: 'Risk', pluralLabel: 'Risks', headLabel: 'Risk Owner', extensionType: 'RISK', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // CTRL Domain - Controls
  { domainCode: 'CTRL', level: 1, code: 'CCAT', singularLabel: 'Control Category', pluralLabel: 'Control Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'CTRL', level: 2, code: 'CFRM', singularLabel: 'Control Framework', pluralLabel: 'Control Frameworks', headLabel: 'Framework Owner', recommendedFor: ['ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'CTRL', level: 3, code: 'CTRL', singularLabel: 'Control', pluralLabel: 'Controls', headLabel: 'Control Owner', extensionType: 'CONTROL', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // INCD Domain - Incidents
  { domainCode: 'INCD', level: 1, code: 'ITYP', singularLabel: 'Incident Type', pluralLabel: 'Incident Types', headLabel: 'Type Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'INCD', level: 2, code: 'INCD', singularLabel: 'Incident', pluralLabel: 'Incidents', headLabel: 'Incident Manager', extensionType: 'INCIDENT', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // AUDT Domain - Audits
  { domainCode: 'AUDT', level: 1, code: 'APRG', singularLabel: 'Audit Program', pluralLabel: 'Audit Programs', headLabel: 'Program Lead', recommendedFor: ['ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'AUDT', level: 2, code: 'AUDT', singularLabel: 'Audit', pluralLabel: 'Audits', headLabel: 'Audit Lead', extensionType: 'AUDIT', recommendedFor: ['MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'AUDT', level: 3, code: 'AFND', singularLabel: 'Finding', pluralLabel: 'Findings', headLabel: 'Finding Owner', recommendedFor: ['MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // PRTF Domain - Portfolios
  { domainCode: 'PRTF', level: 1, code: 'PRTF', singularLabel: 'Portfolio', pluralLabel: 'Portfolios', headLabel: 'Portfolio Manager', extensionType: 'PORTFOLIO', recommendedFor: ['ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'PRTF', level: 2, code: 'PRGM', singularLabel: 'Program', pluralLabel: 'Programs', headLabel: 'Program Manager', extensionType: 'PROJECT', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'PRTF', level: 3, code: 'PROJ', singularLabel: 'Project', pluralLabel: 'Projects', headLabel: 'Project Manager', extensionType: 'PROJECT', recommendedFor: ['SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // TRNG Domain - Trainings
  { domainCode: 'TRNG', level: 1, code: 'TCAT', singularLabel: 'Training Category', pluralLabel: 'Training Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'TRNG', level: 2, code: 'TPRG', singularLabel: 'Training Program', pluralLabel: 'Training Programs', headLabel: 'Program Owner', recommendedFor: ['MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'TRNG', level: 3, code: 'TRNG', singularLabel: 'Training', pluralLabel: 'Trainings', headLabel: 'Training Owner', extensionType: 'TRAINING', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // DATA Domain - Data Governance
  { domainCode: 'DATA', level: 1, code: 'DCAT', singularLabel: 'Data Category', pluralLabel: 'Data Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'DATA', level: 2, code: 'DSET', singularLabel: 'Data Set', pluralLabel: 'Data Sets', headLabel: 'Data Owner', extensionType: 'DATA', recommendedFor: ['SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'DATA', level: 3, code: 'DELM', singularLabel: 'Data Element', pluralLabel: 'Data Elements', headLabel: 'Element Owner', extensionType: 'DATA', recommendedFor: ['MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // CUST Domain - Customers
  { domainCode: 'CUST', level: 1, code: 'CCAT', singularLabel: 'Customer Category', pluralLabel: 'Customer Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'CUST', level: 2, code: 'CUST', singularLabel: 'Customer', pluralLabel: 'Customers', headLabel: 'Account Manager', extensionType: 'CUSTOMER', description: 'MANDATORY - Core customer records', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // PROD Domain - Products
  { domainCode: 'PROD', level: 1, code: 'PCAT', singularLabel: 'Product Category', pluralLabel: 'Product Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'PROD', level: 2, code: 'PROD', singularLabel: 'Product', pluralLabel: 'Products', headLabel: 'Product Owner', extensionType: 'PRODUCT', description: 'MANDATORY - Core product records', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // RPTG Domain - Reporting
  { domainCode: 'RPTG', level: 1, code: 'RCAT', singularLabel: 'Report Category', pluralLabel: 'Report Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'RPTG', level: 2, code: 'RPTG', singularLabel: 'Report', pluralLabel: 'Reports', headLabel: 'Report Owner', extensionType: 'REPORT', description: 'MANDATORY - Core report records', recommendedFor: ['SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  // TMPL carries no extensionType on purpose: a template is not a report, so it takes the generic statuses
  // and stays out of the report counts. It sits under an RCAT.
  { domainCode: 'RPTG', level: 3, code: 'TMPL', singularLabel: 'Report Template', pluralLabel: 'Report Templates', headLabel: 'Template Owner', description: 'Fixed text with placeholders, the starting point for a report', recommendedFor: ['SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // FINDING Domain - cross-cutting findings/issues. FCAT field-less + FIND→FINDING ext.
  { domainCode: 'FINDING', level: 1, code: 'FCAT', singularLabel: 'Finding Category', pluralLabel: 'Finding Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'FINDING', level: 2, code: 'FIND', singularLabel: 'Finding', pluralLabel: 'Findings', headLabel: 'Finding Owner', extensionType: 'FINDING', description: 'Core finding records — remediation tracking', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // INDICATOR Domain - cross-cutting metrics. ICAT field-less + IND→INDICATOR ext.
  { domainCode: 'INDICATOR', level: 1, code: 'ICAT', singularLabel: 'Indicator Category', pluralLabel: 'Indicator Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'INDICATOR', level: 2, code: 'IND', singularLabel: 'Indicator', pluralLabel: 'Indicators', headLabel: 'Indicator Owner', extensionType: 'INDICATOR', description: 'Core indicator records — one KRI, KCI or KPI with its definition and thresholds', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },

  // CONSENT Domain - field-less stub: CCAT category + CSRF leaf with NO
  // extensionType (falls back to generic node statuses).
  { domainCode: 'CONSENT', level: 1, code: 'CCAT', singularLabel: 'Consent Category', pluralLabel: 'Consent Categories', headLabel: 'Category Owner', recommendedFor: ['CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
  { domainCode: 'CONSENT', level: 2, code: 'CSRF', singularLabel: 'Consent Surface', pluralLabel: 'Consent Surfaces', headLabel: 'Surface Owner', description: 'Core consent records — one website or app where consent is asked', recommendedFor: ['STARTUP', 'SME', 'MID_MARKET', 'CORPORATE', 'ENTERPRISE', 'MULTINATIONAL'] },
];

// The personal floor's layers — install-neutral text.
const PERSONAL_LAYERS: LayerSeed[] = [
  { domainCode: 'PDOC', level: 1, code: 'DCAT', singularLabel: 'Document Category', pluralLabel: 'Document Categories', headLabel: 'Category Owner', description: 'A category of personal documents, named by the owner. Adding a category is a pure data op.', recommendedFor: ALL_SIZES },
  { domainCode: 'PDOC', level: 2, code: 'PDOC', singularLabel: 'Document', pluralLabel: 'Documents', headLabel: 'Document Owner', description: 'A single controlled personal document — working-doc body (versioned, hash-chained), recordClass=CONTROLLED_DOCUMENT, frozen attachment per sent/settled version.', recommendedFor: ALL_SIZES },
];


// ============================================
// TEMPLATES
// ============================================

// Note: Templates are kept for backward compatibility but the new UI uses layer picker
const TEMPLATES: TemplateSeed[] = [
  // ORG Templates (simplified - users now pick layers directly)
  {
    domainCode: 'ORG',
    name: 'Startup',
    description: 'Teams only - for small startups',
    recommendedForSize: ['STARTUP'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'TEAM', singularLabel: 'Team', pluralLabel: 'Teams', headLabel: 'Team Lead' },
    ],
  },
  {
    domainCode: 'ORG',
    name: 'SME',
    description: 'Departments and teams',
    recommendedForSize: ['SME'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'DEPT', singularLabel: 'Department', pluralLabel: 'Departments', headLabel: 'Department Head' },
      { level: 2, code: 'TEAM', singularLabel: 'Team', pluralLabel: 'Teams', headLabel: 'Team Lead' },
    ],
  },
  {
    domainCode: 'ORG',
    name: 'Corporate',
    description: 'Legal entities, departments, and teams',
    recommendedForSize: ['MID_MARKET', 'CORPORATE'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'ENTY', singularLabel: 'Legal Entity', pluralLabel: 'Legal Entities', headLabel: 'Entity Head', extensionType: 'LEGAL' },
      { level: 2, code: 'DEPT', singularLabel: 'Department', pluralLabel: 'Departments', headLabel: 'Department Head' },
      { level: 3, code: 'TEAM', singularLabel: 'Team', pluralLabel: 'Teams', headLabel: 'Team Lead' },
    ],
  },
  {
    domainCode: 'ORG',
    name: 'Enterprise',
    description: 'Full hierarchy with holdings, entities, divisions',
    recommendedForSize: ['ENTERPRISE'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'HOLD', singularLabel: 'Holding', pluralLabel: 'Holdings', headLabel: 'Holding Head', extensionType: 'LEGAL' },
      { level: 2, code: 'ENTY', singularLabel: 'Legal Entity', pluralLabel: 'Legal Entities', headLabel: 'Entity Head', extensionType: 'LEGAL' },
      { level: 3, code: 'DVSN', singularLabel: 'Division', pluralLabel: 'Divisions', headLabel: 'Division Head' },
      { level: 4, code: 'DEPT', singularLabel: 'Department', pluralLabel: 'Departments', headLabel: 'Department Head' },
      { level: 5, code: 'TEAM', singularLabel: 'Team', pluralLabel: 'Teams', headLabel: 'Team Lead' },
    ],
  },
  {
    domainCode: 'ORG',
    name: 'Multinational',
    description: 'Extended hierarchy with business units',
    recommendedForSize: ['MULTINATIONAL'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'HOLD', singularLabel: 'Holding', pluralLabel: 'Holdings', headLabel: 'Holding Head', extensionType: 'LEGAL' },
      { level: 2, code: 'ENTY', singularLabel: 'Legal Entity', pluralLabel: 'Legal Entities', headLabel: 'Entity Head', extensionType: 'LEGAL' },
      { level: 3, code: 'BUNT', singularLabel: 'Business Unit', pluralLabel: 'Business Units', headLabel: 'BU Head' },
      { level: 4, code: 'DVSN', singularLabel: 'Division', pluralLabel: 'Divisions', headLabel: 'Division Head' },
      { level: 5, code: 'DEPT', singularLabel: 'Department', pluralLabel: 'Departments', headLabel: 'Department Head' },
      { level: 6, code: 'TEAM', singularLabel: 'Team', pluralLabel: 'Teams', headLabel: 'Team Lead' },
    ],
  },

  // PROC Templates
  {
    domainCode: 'PROC',
    name: 'Simple',
    description: 'Flat process list',
    recommendedForSize: ['STARTUP', 'SME'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'PROC', singularLabel: 'Process', pluralLabel: 'Processes', headLabel: 'Process Owner', extensionType: 'PROCESS' },
    ],
  },
  {
    domainCode: 'PROC',
    name: 'Standard',
    description: 'Processes with subprocesses',
    recommendedForSize: ['MID_MARKET', 'CORPORATE'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'PROC', singularLabel: 'Process', pluralLabel: 'Processes', headLabel: 'Process Owner', extensionType: 'PROCESS' },
      { level: 2, code: 'SUBP', singularLabel: 'Subprocess', pluralLabel: 'Subprocesses', headLabel: 'Subprocess Owner', extensionType: 'PROCESS' },
    ],
  },
  {
    domainCode: 'PROC',
    name: 'Detailed',
    description: 'Categorized processes with subprocesses',
    recommendedForSize: ['ENTERPRISE', 'MULTINATIONAL'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'PCAT', singularLabel: 'Process Category', pluralLabel: 'Process Categories', headLabel: 'Category Owner' },
      { level: 2, code: 'PROC', singularLabel: 'Process', pluralLabel: 'Processes', headLabel: 'Process Owner', extensionType: 'PROCESS' },
      { level: 3, code: 'SUBP', singularLabel: 'Subprocess', pluralLabel: 'Subprocesses', headLabel: 'Subprocess Owner', extensionType: 'PROCESS' },
    ],
  },

  // RISK Templates
  {
    domainCode: 'RISK',
    name: 'Simple',
    description: 'Flat risk register',
    recommendedForSize: ['STARTUP', 'SME'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'RISK', singularLabel: 'Risk', pluralLabel: 'Risks', headLabel: 'Risk Owner', extensionType: 'RISK' },
    ],
  },
  {
    domainCode: 'RISK',
    name: 'Categorized',
    description: 'Risks organized by category',
    recommendedForSize: ['MID_MARKET', 'CORPORATE'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'RCAT', singularLabel: 'Risk Category', pluralLabel: 'Risk Categories', headLabel: 'Category Owner' },
      { level: 2, code: 'RISK', singularLabel: 'Risk', pluralLabel: 'Risks', headLabel: 'Risk Owner', extensionType: 'RISK' },
    ],
  },
  {
    domainCode: 'RISK',
    name: 'Full Taxonomy',
    description: 'Complete risk taxonomy with grouping',
    recommendedForSize: ['ENTERPRISE', 'MULTINATIONAL'],
    recommendedForIndustry: [],
    layerConfig: [
      { level: 1, code: 'RCAT', singularLabel: 'Risk Category', pluralLabel: 'Risk Categories', headLabel: 'Category Owner' },
      { level: 2, code: 'RGRP', singularLabel: 'Risk Group', pluralLabel: 'Risk Groups', headLabel: 'Group Owner' },
      { level: 3, code: 'RISK', singularLabel: 'Risk', pluralLabel: 'Risks', headLabel: 'Risk Owner', extensionType: 'RISK' },
    ],
  },
];

// ============================================
// SEEDING FUNCTION
// ============================================

async function seedDomains() {
  console.log('🌱 Starting domain architecture seeding...\n');

  // An installed extension may bring domains of its own: load them before the lists are built.
  loadExtensions();
  const contributed = contributedDomainCatalogue();
  const domains = [...DOMAINS, ...contributed.domains, ...PERSONAL_DOMAINS];
  const layers = [...LAYERS, ...contributed.layers, ...PERSONAL_LAYERS];
  const templates = [...TEMPLATES, ...contributed.templates];

  // Seed Domain Definitions
  console.log('📦 Seeding domain definitions...');
  for (const domain of domains) {
    await prisma.domainDefinition.upsert({
      where: { code: domain.code },
      update: {
        name: domain.name,
        pluralName: domain.pluralName,
        description: domain.description,
        icon: domain.icon,
        sortOrder: domain.sortOrder,
        isHierarchical: domain.isHierarchical,
        maxLayers: domain.maxLayers,
        floor: domain.floor, // stated per row, never defaulted: a re-seed restores the wall, never resets it
        isCore: domain.isCore ?? true,
      },
      create: {
        code: domain.code,
        name: domain.name,
        pluralName: domain.pluralName,
        description: domain.description,
        icon: domain.icon,
        sortOrder: domain.sortOrder,
        isHierarchical: domain.isHierarchical,
        maxLayers: domain.maxLayers,
        isCore: domain.isCore ?? true,
        isActive: domain.isActive ?? true,
        floor: domain.floor,
      },
    });
  }
  console.log(`   ✅ ${domains.length} domains seeded\n`);

  // Seed Layer Definitions
  console.log('📊 Seeding layer definitions...');
  for (const layer of layers) {
    const domain = await prisma.domainDefinition.findUnique({
      where: { code: layer.domainCode },
    });

    if (!domain) {
      console.log(`   ⚠️ Domain ${layer.domainCode} not found, skipping layer ${layer.code}`);
      continue;
    }

    // Check if layer already exists
    const existingLayer = await prisma.layerDefinition.findFirst({
      where: {
        domainId: domain.id,
        code: layer.code,
      },
    });

    if (existingLayer) {
      await prisma.layerDefinition.update({
        where: { id: existingLayer.id },
        data: {
          level: layer.level,
          singularLabel: layer.singularLabel,
          pluralLabel: layer.pluralLabel,
          headLabel: layer.headLabel,
          description: layer.description,
          extensionType: layer.extensionType,
          recommendedFor: layer.recommendedFor,
        },
      });
    } else {
      await prisma.layerDefinition.create({
        data: {
          domainId: domain.id,
          level: layer.level,
          code: layer.code,
          singularLabel: layer.singularLabel,
          pluralLabel: layer.pluralLabel,
          headLabel: layer.headLabel,
          description: layer.description,
          extensionType: layer.extensionType,
          recommendedFor: layer.recommendedFor,
          isActive: true,
        },
      });
    }
  }
  console.log(`   ✅ ${layers.length} layers seeded\n`);

  // Seed Templates
  console.log('📋 Seeding templates...');
  for (const template of templates) {
    const domain = await prisma.domainDefinition.findUnique({
      where: { code: template.domainCode },
    });

    if (!domain) {
      console.log(`   ⚠️ Domain ${template.domainCode} not found, skipping template ${template.name}`);
      continue;
    }

    await prisma.domainTemplate.upsert({
      where: {
        domainId_name: {
          domainId: domain.id,
          name: template.name,
        },
      },
      update: {
        description: template.description,
        recommendedForSize: template.recommendedForSize,
        recommendedForIndustry: template.recommendedForIndustry,
        layerConfig: template.layerConfig,
      },
      create: {
        domainId: domain.id,
        name: template.name,
        description: template.description,
        recommendedForSize: template.recommendedForSize,
        recommendedForIndustry: template.recommendedForIndustry,
        layerConfig: template.layerConfig,
        isActive: true,
      },
    });
  }
  console.log(`   ✅ ${templates.length} templates seeded\n`);

  console.log('🎉 Domain architecture seeding complete!\n');

  // Print summary
  const domainCount = await prisma.domainDefinition.count();
  const layerCount = await prisma.layerDefinition.count();
  const templateCount = await prisma.domainTemplate.count();

  console.log('📊 Summary:');
  console.log(`   Domains:   ${domainCount}`);
  console.log(`   Layers:    ${layerCount}`);
  console.log(`   Templates: ${templateCount}`);

  // NOTE: per-domain default statuses are NOT seeded here. `StatusConfig` is
  // the single status system; defaults are applied per-group via
  // `statusConfigService.seedAllStatusConfigsForGroup` when a group enables its layers.
}

// Run the seed
seedDomains()
  .catch((e) => {
    console.error('❌ Error seeding domains:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
