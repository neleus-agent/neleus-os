/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The extension seam of the brain.
 *
 * The core brain knows its own connectors (the vault write and read connectors, delegation, the model
 * connector) and nothing else. Whatever is INSTALLED beside it is found at start-up and plugs itself in through
 * this contract; whatever is not installed is simply not there: no connector, no grant, no policy, no tool.
 *
 * AN EXTENSION is a folder `<root>/<kind>/<name>/brain/` with an `index.mjs` whose default export is
 * `{ name, register(api) }`. `<kind>` is one of EXTENSION_KINDS; `<root>` is the folder that holds `apps/`.
 * Each one is imported once, in a stable order, and `register` receives the functions below. An extension
 * never imports this file (it is still loading while they register); it uses only what `register` is handed.
 *
 *   api.connector(name, { floor, spec, estateBound })
 *                                          a stdio connector. `spec(ctx)` returns its spawn config, or null
 *                                          when its key or build is absent. `floor` is business|private|both.
 *                                          `estateBound`: it answers from the installation's own tenant with no
 *                                          per-call session, so it is refused on a turn in another tenant.
 *   api.grant(agent, tools)                connector tools an agent holds, by registry name.
 *   api.policy({ match, decide })          the broker's decision for the tools it matches. Without one, a
 *                                          connector's tools meet the broker's default-deny.
 *   api.tools({ names, build })            in-process tools on the brain's own server; `names` are also
 *                                          vault-write tools (a delegated specialist may not call them).
 *   api.harness(load, { lane, label, modelPattern, defaultModel, models, ctxLimits })
 *                                          a driving harness other than the sovereign lane. `load(env, ctx)`
 *                                          returns it, or null when this installation may not use it. `ctx` is
 *                                          { root, connectorServers(connectorCtx) }: the connectors registered
 *                                          above, for a harness that wires connectors into its own turns (core
 *                                          builds no connector config; the sovereign lane spawns its own). A
 *                                          harness is neutral to core: `{ runTurn(spec) }`, where runTurn
 *                                          takes the turn spec server.mjs
 *                                          builds and returns `{ events, interrupt }` (the spec and the event
 *                                          shapes are listed where the turn calls it). Its prompt preset, its
 *                                          tool-server wrapping and its stream format stay in the extension. The
 *                                          second argument is its lane name, the name the app shows for the
 *                                          lane (`label`, default: the lane name) and the models it can drive.
 *                                          With a `modelPattern` (RegExp) the lane is added to the driving
 *                                          gate (registerDrivingDriver), so a model outside it is refused at
 *                                          the door; without one the gate does not know the lane.
 *   api.egressHosts(hosts)                 hosts added to the default web-egress allow-list.
 *   api.rosterDir(rel)                     another folder (relative to `<root>`) the agent sync also writes the
 *                                          roster to, for a harness that reads its subagents from there. Core's
 *                                          own roster folder is ROSTER_DIR.
 *   api.denyPaths({ needles, patterns })   workspace paths the broker's read/write denylist also refuses:
 *                                          `needles` are substrings of the workspace-relative path, `patterns`
 *                                          are RegExps tested against it (lowercase, forward slashes).
 *   api.floor({ code, sensitivity, legacy })
 *                                          a floor beyond the core's GRC and PERSONAL
 *                                          (packages/shared/floor-registry.mjs). The registry is marked loaded
 *                                          once every extension has registered; it refuses a read before that.
 *   api.route({ prefix, load })            a family of internal HTTP routes on the brain's own server, under
 *                                          `prefix` (`/internal/<name>/`). `load({ ROOT, env, varDir, log })` runs once at boot and
 *                                          returns `{ handle(subpath, body), start?() }`, or null when this
 *                                          installation does not enable it. The brain checks its gate token
 *                                          (X-Neleus-Gate-Token) on every POST under `prefix` BEFORE `handle`
 *                                          sees it, and writes the token file the route's caller reads; the
 *                                          extension opens no port and gets no authority of its own. `handle`
 *                                          returns `{ status, body }`. A core route always wins over one.
 *
 * Everything that depends on the environment is decided inside those callbacks, never while registering:
 * the brain reads its .env after this module has loaded.
 *
 * NELEUS_EXTENSION_ROOT points the discovery at another folder (tests: a folder with none is a core-only brain).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { registerConnectorFloor } from '../../packages/shared/install-mode.mjs';
import { registerFloor, markFloorsLoaded } from '../../packages/shared/floor-registry.mjs';
import { registerDrivingDriver } from '../../catalogue/connectors/llm/dist/sovereignty.js';
import moduleVerify from '../../packages/shared/module-verify.cjs';

/** The extension kinds (packages/shared/module-verify.cjs, the one discovery every loader shares). */
export const extensionKinds = (root) => moduleVerify.extensionKinds(root);

const connectors = new Map();   // name -> { floor, spec, owner }
const grants = new Map();       // agent name -> string[]
const policies = [];            // { match(tool), decide(ctx), owner }
const toolSets = [];            // { names: string[], build(ctx) -> tool[], owner }
const harnesses = [];           // { load(env), owner }
const egress = [];              // string[]
const denyNeedles = [];         // string[] (lowercase)
const denyPatterns = [];        // RegExp[]
const routes = [];              // { prefix, load(ctx), owner }
const rosterDirs = [];          // string[] (relative to the root)
const loaded = [];              // extension names
const refused = [];             // { id: '<kind>/<name>', reason }

/** Every brain extension entry file the verifier lets load (signed and intact, source in a development tree, or a
 *  local extension outside modules/), in a stable order. A refused folder is never imported. */
export function findBrainExtensions(root) {
  const out = [];
  for (const x of moduleVerify.loadableExtensions(root)) {
    const entry = path.join(x.dir, 'brain', 'index.mjs');
    if (fs.existsSync(entry)) out.push(entry);
  }
  return out.sort();
}

function apiFor(owner, root) {
  return {
    root,
    connector(name, { floor = 'both', spec, estateBound = false }) {
      if (connectors.has(name)) throw new Error(`connector "${name}" is registered twice (${connectors.get(name).owner}, ${owner})`);
      if (typeof spec !== 'function') throw new Error(`connector "${name}" (${owner}) needs a spec function`);
      connectors.set(name, { floor, spec, owner, estateBound });
      registerConnectorFloor(name, floor);
    },
    grant(agent, tools) { grants.set(agent, [...(grants.get(agent) ?? []), ...tools]); },
    policy({ match, decide }) {
      const test = typeof match === 'string' ? (t) => t.startsWith(match) : Array.isArray(match) ? (t) => match.some((p) => t.startsWith(p)) : match;
      policies.push({ match: test, decide, owner });
    },
    tools({ names, build }) { toolSets.push({ names: [...names], build, owner }); },
    harness(load, info = {}) {
      if (info.lane && info.modelPattern) registerDrivingDriver(info.lane, { label: info.label || info.lane, providerSlug: null, modelPattern: info.modelPattern });
      harnesses.push({ load, owner, info });
    },
    rosterDir(rel) {
      const r = String(rel ?? '').trim().replace(/\\/g, '/');
      if (!r || path.isAbsolute(r) || r.split('/').includes('..')) throw new Error(`rosterDir "${rel}" (${owner}) must be a relative folder inside the root`);
      if (!rosterDirs.includes(r)) rosterDirs.push(r);
    },
    egressHosts(hosts) { egress.push(...hosts.map((h) => String(h).trim().toLowerCase()).filter(Boolean)); },
    denyPaths({ needles = [], patterns = [] }) {
      denyNeedles.push(...needles.map((n) => String(n).trim().toLowerCase()).filter(Boolean));
      for (const re of patterns) {
        if (!(re instanceof RegExp)) throw new Error(`denyPaths pattern (${owner}) must be a RegExp`);
        denyPatterns.push(re);
      }
    },
    floor({ code, sensitivity, legacy }) { registerFloor({ code, sensitivity, legacy }); },
    route({ prefix, load }) {
      if (typeof prefix !== 'string' || !/^\/internal\/[a-z0-9-]+\/$/.test(prefix)) throw new Error(`route prefix "${prefix}" (${owner}) must be /internal/<name>/`);
      if (typeof load !== 'function') throw new Error(`route ${prefix} (${owner}) needs a load function`);
      const taken = routes.find((r) => prefix.startsWith(r.prefix) || r.prefix.startsWith(prefix));
      if (taken) throw new Error(`route ${prefix} (${owner}) overlaps ${taken.prefix} (${taken.owner})`);
      routes.push({ prefix, load, owner });
    },
  };
}

async function load() {
  // NELEUS_EXTENSION_ROOT moves the tree judged, its trust file and dev marker included, so it is honoured only when
  // this brain's own core is a development tree (tests); in a Client install it is ignored.
  const core = repoRoot();
  const root = process.env.NELEUS_EXTENSION_ROOT && fs.existsSync(path.join(core, moduleVerify.DEV_MARKER)) ? path.resolve(process.env.NELEUS_EXTENSION_ROOT) : core;
  for (const x of moduleVerify.refusedExtensions(root)) {
    if (!fs.existsSync(path.join(x.dir, 'brain', 'index.mjs'))) continue;
    refused.push({ id: `${x.kind}/${x.name}`, reason: x.reason });
    console.error(`[neleus-brain] extension ${x.kind}/${x.name} REFUSED: ${x.reason}`);
  }
  for (const entry of findBrainExtensions(root)) {
    const mod = await import(pathToFileURL(entry).href);
    const ext = mod?.default;
    if (!ext || typeof ext.name !== 'string' || typeof ext.register !== 'function') throw new Error(`${entry} does not export a brain extension ({ name, register })`);
    if (loaded.includes(ext.name)) throw new Error(`two installed brain extensions are named "${ext.name}"`);
    ext.register(apiFor(ext.name, root));
    loaded.push(ext.name);
  }
  markFloorsLoaded();
  return loaded;
}

/** The names of the installed brain extensions. Loaded once, when this module is first imported. */
export const brainExtensions = await load();

/** The brain extensions the verifier refused: [{ id, reason }]. */
export function refusedBrainExtensions() {
  return [...refused];
}

/** The lane id an installed harness registers (its own name for it), or null: core spells no harness lane. */
export const HARNESS_LANE = harnesses.find((h) => h.info.lane)?.info.lane ?? null;

/** The spawn configs of the extension connectors that are available right now: { name: spec }. */
export function extensionConnectorServers(ctx) {
  const out = {};
  for (const [name, c] of connectors) {
    const spec = c.spec(ctx);
    if (spec) out[name] = spec;
  }
  return out;
}

/** Tool-name prefixes of the extension connectors that are estate-bound. */
export function extensionEstateBoundPrefixes() {
  return [...connectors].filter(([, c]) => c.estateBound).map(([name]) => `mcp__${name}__`);
}

/** The connector tools an extension grants `agent`, in registration order. */
export function extensionGrants(agent) {
  return grants.get(agent) ?? [];
}

/** The policy an extension registered for `tool`, or null. */
export function extensionPolicyFor(tool) {
  return policies.find((p) => p.match(tool)) ?? null;
}

/** Tool names (mcp__neleus__*) of the in-process tools extensions contribute. */
export function extensionToolNames() {
  return toolSets.flatMap((s) => s.names.map((n) => `mcp__neleus__${n}`));
}

/** Build the in-process tools extensions contribute, for one turn. */
export function buildExtensionTools(ctx) {
  return toolSets.flatMap((s) => s.build(ctx));
}

/**
 * The driving harness an extension offers for this environment, or null. Its load is handed the root and the
 * registered connectors, so an extension never imports this file. With none installed, or none allowed,
 * the brain has the sovereign lane only.
 */
export async function loadExtensionHarness(env = process.env) {
  for (const h of harnesses) {
    const sdk = await h.load(env, { root: repoRoot(), connectorServers: extensionConnectorServers });
    if (sdk) return sdk;
  }
  return null;
}

/** What the registered harnesses declare: [{ lane, defaultModel, models, ctxLimits }]. Static; loads nothing. */
export function extensionHarnessInfo() {
  return harnesses.map((h) => ({ lane: h.info.lane ?? null, label: h.info.label ?? null, defaultModel: h.info.defaultModel ?? null, models: h.info.models ?? [], ctxLimits: h.info.ctxLimits ?? {} }));
}

/** The core roster folder (relative to the root): the agent sync writes the enabled roster here, the brain reads it. */
export const ROSTER_DIR = '.neleus/agents';

/** Every folder the agent sync writes the roster to: core's own, then any an extension asked for. */
export function extensionRosterDirs() { return [ROSTER_DIR, ...rosterDirs.filter((d) => d !== ROSTER_DIR)]; }

/** Hosts extensions add to the default web-egress allow-list. */
export function extensionEgressHosts() {
  return [...egress];
}

/** Extra deny entries for the broker's path denylist: { needles: string[], patterns: RegExp[] }. */
export function extensionDenyPaths() {
  return { needles: denyNeedles, patterns: denyPatterns };
}

/**
 * Load the internal routes extensions registered: [{ prefix, handle, owner }] for each one this installation
 * enables. Called once at boot, after .env. A route whose load throws is logged and left out; it never stops
 * the brain from booting.
 */
export async function loadExtensionRoutes(ctx) {
  const out = [];
  for (const r of routes) {
    try {
      const h = await r.load(ctx);
      if (!h) continue;
      if (typeof h.handle !== 'function') throw new Error('load returned no handle function');
      h.start?.();
      out.push({ prefix: r.prefix, handle: h.handle, owner: r.owner });
    } catch (e) { console.error(`[neleus-brain] extension route ${r.prefix} (${r.owner}) NOT loaded:`, e?.message || e); }
  }
  return out;
}
