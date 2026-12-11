/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The domain catalogue an installed extension brings: its domain definitions, their layers and any templates.
 *
 * The core seeds its own catalogue from prisma/seed-domains.ts. An extension that adds domains registers them
 * here from its register(); the seeder appends them to the core's rows and writes them exactly like its own.
 * The core never names those domains.
 */
import type { ExtensionType, CompanySize, Floor } from '@prisma/client';
import { assertExtensionsLoaded } from '../extensions';

export interface DomainSeed {
  code: string;
  name: string;
  pluralName: string;
  description: string;
  icon: string;
  sortOrder: number;
  isHierarchical: boolean;
  maxLayers: number;
  /** Default true. false = registered (joins/seats/grants resolve it) but hidden from the tenant
   *  layer wizard (getAllDomains filters isActive) — used by a grant-target-only domain an extension brings. */
  isActive?: boolean;
  /** The floor. REQUIRED: the column is NOT NULL with no default, so
   *  every seed row states it and a re-seed rewrites it to the stated value, never to a default. It is
   *  the agent floor wall's input (permissionService.domainFloor), so a wrong value here moves a wall. */
  floor: Floor;
  /** Core GRC domain (true) vs an extension domain (false). Defaults true. */
  isCore?: boolean;
}

export interface LayerSeed {
  domainCode: string;
  level: number;
  code: string;
  singularLabel: string;
  pluralLabel: string;
  headLabel: string;
  description?: string;
  extensionType?: ExtensionType;
  recommendedFor: CompanySize[];
}

export interface TemplateSeed {
  domainCode: string;
  name: string;
  description: string;
  recommendedForSize: CompanySize[];
  recommendedForIndustry: string[];
  layerConfig: Array<{
    level: number;
    code: string;
    singularLabel: string;
    pluralLabel: string;
    headLabel: string;
    extensionType?: ExtensionType;
  }>;
}

export interface DomainCatalogueContribution {
  domains: DomainSeed[];
  layers: LayerSeed[];
  templates?: TemplateSeed[];
}

const domains: DomainSeed[] = [];
const layers: LayerSeed[] = [];
const templates: TemplateSeed[] = [];

/** Register an extension's domains, layers and templates. Registration order is seeding order. */
export function registerDomainCatalogue(contribution: DomainCatalogueContribution): void {
  for (const d of contribution.domains) {
    if (domains.some((x) => x.code === d.code)) throw new Error(`domain ${d.code} is already registered`);
  }
  domains.push(...contribution.domains);
  layers.push(...contribution.layers);
  templates.push(...(contribution.templates ?? []));
}

/** Every registered extension contribution, in registration order. */
export function contributedDomainCatalogue(): { domains: readonly DomainSeed[]; layers: readonly LayerSeed[]; templates: readonly TemplateSeed[] } {
  assertExtensionsLoaded('domain catalogue');
  return { domains, layers, templates };
}
