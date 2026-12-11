/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// Fetches Gemini provider usage windows.
// NELEUS: neutralised. This runtime makes no call for the quota of a Gemini CLI / Code Assist subscription
// sign-in. The export keeps its signature and returns an unavailable snapshot without touching the network.
import { buildUsageErrorSnapshot } from "./provider-usage.fetch.shared.js";
import { PROVIDER_LABELS } from "./provider-usage.shared.js";
import type { ProviderUsageSnapshot, UsageProviderId } from "./provider-usage.types.js";

export async function fetchGeminiUsage(
  _token: string,
  _timeoutMs: number,
  _fetchFn: typeof fetch,
  provider: UsageProviderId,
): Promise<ProviderUsageSnapshot> {
  return buildUsageErrorSnapshot(
    provider,
    `${PROVIDER_LABELS[provider]} usage is not available in this runtime`,
  );
}
