/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// Codex runtime plugin auto-install/repair helpers for OpenAI model selections.
//
// Downstream: the Codex app-server runs a consumer subscription client, so its runtime plugin is never
// installed or repaired. These helpers keep their callers' contract and change nothing.
import type {
  RuntimePluginEnsureParams,
  RuntimePluginInstallResult,
  RuntimePluginModelSelectionHelpers,
} from "./runtime-plugin-install.js";

export const CODEX_RUNTIME_PLUGIN_ID = "codex";

export const ensureCodexRuntimePluginForModelSelection = async (
  params: RuntimePluginEnsureParams,
): Promise<RuntimePluginInstallResult> => ({ cfg: params.cfg, required: false, installed: false });

export const repairCodexRuntimePluginInstallForModelSelection: RuntimePluginModelSelectionHelpers["repair"] =
  async () => ({ required: false, changes: [], warnings: [] });
