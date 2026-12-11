/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 * Written for Neleus; not part of upstream OpenClaw.
 */
/**
 * NELEUS — production wiring of the default-deny wall into the plugin
 * registry on every real boot (the matched pair to the boot invariant).
 *
 * The deny wall is registered from core against the host's REAL plugin API
 * (`createApi` -> `api.on` -> `registerTypedHook`), not shipped as a disk-discovered
 * bundled plugin, so the wall is a guaranteed part of boot. This installs the wall;
 * the boot invariant (`assertBeforeToolCallHookInstalled()`, called by loader.ts)
 * fail-closes if it is ever absent.
 *
 * The registration path: push a bundled record, build the api via the registry's own
 * `createApi`, then `registerNeleusDenyPolicy(api)`.
 */
import { registerNeleusDenyPolicy } from "./neleus-deny-policy.js";
import type { PluginRecord, PluginRegistry } from "./plugins/registry-types.js";
import type { OpenClawPluginApi } from "./plugins/types.js";

const NELEUS_DENY_POLICY_ID = "neleus-deny-policy";

/**
 * The registry's `createApi`, structurally typed to the two things this caller needs:
 * a bundled record and the resolved config. Matches the loader's own destructured
 * `createApi` (in loader.ts) without coupling to the full registry factory type.
 */
type CreateApiFn = (
  record: PluginRecord,
  params: { config: OpenClawPluginApi["config"] },
) => OpenClawPluginApi;

/** A field-complete synthetic bundled record for the core-owned deny wall. */
function neleusDenyPolicyRecord(): PluginRecord {
  return {
    id: NELEUS_DENY_POLICY_ID,
    name: "Neleus Deny Policy",
    description:
      "Core-owned default-deny before_tool_call wall + context-checkpoint gate + subagent meter.",
    source: `bundled:${NELEUS_DENY_POLICY_ID}`,
    rootDir: `bundled/${NELEUS_DENY_POLICY_ID}`,
    origin: "bundled",
    enabled: true,
    explicitlyEnabled: true,
    activated: true,
    activationSource: "explicit",
    status: "loaded",
    toolNames: [],
    hookNames: ["before_tool_call", "subagent_ended"],
    channelIds: [],
    cliBackendIds: [],
    providerIds: [],
    embeddingProviderIds: [],
    speechProviderIds: [],
    realtimeTranscriptionProviderIds: [],
    realtimeVoiceProviderIds: [],
    mediaUnderstandingProviderIds: [],
    transcriptSourceProviderIds: [],
    imageGenerationProviderIds: [],
    videoGenerationProviderIds: [],
    musicGenerationProviderIds: [],
    webFetchProviderIds: [],
    webSearchProviderIds: [],
    migrationProviderIds: [],
    memoryEmbeddingProviderIds: [],
    agentHarnessIds: [],
    cliCommands: [],
    services: [],
    gatewayDiscoveryServiceIds: [],
    commands: [],
    httpRoutes: 0,
    hookCount: 2,
    configSchema: false,
  };
}

/**
 * Register the deny wall into `registry` via the host's real plugin API. Call once,
 * after the plugin load loop and before the registry is cached/activated, so both the
 * fresh-load and cached-reuse boot paths carry the hook and the boot invariant passes.
 * Idempotent: skips if a record with this id is already present (defensive against a
 * double-load of the same registry).
 */
export function installNeleusDenyPolicy(
  registry: PluginRegistry,
  createApi: CreateApiFn,
  config: OpenClawPluginApi["config"],
): void {
  if (registry.plugins.some((p) => p.id === NELEUS_DENY_POLICY_ID)) {
    return;
  }
  const record = neleusDenyPolicyRecord();
  registry.plugins.push(record);
  const api = createApi(record, { config });
  registerNeleusDenyPolicy(api);
}
