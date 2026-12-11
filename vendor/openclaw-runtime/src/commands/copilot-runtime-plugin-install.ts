/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// GitHub Copilot runtime plugin auto-install/repair helpers for model selections.
//
// The proprietary `@openclaw/copilot` agent-runtime plugin is no longer bundled
// or fetched by this fork. It used to be auto-installed from npm at runtime when
// a `github-copilot/*` model was selected, which would pull proprietary code at
// ship time. That path has been severed.
//
// These helpers are inert no-ops: they never install, enable, or repair anything
// and never reference the external `@openclaw/copilot` package. Callers keep their
// existing contract (config passed through unchanged, no warnings). No GitHub
// Copilot provider ships with the runtime, and the core neither exchanges a
// Copilot token nor sends Copilot IDE headers.
import type {
  RuntimePluginEnsureParams,
  RuntimePluginInstallResult,
  RuntimePluginRepairParams,
} from "./runtime-plugin-install.js";

/** Canonical id of the (removed) Copilot agent runtime plugin. */
export const COPILOT_RUNTIME_PLUGIN_ID = "copilot";

/**
 * No-op: the Copilot runtime plugin auto-install path has been removed to avoid
 * fetching proprietary code at runtime. Returns the config unchanged and reports
 * the runtime plugin as neither required nor installed.
 */
export async function ensureCopilotRuntimePluginForModelSelection(
  params: RuntimePluginEnsureParams,
): Promise<RuntimePluginInstallResult> {
  return {
    cfg: params.cfg,
    required: false,
    installed: false,
  };
}

/**
 * No-op: never repairs or installs the Copilot runtime plugin. Returns no
 * changes and no warnings so `models set` / `models auth` are unaffected.
 */
export async function repairCopilotRuntimePluginInstallForModelSelection(
  _params: RuntimePluginRepairParams,
): Promise<{ required: boolean; changes: string[]; warnings: string[] }> {
  return { required: false, changes: [], warnings: [] };
}
