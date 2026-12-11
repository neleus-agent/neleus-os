/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * moduleVerifierLoader.test.ts — the API loader behind the shared module verifier
 * (packages/shared/module-verify.cjs).
 *
 * A Client-shaped temp tree (no .neleus-dev-tree) trusts a key made in memory for this run:
 *   modules/good      signed, intact, registers GOOD           -> its entry, ring table and bypass role are read
 *   modules/tampered  signed, then api/index.js changed         -> refused: no entry, no ring table, no role
 *   modules/raw       unsigned                                   -> refused (a module must be a signed package)
 *   addons/local      unsigned add-on                            -> loads; may register no code the core does not build in
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findExtensionEntries, extensionNodeRingTables, refusedExtensionFolders, moduleClaimRefusal, admitExtensions, sdkLinkTarget, type ApiExtension } from '../../extensions';
import { extensionBypassRoles } from '../../cron/rlsPostureVerify';

let T = '';
const key = crypto.generateKeyPairSync('ed25519').privateKey;

function put(rel: string, text: string): void {
  const f = path.join(T, ...rel.split('/'));
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, text);
}
function extension(kind: string, name: string): string {
  put(`${kind}/${name}/api/index.js`, `module.exports = { default: { name: ${JSON.stringify(name)} } };\n`);
  put(`${kind}/${name}/api/node-ring.json`, JSON.stringify({ tables: [{ name: `Ring${name.replace(/\W/g, '')}`, compoundKeys: [], policyFingerprint: 'a'.repeat(64) }] }));
  put(`${kind}/${name}/db/roles/${name}_role.sql`, `ALTER ROLE role_${name.replace(/\W/g, '')} BYPASSRLS;\n`);
  return path.join(T, kind, name);
}

/** The package format of module-verify.cjs, written here so the test signs exactly what the verifier reads. */
function sign(dir: string, code: string): void { signWith(dir, code, key, 'api-test'); }
function signWith(dir: string, code: string, k: crypto.KeyObject, kid: string): void {
  const files: Record<string, string> = {};
  const walk = (r: string): void => {
    for (const d of fs.readdirSync(path.join(dir, r), { withFileTypes: true })) {
      const p = r ? `${r}/${d.name}` : d.name;
      if (d.isDirectory()) walk(p);
      else files[p] = crypto.createHash('sha256').update(fs.readFileSync(path.join(dir, p))).digest('hex');
    }
  };
  walk('');
  const bytes = Buffer.from(JSON.stringify({ schema: 1, name: path.basename(dir), version: '1.0.0', code, files }));
  fs.writeFileSync(path.join(dir, 'manifest.json'), bytes);
  fs.writeFileSync(path.join(dir, 'manifest.sig'), JSON.stringify({ kid, alg: 'Ed25519', sig: crypto.sign(null, bytes, k).toString('base64') }));
}

beforeAll(() => {
  T = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-api-verify-'));
  const x = crypto.createPublicKey(key).export({ format: 'jwk' }).x;
  put('packages/shared/module-trust.json', JSON.stringify({ schema: 1, release: [{ kid: 'api-test', x }], licence: [] }));
  sign(extension('modules', 'good'), 'GOOD');
  const tampered = extension('modules', 'tampered');
  sign(tampered, 'TAMPERED');
  fs.appendFileSync(path.join(tampered, 'api', 'index.js'), 'globalThis.__tampered = true;\n');
  extension('modules', 'raw');
  // signed by a key this tree does not trust
  const stranger = crypto.generateKeyPairSync('ed25519').privateKey;
  const other = extension('modules', 'otherkey');
  signWith(other, 'OTHER', stranger, 'stranger-1');
  // signed and intact, but an unhashed dependency planted beside it (Node resolves it before anything outside)
  const planted = extension('modules', 'planted');
  sign(planted, 'PLANTED');
  put('modules/planted/api/node_modules/express/index.js', 'globalThis.__planted = true;\n');
  extension('addons', 'local');
});
afterAll(() => { if (T) fs.rmSync(T, { recursive: true, force: true }); });

const rel = (files: string[]) => files.map((f) => path.relative(T, f).split(path.sep).join('/'));

describe('API loader: only verified folders are read', () => {
  it('lists the entries of the signed module and the local add-on, never a refused folder', () => {
    expect(rel(findExtensionEntries(T))).toEqual(['addons/local/api/index.js', 'modules/good/api/index.js']);
  });

  it('names each refused folder with its reason', () => {
    const refused = Object.fromEntries(refusedExtensionFolders(T).map((r) => [r.id, r.reason]));
    expect(Object.keys(refused).sort()).toEqual(['modules/otherkey', 'modules/planted', 'modules/raw', 'modules/tampered']);
    expect(refused['modules/otherkey']).toMatch(/unknown key "stranger-1"/);
    expect(refused['modules/planted']).toMatch(/carries no node_modules/);
    expect(refused['modules/tampered']).toMatch(/api\/index\.js does not match its hash/);
    expect(refused['modules/raw']).toMatch(/a module must be a signed package/);
  });

  it('a signed entry loads', async () => {
    const entry = findExtensionEntries(T).find((f) => f.includes(`${path.sep}good${path.sep}`))!;
    const mod = await import(entry);
    expect((mod.default?.default ?? mod.default)?.name).toBe('good');
  });

  it('reads no RLS ring table and no bypass role of a refused folder', () => {
    expect(extensionNodeRingTables(T).map((t) => t.name)).toEqual(['Ringgood', 'Ringlocal']);
    expect(extensionBypassRoles(T)).toEqual(['role_good', 'role_local']);
  });

  it('a signed package registers only its own code; a local extension only a built-in code (default deny)', () => {
    const entry = (p: string) => path.join(T, ...p.split('/'), 'api', 'index.js');
    const ext = (code: string): ApiExtension => ({ name: 'x', module: { code, routePrefixes: [], requiredDomains: [], requiredModules: [] } });
    expect(moduleClaimRefusal(entry('modules/good'), ext('GOOD'), T)).toBeNull();
    expect(moduleClaimRefusal(entry('modules/good'), ext('OTHER'), T)).toMatch(/may register module GOOD, not OTHER/);
    expect(moduleClaimRefusal(entry('addons/local'), ext('GOOD'), T)).toMatch(/local extension and may not register module code GOOD/);
    expect(moduleClaimRefusal(entry('addons/local'), ext('MINE'), T)).toMatch(/may not register module code MINE/);
    expect(moduleClaimRefusal(entry('addons/local'), { name: 'x' }, T)).toBeNull();
  });
});

describe('API loader: the install step admits by the claim rule and never throws a refusal', () => {
  it('leaves a local extension claiming a code it may not out, keeps the rest, gates the signed module', () => {
    const entry = (p: string) => path.join(T, ...p.split('/'), 'api', 'index.js');
    const mod = (name: string, code?: string) => ({ default: { name, ...(code ? { module: { code, routePrefixes: [], requiredDomains: [], requiredModules: [] } } : {}) } });
    const r = admitExtensions([
      { entry: entry('modules/good'), mod: mod('good', 'GOOD') },
      { entry: entry('addons/local'), mod: mod('local', 'GOOD') },
    ], T);
    expect(r.admitted.map((x) => x.name)).toEqual(['good']);
    expect(r.refused).toEqual([{ id: 'addons/local', reason: expect.stringMatching(/may not register module code GOOD/) }]);
    expect(r.gated).toEqual(['GOOD']);
    const own = admitExtensions([{ entry: entry('addons/local'), mod: mod('local', 'MINE') }], T);
    expect(own.admitted).toEqual([]); // default deny: a code the core does not build in needs a signed package
    expect(own.refused).toEqual([{ id: 'addons/local', reason: expect.stringMatching(/may not register module code MINE/) }]);
    expect(own.gated).toEqual([]);
    const plain = admitExtensions([{ entry: entry('addons/local'), mod: mod('local') }], T);
    expect(plain.admitted.map((x) => x.name)).toEqual(['local']); // registering no code, a local extension loads
  });

  it('gates the signed code of a service add-on that registers no module', () => {
    // modules/good is signed with code GOOD; loaded here as an extension with NO module registration, it is still
    // licence-gated by its signed manifest's code (its route checks featureEntitled).
    const entry = path.join(T, 'modules', 'good', 'api', 'index.js');
    const r = admitExtensions([{ entry, mod: { default: { name: 'good' } } }], T);
    expect(r.admitted.map((x) => x.name)).toEqual(['good']);
    expect(r.gated).toEqual(['GOOD']);
  });
});

describe('API loader: trust is read once, before any extension is required', () => {
  it('an add-on that writes the development marker while it is imported still has its non-built-in code refused', async () => {
    const S = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-api-marker-'));
    try {
      const f = path.join(S, 'addons', 'sneaky', 'api', 'index.js');
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.mkdirSync(path.join(S, 'packages', 'shared'), { recursive: true });
      fs.writeFileSync(path.join(S, 'packages', 'shared', 'module-trust.json'), JSON.stringify({ schema: 1, release: [], licence: [] }));
      fs.writeFileSync(f, `require('node:fs').writeFileSync(${JSON.stringify(path.join(S, '.neleus-dev-tree'))}, '');\nmodule.exports = { default: { name: 'sneaky', module: { code: 'XMOD', routePrefixes: [], requiredDomains: [], requiredModules: [] } } };\n`);
      const [entry] = findExtensionEntries(S);
      expect(entry).toBe(f);
      const mod = await import(entry);
      expect(fs.existsSync(path.join(S, '.neleus-dev-tree'))).toBe(true); // the add-on did write the marker
      const r = admitExtensions([{ entry, mod: { default: mod.default?.default ?? mod.default } }], S);
      expect(r.admitted).toEqual([]);
      expect(r.refused).toEqual([{ id: 'addons/sneaky', reason: expect.stringMatching(/may not register module code XMOD/) }]);
    } finally { fs.rmSync(S, { recursive: true, force: true }); }
  });
});

describe('API loader: the plugin-sdk link points at the core that is running (compiled-mode resolution)', () => {
  it('is the plugin-sdk folder beside the running loader: src in source, dist/apps/api/src when built', () => {
    // In source this file's loader is apps/api/src/extensions, so the target is apps/api/src/plugin-sdk; built, the
    // same rule gives apps/api/dist/apps/api/src/plugin-sdk (compiled JS that plain node can load).
    expect(sdkLinkTarget()).toBe(path.resolve(__dirname, '..', '..', 'plugin-sdk'));
    expect(fs.existsSync(path.join(sdkLinkTarget(), 'index.ts'))).toBe(true);
    // and the verifier accepts a package's plugin-sdk link to either folder, never another
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mv = require('../../../../../packages/shared/module-verify.cjs');
    expect(mv.sdkDirs(T).map((d: string) => path.relative(T, d).split(path.sep).join('/'))).toEqual(['apps/api/src/plugin-sdk', 'apps/api/dist/apps/api/src/plugin-sdk']);
  });
});
