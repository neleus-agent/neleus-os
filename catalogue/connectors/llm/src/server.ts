/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { providers, providerAllowed, hostAllowed, hostRefusal, hostOf, edition, isFreeModel, envPrefix, PROVIDER_SLUGS, type Provider } from "./providers.js";
import { resolveCredential, driverFor } from "./seam.js";
import { LlmError, type OpenAiClient } from "./client/openai.js";
import { runChain, buildChain, parseFallbackEnv, type AttemptResult } from "./failover.js";
import { localModelAllowed } from "./sovereignty.js";
import { DATA_CLASSES, toDataClass, defaultDataClass, effectiveDataClass, dataClassAllowsFlag, hostIsEu, type DataClass } from "./dataclass.js";

function toContent(obj: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(obj, null, 2) }] };
}

function fail(e: unknown) {
  if (e instanceof LlmError) return toContent({ ok: false, error: e.code, message: e.message });
  return toContent({ ok: false, error: "LLM_ERROR", message: String((e as Error)?.message ?? e) });
}

const TIMEOUT_MS = parseInt(process.env.LLM_TIMEOUT_MS ?? "120000", 10) || 120000;

/** Build a live OpenAI-compatible client for a provider, or return a structured reason it can't. */
async function clientFor(p: Provider): Promise<{ client: OpenAiClient; account?: string } | { error: ReturnType<typeof toContent> }> {
  if (!providerAllowed(p)) {
    return { error: toContent({ ok: false, error: "LLM_SOVEREIGNTY", message: `provider "${p.slug}" is non-EU (${p.flag}) and this installation chose the EU-only provider scope (LLM_PROVIDER_SCOPE=${edition()}) — not permitted here. Pick an EU or local provider, or change the scope.` }) };
  }
  // Destination gate: refuse before egress if the resolved baseUrl host isn't in the
  // provider's allow-list — an env baseUrl override can't silently redirect a request to an unvetted host.
  const hostWhy = hostRefusal(p);
  if (hostWhy) {
    return { error: toContent({ ok: false, error: "LLM_EGRESS_BLOCKED", message: `${hostWhy} Refused before egress. To use a new https host (e.g. a self-hosted EU gateway) set ${envPrefix(p.slug)}_ALLOWED_HOSTS.` }) };
  }
  // AUTH seam: resolve a credential per the provider's declared method — refuses the
  // unsupported oauth/cli methods cleanly (LLM_AUTH_UNSUPPORTED) rather than silently.
  const cred = await resolveCredential(p);
  if (!cred.ok) return { error: toContent({ ok: false, error: cred.code, message: cred.message }) };
  // DRIVER seam: build the live client from the registered driver for this provider.
  const makeDriver = driverFor(p.driver);
  if (!makeDriver) return { error: toContent({ ok: false, error: "LLM_NO_DRIVER", message: `provider "${p.slug}" declares driver="${p.driver}", for which no driver is registered.` }) };
  const client = makeDriver({ baseUrl: p.baseUrl, credential: cred.credential, timeoutMs: TIMEOUT_MS, extraHeaders: p.extraHeaders });
  return { client, account: cred.credential.account };
}

export async function createServer(): Promise<McpServer> {
  const server = new McpServer({ name: "mcp-llm", version: "0.1.0" });
  const table = providers();
  const slugEnum = PROVIDER_SLUGS as [string, ...string[]];

  // Boot smoke-alarm: an eu-FLAGGED row whose RESOLVED host isn't EU-sovereign is a misconfig — the
  // data-class gate already refuses EU-only content to it at egress (fail-closed), but warn early so the
  // drift is visible at startup rather than only surfacing as a runtime refusal. Add a genuinely-EU custom
  // host to NELEUS_EU_HOSTS, or fix the baseUrl.
  for (const slug of PROVIDER_SLUGS) {
    const p = table[slug];
    // An empty baseUrl is an unconfigured provider (e.g. a self-hosted gateway not set up): nothing to warn about.
    if (p.flag === "eu" && p.baseUrl && !hostIsEu(hostOf(p.baseUrl))) {
      console.warn(`[mcp-llm] WARN: provider "${slug}" is flagged 🇪🇺 but its resolved host "${hostOf(p.baseUrl)}" is not EU-sovereign — confidential/restricted content will be REFUSED to it. Add it to NELEUS_EU_HOSTS if genuinely EU, or fix the baseUrl.`);
    }
  }

  // Opt-in failover chain: default OFF (empty) unless the operator sets LLM_FALLBACK or a
  // caller passes `fallback` — so failover never introduces surprise egress. Read once at server build.
  const DEFAULT_FALLBACK = parseFallbackEnv(process.env.LLM_FALLBACK);
  // Data-classification floor: the default class when a caller doesn't declare one. A cautious
  // deployment can RAISE the floor (e.g. LLM_DEFAULT_DATA_CLASS=restricted pins everything to EU).
  const DEFAULT_DATA_CLASS = defaultDataClass(process.env.LLM_DEFAULT_DATA_CLASS);

  server.tool(
    "run",
    "Run a text/code generation on a model provider this installation has configured. Pick a `provider` (each row is flagged: 🇪🇺 EU, 🇺🇸 / 🇨🇳 non-EU, 🖥️ local = open weights on this machine, governed list only) and optionally a `model` (defaults to the model configured for that provider). Returns the completion + token usage. Which providers a run may reach depends on the class of its content: by default the brain raises every run to at least the confidential class, and confidential content is sent only to 🇪🇺 and local providers, so a 🇺🇸 / 🇨🇳 provider refuses the run unless the installation lowered that floor (NELEUS_LLM_DATA_CLASS_FLOOR). The EU-only scope (LLM_PROVIDER_SCOPE=eu) allows only 🇪🇺 and local providers for every class. Optional `fallback`: an ordered list of providers to try if the primary fails (rate-limit / capacity / timeout / upstream); each fallback uses ITS OWN default model, the sovereignty gate still applies (refused/unconfigured providers are skipped), and the response reports `served_by` + a `failover_attempts` trail. Use list_providers to see which are configured.",
    {
      provider: z.enum(slugEnum).describe("which provider to run on (the primary)"),
      prompt: z.string().describe("the task/prompt for the model"),
      system: z.string().optional().describe("optional system instruction (role, format, constraints)"),
      model: z.string().optional().describe("model id (optional; applies to the PRIMARY only — fallbacks use their own default; see list_models)"),
      max_tokens: z.number().int().min(1).max(32000).optional().describe("cap on generated tokens (optional)"),
      temperature: z.number().min(0).max(2).optional().describe("sampling temperature 0-2 (optional)"),
      fallback: z.array(z.enum(slugEnum)).optional().describe("ordered provider slugs to try if the primary fails; each uses its own default model, the gate still applies. Defaults to the LLM_FALLBACK env if unset."),
      data_class: z.enum(DATA_CLASSES as [string, ...string[]]).optional().describe("classification of the content: public|internal may use non-EU providers; confidential|restricted go to 🇪🇺 and local providers only (refused to 🇺🇸/🇨🇳 providers even in the all-providers scope). The brain raises a class below the installation's floor to that floor (NELEUS_LLM_DATA_CLASS_FLOOR, else LLM_DEFAULT_DATA_CLASS, else 'confidential'), so declaring public or internal reaches a non-EU provider only where the floor was lowered. A call that does not pass through the brain defaults to LLM_DEFAULT_DATA_CLASS or 'internal'. A detected vault node ID auto-escalates to 'restricted'."),
    },
    async (args) => {
      try {
        const chain = buildChain(args.provider, args.fallback ?? DEFAULT_FALLBACK);
        // Data-class gate: resolve the declared class (or the deployment floor) then apply the
        // content tripwire, which escalates to EU-only if a vault/GRC fingerprint is present.
        const declaredClass = toDataClass(args.data_class) ?? DEFAULT_DATA_CLASS;
        const effClass: DataClass = effectiveDataClass(declaredClass, args.prompt, args.system);
        // One gated attempt against a single provider. Runs through clientFor (providerAllowed +
        // hostAllowed) so EVERY hop passes the sovereignty gate — the failover path never bypasses it.
        const attemptProvider = async (slug: string, isPrimary: boolean): Promise<AttemptResult> => {
          const p = table[slug];
          if (!p) return { ok: false, provider: slug, code: "LLM_UNKNOWN_PROVIDER", message: `unknown provider "${slug}"`, skipped: true };
          // DATA-CLASS gate: classified content must not egress to a non-EU provider, even under
          // the all-providers scope. Skip (not fail) so failover can still reach an EU provider later in the chain.
          if (!dataClassAllowsFlag(effClass, p.flag, hostOf(p.baseUrl))) {
            return { ok: false, provider: slug, code: "LLM_DATA_CLASS_BLOCKED", skipped: true, message: `content classified "${effClass}"${effClass !== declaredClass ? " (auto-escalated from a detected vault/GRC reference)" : ""} must stay on an EU or local provider — "${p.slug}" is ${p.flag} (non-EU), refused before egress. Route to an EU or local provider (${Object.values(providers()).filter((x) => x.flag === "eu" || x.flag === "local").map((x) => x.slug).join(", ")}).` };
          }
          const built = await clientFor(p);
          if ("error" in built) {
            // gate refusal (sovereignty / egress-block) or unconfigured — provider unavailable, skip it.
            const parsed = JSON.parse(built.error.content[0].text) as { error: string; message: string };
            return { ok: false, provider: slug, code: parsed.error, message: parsed.message, skipped: true };
          }
          const model = isPrimary ? args.model?.trim() || p.defaultModel : p.defaultModel;
          // LOCAL allow-list: a `local` row runs only models on the governed list.
          if (p.flag === "local") {
            const ml = localModelAllowed(model);
            if (!ml.ok) return { ok: false, provider: slug, code: "LLM_LOCAL_MODEL_NOT_LISTED", skipped: false, message: ml.reason };
          }
          // FREE-ONLY guard (OpenRouter): never spend the credit balance on a paid model.
          if (p.freeOnly && !isFreeModel(model)) {
            return { ok: false, provider: slug, code: "LLM_PAID_BLOCKED", skipped: false, message: `"${model}" is a PAID model on ${p.slug}, which is restricted to free (\`:free\`) models only — refused to protect the credit balance. Use list_models to see the free ids and pick a :free model id.` };
          }
          try {
            const result = await built.client.chat({ model, prompt: args.prompt, system: args.system, maxTokens: args.max_tokens, temperature: args.temperature });
            return { ok: true, provider: slug, result };
          } catch (e) {
            const code = e instanceof LlmError ? e.code : "LLM_ERROR";
            return { ok: false, provider: slug, code, message: String((e as Error)?.message ?? e), skipped: false };
          }
        };

        const outcome = await runChain(chain, attemptProvider);
        const failedOver = chain.length > 1;
        if (outcome.ok && outcome.served) {
          const p = table[outcome.served.provider];
          const r = outcome.served.result;
          return toContent({
            ok: true, provider: p.slug, flag: p.flag, model: r.model, text: r.text,
            finish_reason: r.finishReason, usage: r.usage, data_class: effClass,
            ...(failedOver ? { served_by: p.slug, failover_attempts: outcome.attempts } : {}),
          });
        }
        return toContent({
          ok: false, error: outcome.error?.code ?? "LLM_ALL_FAILED", message: outcome.error?.message ?? "no provider in the chain could serve the request",
          data_class: effClass,
          ...(failedOver ? { attempts: outcome.attempts } : {}),
        });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "list_models",
    "List the model ids a provider exposes to your key (read-only, no spend). Use it to discover valid `model` values for `run`.",
    { provider: z.enum(slugEnum).describe("which provider to query") },
    async (args) => {
      try {
        const p = table[args.provider];
        const built = await clientFor(p);
        if ("error" in built) return built.error;
        let models = await built.client.listModels();
        // For a free-only provider, only surface the $0 models so agents never pick a paid one.
        if (p.freeOnly) models = models.filter(isFreeModel);
        return toContent({ ok: true, provider: p.slug, free_only: !!p.freeOnly, count: models.length, models });
      } catch (e) {
        return fail(e);
      }
    },
  );

  server.tool(
    "list_providers",
    "List the external LLM providers and their status — which are configured (have a key), their sovereignty flag (🇪🇺 EU, 🇺🇸 / 🇨🇳 non-EU, 🖥️ local), whether they're permitted under this installation's provider scope (all providers by default, EU and local only when it opted into EU-only), and the default model. Read-only, no spend. Start here to see what you can try.",
    {},
    async () => {
      const rows = [];
      for (const slug of PROVIDER_SLUGS) {
        const p = table[slug];
        const cred = await resolveCredential(p);
        rows.push({
          provider: p.slug,
          label: p.label,
          flag: p.flag,
          auth: p.auth,
          driver: p.driver,
          configured: cred.ok,
          key_source: cred.ok ? cred.credential.source ?? null : null,
          allowed_here: providerAllowed(p) && hostAllowed(p),
          flag_allowed: providerAllowed(p),
          host_allowed: hostAllowed(p),
          allowed_hosts: p.allowedHosts,
          default_model: p.defaultModel,
          base_url: p.baseUrl,
        });
      }
      return toContent({ ok: true, provider_scope: edition(), providers: rows });
    },
  );

  return server;
}
