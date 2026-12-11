/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// Crestodian planner backends choose safe local model runners available on this host.
import type { OpenClawConfig } from "../config/types.openclaw.js";
import type { CrestodianOverview } from "./overview.js";

/**
 * Local planner backend selection for Crestodian assistant mode.
 *
 * Downstream: no local planner is offered. The Claude Code CLI and the Codex app-server run a consumer
 * subscription client, which this runtime does not drive; Crestodian uses its deterministic commands.
 */
type CrestodianLocalPlannerBackend = {
  kind: string;
  label: string;
  runner: "cli" | "embedded";
  provider: string;
  model: string;
  buildConfig: (workspaceDir: string) => OpenClawConfig;
};

/** Select local assistant planner backends available for the current overview: none downstream. */
export function selectCrestodianLocalPlannerBackends(
  _overview: CrestodianOverview,
): CrestodianLocalPlannerBackend[] {
  return [];
}
