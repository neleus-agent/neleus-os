/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node extension fields an installed extension declares deprecated. The core declares none: an extension
 * registers its list from its register(), and a write to such a field is announced on the response's
 * X-Deprecated-Fields header (routes/nodes/extensions.ts). With nothing registered, no header is ever set.
 */

const deprecated = new Set<string>();

/** Register deprecated fields, each as its extension model (e.g. 'nodeVendorInfo') and field name. */
export function registerDeprecatedFields(fields: ReadonlyArray<{ extensionModel: string; field: string }>): void {
  for (const f of fields) deprecated.add(`${f.extensionModel}.${f.field}`);
}

/** The X-Deprecated-Fields header value for a set of written fields, or null when none is deprecated. */
export function buildDeprecatedHeader(extensionModel: string, writtenFields: string[]): string | null {
  const hit = writtenFields.filter((f) => deprecated.has(`${extensionModel}.${f}`));
  return hit.length > 0 ? hit.join(', ') : null;
}
