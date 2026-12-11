/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// Resolves provider auth tokens from plugin-owned auth configuration.
import { normalizeProviderId } from "@openclaw/model-catalog-core/provider-id";
import { normalizeLowercaseStringOrEmpty } from "@openclaw/normalization-core/string-coerce";

const DEFAULT_TOKEN_PROFILE_NAME = "default";

function normalizeTokenProfileName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) {
    return DEFAULT_TOKEN_PROFILE_NAME;
  }
  const slug = normalizeLowercaseStringOrEmpty(trimmed)
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || DEFAULT_TOKEN_PROFILE_NAME;
}

/** @deprecated Provider-owned setup helper; do not use from third-party plugins. */
export function buildTokenProfileId(params: { provider: string; name: string }): string {
  const provider = normalizeProviderId(params.provider);
  const name = normalizeTokenProfileName(params.name);
  return `${provider}:${name}`;
}

// NELEUS: the Anthropic setup-token flow is not supported in the sovereign
// runtime — the anthropic bundled plugin is excluded from the build, and the token-prefix
// constant is an auth directive this distribution does not ship. The validator keeps its
// signature so the shared paste-token command path compiles, and fails every token.
/** @deprecated Anthropic provider-owned setup helper; do not use from third-party plugins. */
export function validateAnthropicSetupToken(_raw: string): string | undefined {
  return "Anthropic setup-tokens are not supported in this runtime";
}
