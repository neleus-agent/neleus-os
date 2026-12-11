/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// What drives the sovereign lane, derived from what this installation configured and from nothing else.
//
// The lane is model agnostic: it drives a model server on this machine (the llm connector's `local` row,
// pinned to loopback and to the governed model list) or a hosted provider the installation holds a key for.
// No model is preselected. The catalogue comes from the connector (drivingCatalogue), every entry of which
// has already cleared the sovereignty gate; the model the lane drives is NELEUS_RUNTIME_MODEL when the
// installation names one, else the model of the one configured row, else nothing, and a turn with nothing
// refuses with the how-to (notConfiguredHowto).
//
// The runtime half lives here too, so the config the gateway boots from, the credentials that cross into it
// and the model the bridge pins all derive from ONE set of gated models: each gated `<slug>/<model>` becomes
// a generic OpenAI-compatible provider entry in the runtime config (no vendor plugin is loaded), and only
// those rows' key variables may cross the process boundary.
import { drivingCatalogue, gateDrivingModel, providers, providerAllowed, hostAllowed, providerConfigured, edition } from '../../catalogue/connectors/llm/dist/sovereignty.js';
import { TIERS, tierModel } from './agent-model-tiers.mjs';

export const NOT_CONFIGURED_HOWTO = 'No model is configured for the brain, so this turn did not run. '
  + 'Open Settings > Brain and either point the brain at a model server on this machine '
  + '(any OpenAI-compatible server: Ollama, llama.cpp, vLLM, LM Studio, mlx_lm.server) and name the model, '
  + 'or add an API key for a model provider and pick its model. '
  + 'Without the desktop app: set NELEUS_RUNTIME_MODEL=<provider>/<model> and that provider\'s key in .env '
  + '(a local server also needs NELEUS_LOCAL_MANIFEST, the governed list of local models).';

/** The provider rows the configured catalogue offers, in catalogue order (each entry already cleared the gate). */
export function configuredLaneRows(catalogue = drivingCatalogue()) {
  return [...new Set(catalogue.map((m) => m.split('/')[0]))];
}

/**
 * The model the sovereign lane drives: the one the installation names; else, when exactly ONE provider row is
 * configured, that row's first model; else ''. With several rows and none named the lane picks none (row order
 * is not a choice the installation made), and the turn refuses with notConfiguredHowto(), which names the rows.
 */
export function sovereignLaneModel() {
  const named = process.env.NELEUS_RUNTIME_MODEL?.trim();
  if (named) return named;
  const catalogue = drivingCatalogue();
  return configuredLaneRows(catalogue).length === 1 ? catalogue[0] : '';
}

/** The refusal for a turn with no lane model: the how-to, or, with several rows configured, which to choose from. */
export function notConfiguredHowto() {
  const rows = configuredLaneRows();
  if (rows.length < 2) return NOT_CONFIGURED_HOWTO;
  return `Several model providers are configured (${rows.join(', ')}) and none is named as the brain's model, `
    + 'so this turn did not run. Open Settings > Brain and pick the model the brain drives, '
    + 'or set NELEUS_RUNTIME_MODEL=<provider>/<model> in .env.';
}

/** Where a provider row's operator is based, as Settings shows it; "Not stated" when the row does not say. */
export function jurisdictionOf(p) {
  return (typeof p?.jurisdiction === 'string' && p.jurisdiction.trim()) || 'Not stated';
}

/**
 * The one sentence Settings shows when a driving provider is saved: where prompts and the records an agent reads
 * go. Plain fact, no advice; the choice is the installation's.
 */
export function destinationNotice(p) {
  if (p?.flag === 'local') return 'Prompts and the records an agent reads will be sent to the model server on this machine.';
  const j = jurisdictionOf(p);
  return `Prompts and the records an agent reads will be sent to ${p?.label || p?.slug || 'the provider'} (${j === 'Not stated' ? 'location not stated' : j}).`;
}

/** The provider behind a `<slug>/<model>` string, for the surfaces that show it. Null when there is no model. */
export function sovereignProviderInfo(model = sovereignLaneModel()) {
  if (!model) return null;
  const slug = model.split('/')[0];
  const p = providers()[slug];
  return { slug, label: p?.label || slug, flag: p?.flag || null, jurisdiction: jurisdictionOf(p), model };
}

/**
 * The provider rows an installation may configure, for Settings. `allowed`: the provider scope admits the row;
 * `named`: the row has no built-in endpoint (the installation must name one). `jurisdiction` and `destination`:
 * where the row's operator is based and the sentence shown when it is saved. Keys never appear here.
 */
export function providerRows() {
  return Object.values(providers()).map((p) => ({
    slug: p.slug, label: p.label, flag: p.flag, jurisdiction: jurisdictionOf(p), destination: destinationNotice(p),
    allowed: providerAllowed(p), configured: providerConfigured(p),
    hostAllowed: hostAllowed(p), baseUrl: p.baseUrl, defaultModel: p.defaultModel,
    named: p.flag !== 'local' && !p.baseUrl,
  }));
}

/** The provider scope in force ('all' unless the installation opted into EU-only with LLM_PROVIDER_SCOPE=eu). */
export const providerScope = () => edition();

// The runtime addresses a model as `<runtime provider id>/<model id>`. Our rows are declared to it under their
// own ids so no built-in provider of the runtime (and none of its plugins) is ever involved in a turn.
export const RUNTIME_PROVIDER_PREFIX = 'neleus-';
export function runtimeModelRef(model) {
  const m = String(model || '');
  const i = m.indexOf('/');
  if (i <= 0) throw new Error(`not a <provider>/<model> string: "${m}"`);
  return `${RUNTIME_PROVIDER_PREFIX}${m.slice(0, i).toLowerCase()}/${m.slice(i + 1)}`;
}

/** Every model the runtime may be asked to drive this boot: the lane model and the sub-turn tier models. */
export function runtimeDrivingModels(laneModel = sovereignLaneModel()) {
  const out = [];
  for (const m of [laneModel, ...TIERS.map((t) => tierModel(t, laneModel))]) if (m && !out.includes(m)) out.push(m);
  return out;
}

/**
 * The runtime's provider entries and the credential variables that may cross into it, for a set of models.
 * A model the sovereignty gate refuses contributes nothing. Each row becomes a generic OpenAI-compatible
 * provider whose key is an ENV REFERENCE (never the value) to the row's own key variable, at the base URL
 * the gate approved (label = destination). A row whose key variable is unset gets no key reference at all,
 * so the gateway's boot never depends on a credential (the turn then fails at the provider, unconfigured).
 */
export function runtimeDrivingProviders(models) {
  const table = providers();
  const out = {};
  const credentialEnv = [];
  for (const model of models || []) {
    const g = gateDrivingModel({ driver: 'neleus', model });
    if (!g.ok || !g.providerSlug) continue;
    const p = table[g.providerSlug];
    if (!p?.baseUrl) continue;
    const id = `${RUNTIME_PROVIDER_PREFIX}${p.slug}`;
    const modelId = g.model.slice(g.model.indexOf('/') + 1);
    const hasKey = !!process.env[p.envKey]?.trim();
    out[id] ??= { baseUrl: p.baseUrl, api: 'openai-completions', ...(hasKey ? { apiKey: { source: 'env', provider: 'default', id: p.envKey } } : {}), models: [] };
    if (!out[id].models.some((x) => x.id === modelId)) out[id].models.push({ id: modelId, name: modelId, input: ['text'] });
    if (hasKey && !credentialEnv.includes(p.envKey)) credentialEnv.push(p.envKey);
  }
  return { providers: out, credentialEnv };
}
