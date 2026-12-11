/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
export interface CatalogueDir { abs: string; rel: string }
export interface PersonaFile { file: string; slug: string; abs: string; rel: string }
export declare const PERSONA_DIRS: string[];
export declare const KNOWLEDGE_ROOTS: string[];
export declare function personaDirs(root: string): CatalogueDir[];
export declare function knowledgeRoots(root: string): CatalogueDir[];
export declare function listPersonas(root: string): PersonaFile[];
export declare function findPersona(root: string, slug: string): PersonaFile | null;
export declare function personaOverlay(root: string, slug: string): CatalogueDir | null;
export declare function mergeFrontmatter<T extends Record<string, unknown>>(base: T, overlay: Record<string, unknown> | null | undefined): T;
export declare function parseFrontmatter(raw: string): { data: Record<string, any>; content: string };
export declare function knowledgeDirsFor(root: string, name: string): CatalogueDir[];
export declare function knowledgeFolderNames(root: string): string[];
export declare function isCataloguePath(rel: string): boolean;
