/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Runs once before any test file is collected: an installed extension's tests import packages the API owns,
 * and those resolve through the per-folder link the extension loader keeps (extensions/index.ts).
 */
import { ensureExtensionLinks } from '../extensions';

export default function setup(): void {
  ensureExtensionLinks();
}
