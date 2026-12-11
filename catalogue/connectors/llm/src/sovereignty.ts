/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Driving-model sovereignty gate — the SINGLE decision surface for "may this model drive a reasoning
 * loop?", as opposed to the per-call offload gate (`dataclass.ts` + `server.ts`) which governs "may this
 * text be sent to that provider?".
 *
 * Why it exists: an agent reasons on the Neleus Runtime with the driving model the installation configured,
 * or on a harness lane an installed extension registers (registerDrivingDriver). Without a shared gate a
 * driving lane becomes a second, ungated egress door: all the sovereignty work in `providers.ts` guards
 * `mcp__llm__run` and nothing else. So both the brain and the runtime import THIS module; neither is
 * allowed a private fork of the predicates (a gate that exists in one place and not the other reads as
 * enforced but cannot fire).
 *
 * Fail-closed by construction: unset driver → `neleus`; unknown driver → refuse; a model outside a
 * driver's pattern → refuse; a driver bound to a connector provider must clear edition() /
 * providerAllowed() / hostAllowed() before a single token moves.
 */
import { readFileSync } from "node:fs";
import { edition, envPrefix, hostAllowed, hostRefusal, providerAllowed, providers, type Provider } from "./providers.js";

// Re-exported so the brain reads the provider table through this entry (the only one built for it)
// rather than a second copy of the table.
export { edition, envPrefix, hostAllowed, providerAllowed, providers, type Provider };

/** A refusal carries a machine code (for audit/tests) and a sentence a human can act on. */
export type DrivingDecision =
  | { ok: true; driver: string; model: string; providerSlug: string | null; providerScope: "all" | "eu" }
  | { ok: false; code: DrivingRefusal; reason: string };

export type DrivingRefusal =
  | "DRIVER_UNKNOWN"
  | "MODEL_MISSING"
  | "MODEL_NOT_ALLOWED_FOR_DRIVER"
  | "PROVIDER_UNKNOWN"
  | "PROVIDER_NOT_SOVEREIGN"
  | "PROVIDER_HOST_NOT_ALLOWED"
  | "LOCAL_MODEL_NOT_LISTED";

export interface DrivingDriver {
  /** Human label for refusal messages. */
  label: string;
  /**
   * The connectors provider row this driver reasons through, or `null` for a harness whose destination is
   * governed by its own vendor contract rather than our provider table (a harness lane an extension
   * registers). `null` does NOT mean ungoverned — it means the model allow-list below is the whole gate.
   */
  providerSlug: string | null;
  /**
   * When true, the provider is not fixed per-driver but read from the `<slug>/` prefix of the model
   * string (the Neleus Runtime addresses models as `mistral/mistral-large-latest`). The prefix is then
   * gated through the SAME `gateDrivingProvider()` predicates as a fixed slug — so a runtime that can
   * technically reach any vendor still cannot drive one this installation's scope does not allow.
   */
  providerFromModel?: boolean;
  /** Models this driver may legitimately drive. A driver that cannot run a model must never be handed it. */
  modelPattern: RegExp;
}

/**
 * The registry of runtimes that may drive a reasoning loop. The core ships one row:
 *
 *  - `neleus` — the vendored Neleus Runtime (OpenClaw fork, vendor/openclaw-runtime), reasoning through a
 *    connectors provider row. It is the default driving lane.
 *
 * An installed extension that brings its own driving harness adds its lane with registerDrivingDriver().
 * A driver name outside this table is a clean refusal, never an unguarded path.
 */
export const DRIVING_DRIVERS: Record<string, DrivingDriver> = {
  neleus: {
    label: "Neleus Runtime",
    // Not fixed: read from the model prefix and gated through the provider predicates. See
    // `providerFromModel` above — the runtime can address many vendors, the gate decides which.
    providerSlug: null,
    providerFromModel: true,
    // `<provider>/<model>` — the runtime's own addressing format. The prefix must be a slug in our
    // provider table, so a typo refuses as PROVIDER_UNKNOWN instead of reaching an unknown vendor. The
    // model part may carry the `:` and `/` that local servers and hosted catalogues use in their ids
    // (`qwen3:8b`, `meta-llama/llama-3.3-70b-instruct`); the prefix alone names the destination.
    modelPattern: /^[a-z0-9][a-z0-9-]*\/[a-z0-9][a-z0-9._:\/-]*$/i,
  },
};

/**
 * The driving lanes this gate knows. NO model is preselected: a lane has a driving model only once the
 * installation names one (NELEUS_RUNTIME_MODEL) or holds a provider key (defaultDrivingModel below).
 */
export const DEFAULT_DRIVING_MODEL: Record<string, string> = { neleus: "" };

/**
 * Add the driving lane of an installed harness extension. The lane must be a new lowercase token (a core
 * lane is never replaced, and a lane is registered once) and carry the pattern of the models it can drive,
 * so a model it cannot run is refused at the door rather than as a vendor error mid-turn. Its provider is
 * `null` unless it reasons through a row of the provider table, in which case that row's predicates apply.
 */
export function registerDrivingDriver(name: string, driver: DrivingDriver): void {
  const n = String(name ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]{0,31}$/.test(n)) throw new Error(`driving lane name "${name}" is not a lowercase token`);
  if (Object.prototype.hasOwnProperty.call(DRIVING_DRIVERS, n)) throw new Error(`driving lane "${n}" is already registered`);
  if (!(driver?.modelPattern instanceof RegExp)) throw new Error(`driving lane "${n}" needs a modelPattern`);
  DRIVING_DRIVERS[n] = {
    label: driver.label || n,
    providerSlug: driver.providerSlug ?? null,
    providerFromModel: driver.providerFromModel,
    modelPattern: driver.modelPattern,
  };
  DEFAULT_DRIVING_MODEL[n] = "";
}

/** Is this provider row configured by the installation: it holds a key and names a base URL. */
export function providerConfigured(p: Provider): boolean {
  return !!p.baseUrl && !!process.env[p.envKey]?.trim();
}

/**
 * The models the governed local list allows for the text role, in list order. Empty when there is no list
 * or it cannot be read: the catalogue only offers what localModelAllowed() would let through.
 */
export function localManifestModels(manifestPath: string | undefined = process.env.NELEUS_LOCAL_MANIFEST): string[] {
  if (!manifestPath) return [];
  try {
    const m = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (m?.schemaVersion !== 1 || !Array.isArray(m.models)) return [];
    return m.models
      .filter((x: { id?: unknown; roles?: unknown; status?: unknown }) => typeof x?.id === "string" && x.id
        && LOCAL_ALLOWED_STATUSES.includes(String(x.status)) && Array.isArray(x.roles) && x.roles.includes("text"))
      .map((x: { id: string }) => x.id);
  } catch {
    return [];
  }
}

/**
 * The sovereign lane's driving catalogue, derived from what the installation configured and nothing else:
 * for each configured provider row, its models as `<slug>/<model>`. The `local` row offers the models on
 * the governed list; a hosted row offers its default model plus any `<SLUG>_MODELS` (comma-separated).
 * Every entry has cleared gateDrivingModel, so a row the scope or the host allow-list refuses offers
 * nothing. The `local` row comes first: it is the one whose data never leaves the machine. No
 * configuration, an empty catalogue.
 */
export function drivingCatalogue(): string[] {
  const table = providers();
  const order = ["local", ...Object.keys(table).filter((s) => s !== "local")];
  const out: string[] = [];
  for (const slug of order) {
    const p = table[slug];
    if (!p || !providerConfigured(p)) continue;
    const ids = slug === "local"
      ? localManifestModels()
      : [p.defaultModel, ...(process.env[`${envPrefix(slug)}_MODELS`] ?? "").split(",")];
    for (const id of ids.map((x) => x.trim()).filter(Boolean)) {
      const m = `${slug}/${id}`;
      if (!out.includes(m) && gateDrivingModel({ driver: "neleus", model: m }).ok) out.push(m);
    }
  }
  return out;
}

/**
 * The driving model of the sovereign lane when nothing names one: the first model of the configured
 * catalogue when exactly one provider row is configured. Nothing configured, or several rows and none
 * named, no model (row order is not a choice; the turn then refuses for want of one).
 */
export function defaultDrivingModel(): string {
  const catalogue = drivingCatalogue();
  return new Set(catalogue.map((m) => m.split("/")[0])).size === 1 ? catalogue[0] : "";
}

/** The configured driving runtime, normalized. FAILS CLOSED:
 *  unset / blank → `neleus`, the MOST sovereign lane (SOVEREIGNTY_RANK in apps/brain/driver-select.mjs ranks
 *  it first). A harness lane an extension registers must be named with NELEUS_BRAIN_DRIVER explicitly.
 *  An unknown value is NOT coerced — it is returned verbatim so the gate can refuse it by name. */
export function drivingDriver(env: NodeJS.ProcessEnv = process.env): string {
  const d = (env.NELEUS_BRAIN_DRIVER ?? "").trim().toLowerCase();
  return d || "neleus";
}

/**
 * Sovereignty check for a driving PROVIDER (the sovereign reasoning lane). Separate export because the
 * runtime needs exactly this check at its own model-selection point, and because it keeps the
 * three predicates reachable and directly testable rather than buried behind a harness short-circuit.
 */
export function gateDrivingProvider(slug: string): DrivingDecision {
  const p = providers()[slug];
  if (!p) {
    return { ok: false, code: "PROVIDER_UNKNOWN", reason: `unknown driving provider "${slug}"` };
  }
  if (!providerAllowed(p)) {
    return {
      ok: false,
      code: "PROVIDER_NOT_SOVEREIGN",
      reason: `provider "${slug}" is flagged ${p.flag} and this installation chose the EU-only provider scope — only 🇪🇺 and local providers may drive a reasoning loop under it`,
    };
  }
  const hostWhy = hostRefusal(p);
  if (hostWhy) {
    return { ok: false, code: "PROVIDER_HOST_NOT_ALLOWED", reason: hostWhy };
  }
  return { ok: true, driver: slug, model: p.defaultModel, providerSlug: slug, providerScope: edition() };
}

/**
 * Local-model allow-list (the governed list first, anything not on it is not allowed). The `local` row's loopback pin decides WHERE; this decides WHICH weights. Without
 * it any file a local server happens to load could drive a turn. The list is a model manifest
 * (schemaVersion 1: models[] with id, roles[], status), generated from a governed list; the core
 * reads only id/roles/status so it never depends on whatever produced the file. Fails closed: no path, an unreadable
 * or malformed file, a model not listed, a status other than PLANNED/ACTIVE, or no `text` role → refused.
 */
export const LOCAL_ALLOWED_STATUSES = Object.freeze(["PLANNED", "ACTIVE"]);
export function localModelAllowed(
  model: string,
  manifestPath: string | undefined = process.env.NELEUS_LOCAL_MANIFEST,
): { ok: true } | { ok: false; code: "LOCAL_MODEL_NOT_LISTED"; reason: string } {
  const no = (reason: string) => ({ ok: false as const, code: "LOCAL_MODEL_NOT_LISTED" as const, reason });
  if (!model) return no("no local model named — a local model must be named and on the governed list");
  if (!manifestPath) return no(`local model "${model}" refused: no governed model list (NELEUS_LOCAL_MANIFEST is unset)`);
  let entries: Array<{ id?: unknown; roles?: unknown; status?: unknown }>;
  try {
    const m = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (m?.schemaVersion !== 1 || !Array.isArray(m.models)) throw new Error("not a schemaVersion 1 manifest");
    entries = m.models;
  } catch (e) {
    return no(`local model "${model}" refused: the governed model list could not be read (${(e as Error).message})`);
  }
  const hit = entries.find((x) => x?.id === model);
  if (!hit) return no(`local model "${model}" is not on the governed model list`);
  if (!LOCAL_ALLOWED_STATUSES.includes(String(hit.status))) return no(`local model "${model}" has status ${String(hit.status)}; only PLANNED or ACTIVE models may run`);
  if (!Array.isArray(hit.roles) || !hit.roles.includes("text")) return no(`local model "${model}" is not listed for the text role`);
  return { ok: true };
}

/**
 * The whole local gate in one call, for any caller that talks to a
 * local server directly: the provider predicates (edition, loopback pin) AND the model allow-list. Returns
 * the resolved baseUrl so the caller sends to exactly the host the gate approved (label = destination).
 */
export function gateLocalModel(
  model: string,
  manifestPath?: string,
): { ok: true; model: string; baseUrl: string } | { ok: false; code: DrivingRefusal; reason: string } {
  const pv = gateDrivingProvider("local");
  if (!pv.ok) return pv;
  const ml = localModelAllowed(model, manifestPath ?? process.env.NELEUS_LOCAL_MANIFEST);
  if (!ml.ok) return ml;
  return { ok: true, model, baseUrl: providers().local!.baseUrl };
}

/**
 * The gate. Call it at the point a reasoning loop's model is chosen, BEFORE any request is built, and
 * refuse the turn on `ok: false` — never fall back to a default model, because a silent fallback is how
 * a misconfigured sovereign deployment ends up quietly reasoning on the wrong continent.
 */
export function gateDrivingModel(input: { driver?: string; model?: string | null }): DrivingDecision {
  const name = (input.driver ?? drivingDriver()).trim().toLowerCase();
  const d = DRIVING_DRIVERS[name];
  if (!d) {
    return {
      ok: false,
      code: "DRIVER_UNKNOWN",
      reason: `unsupported driving runtime "${name}" — supported: ${Object.keys(DRIVING_DRIVERS).join(", ")}.`,
    };
  }
  const model = (input.model ?? "").trim();
  if (!model) {
    return { ok: false, code: "MODEL_MISSING", reason: `no driving model resolved for the ${d.label}` };
  }
  if (!d.modelPattern.test(model)) {
    return {
      ok: false,
      code: "MODEL_NOT_ALLOWED_FOR_DRIVER",
      reason: d.providerFromModel
        ? `the ${d.label} cannot drive "${model}": it addresses a model as <provider>/<model>, where <provider> is a row of the provider table.`
        : `the ${d.label} lane cannot drive "${model}": that model is outside the models this lane can run.`,
    };
  }
  // A driver bound to a connector provider clears the same three predicates the offload lane clears.
  // `providerFromModel` resolves that slug from the model prefix first; either way the predicates run,
  // and the model we return is the one that was ASKED for — never a provider default silently swapped
  // in, because gate-approved-X-but-ran-Y is the label≠destination defect, not a gate.
  const slug = d.providerFromModel ? model.split("/")[0]!.toLowerCase() : d.providerSlug;
  if (slug !== null) {
    const pv = gateDrivingProvider(slug);
    if (!pv.ok) return pv;
    // `local/<id>`: the loopback pin says where, the governed list says which weights.
    if (slug === "local") {
      const ml = localModelAllowed(model.slice(model.indexOf("/") + 1));
      if (!ml.ok) return ml;
    }
  }
  return { ok: true, driver: name, model, providerSlug: slug, providerScope: edition() };
}
