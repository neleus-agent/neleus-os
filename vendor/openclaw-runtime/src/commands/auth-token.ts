/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// Public command-level barrel for provider setup-token validation helpers.
// NELEUS: ANTHROPIC_SETUP_TOKEN_PREFIX is not exported — the sovereign runtime ships no
// Anthropic auth surface; the validator remains (always refusing) so callers compile.
export { validateAnthropicSetupToken } from "../plugins/provider-auth-token.js";
