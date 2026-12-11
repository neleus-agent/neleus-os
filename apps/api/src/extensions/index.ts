/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The extension seam of the API.
 *
 * The core knows nothing about any module or add-on. Whatever is INSTALLED beside it is found at start-up
 * and plugs itself in through this contract; whatever is not installed simply is not there: no route, no
 * cron, no table, no flag.
 *
 * AN EXTENSION is a folder `<root>/<kind>/<name>/api/` with an `index.ts` (or the built `index.js`) whose
 * default export is an `ApiExtension`. `<kind>` is one of EXTENSION_KINDS; `<root>` is the folder that holds
 * `apps/`. The loader imports each one once, in name order, and the extension registers what it brings:
 *   - mountEarly(app) middleware over the whole surface, mounted ahead of the rate limiters
 *   - mountApi(api)   routes under /api, mounted after every core route
 *   - mountApp(app)   routes outside /api, mounted before the 404 handler
 *   - startCrons()    its scheduled jobs, started once the server listens
 *   - module          its entry in the module registry (a module that must be switched on per tenant)
 *   - endpoints       its block in the GET /api index
 *   - apiKeyScopes    the API-key scope rule of each mount it serves (middleware/apiKeyScopeGate.ts); a mount
 *                     it does not declare refuses API keys
 *   - register()      everything else: it calls the register functions the core services export
 *                     (domain events, status gates, audit chains, CORS origins)
 *
 * The core never imports an extension by path. An extension imports the core freely.
 */
import fs from 'node:fs';
import path from 'node:path';
import type { Express, Router } from 'express';
import type * as FloorRegistry from '../../../../packages/shared/floor-registry.mjs';
import type * as ModuleVerify from '../../../../packages/shared/module-verify.cjs';
import type { ModuleManifest } from '../config/moduleRegistry';
import { CORE_API_VERSION, satisfiesCoreApi } from '../plugin-sdk/version';
import { registerApiKeyScopes, type ApiKeyScopeRule } from '../middleware/apiKeyScopeGate';

export interface ApiExtension {
  /** Folder name; unique. */
  name: string;
  /** Present when the extension is a module a tenant switches on (gated by requireModule). */
  module?: ModuleManifest;
  /** Called once, right after the extension is loaded, before anything is mounted. */
  register?(): void;
  mountEarly?(app: Express): void;
  mountApi?(api: Router): void;
  mountApp?(app: Express): void;
  startCrons?(): void;
  endpoints?: Record<string, unknown>;
  /** The API-key scope rule per mount (one path segment, e.g. 'widgets'). Undeclared mounts refuse API keys. */
  apiKeyScopes?: Record<string, ApiKeyScopeRule>;
}

let verifier: typeof ModuleVerify | null = null;

/** The module verifier (packages/shared/module-verify.cjs): the one discovery of installed extensions and the
 *  signed-package check every loader shares. Required from the installation root, like the floor registry. */
export function moduleVerifier(): typeof ModuleVerify {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  verifier ??= require(path.join(extensionRoot(), 'packages', 'shared', 'module-verify.cjs')) as typeof ModuleVerify;
  return verifier;
}

/** The extension kinds: `modules` and `addons`, then any other top-level folder that declares itself an
 *  extension kind by carrying a `.neleus-extension-kind` marker file (sorted). Core names no other kind. */
export function extensionKinds(root: string): string[] {
  return moduleVerifier().extensionKinds(root);
}

const verdicts = new Map<string, ModuleVerify.Verdict[]>();
const trusts = new Map<string, ModuleVerify.Trust>();

/** The trust of the installation at `root` (packages/shared/module-trust.json and the development marker), read ONCE
 *  per process, before any extension is required (extensionVerdicts reads it first). Never read again: an extension
 *  that writes the marker or the trust file while it is imported does not change what this process decided. */
export function bootTrust(root = extensionRoot()): ModuleVerify.Trust {
  const key = path.resolve(root);
  let t = trusts.get(key);
  if (!t) { t = moduleVerifier().readTrust(key); trusts.set(key, t); }
  return t;
}

/** The verifier's verdict on every extension folder under `root`, decided once per process: the API decides what
 *  is installed at boot, and every reader below agrees with the loader because they read the same list. */
function extensionVerdicts(root: string): ModuleVerify.Verdict[] {
  const key = path.resolve(root);
  let list = verdicts.get(key);
  if (!list) { list = moduleVerifier().listExtensions(key, bootTrust(key)); verdicts.set(key, list); }
  return list;
}

/** The extension folders the verifier lets load (signed and intact, or source in a development tree, or a local
 *  extension outside modules/). Every reader of an extension's files starts here, never at the folder tree. */
export function loadableExtensionDirs(root = extensionRoot()): string[] {
  return extensionVerdicts(root).filter((x) => x.load).map((x) => x.dir);
}

/** The extension folders the verifier refused, with the reason: { id: '<kind>/<name>', reason }. */
export function refusedExtensionFolders(root = extensionRoot()): { id: string; reason: string }[] {
  return extensionVerdicts(root).filter((x) => !x.load).map((x) => ({ id: `${x.kind}/${x.name}`, reason: x.reason ?? 'refused' }));
}
const ENTRY_NAMES = ['index.ts', 'index.js'];

/** The folder that holds the extension kinds: the installation root, found by its marker (packages/repo-root),
 *  never by counting `..`, so it holds in source and in the build alike. */
export function extensionRoot(): string {
  let dir = __dirname;
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(path.join(dir, '.neleus-root'))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  throw new Error('could not locate the installation root (no .neleus-root above ' + __dirname + ')');
}

/** The API package folder (the nearest folder above this file with a node_modules). */
export function apiPackageDir(): string {
  let dir = __dirname;
  for (let i = 0; i < 8; i++) {
    if (fs.existsSync(path.join(dir, 'node_modules')) && fs.existsSync(path.join(dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  throw new Error(`could not locate the API package above ${__dirname}`);
}

/** Every installed extension entry file, in a stable order. */
export function findExtensionEntries(root = extensionRoot()): string[] {
  const out: string[] = [];
  for (const dir of loadableExtensionDirs(root)) {
    const entry = ENTRY_NAMES.map((n) => path.join(dir, 'api', n)).find((p) => fs.existsSync(p));
    if (entry) out.push(entry);
  }
  return out.sort();
}

/** A table an installed extension adds to the Node-owned row-level-security ring. */
export interface NodeRingTable {
  name: string;
  /** Its Prisma compound unique keys (the unbatched-write rewrite in lib/prismaFactory.ts needs them). */
  compoundKeys: string[];
  /** sha256 of its canonical policy text (config/envGuard.ts policyCanonical): the boot refuses any other. */
  policyFingerprint: string;
}

/**
 * The tables installed extensions add to the Node-owned RLS ring: each `<kind>/<name>/api/node-ring.json`
 * (`{ "tables": [{ "name", "compoundKeys", "policyFingerprint" }] }`). Read synchronously at import, because the ring is fixed
 * before the first query runs; an extension that is not installed adds nothing. A file that cannot be read
 * as declared is a start-up error, never a silently smaller ring.
 */
export function extensionNodeRingTables(root = extensionRoot()): NodeRingTable[] {
  const out: NodeRingTable[] = [];
  for (const dir of loadableExtensionDirs(root)) {
    const file = path.join(dir, 'api', 'node-ring.json');
    if (!fs.existsSync(file)) continue;
    const tables = (JSON.parse(fs.readFileSync(file, 'utf8')) as { tables?: unknown }).tables;
    if (!Array.isArray(tables)) throw new Error(`${file}: "tables" must be an array`);
    for (const t of tables as Partial<NodeRingTable>[]) {
      if (typeof t?.name !== 'string' || !/^[A-Z][A-Za-z0-9]*$/.test(t.name)) throw new Error(`${file}: a table needs a model name`);
      const keys = t.compoundKeys ?? [];
      if (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string')) throw new Error(`${file}: compoundKeys must be strings`);
      if (typeof t.policyFingerprint !== 'string' || !/^[0-9a-f]{64}$/.test(t.policyFingerprint)) throw new Error(`${file}: ${t.name} needs its policyFingerprint`);
      out.push({ name: t.name, compoundKeys: keys, policyFingerprint: t.policyFingerprint });
    }
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * An extension's source lives outside the API package, so its `import 'express'` would not resolve: module
 * resolution walks UP from the importing file and never reaches apps/api/node_modules. One link per kind
 * folder (`<kind>/node_modules` -> the API's node_modules) fixes that for every runner. The built output
 * needs none (it sits inside the API package). Safe to call repeatedly and from several processes.
 */
export function ensureExtensionLinks(root = extensionRoot()): void {
  const target = path.join(apiPackageDir(), 'node_modules');
  for (const kind of extensionKinds(root)) {
    const kindDir = path.join(root, kind);
    if (!fs.existsSync(kindDir) || kindDir.startsWith(path.dirname(target) + path.sep)) continue;
    const link = path.join(kindDir, 'node_modules');
    if (fs.existsSync(link)) continue;
    try { fs.symlinkSync(target, link, 'junction'); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
  ensureSdkLinks(root);
}

/**
 * Each extension's `api/node_modules/@neleus/plugin-sdk` -> THIS checkout's apps/api/src/plugin-sdk. Resolution
 * finds it before the shared node_modules, so an extension always gets the plugin-sdk (and through it prisma, the RLS
 * context and the registries) of the core that is running, never another checkout's: a node_modules shared between
 * checkouts (a second working copy of the repository) would otherwise hand the extension a second copy of the core whose
 * registries the running core never reads. A link that points elsewhere is replaced; one that cannot be is an error.
 * The target is the plugin-sdk beside THIS file: apps/api/src/plugin-sdk in source (ts-node-dev, vitest), and
 * apps/api/dist/apps/api/src/plugin-sdk when the API runs built (`npm run build` then `node dist/server.js`), so a
 * packaged module's plain-JS entry resolves compiled JS there, never TypeScript plain node cannot load.
 */
export function sdkLinkTarget(): string {
  return path.resolve(__dirname, '..', 'plugin-sdk');
}
export function ensureSdkLinks(root = extensionRoot()): void {
  const target = sdkLinkTarget();
  if (!fs.existsSync(target)) return;
  const want = fs.realpathSync(target);
  const resolved = (p: string): string | null => { try { return fs.realpathSync(p); } catch { return null; } };
  // Loadable folders only: a refused folder gets no link.
  for (const dir of loadableExtensionDirs(root)) {
    if (!fs.existsSync(path.join(dir, 'api'))) continue;
    const scope = path.join(dir, 'api', 'node_modules', '@neleus');
    const link = path.join(scope, 'plugin-sdk');
    if (resolved(link) === want) continue;
    // Unlink a LINK only (never a recursive delete, which could walk into its target), and only one that points
    // elsewhere. A real folder stays and is refused below. A concurrent process may have just made the right link:
    // EEXIST is then re-checked, not treated as failure.
    let isLink = false;
    try { isLink = fs.lstatSync(link).isSymbolicLink(); } catch { /* absent */ }
    if (isLink) { try { fs.unlinkSync(link); } catch { try { fs.rmdirSync(link); } catch { /* raced away */ } } }
    fs.mkdirSync(scope, { recursive: true });
    try { fs.symlinkSync(target, link, 'junction'); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    if (resolved(link) !== want) throw new Error(`${link} does not resolve to this core's plugin-sdk (${want}): remove it`);
  }
}

/**
 * The core API range an extension was built against: `"neleus": { "coreApi": "^1.0.0" }` in its api/package.json
 * (null when it declares none). Checked BEFORE the entry is imported, so an extension built for another core never
 * runs a line. An unreadable package.json or a range in another syntax is a start-up error, never a pass.
 */
export function declaredCoreApi(entry: string): string | null {
  const file = path.join(path.dirname(entry), 'package.json');
  if (!fs.existsSync(file)) return null;
  const range = (JSON.parse(fs.readFileSync(file, 'utf8')) as { neleus?: { coreApi?: unknown } }).neleus?.coreApi;
  if (range === undefined) return null;
  if (typeof range !== 'string') throw new Error(`${file}: neleus.coreApi must be a string`);
  return range;
}

export function assertCoreApi(entry: string, version = CORE_API_VERSION): void {
  const range = declaredCoreApi(entry);
  if (range !== null && !satisfiesCoreApi(range, version)) {
    throw new Error(`${entry} needs core API ${range}; this core provides ${version}`);
  }
}

let loaded: ApiExtension[] | null = null;

/** The verdict on the extension folder that holds `entry` (<root>/<kind>/<name>/...), or null. */
function verdictOf(root: string, entry: string): ModuleVerify.Verdict | null {
  const rel = path.relative(path.resolve(root), path.resolve(entry)).split(path.sep);
  return extensionVerdicts(root).find((x) => x.kind === rel[0] && x.name === rel[1]) ?? null;
}

const refusedAtLoad: { id: string; reason: string }[] = [];
const gatedCodes = new Set<string>();

/**
 * The module codes a licence gates (services/licenceService): every code a SIGNED package registers, unless its
 * signed manifest says `"licenceRequired": false`. A module from source in a development tree and a built-in code
 * (module-verify.cjs BUILT_IN_CODES, the only code a local extension may register) are not licence-gated. Empty until loadExtensions ran.
 */
export function licenceGatedCodes(): ReadonlySet<string> {
  return gatedCodes;
}

/** Why the extension `ext`, loaded from `entry`, may not register its module code, or null when it may: a signed
 *  package registers only the code its signed manifest names, a local extension only a code on the core's allow-list
 *  (packages/shared/module-verify.cjs claimedCodeRefusal, BUILT_IN_CODES; default deny). */
export function moduleClaimRefusal(entry: string, ext: ApiExtension, root = extensionRoot()): string | null {
  if (!ext.module) return null;
  return moduleVerifier().claimedCodeRefusal(bootTrust(root), verdictOf(root, entry), ext.module.code);
}

/** The extensions refused at start-up: folders the verifier refused, then loaded ones refused a module code. */
export function refusedExtensions(): { id: string; reason: string }[] {
  return [...refusedExtensionFolders(), ...refusedAtLoad];
}

/** Check each loaded entry, then register them all: the one install step both loaders share. An extension refused
 *  here is left out (logged, listed by refusedExtensions), never fatal: the core always boots. */
/**
 * Which of the imported entries `mods` may register, by the module-code claim rule, and which module codes a licence
 * gates: { admitted, refused, gated }. Pure apart from reading the verdicts; a refusal is returned, never thrown.
 */
export function admitExtensions(mods: { entry: string; mod: any }[], root = extensionRoot()): { admitted: ApiExtension[]; refused: { id: string; reason: string }[]; gated: string[] } {
  const admitted: ApiExtension[] = [];
  const refused: { id: string; reason: string }[] = [];
  const gated: string[] = [];
  for (const { entry, mod } of mods) {
    const ext: ApiExtension | undefined = mod?.default ?? mod?.extension;
    if (!ext || typeof ext.name !== 'string') throw new Error(`${entry} does not export an extension (default export with a name)`);
    if (admitted.some((x) => x.name === ext.name)) throw new Error(`two installed extensions are named "${ext.name}"`);
    const claim = moduleClaimRefusal(entry, ext, root);
    if (claim) { refused.push({ id: path.relative(root, path.dirname(path.dirname(entry))).split(path.sep).join('/'), reason: claim }); continue; }
    const v = verdictOf(root, entry);
    // A signed package gates the code its signed manifest names: a module's (the claim rule makes it the module's
    // own code) and an add-on's that registers no module but checks its licence in its route (featureEntitled).
    if (v?.signed && typeof v.manifest?.code === 'string' && v.manifest.licenceRequired !== false) gated.push(v.manifest.code);
    admitted.push(ext);
  }
  return { admitted, refused, gated };
}

function installExtensions(mods: { entry: string; mod: any }[], root = extensionRoot()): ApiExtension[] {
  const { admitted: list, refused, gated } = admitExtensions(mods, root);
  refusedAtLoad.push(...refused);
  for (const c of gated) gatedCodes.add(c);
  for (const r of [...refusedExtensionFolders(root), ...refusedAtLoad]) console.warn(`[extensions] REFUSED ${r.id}: ${r.reason}`);
  loaded = list;
  for (const ext of list) {
    ext.register?.();
    registerApiKeyScopes(ext.name, ext.apiKeyScopes);
  }
  floorRegistry().markFloorsLoaded();
  return list;
}

/** Load every installed extension once. Synchronous, so the route table is complete before the server binds. */
export function loadExtensions(): ApiExtension[] {
  if (loaded) return loaded;
  ensureExtensionLinks();
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return installExtensions(findExtensionEntries().map((entry) => { assertCoreApi(entry); return { entry, mod: require(entry) }; }));
}

/**
 * The same load through an importer the caller supplies. The test set-up passes its own dynamic import, so
 * the entries go through the test runner's module graph: a `.ts` entry is transformed, and an extension shares
 * the core module instances its tests import (a native require would load a second copy, or fail on `.ts`).
 */
export async function loadExtensionsWith(importer: (entry: string) => Promise<unknown>): Promise<ApiExtension[]> {
  if (loaded) return loaded;
  ensureExtensionLinks();
  const mods: { entry: string; mod: any }[] = [];
  for (const entry of findExtensionEntries()) { assertCoreApi(entry); mods.push({ entry, mod: await importer(entry) }); }
  return installExtensions(mods);
}

let floors: typeof FloorRegistry | null = null;

/** The floor registry the API, the brain and the scripts share (packages/shared/floor-registry.mjs): the core
 *  floors and the ones installed extensions register. Required from the installation root, so it resolves the
 *  same in source and in the build. */
export function floorRegistry(): typeof FloorRegistry {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  floors ??= require(path.join(extensionRoot(), 'packages', 'shared', 'floor-registry.mjs')) as typeof FloorRegistry;
  return floors;
}

let markedForTest = false;

/** A registry that extensions contribute to is only complete once loadExtensions ran: reading it earlier would
 *  silently drop every contribution. Each such registry calls this before it answers, so an entry point that
 *  forgot loadExtensions() fails loudly instead. */
export function assertExtensionsLoaded(what: string): void {
  if (!loaded && !markedForTest) throw new Error(`${what} was read before loadExtensions(): call loadExtensions() at this entry point first`);
}

/** Unit tests exercise core alone, with no extension installed: they declare that state explicitly. */
export function markExtensionsLoadedForTest(): void {
  markedForTest = true;
  floorRegistry().markFloorsLoaded();
}

/** The extensions already loaded (empty until loadExtensions ran). */
export function installedExtensions(): ApiExtension[] {
  return loaded ?? [];
}

/** True when the named extension is installed and loaded. */
export function hasExtension(name: string): boolean {
  return installedExtensions().some((x) => x.name === name);
}
