/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Data-classification egress tripwire — a DATA-scoped sovereignty control that complements
 * the provider-scope gate. The scope gate asks "is this provider allowed in this install?"; this asks
 * "may THIS content reach this provider?". It matters most under the all-providers scope, where the scope gate allows 🇺🇸/🇨🇳
 * providers — without this, GRC/vault content could legally flow to a non-EU model. So classified content
 * is refused to any non-EU provider REGARDLESS of scope.
 *
 * Two layers, honestly scoped:
 *  1. PRIMARY — the caller declares `data_class`. `confidential`/`restricted` are EU-only. This is the
 *     load-bearing control: the brain knows the provenance of what it offloads; the connector enforces it.
 *  2. BACKSTOP tripwire — if the text carries a HIGH-CONFIDENCE vault fingerprint (a vault record id of the
 *     form <TENANT>-<DOMAIN>-<7 digits>), escalate to `restricted` even if the caller under-declared. This catches the
 *     obvious "forgot to tag a vault reference" leak. It does NOT claim to detect arbitrary sensitive
 *     prose — that is the caller's classification duty; the tripwire is a narrow, low-false-positive net.
 */
import { OMNITREX_ID } from "../../../../packages/shared/vault-id.mjs";
import { euBuiltinHosts, isLoopbackUrl, type Flag } from "./providers.js";

export type DataClass = "public" | "internal" | "confidential" | "restricted";
export const DATA_CLASSES: DataClass[] = ["public", "internal", "confidential", "restricted"];

/** Classes that must NEVER egress to a non-EU provider, under any scope. */
const EU_ONLY: ReadonlySet<DataClass> = new Set<DataClass>(["confidential", "restricted"]);

/**
 * High-confidence vault fingerprint: a vault record id (<TENANT>-<DOMAIN>-<number>), matched with the ONE shared
 * id pattern (packages/shared/vault-id.mjs), so a domain code of any length escalates, exactly as the vault routes it.
 * Unanchored here, to find an id inside text, and case-INSENSITIVE: a lower-cased reference must escalate too, or it is
 * a trivial evasion of the backstop. A false match only keeps content on EU or local rows, the safe direction.
 */
const VAULT_ID = new RegExp(`\\b${OMNITREX_ID.source.replace(/^\^|\$$/g, "")}\\b`, "i");

/** Normalize an arbitrary string to a DataClass, or null if unrecognized. */
export function toDataClass(raw: string | undefined): DataClass | null {
  const v = (raw ?? "").trim().toLowerCase();
  return (DATA_CLASSES as string[]).includes(v) ? (v as DataClass) : null;
}

/** The default class floor, from LLM_DEFAULT_DATA_CLASS — a deployment can raise it. Falls back to internal. */
export function defaultDataClass(env: string | undefined): DataClass {
  return toDataClass(env) ?? "internal";
}

/** Escalate the declared class to `restricted` if any text carries a high-confidence vault/GRC marker. */
export function effectiveDataClass(declared: DataClass, ...texts: (string | undefined)[]): DataClass {
  if (EU_ONLY.has(declared)) return declared; // already EU-only — nothing to escalate
  const blob = texts.filter(Boolean).join("\n");
  return VAULT_ID.test(blob) ? "restricted" : declared;
}

/**
 * The curated EU-SOVEREIGN host allowlist: the built-in 🇪🇺 rows' hosts + an explicit NELEUS_EU_HOSTS env
 * (comma-separated) for a self-hosted EU gateway on a custom domain. Deliberately SEPARATE from
 * `${SLUG}_ALLOWED_HOSTS` — declaring a host *reachable* must not silently declare it *EU-sovereign*; that
 * is a distinct, deliberate operator act (the double-declaration cost, by design).
 */
export function euHostAllowlist(env: string | undefined = process.env.NELEUS_EU_HOSTS): string[] {
  const extra = (env ?? "").split(",").map((h) => h.trim().toLowerCase()).filter(Boolean);
  return Array.from(new Set([...euBuiltinHosts(), ...extra]));
}

/** Is this resolved host EU-sovereign? Exact host or dotted-suffix (subdomain), matching hostAllowed(). */
export function hostIsEu(host: string, allow: string[] = euHostAllowlist()): boolean {
  const h = (host ?? "").toLowerCase();
  return !!h && allow.some((a) => h === a || h.endsWith("." + a));
}

/**
 * May content of this class egress to this provider? EU-only classes (confidential/restricted) require BOTH
 * an `eu` flag AND a genuinely-EU RESOLVED HOST: an eu-LABELLED row whose baseUrl was overridden to
 * a non-EU host is refused for EU-only content even though hostAllowed() may permit the request. The
 * `flag === "eu"` term is still required so an EU-HOSTED-but-US-routing gateway (litellm-all: flag "us",
 * host litellm.example.eu) stays refused — the flag describes where data may LAND, the host where it egresses.
 */
export function dataClassAllowsFlag(cls: DataClass, flag: Flag, host: string): boolean {
  if (!EU_ONLY.has(cls)) return true;      // public/internal — any destination
  if (flag === "local") return isLoopbackUrl(`http://${host}/`); // this machine: every class, loopback only
  if (flag !== "eu") return false;         // non-EU-flagged (us/cn) — refused regardless of host
  return hostIsEu(host);                   // eu-flagged — only if the RESOLVED host is genuinely EU
}

/** Is this class one that pins content to EU providers? (for messaging / observability) */
export function isEuOnlyClass(cls: DataClass): boolean {
  return EU_ONLY.has(cls);
}
