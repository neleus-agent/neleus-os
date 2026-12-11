#!/usr/bin/env node
/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * tools/setup/extension-schema.mjs — the schema path for an installed module.
 *
 *   node tools/setup/extension-schema.mjs           compose (setup runs this before prisma generate and migrate)
 *   node tools/setup/extension-schema.mjs --check   show what would be composed; write nothing
 *
 * WHY. The core schema carries the core models only. A module installed later brings its own models, enums and
 * migrations, and Prisma needs both sides of every relation, so the module's back-relation fields on core models
 * (User, Group, Node, ...) must be added to those models. Nothing is written into the core's own files.
 *
 * WHAT. An installed extension that brings a schema has, in its api/prisma folder:
 *   module.prisma        its models and enums
 *   extends.json         { "<CoreModel>": ["<field line>", ...] }: the back-relation fields it adds
 *   migrations/<name>/   its migrations (Prisma's _prisma_migrations stays the one ledger)
 * The composer writes apps/api/prisma/composed/ (gitignored): schema/ = the core schema files with each extends
 * line added to its model (marked `// ext:<kind>/<name>`) plus `ext-<name>.prisma`; migrations/ = the core
 * migrations plus the module's. prisma.config.ts uses composed/ when it exists, the core folders otherwise.
 * A module whose models are ALREADY in the core schema is skipped;
 * when nothing is added, composed/ is removed, so a core-only install runs exactly as before.
 * FAILS LOUD: a model a module extends that the core lacks, a field it adds that already exists, a model that
 * both the core and the module declare in part, two modules declaring one model. Never a silently smaller schema.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import moduleVerify from '../../packages/shared/module-verify.cjs';

const lf = (s) => String(s).replace(/\r\n/g, '\n');
const BLOCK = /^(model|enum)\s+(\w+)\s*\{/gm;

/** Every `model`/`enum` name declared in a schema text. */
export function declaredNames(text) {
  return [...lf(text).matchAll(BLOCK)].map((m) => m[2]);
}


/** The installed extensions that bring a schema fragment: [{ id: '<kind>/<name>', name, dir }]. Only folders the
 *  module verifier lets load (packages/shared/module-verify.cjs): a refused module's SQL is never composed or
 *  migrated. A refused folder that brings a fragment is named on stderr. */
export function schemaExtensions(root) {
  for (const x of moduleVerify.refusedExtensions(root)) {
    if (fs.existsSync(path.join(x.dir, 'api', 'prisma', 'module.prisma'))) console.error(`[extension-schema] REFUSED ${x.kind}/${x.name}: ${x.reason}`);
  }
  const out = [];
  for (const x of moduleVerify.loadableExtensions(root)) {
    const dir = path.join(x.dir, 'api', 'prisma');
    if (fs.existsSync(path.join(dir, 'module.prisma'))) out.push({ id: `${x.kind}/${x.name}`, name: x.name, dir });
  }
  // A module removed with `neleus module remove` keeps its tables: its kept fragment stays composed, so the models,
  // the migrations Prisma has applied and the boot's migration parity all still hold (var/modules/<key>/schema).
  for (const r of moduleVerify.retainedModules(root)) {
    if (r.schemaDir) out.push({ id: `retained/${r.key}`, name: r.name, dir: r.schemaDir });
  }
  return out;
}

/** Add `lines` to `model` in one of `files` ({ name: text }), each marked with `tag`. Returns the new files. */
export function injectFields(files, model, lines, tag) {
  const out = { ...files };
  const owner = Object.keys(out).find((f) => new RegExp(`^model\\s+${model}\\s*\\{`, 'm').test(lf(out[f])));
  if (!owner) throw new Error(`${tag} extends model ${model}, which the core schema does not have`);
  const text = lf(out[owner]).split('\n');
  const start = text.findIndex((l) => new RegExp(`^model\\s+${model}\\s*\\{`).test(l));
  let end = start + 1;
  while (end < text.length && !/^\}/.test(text[end])) end++;
  const have = new Set(text.slice(start + 1, end).map((l) => (l.match(/^\s*(\w+)\s/) || [])[1]).filter(Boolean));
  const add = lines.map((l) => {
    const field = (l.trim().match(/^(\w+)\s/) || [])[1];
    if (!field) throw new Error(`${tag}: "${l}" is not a field line for ${model}`);
    if (have.has(field)) throw new Error(`${tag} adds ${model}.${field}, which already exists`);
    have.add(field);
    return `  ${l.trim()} // ext:${tag}`;
  });
  text.splice(end, 0, ...add);
  out[owner] = text.join('\n');
  return out;
}

/**
 * The composition for `root`, without writing: { add: [ext], skip: [ext], files: { name: text } | null }.
 * `files` is null when no extension adds anything (the core schema is used as it is).
 */
/** The core's plugin-sdk version, read from apps/api/src/plugin-sdk/version.ts (null when the file is absent). */
export function coreApiVersion(root) {
  const f = path.join(root, 'apps', 'api', 'src', 'plugin-sdk', 'version.ts');
  if (!fs.existsSync(f)) return null;
  const m = fs.readFileSync(f, 'utf8').match(/CORE_API_VERSION\s*=\s*'(\d+\.\d+\.\d+)'/);
  if (!m) throw new Error(`${f}: no CORE_API_VERSION`);
  return m[1];
}

/** The same range rule as apps/api/src/plugin-sdk/version.ts satisfiesCoreApi (exact x.y.z or caret ^x.y.z only);
 *  a fixture test holds the two to the same answers. */
export function satisfiesCoreApi(range, version) {
  const SEMVER = /^(\d+)\.(\d+)\.(\d+)$/;
  const caret = range.startsWith('^');
  const r = (caret ? range.slice(1) : range).match(SEMVER);
  const v = version.match(SEMVER);
  if (!r || !v) throw new Error(`coreApi range "${range}" is not x.y.z or ^x.y.z`);
  const [rM, rm, rp] = r.slice(1).map(Number);
  const [vM, vm, vp] = v.slice(1).map(Number);
  if (!caret) return vM === rM && vm === rm && vp === rp;
  if (vM !== rM || (rM === 0 && vm !== rm)) return false;
  return vm > rm || (vm === rm && vp >= rp);
}

export function planComposition(root) {
  const api = path.join(root, 'apps', 'api', 'prisma');
  const coreDir = path.join(api, 'schema');
  let files = Object.fromEntries(fs.readdirSync(coreDir).filter((f) => f.endsWith('.prisma')).sort().map((f) => [f, lf(fs.readFileSync(path.join(coreDir, f), 'utf8'))]));
  const core = new Set(Object.values(files).flatMap(declaredNames));
  const add = [];
  const skip = [];
  const claimed = new Map();
  const coreApi = coreApiVersion(root);
  for (const ext of schemaExtensions(root)) {
    // A module built for another core is refused HERE, before setup backs up or migrates anything (the API loader
    // checks the same range again before it imports the module).
    const pkgFile = path.join(ext.dir, '..', 'package.json');
    const range = fs.existsSync(pkgFile) ? JSON.parse(fs.readFileSync(pkgFile, 'utf8')).neleus?.coreApi : undefined;
    if (range !== undefined && coreApi && !satisfiesCoreApi(String(range), coreApi)) {
      throw new Error(`${ext.id} needs core API ${range}; this core provides ${coreApi}: install a matching module version`);
    }
    const fragment = lf(fs.readFileSync(path.join(ext.dir, 'module.prisma'), 'utf8'));
    const names = declaredNames(fragment);
    if (!names.length) throw new Error(`${ext.id}: module.prisma declares no model or enum`);
    const inCore = names.filter((n) => core.has(n));
    if (inCore.length === names.length) { skip.push(ext); continue; } // already in the core schema
    if (inCore.length) throw new Error(`${ext.id}: the core schema already declares ${inCore.join(', ')} but not the rest of the module`);
    for (const n of names) {
      if (claimed.has(n)) throw new Error(`${n} is declared by both ${claimed.get(n)} and ${ext.id}`);
      claimed.set(n, ext.id);
    }
    const extendsFile = path.join(ext.dir, 'extends.json');
    const ext_ = fs.existsSync(extendsFile) ? JSON.parse(fs.readFileSync(extendsFile, 'utf8')) : {};
    for (const [model, lines] of Object.entries(ext_)) {
      if (!Array.isArray(lines)) throw new Error(`${ext.id}: extends.json ${model} must be a list of field lines`);
      files = injectFields(files, model, lines, ext.id);
    }
    files[`ext-${ext.name}.prisma`] = fragment;
    add.push(ext);
  }
  // A module's relations to another module's models are left out of its fragment (cross-module.json). Installing
  // both ends would silently lose them: refuse until a pair fragment exists.
  const declared = new Set([...core, ...claimed.keys()]);
  for (const ext of add) {
    const f = path.join(ext.dir, 'cross-module.json');
    if (!fs.existsSync(f)) continue;
    for (const r of JSON.parse(fs.readFileSync(f, 'utf8')).relations || []) {
      if (declared.has(r.peerModel)) throw new Error(`${ext.id}: ${r.model}.${r.field} relates to ${r.peerModel}, which is installed too; installing both modules together needs a pair fragment, which does not exist yet`);
    }
  }
  return { add, skip, files: add.length ? files : null };
}

/**
 * Each extension's `api/node_modules/@neleus/plugin-sdk` -> this install's apps/api/src/plugin-sdk, so a module's
 * one-shot scripts resolve the plugin-sdk before the API has ever booted. Same rule as the API loader's ensureSdkLinks
 * (apps/api/src/extensions/index.ts), which keeps them current at every boot: a link only, never a recursive delete.
 */
export function ensureSdkLinks(root = repoRoot()) {
  const target = path.join(root, 'apps', 'api', 'src', 'plugin-sdk');
  if (!fs.existsSync(target)) return 0;
  const want = fs.realpathSync(target);
  const resolved = (p) => { try { return fs.realpathSync(p); } catch { return null; } };
  let made = 0;
  // Loadable folders only (packages/shared/module-verify.cjs): a refused folder gets no link.
  for (const x of moduleVerify.loadableExtensions(root)) {
    if (!fs.existsSync(path.join(x.dir, 'api'))) continue;
    const scope = path.join(x.dir, 'api', 'node_modules', '@neleus');
    const link = path.join(scope, 'plugin-sdk');
    if (resolved(link) === want) continue;
    let isLink = false;
    try { isLink = fs.lstatSync(link).isSymbolicLink(); } catch { /* absent */ }
    if (isLink) { try { fs.unlinkSync(link); } catch { try { fs.rmdirSync(link); } catch { /* raced away */ } } }
    fs.mkdirSync(scope, { recursive: true });
    try { fs.symlinkSync(target, link, 'junction'); made++; } catch (e) { if (e.code !== 'EEXIST') throw e; }
    if (resolved(link) !== want) throw new Error(`${link} does not resolve to this install's plugin-sdk (${want}): remove it`);
  }
  return made;
}

/** What a composition is made of: every input file's sha256 (core schema, core migrations, each added module's
 *  fragment, extends and migrations). Written beside the composition; prisma.config.ts refuses a stale one. */
export function compositionInputs(root, plan = planComposition(root)) {
  const api = path.join(root, 'apps', 'api', 'prisma');
  const files = {};
  const walk = (dir, rel) => {
    if (!fs.existsSync(dir)) return;
    for (const d of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(dir, d.name);
      const r = `${rel}/${d.name}`;
      if (d.isDirectory()) walk(p, r);
      else files[r] = createHash('sha256').update(lf(fs.readFileSync(p, 'utf8'))).digest('hex');
    }
  };
  walk(path.join(api, 'schema'), 'core/schema');
  walk(path.join(api, 'migrations'), 'core/migrations');
  for (const ext of plan.add) walk(ext.dir, ext.id);
  return files;
}

/** Null when apps/api/prisma/composed/ is absent or matches its inputs; else why it is stale. */
export function compositionStale(root = repoRoot()) {
  const out = path.join(root, 'apps', 'api', 'prisma', 'composed');
  if (!fs.existsSync(out)) return null;
  let recorded;
  try { recorded = JSON.parse(fs.readFileSync(path.join(out, 'inputs.json'), 'utf8')); } catch { return 'it records no inputs'; }
  let plan;
  try { plan = planComposition(root); } catch (e) { return e.message; }
  if (!plan.files) return 'no installed module needs a composed schema any more';
  const now = compositionInputs(root, plan);
  const changed = [...new Set([...Object.keys(now), ...Object.keys(recorded)])].filter((k) => now[k] !== recorded[k]);
  return changed.length ? `changed since it was composed: ${changed.slice(0, 5).join(', ')}${changed.length > 5 ? ', ...' : ''}` : null;
}

/** Write (or remove) apps/api/prisma/composed/, atomically: built beside it, then swapped in. Returns the plan. */
export function compose(root = repoRoot()) {
  const plan = planComposition(root);
  const api = path.join(root, 'apps', 'api', 'prisma');
  const out = path.join(api, 'composed');
  const tmp = path.join(api, 'composed.tmp');
  fs.rmSync(tmp, { recursive: true, force: true });
  if (!plan.files) { fs.rmSync(out, { recursive: true, force: true }); return plan; }
  try {
    fs.mkdirSync(path.join(tmp, 'schema'), { recursive: true });
    for (const [name, text] of Object.entries(plan.files)) fs.writeFileSync(path.join(tmp, 'schema', name), text);
    const migOut = path.join(tmp, 'migrations');
    fs.cpSync(path.join(api, 'migrations'), migOut, { recursive: true });
    for (const ext of plan.add) {
      const src = path.join(ext.dir, 'migrations');
      if (!fs.existsSync(src)) continue;
      for (const d of fs.readdirSync(src, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        if (fs.existsSync(path.join(migOut, d.name))) throw new Error(`${ext.id}: migration ${d.name} collides with an existing one`);
        fs.cpSync(path.join(src, d.name), path.join(migOut, d.name), { recursive: true });
      }
    }
    fs.writeFileSync(path.join(tmp, 'inputs.json'), JSON.stringify(compositionInputs(root, plan), null, 2) + '\n');
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
  fs.rmSync(out, { recursive: true, force: true });
  fs.renameSync(tmp, out);
  return plan;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const root = repoRoot();
  const plan = process.argv.includes('--check') ? planComposition(root) : compose(root);
  for (const e of plan.skip) console.log(`  ${e.id}: already in the core schema (skipped)`);
  for (const e of plan.add) console.log(`  ${e.id}: composed`);
  console.log(plan.files ? `extension schema: ${plan.add.length} module(s) composed into apps/api/prisma/composed` : 'extension schema: core only (no composed schema)');
}
