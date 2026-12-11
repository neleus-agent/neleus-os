/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// Fetches Claude provider usage windows.
// NELEUS: neutralized. This runtime makes no call to a Claude subscription usage endpoint.
// The export keeps its signature and returns an unavailable snapshot without touching
// the network.
import { buildUsageErrorSnapshot } from "./provider-usage.fetch.shared.js";
import { PROVIDER_LABELS } from "./provider-usage.shared.js";
import type { ProviderUsageSnapshot } from "./provider-usage.types.js";

export async function fetchClaudeUsage(
  _token: string,
  _timeoutMs: number,
  _fetchFn: typeof fetch,
): Promise<ProviderUsageSnapshot> {
  return buildUsageErrorSnapshot(
    "anthropic",
    `${PROVIDER_LABELS.anthropic} usage is not available in this runtime`,
  );
}
