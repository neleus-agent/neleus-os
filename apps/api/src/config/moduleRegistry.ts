/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */

/**
 * The module registry.
 *
 * A module is an installed extension that a tenant must switch on before its routes answer
 * (middleware/moduleGateMiddleware). The core ships NO module: this registry is filled at start-up from the
 * extensions that are installed (extensions/index.ts), and stays empty when none is.
 */
import { installedExtensions } from '../extensions';

export interface ModuleManifest {
  code: string;
  routePrefixes: string[];         // API route prefixes gated by this module
  requiredDomains: string[];
  requiredModules: string[];
  /** True when the tenant already holds data of this module (used to switch it on for an existing tenant). */
  inUse?(groupId: string): Promise<boolean>;
}

/** The modules of the installed extensions. Empty when none is installed. */
export function registeredModules(): ModuleManifest[] {
  return installedExtensions().flatMap((x) => (x.module ? [x.module] : []));
}
