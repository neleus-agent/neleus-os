/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// Builds install hints for ACP runtimes missing local prerequisites.
import {
  normalizeOptionalLowercaseString,
  normalizeOptionalString,
} from "@openclaw/normalization-core/string-coerce";
import type { OpenClawConfig } from "../../../config/types.openclaw.js";

/** Resolves the install command hint shown when the configured ACP backend is missing. */
export function resolveAcpInstallCommandHint(cfg: OpenClawConfig): string {
  const configured = normalizeOptionalString(cfg.acp?.runtime?.installCommand);
  if (configured) {
    return configured;
  }
  const backendId = normalizeOptionalLowercaseString(cfg.acp?.backend) ?? "acpx";
  // Downstream: the acpx backend runs consumer subscription clients and is not offered for install.
  if (backendId === "acpx") {
    return "ACP backend acpx is not supported: it runs a consumer subscription client. Configure a provider with an API key or a local model server.";
  }
  return `Install and enable the plugin that provides ACP backend "${backendId}".`;
}
