/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The module verifier: the ONE place that discovers installed extensions and decides which of them may load.
 *
 * Every surface that runs or applies extension code asks this file, never the folder tree: the API loader
 * (apps/api/src/extensions), the brain (apps/brain/extensions.mjs), the desktop main process and preload
 * (apps/desktop/main/extensions.cjs), the vault island build (tools/build-omnivault.mjs) and the setup steps that
 * apply an extension's SQL (tools/setup/extension-schema.mjs, tools/setup/neleus-setup.mjs). A folder this file
 * refuses is invisible to all of them, so no surface can be the forgotten one.
 * Connector import: unbundled, through analytics-read-catalogue.mjs; CommonJS on purpose (packages/shared/README.md).
 *
 * A SIGNED PACKAGE is an extension folder with
 *   manifest.json   { schema: 1, name, version, code?, coreApi?, files: { "<path>": "<sha256 hex>" } }
 *                   `name` is the folder name; `code` is the module code the package may register (if any);
 *                   `files` lists EVERY file in the folder (forward slashes, relative), except manifest.json,
 *                   manifest.sig and anything under a folder named node_modules (the loaders' own links).
 *   manifest.sig    { kid, alg: "Ed25519", sig: "<base64>" }: an Ed25519 signature over the exact bytes of
 *                   manifest.json by the release key `kid`.
 * It verifies when the key is in the trust file, the signature holds, every listed file has its hash, and no
 * file is on disk that the manifest does not list (an added index.ts beside a signed index.js is a tamper).
 *
 * THE TRUST FILE is `<root>/packages/shared/module-trust.json` of the installation being loaded:
 *   { schema: 1, release: [{ kid, x }], feed?: [{ kid, x }], licence: [{ kid, x }], licenceRetired?: [{ kid, x }],
 *     floors?: { "<package name>": "x.y.z" }, revoked?: [{ kid, x } | "<kid>", ...] }
 * It names no module code. Which codes need a signed package is decided by the core's own allow-list (BUILT_IN_CODES
 * below): default deny.
 * `release` and `feed` are the two halves of the release key family, each under its own key id: a `release` key signs
 * module packages only and a `feed` key signs content feeds only (packages/shared/content-feed.cjs), so a feed key can
 * never pass as a package signature and a package key can never sign a feed.
 * `x` is the raw Ed25519 public key, base64url (the JWK `x`). Only public keys live here: the private keys are
 * generated and held offline by the publisher and never exist in a checkout. A missing or
 * unreadable trust file means no key, so nothing outside the allow-list can register: the narrowest posture.
 * `floors` is the rollback floor: a signed package of that name whose version is below its floor is refused, so an
 * old, validly signed package with a known hole cannot be put back. `revoked` lists key ids that are never trusted
 * again, for packages and for licence tokens alike, even while the same kid is still listed as a key (revocation
 * wins); a { kid, x } entry also keeps that KEY revoked under any other kid. Keys are compared in canonical form (one
 * key, one kid, one list). Both travel with a core update, like the keys themselves. A malformed floor or revoked
 * entry, or any unknown field, makes the whole file unreadable (no key trusted), never a silently weaker check.
 * `licenceRetired` holds licence keys that are VERIFY-ONLY: a planned rotation moves an old licence kid there instead
 * of deleting it, so a token it signed still verifies, but grants at most `readonly` (view, export, security
 * installs, as the Module EULA sets out) and nothing new is ever signed with it (the issuance tool signs only with a key in
 * `licence`). A retired key is still subject to `revoked`, and one key may sit in only one list.
 *
 * THE POLICY, per extension folder `<root>/<kind>/<name>`:
 *   - it carries manifest.sig                       -> it must verify, in every tree and every kind; else refused.
 *   - unsigned, in a development tree               -> loads as source (the development checkout, its CI).
 *   - unsigned, under modules/, elsewhere           -> refused: a module is only ever a signed package.
 *   - unsigned, any other kind, elsewhere           -> loads as a LOCAL extension (the customer's own), which
 *                                                      may register only a code on the core's allow-list
 *                                                      (BUILT_IN_CODES, claimedCodeRefusal).
 *     A claim refusal is decided after the API imports the extension, so it stops its REGISTRATION only (no routes,
 *     no module, no crons); its SQL, roles and ring tables, being the customer's own, are read as for any local one.
 * A development tree is one whose root carries the `.neleus-dev-tree` marker. A release admits root files
 * by name only, so the marker never reaches a customer.
 *
 * What this does NOT defend (each a local-writer case, the same as editing the core):
 *   - an attacker who can write the installation can edit this file or the trust file
 * (the core is source; the licence terms and the absence of module code carry that case);
 *   - creating .neleus-dev-tree is equivalent to editing the core: a development convenience, not a control;
 *   - a file swapped between this check and the require, bundle or psql that follows (TOCTOU);
 *   - refusal is at discovery: a loaded extension can still require a refused folder's files by path;
 *   - a linked kind folder (modules/ as a junction) is followed; a linked extension folder is refused.
 * Inside a package node_modules is refused (a package bundles its dependencies), except the loaders' own
 * api/node_modules/@neleus/plugin-sdk link, checked by real path. Every loaded extension, local or signed, runs in
 * process with core privilege: claimedCodeRefusal labels the module registry entry only; it is a contract boundary,
 * not a sandbox. NELEUS_EXTENSION_ROOT (tests) moves the tree judged, trust file included, so the brain honours it
 * only when its own core is a development tree. A signature has no expiry: the levers are the rollback floor, the
 * revocation list and key rotation (a new kid), all in the trust file (the publisher's key ceremony runbook).
 * A signed package's `version` must be x.y.z.
 *
 * RETAINED MODULES. `neleus module remove` (tools/setup/module-cli.mjs) never drops a module's tables: it keeps the
 * module's schema fragment and its role clamp under var/modules/<key>/ (retainedModules below), so the composer
 * keeps the models and migrations and setup keeps the clamp. That folder is written by the CLI from a verified
 * package; writing it by hand is the same local-writer case as editing the core.
 * Entitlement (the licence keys) is judged by the API's licence service, not here.
 *
 * CJS on purpose: the desktop main process and preload are CommonJS; ES modules import it by default import.
 * Pure node (fs, path, crypto), synchronous, so the API can decide before its route table is built.
 */
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const DEV_MARKER = '.neleus-dev-tree';
const KIND_MARKER = '.neleus-extension-kind';
const TRUST_FILE = path.join('packages', 'shared', 'module-trust.json');
const MANIFEST = 'manifest.json';
const SIGNATURE = 'manifest.sig';
const MAX_MANIFEST_BYTES = 1024 * 1024;

/** The extension kinds: `modules` and `addons`, then any other top-level folder that declares itself an
 *  extension kind by carrying a `.neleus-extension-kind` marker file (sorted). Core names no other kind. */
function extensionKinds(root) {
  // Compared without case and de-duplicated by real path: on a case-insensitive disk `Modules` with a marker is the
  // same folder as modules/, and must not be listed twice (once as modules/, once as a local kind).
  const real = (p) => { try { return fs.realpathSync.native(p).toLowerCase(); } catch { return null; } };
  const seen = new Set(['modules', 'addons'].map((k) => real(path.join(root, k))).filter(Boolean));
  const extra = fs.readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !['modules', 'addons'].includes(d.name.toLowerCase()) && fs.existsSync(path.join(root, d.name, KIND_MARKER)))
    .map((d) => d.name)
    .sort()
    .filter((k) => { const r = real(path.join(root, k)); if (!r || seen.has(r)) return false; seen.add(r); return true; });
  return ['modules', 'addons', ...extra];
}

/** The canonical spelling of an Ed25519 public key `x` (base64url has slack: padding, unused low bits). */
const canonicalX = (x) => crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' }).export({ format: 'jwk' }).x;

/** kid -> KeyObject for one key list. Keys are compared in canonical form: one key may not appear under two kids, and
 *  a key that is revoked (by its kid or by its key) is never trusted, under any kid. */
function keyMap(list, what, revoked, seenX) {
  const out = new Map();
  for (const k of Array.isArray(list) ? list : []) {
    if (typeof k?.kid !== 'string' || !k.kid || typeof k.x !== 'string') throw new Error(`a ${what} key needs a kid and x`);
    if (out.has(k.kid) || seenX.has(k.kid)) throw new Error(`key id ${k.kid} is listed twice`);
    const key = crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: k.x }, format: 'jwk' });
    const x = key.export({ format: 'jwk' }).x;
    if (seenX.has(x)) throw new Error(`${what} key ${k.kid} is the same key as ${seenX.get(x)} (one key, one kid, one list)`);
    seenX.set(x, k.kid); seenX.set(k.kid, k.kid);
    if (!revoked.kids.has(k.kid) && !revoked.xs.has(x)) out.set(k.kid, key); // revocation wins over a listing
  }
  return out;
}

const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
/** -1, 0 or 1 for two x.y.z versions (numeric per part). Throws on anything else. */
function compareVersions(a, b) {
  const pa = String(a).match(SEMVER);
  const pb = String(b).match(SEMVER);
  if (!pa || !pb) throw new Error(`not an x.y.z version: ${pa ? b : a}`);
  for (let i = 1; i <= 3; i++) { const d = Number(pa[i]) - Number(pb[i]); if (d) return d < 0 ? -1 : 1; }
  return 0;
}

/** The rollback floors { name: x.y.z } as a Map; the revoked kids as a Set. Malformed -> throws. */
function floorMap(floors) {
  if (floors === undefined) return new Map();
  if (!floors || typeof floors !== 'object' || Array.isArray(floors)) throw new Error('floors must be an object of package name -> x.y.z');
  for (const [n, v] of Object.entries(floors)) if (!n || typeof v !== 'string' || !SEMVER.test(v)) throw new Error(`floor of ${n} must be x.y.z`);
  return new Map(Object.entries(floors));
}
/** The revocation list: entries are a kid, or { kid, x } (preferred: the key itself stays revoked under any new kid).
 *  Returns { kids: Set, xs: Set (canonical) }. */
function revokedSet(revoked) {
  const out = { kids: new Set(), xs: new Set() };
  if (revoked === undefined) return out;
  if (!Array.isArray(revoked)) throw new Error('revoked must be a list');
  for (const r of revoked) {
    if (typeof r === 'string' && r) { out.kids.add(r); continue; }
    if (typeof r?.kid !== 'string' || !r.kid || typeof r.x !== 'string') throw new Error('a revoked entry is a key id or { kid, x }');
    out.kids.add(r.kid); out.xs.add(canonicalX(r.x));
  }
  return out;
}
const TRUST_KEYS = new Set(['schema', 'about', 'release', 'feed', 'licence', 'licenceRetired', 'floors', 'revoked']);

/**
 * THE ALLOW-LIST: the module and service codes this core builds in, i.e. the codes the core itself and the free
 * add-ons it ships register. Default deny: every other code may be registered only by a package whose manifest names
 * it and whose signature verifies against a release key in the trust file (and its licence is still judged, see
 * apps/api/src/services/licenceService.ts). An unsigned extension outside a development tree may register only a
 * code on this list. Neither the core nor any free add-on registers a module code today, so the list is empty; a
 * free extension that comes to register one is added here, in a core release.
 */
const BUILT_IN_CODES = Object.freeze(new Set([]));

/** Is `code` one this core builds in (the allow-list above)? */
function isBuiltInCode(code) { return BUILT_IN_CODES.has(code); }

/** What the installation at `root` trusts: { devTree, release, feed, licence, licenceRetired, floors, revoked, error }.
 *  `release`, `feed`, `licence` and `licenceRetired` map kid -> public KeyObject (a revoked kid is never in them);
 *  `floors` maps package name -> minimum x.y.z; `revoked` is a Set of kids. */
function readTrust(root) {
  const devTree = fs.existsSync(path.join(root, DEV_MARKER));
  try {
    const t = JSON.parse(fs.readFileSync(path.join(root, TRUST_FILE), 'utf8'));
    if (t?.schema !== 1) throw new Error('schema must be 1');
    // A misspelt field ("revoke") would silently do nothing: refuse any field this file does not have.
    const unknown = Object.keys(t).filter((k) => !TRUST_KEYS.has(k));
    if (unknown.length) throw new Error(`unknown field ${unknown.join(', ')}`);
    const revoked = revokedSet(t.revoked);
    const floors = floorMap(t.floors);
    // A release key never signs a licence and a licence key never signs a package: one key (compared in canonical
    // form) or one kid in both lists, or twice in one, refuses the whole file (no key trusted).
    const seenX = new Map();
    const release = keyMap(t.release, 'release', revoked, seenX);
    if (t.feed !== undefined && !Array.isArray(t.feed)) throw new Error('feed must be a list of { kid, x }');
    const feed = keyMap(t.feed, 'feed', revoked, seenX);
    const licence = keyMap(t.licence, 'licence', revoked, seenX);
    if (t.licenceRetired !== undefined && !Array.isArray(t.licenceRetired)) throw new Error('licenceRetired must be a list of { kid, x }');
    const licenceRetired = keyMap(t.licenceRetired, 'retired licence', revoked, seenX);
    return { devTree, release, feed, licence, licenceRetired, floors, revoked: revoked.kids, revokedKeys: revoked.xs, error: null };
  } catch (e) {
    return { devTree, release: new Map(), feed: new Map(), licence: new Map(), licenceRetired: new Map(), floors: new Map(), revoked: new Set(), revokedKeys: new Set(), error: `${TRUST_FILE}: ${e.message}` };
  }
}

const sha256 = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * Every file of a package folder, as forward-slash relative paths. A signed package is plain files: a link is an
 * error, and so is any node_modules folder (Node and esbuild resolve a bare import there BEFORE anything outside the
 * package, so an unhashed one would run unsigned code). The one exception is the link the loaders make themselves,
 * api/node_modules/@neleus/plugin-sdk, holding nothing else and resolving to this core's plugin-sdk (`sdkDir`).
 */
function packageFiles(dir, sdkDir) {
  const out = [];
  const real = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
  const sdkLinkOnly = (nm) => {
    const top = fs.readdirSync(nm);
    if (top.length !== 1 || top[0] !== '@neleus') return false;
    const scope = path.join(nm, '@neleus');
    if (fs.lstatSync(scope).isSymbolicLink() || fs.readdirSync(scope).join() !== 'plugin-sdk') return false;
    const link = path.join(scope, 'plugin-sdk');
    const target = real(link);
    // The plugin-sdk of the core in source (apps/api/src/plugin-sdk) or as built (apps/api/dist/.../plugin-sdk).
    return fs.lstatSync(link).isSymbolicLink() && target !== null && [].concat(sdkDir || []).some((d) => real(d) === target);
  };
  const walk = (rel) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.name.toLowerCase() === 'node_modules') {
        if (r === 'api/node_modules' && !fs.lstatSync(path.join(dir, r)).isSymbolicLink() && sdkLinkOnly(path.join(dir, r))) continue;
        throw new Error(`${r} (a package carries no node_modules but the loaders' own plugin-sdk link)`);
      }
      const st = fs.lstatSync(path.join(dir, r));
      if (st.isSymbolicLink()) throw new Error(`${r} is a link`);
      if (st.isDirectory()) walk(r);
      else if (st.isFile()) out.push(r);
      else throw new Error(`${r} is not a plain file`);
    }
  };
  walk('');
  return out.filter((f) => f !== MANIFEST && f !== SIGNATURE).sort();
}

/** A manifest path: relative, forward slashes, no empty, `.` or `..` segment, no character Windows treats specially. */
const safePath = (rel) => rel.split('/').every((s) => s && s !== '.' && s !== '..' && !/[\\:*?"<>|\0]/.test(s));

/**
 * Verify the signed package in `dir` against the release keys `keys` (kid -> KeyObject). `sdkDir` is this core's
 * plugin-sdk folder (or a list: source and built), the only target an api/node_modules/@neleus/plugin-sdk link may
 * have. `rules` = { floors, revoked } from readTrust: a revoked kid and a version below the floor are refused.
 * Returns { ok: true, manifest } or { ok: false, reason }. Never throws for a bad package.
 */
function verifyModulePackage(dir, keys, sdkDir, rules = {}) {
  const fail = (reason) => ({ ok: false, reason });
  try {
    const mFile = path.join(dir, MANIFEST);
    const sFile = path.join(dir, SIGNATURE);
    if (!fs.existsSync(mFile) || !fs.existsSync(sFile)) return fail('unsigned: manifest.json and manifest.sig are both required');
    if (fs.statSync(mFile).size > MAX_MANIFEST_BYTES) return fail('manifest.json is too large');
    const bytes = fs.readFileSync(mFile);
    let sig;
    try { sig = JSON.parse(fs.readFileSync(sFile, 'utf8')); } catch { return fail('manifest.sig is not valid JSON'); }
    if (sig?.alg !== 'Ed25519' || typeof sig.kid !== 'string' || typeof sig.sig !== 'string') return fail('manifest.sig needs kid, alg Ed25519 and sig');
    if (rules.revoked?.has(sig.kid)) return fail(`signed by revoked key "${sig.kid}"`);
    const key = keys.get(sig.kid);
    if (!key) return fail(`signed by unknown key "${sig.kid}"`);
    if (!crypto.verify(null, bytes, key, Buffer.from(sig.sig, 'base64'))) return fail('signature does not match manifest.json');
    let manifest;
    try { manifest = JSON.parse(bytes.toString('utf8')); } catch { return fail('manifest.json is not valid JSON'); }
    if (manifest?.schema !== 1) return fail('manifest schema must be 1');
    if (manifest.name !== path.basename(dir)) return fail(`manifest names "${manifest.name}", the folder is "${path.basename(dir)}"`);
    if (typeof manifest.version !== 'string' || !SEMVER.test(manifest.version)) return fail('manifest version must be x.y.z');
    const floor = rules.floors?.get(manifest.name);
    if (floor && compareVersions(manifest.version, floor) < 0) return fail(`version ${manifest.version} is below the rollback floor ${floor} for ${manifest.name}`);
    if (manifest.code !== undefined && (typeof manifest.code !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(manifest.code))) return fail('manifest code is malformed');
    const files = manifest.files;
    if (!files || typeof files !== 'object' || Array.isArray(files)) return fail('manifest files must be an object');
    for (const [rel, hash] of Object.entries(files)) {
      if (!safePath(rel) || rel === MANIFEST || rel === SIGNATURE || rel.split('/').includes('node_modules')) return fail(`manifest lists an unsafe path "${rel}"`);
      if (typeof hash !== 'string' || !/^[0-9a-f]{64}$/.test(hash)) return fail(`manifest hash of ${rel} is malformed`);
    }
    let onDisk;
    try { onDisk = packageFiles(dir, sdkDir); } catch (e) { return fail(`package holds ${e.message}`); }
    const listed = new Set(Object.keys(files));
    const extra = onDisk.find((f) => !listed.has(f));
    if (extra) return fail(`${extra} is not in the manifest`);
    const disk = new Set(onDisk);
    for (const [rel, hash] of Object.entries(files)) {
      if (!disk.has(rel)) return fail(`${rel} is missing`);
      if (sha256(path.join(dir, ...rel.split('/'))) !== hash) return fail(`${rel} does not match its hash`);
    }
    return { ok: true, manifest };
  } catch (e) {
    return fail(`could not be verified: ${e.message}`);
  }
}

/** The core's plugin-sdk folders a package's plugin-sdk link may point at: in source, and as built
 *  (apps/api/scripts/write-dist-entry.mjs mirrors the tree under apps/api/dist). */
function sdkDirs(root) {
  return [path.join(root, 'apps', 'api', 'src', 'plugin-sdk'), path.join(root, 'apps', 'api', 'dist', 'apps', 'api', 'src', 'plugin-sdk')];
}

/**
 * The verdict on one extension folder: { kind, name, dir, load, signed, manifest, reason }. `load` false means
 * refused; `reason` then says why. `signed` true means a verified package (its `manifest` is the signed one).
 */
function judgeExtension(root, kind, name, trust = readTrust(root)) {
  const dir = path.join(root, kind, name);
  const base = { kind, name, dir, load: false, signed: false, manifest: null, reason: null };
  // manifest.sig is the claim: a folder that carries one is a signed package and must verify. A manifest.json alone
  // (a local add-on may have one of its own) is not a claim; under modules/ it is still an unsigned module.
  if (fs.existsSync(path.join(dir, SIGNATURE))) {
    const v = verifyModulePackage(dir, trust.release, sdkDirs(root), trust);
    return v.ok ? { ...base, load: true, signed: true, manifest: v.manifest } : { ...base, reason: v.reason };
  }
  if (trust.devTree) return { ...base, load: true };
  if (kind === 'modules') return { ...base, reason: 'unsigned: a module must be a signed package' };
  return { ...base, load: true };
}

/** Every extension folder of the installation at `root`, judged, in kind order (extensionKinds) and by name within a
 *  kind, the order the loaders always used. Read fresh on every call (a loader that asks twice may cache), against
 *  `trust` when given (a loader passes the trust it read once, before it required any extension). */
function listExtensions(root, trust) {
  const key = path.resolve(root);
  trust ??= readTrust(key);
  const list = [];
  for (const kind of extensionKinds(key)) {
    const kindDir = path.join(key, kind);
    if (!fs.existsSync(kindDir)) continue;
    for (const d of fs.readdirSync(kindDir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (d.name === 'node_modules') continue;
      // A linked extension folder is refused BY NAME, never skipped: it would otherwise vanish without a trace.
      if (d.isSymbolicLink()) { list.push({ kind, name: d.name, dir: path.join(kindDir, d.name), load: false, signed: false, manifest: null, reason: 'the extension folder is a link' }); continue; }
      if (!d.isDirectory()) continue;
      list.push(judgeExtension(key, kind, d.name, trust));
    }
  }
  return list;
}

/** The folders that may load. */
function loadableExtensions(root) { return listExtensions(root).filter((x) => x.load); }

/** The folders refused, each with its reason. */
function refusedExtensions(root) { return listExtensions(root).filter((x) => !x.load); }

/**
 * Why a loaded extension may NOT register module code `code`, or null when it may. A signed package registers only
 * the code its signed manifest names; an unsigned one in a development tree registers anything; an unsigned one
 * elsewhere (a local extension) registers only a code on the core's allow-list (BUILT_IN_CODES): default deny.
 * `trust` is the trust the loader read ONCE, before it required any extension: this never reads it again, so an
 * extension that writes the development marker (or the trust file) while it is imported changes nothing here.
 */
function claimedCodeRefusal(trust, verdict, code) {
  if (!verdict) return `module ${code} comes from no installed extension folder`;
  if (verdict.signed) return verdict.manifest.code === code ? null : `the signed package ${verdict.kind}/${verdict.name} may register module ${verdict.manifest.code ?? '(none)'}, not ${code}`;
  if (trust?.devTree === true) return null;
  if (isBuiltInCode(code)) return null;
  return `${verdict.kind}/${verdict.name} is a local extension and may not register module code ${code}: a code the core does not build in comes only from a signed package`;
}

const RETAINED_DIR = path.join('var', 'modules');
const RETAINED_RECORD = 'removed.json';

/**
 * The modules removed from the installation at `root` whose data was kept: [{ key, name, code, version, dir,
 * schemaDir, roleFile }], one per var/modules/<key>/ that holds removed.json { name, code?, version } (written by
 * `neleus module remove`). `schemaDir` is the kept api/prisma copy (null when the module had no schema), `roleFile`
 * the kept db/roles/neleus_app.sql clamp (null when none). A module installed again under the same name is not
 * retained: its own package then brings the schema. Sorted by key.
 */
function retainedModules(root) {
  const base = path.join(root, RETAINED_DIR);
  if (!fs.existsSync(base)) return [];
  const installed = new Set(loadableExtensions(root).map((x) => x.name));
  const out = [];
  for (const d of fs.readdirSync(base, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    if (!d.isDirectory() || d.name.startsWith('.')) continue;
    const dir = path.join(base, d.name);
    let rec;
    try { rec = JSON.parse(fs.readFileSync(path.join(dir, RETAINED_RECORD), 'utf8')); } catch { continue; }
    if (typeof rec?.name !== 'string' || installed.has(rec.name)) continue;
    const schemaDir = path.join(dir, 'schema');
    const roleFile = path.join(dir, 'roles', 'neleus_app.sql');
    out.push({ key: d.name, name: rec.name, code: rec.code ?? null, version: rec.version ?? null, dir,
      schemaDir: fs.existsSync(path.join(schemaDir, 'module.prisma')) ? schemaDir : null, roleFile: fs.existsSync(roleFile) ? roleFile : null });
  }
  return out;
}

module.exports = {
  DEV_MARKER, KIND_MARKER, TRUST_FILE, MANIFEST, SIGNATURE, RETAINED_DIR, RETAINED_RECORD,
  extensionKinds, readTrust, verifyModulePackage, judgeExtension, listExtensions, loadableExtensions,
  refusedExtensions, claimedCodeRefusal, isBuiltInCode, BUILT_IN_CODES, compareVersions, sdkDirs, retainedModules,
};
