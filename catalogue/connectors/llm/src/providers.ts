/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The provider table — every entry is an OpenAI-compatible `/v1/chat/completions` endpoint, so one client
 * (src/client/openai.ts) drives them all; a provider is just a {baseUrl, key, defaultModel} triple.
 *
 * SOVEREIGNTY is policy DATA here: each provider carries a
 * `flag` (🇪🇺 eu · 🇺🇸 us / 🇨🇳 cn = non-EU · local = this machine) and a DESTINATION allow-list.
 * Every row is available by default; which providers to use is the installation's own choice. An
 * installation that wants EU providers only opts in with LLM_PROVIDER_SCOPE=eu, and then only 🇪🇺 and
 * local rows may be reached. That opt-in fails closed: any value other than blank or `all` keeps the
 * EU-only scope, so a misspelt restriction never silently widens. The gate also pins the DESTINATION, not just the flag label: a `flag` is a
 * static claim, but `baseUrl` is env-overridable, so `hostAllowed()` checks the resolved host against the
 * provider's allow-list and the connector refuses egress to an unlisted host — the connector
 * enforces its own per-slug egress control rather than trusting the broker. Chinese-ORIGIN open weights
 * (some NVIDIA-hosted models) are a per-MODEL concern — not a provider-level block.
 */
/** `local` = open weights served on THIS machine: the data never leaves the
 *  box, so it is allowed under both scopes and for every data class, but ONLY while the resolved host is a
 *  loopback address (see LOOPBACK_HOSTS / hostAllowed). The flag is a claim; the loopback pin enforces it. */
export type Flag = "eu" | "us" | "cn" | "local";

/** The only hostnames a `local`-flagged row may resolve to. Not extendable by env, by design: a LAN or
 *  remote "local" server is not local, and `${SLUG}_ALLOWED_HOSTS` is ignored for these rows. */
export const LOOPBACK_HOSTS = Object.freeze(["127.0.0.1", "localhost", "[::1]"]);

/** Is this URL a plain http(s) URL on a loopback hostname (any port)? Unparseable → false (fail closed). */
export function isLoopbackUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return (u.protocol === "http:" || u.protocol === "https:") && LOOPBACK_HOSTS.includes(u.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/**
 * AUTH seam — how the connector obtains a credential for a provider. Only `api-key` is
 * supported. `oauth` / `cli` are not supported: resolveCredential() dispatches on this and refuses them
 * cleanly, with a refusal that names the reason rather than a silent gap.
 */
export type AuthMethod = "api-key" | "oauth" | "cli";

/**
 * DRIVER seam — how the connector SPEAKS to a provider. Only the OpenAI-compatible `openai` driver exists
 * today (one client covers every provider). The driver registry is the extension point for a future
 * native driver, built ONLY when a concrete feature forces one — zero native drivers ship now.
 */
export type DriverKind = "openai";

export interface Provider {
  slug: string;
  label: string;
  baseUrl: string;
  envKey: string;
  flag: Flag;
  /**
   * Where the provider that runs this row is based, in the words Settings shows: "EU", "US", "This machine".
   * A statement of fact about the operator, separate from `flag` (which is the gate's classification). Absent
   * when this table cannot know it (a gateway or endpoint the installation names); Settings then says "Not stated".
   */
  jurisdiction?: string;
  defaultModel: string;
  /** AUTH seam (default "api-key"). See {@link AuthMethod}. */
  auth: AuthMethod;
  /** DRIVER seam (default "openai"). See {@link DriverKind}. */
  driver: DriverKind;
  /**
   * DESTINATION allow-list (lowercased hosts) — the sovereignty gate pins where a request may egress,
   * not just the `flag` label. Computed by providers() from the vetted vendor host of
   * the built-in baseUrl, plus any explicitly-declared extras (`${SLUG}_ALLOWED_HOSTS`, comma-separated,
   * for e.g. a self-hosted EU gateway). A resolved baseUrl whose host is outside this set is refused
   * before any request leaves. Matched by exact host or dotted-suffix (subdomain).
   */
  allowedHosts: string[];
  /** Extra HTTP headers some providers like (OpenRouter attribution). Never carries secrets. */
  extraHeaders?: Record<string, string>;
  /**
   * FREE-ONLY guard: when true, the connector refuses any model id that isn't a $0 variant and filters
   * list_models down to the free set. OpenRouter only, and only when the installation opts in with
   * OPENROUTER_FREE_ONLY=1 (an installation that must never spend its credit). A free model on
   * OpenRouter is identified by the `:free` id suffix.
   */
  freeOnly?: boolean;
}

/** Is this model id a $0 variant for a free-only provider? (OpenRouter marks free models with `:free`.) */
export function isFreeModel(id: string): boolean {
  return /:free$/i.test(id.trim());
}

/** Slug → env prefix, e.g. "openrouter" → "OPENROUTER", "litellm-eu" → "LITELLM_EU" (hyphens become
 *  underscores so multi-word slugs yield valid env var names like LITELLM_EU_BASE_URL). */
export const envPrefix = (slug: string) => slug.toUpperCase().replace(/-/g, "_");

/** The built-in providers. Base URL + default model are overridable per provider via env; the
 *  destination allow-list (allowedHosts) is derived by providers() from each vendor's built-in host. */
const BASE: Record<string, Omit<Provider, "allowedHosts" | "auth" | "driver"> & { auth?: AuthMethod; driver?: DriverKind }> = {
  mistral: {
    slug: "mistral",
    label: "Mistral La Plateforme",
    baseUrl: "https://api.mistral.ai/v1",
    envKey: "MISTRAL_API_KEY",
    flag: "eu",
    jurisdiction: "EU",
    defaultModel: "mistral-large-latest",
  },
  nvidia: {
    slug: "nvidia",
    label: "NVIDIA NIM",
    baseUrl: "https://integrate.api.nvidia.com/v1",
    envKey: "NVIDIA_API_KEY",
    flag: "us",
    jurisdiction: "US",
    defaultModel: "nvidia/llama-3.3-nemotron-super-49b-v1",
  },
  groq: {
    slug: "groq",
    label: "Groq",
    baseUrl: "https://api.groq.com/openai/v1",
    envKey: "GROQ_API_KEY",
    flag: "us",
    jurisdiction: "US",
    // llama-3.3-70b-versatile is a general default; discover the provider's other models with
    // list_models. Pricing and rate limits are the provider's: check them before use.
    defaultModel: "llama-3.3-70b-versatile",
  },
  cerebras: {
    slug: "cerebras",
    label: "Cerebras",
    baseUrl: "https://api.cerebras.ai/v1",
    envKey: "CEREBRAS_API_KEY",
    flag: "us",
    jurisdiction: "US",
    // Override with CEREBRAS_DEFAULT_MODEL; discover live ids via list_models once keyed. Reasoning models
    // need generous max_tokens or they spend the budget thinking and return empty content.
    // Pricing and rate limits are the provider's: check them before use.
    defaultModel: "gemma-4-31b",
  },
  openrouter: {
    slug: "openrouter",
    label: "OpenRouter",
    baseUrl: "https://openrouter.ai/api/v1",
    envKey: "OPENROUTER_API_KEY",
    flag: "us",
    jurisdiction: "US",
    // ⚠️ OpenRouter's :free catalog ROTATES and each free model is heavily rate-limited (429 "Provider
    // returned error" is common; ~50 req/day under 10 credits). Treat OpenRouter as a BREADTH surface —
    // agents should call list_models and pass an explicit model, and expect occasional throttling. The key
    // authenticates + generates fine; the throttling is OpenRouter's free tier, not us. Free ids include
    // NVIDIA Nemotron (e.g. nvidia/nemotron-3-super-120b-a12b:free) — reachable even without a NVIDIA key.
    defaultModel: "meta-llama/llama-3.3-70b-instruct:free",
    // The referer and the app title OpenRouter attributes traffic to are the installation's own choice
    // (OPENROUTER_HTTP_REFERER, OPENROUTER_X_TITLE); neither is sent by default.
    extraHeaders: { ...(process.env.OPENROUTER_HTTP_REFERER?.trim() ? { "HTTP-Referer": process.env.OPENROUTER_HTTP_REFERER.trim() } : {}), ...(process.env.OPENROUTER_X_TITLE?.trim() ? { "X-Title": process.env.OPENROUTER_X_TITLE.trim() } : {}) },
    // The free-only guard (paid models refused, list_models filtered to `:free`) is an installation's opt-in:
    // OPENROUTER_FREE_ONLY=1, resolved in providers(). Off by default: a user's own key drives any model it pays for.
  },
  ovhcloud: {
    slug: "ovhcloud",
    label: "OVHcloud AI Endpoints",
    baseUrl: "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1",
    envKey: "OVHCLOUD_API_KEY",
    flag: "eu",
    jurisdiction: "EU",
    defaultModel: "Meta-Llama-3_3-70B-Instruct",
  },
  moonshot: {
    slug: "moonshot",
    label: "Moonshot AI (Kimi)",
    // International platform (Singapore-operated); .cn is the China endpoint. OpenAI-compatible.
    baseUrl: "https://api.moonshot.ai/v1",
    envKey: "MOONSHOT_API_KEY",
    // 🇨🇳 a China-origin operator outside the EU (see the platform note above) → non-EU.
    // providerAllowed() refuses it under the EU-only scope, and the data-class gate keeps confidential and
    // restricted content away from it. The only EU-eligible Kimi path is self-hosted weights on EU iron.
    flag: "cn",
    jurisdiction: "CN",
    // Override with MOONSHOT_DEFAULT_MODEL; discover live ids via list_models once keyed.
    defaultModel: "kimi-k3",
  },
  gemini: {
    slug: "gemini",
    label: "Google Gemini",
    // Google's OpenAI-compatibility endpoint — the one client drives it, zero special-casing.
    // This is the METERED api-key path (GEMINI_API_KEY); there is no free-OAuth CLI tier.
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
    envKey: "GEMINI_API_KEY",
    // 🇺🇸 US-operated → non-EU (refused under the EU-only scope). Metered (costs money) — no freeOnly
    // guard, so keep an eye on spend. Override the default via GEMINI_DEFAULT_MODEL; list_models once keyed.
    flag: "us",
    jurisdiction: "US",
    defaultModel: "gemini-2.5-flash",
  },

  // ── A self-hosted LiteLLM gateway — two SOVEREIGNTY-PARTITIONED rows over ONE instance ──
  // LiteLLM is itself OpenAI-compatible, so it drops into the seam as ordinary provider rows — no new
  // driver. Two rows, and cross-tier failover stays in OUR loop, because the gateway's own cross-provider
  // failover would route EU→US invisibly to providerAllowed(). So each row maps to a model group whose
  // config only fails over WITHIN its tier. Both rows share one host but carry different virtual keys and
  // model groups. Inert until an installation runs such a gateway: name it with LITELLM_EU_BASE_URL /
  // LITELLM_ALL_BASE_URL and allow its host with the matching _ALLOWED_HOSTS.
  "litellm-eu": {
    slug: "litellm-eu",
    label: "LiteLLM (EU tier, self-hosted)",
    // No built-in gateway: the row is inert until LITELLM_EU_BASE_URL names YOUR gateway and
    // LITELLM_EU_ALLOWED_HOSTS allows its host. A key alone reaches nothing.
    baseUrl: "",
    envKey: "LITELLM_EU_API_KEY",
    // 🇪🇺 EU tier: the LiteLLM config for this virtual key lists ONLY EU providers (e.g. Mistral,
    // OVHcloud) and fails over ONLY among them — so this row is EU-sovereign end to end and allowed in
    // BOTH scopes. Model ids are LiteLLM aliases defined in the config's model_list.
    flag: "eu",
    jurisdiction: "EU",
    // The gateway's own model-group alias; named by the installation (LITELLM_EU_DEFAULT_MODEL).
    defaultModel: "",
  },
  "litellm-all": {
    slug: "litellm-all",
    label: "LiteLLM (all tier, self-hosted)",
    baseUrl: "",
    envKey: "LITELLM_ALL_API_KEY",
    // Wherever the gateway runs, this tier's model group can route to 🇺🇸/🇨🇳 backends — so by DATA
    // DESTINATION it is non-EU: flag "us" keeps it out of the EU-only scope AND makes the data-class gate refuse
    // confidential/restricted content to it. The flag describes where data can LAND, not where
    // the gateway sits. Never route compliance data here.
    flag: "us",
    defaultModel: "",
  },

  // ── Any other OpenAI-compatible endpoint the installation names ──
  // Inert until CUSTOM_BASE_URL names the endpoint, CUSTOM_ALLOWED_HOSTS allows its host and
  // CUSTOM_DEFAULT_MODEL names the model. Where such an endpoint sends the data is not something this table
  // can know, so the row is flagged non-EU: the EU-only scope leaves it out and the data-class gate keeps
  // confidential and restricted content away from it. An EU endpoint the installation vouches for belongs
  // on the litellm-eu row instead, which is EU-flagged and equally inert until named.
  custom: {
    slug: "custom",
    label: "OpenAI-compatible endpoint (named by this installation)",
    baseUrl: "",
    envKey: "CUSTOM_API_KEY",
    flag: "us",
    defaultModel: "",
  },

  // ── Local open weights ──
  // Any OpenAI-compatible server on THIS machine (mlx_lm.server, Ollama, llama.cpp, vLLM). Point it at the
  // live port with LOCAL_BASE_URL; the host stays pinned to loopback whatever that says. Which MODELS may
  // run is not this row's call: sovereignty.ts localModelAllowed() checks the governed manifest
  // (NELEUS_LOCAL_MANIFEST) and refuses everything when there is none. LOCAL_API_KEY is the opt-in switch
  // (local servers accept any value, the vLLM convention); no key → the row is unconfigured.
  local: {
    slug: "local",
    label: "Local open weights (this machine, loopback only)",
    baseUrl: "http://127.0.0.1:8000/v1",
    envKey: "LOCAL_API_KEY",
    flag: "local",
    jurisdiction: "This machine",
    // No built-in default: the model must be named and on the governed list. LOCAL_DEFAULT_MODEL sets one.
    defaultModel: "",
  },
};

/** The host of a URL, lowercased — or "" if it doesn't parse (which the gate treats as not-allowed). */
export function hostOf(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return "";
  }
}

/**
 * The built-in hosts of the 🇪🇺-flagged provider rows — the STATIC EU-sovereign destination set, taken from
 * the PRE-OVERRIDE baseUrls so an env baseUrl override can't move it (same principle as allowedHosts). The
 * data-class gate uses this to pin confidential/restricted egress to a genuinely-EU host, not merely an
 * eu-LABELLED provider whose baseUrl was pointed elsewhere — label ≠ destination, applied to the
 * data-class layer. Excludes litellm-all deliberately: it is flagged "us" (it can route to US backends).
 */
export function euBuiltinHosts(): string[] {
  return Array.from(new Set(
    Object.values(BASE).filter((p) => p.flag === "eu").map((p) => hostOf(p.baseUrl)).filter(Boolean),
  ));
}

/** Resolve the live provider table, applying per-provider env overrides for baseUrl / defaultModel and
 *  computing each provider's destination allow-list (the vetted vendor host + any `${SLUG}_ALLOWED_HOSTS`). */
export function providers(): Record<string, Provider> {
  const out: Record<string, Provider> = {};
  for (const [slug, p] of Object.entries(BASE)) {
    // allowedHosts is pinned to the BUILT-IN (pre-override) vendor host, so an env baseUrl override cannot
    // also move the allow-list — you must declare the new host explicitly via `${SLUG}_ALLOWED_HOSTS`.
    // A `local` row ignores ALLOWED_HOSTS entirely: its destination set is LOOPBACK_HOSTS, full stop.
    const extra = p.flag === "local" ? [] : (process.env[`${envPrefix(slug)}_ALLOWED_HOSTS`] ?? "")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean);
    const allowedHosts = p.flag === "local"
      ? [...LOOPBACK_HOSTS]
      : Array.from(new Set([hostOf(p.baseUrl), ...extra].filter(Boolean)));
    out[slug] = {
      ...p,
      baseUrl: (process.env[`${envPrefix(slug)}_BASE_URL`]?.trim() || p.baseUrl).replace(/\/+$/, ""),
      defaultModel: process.env[`${envPrefix(slug)}_DEFAULT_MODEL`]?.trim() || p.defaultModel,
      allowedHosts,
      auth: p.auth ?? "api-key",
      driver: p.driver ?? "openai",
      ...(slug === "openrouter" && process.env.OPENROUTER_FREE_ONLY?.trim() === "1" ? { freeOnly: true } : {}),
    };
  }
  return out;
}

export const PROVIDER_SLUGS = Object.keys(BASE);

/** The provider scope of this installation, normalized. The two scopes: "all" (every provider row, the
 *  default) and "eu" (EU and local rows only), which the installation opts into with LLM_PROVIDER_SCOPE=eu.
 *  The opt-in FAILS CLOSED: unset or blank, or `all`, is the all-providers scope; any other value (a typo
 *  included) is EU-only, so a restriction the installation meant to set never silently widens. */
export function edition(): "all" | "eu" {
  const e = (process.env.LLM_PROVIDER_SCOPE ?? "").trim().toLowerCase();
  return e === "" || e === "all" ? "all" : "eu";
}

/** Sovereignty gate (flag): under the EU-only scope only 🇪🇺 and `local` (this machine) providers are
 *  allowed; the all-providers scope allows all. A `local` row still has to clear hostAllowed() (loopback). */
export function providerAllowed(p: Provider): boolean {
  return edition() === "all" || p.flag === "eu" || p.flag === "local";
}

/** Sovereignty gate (destination): the resolved baseUrl host must be in the provider's allow-list.
 *  Guards against an env baseUrl override drifting egress to an unvetted host, and
 *  makes the connector enforce its own per-slug egress control. Exact host or dotted-suffix (subdomain). */
export function hostAllowed(p: Provider): boolean {
  // `local`: hostname must be loopback (port is free: each local server picks its own).
  if (p.flag === "local") return isLoopbackUrl(p.baseUrl);
  // Off this machine the endpoint must be https, so the key and the prompts never travel in clear text.
  if (!/^https:/i.test(p.baseUrl) && !isLoopbackUrl(p.baseUrl)) return false;
  const h = hostOf(p.baseUrl);
  return !!h && p.allowedHosts.some((a) => h === a || h.endsWith("." + a));
}

/** Which endpoints a row accepts, in one sentence. Settings says the same when it refuses an endpoint at save. */
export const ENDPOINT_RULE = "Accepted: http on this machine (127.0.0.1, localhost or [::1]), or https for a hosted provider.";

/** Why hostAllowed() refuses this row, in plain words, or null when it allows it. The scheme case has its own
 *  sentence: a host that IS in the allow-list is still refused over plain http, and the list alone cannot say why. */
export function hostRefusal(p: Provider): string | null {
  if (hostAllowed(p)) return null;
  const h = hostOf(p.baseUrl);
  if (p.flag === "local") {
    return `provider "${p.slug}" is the model server on this machine, but its endpoint points at "${h}". It must be on this machine (127.0.0.1, localhost or [::1]).`;
  }
  if (!/^https:/i.test(p.baseUrl) && !isLoopbackUrl(p.baseUrl)) {
    return `provider "${p.slug}" has an endpoint on another machine ("${h}") that is not https, so the key and the prompts would travel unencrypted. ${ENDPOINT_RULE}`;
  }
  return `provider "${p.slug}" resolves to host "${h}", which is not in its allow-list [${p.allowedHosts.join(", ")}]`;
}
