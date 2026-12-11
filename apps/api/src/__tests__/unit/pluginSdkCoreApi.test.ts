/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The plugin-sdk's coreApi range check: an extension built for another core is refused BEFORE it runs,
 * one built for this core loads, and a range the check cannot read is an error, never a pass.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CORE_API_VERSION, satisfiesCoreApi } from '../../plugin-sdk/version';
import { apiPackageDir, assertCoreApi, declaredCoreApi, ensureSdkLinks } from '../../extensions';

describe('satisfiesCoreApi', () => {
  it('accepts a caret range of the same major that is not newer', () => {
    expect(satisfiesCoreApi('^1.0.0', '1.0.0')).toBe(true);
    expect(satisfiesCoreApi('^1.0.0', '1.4.2')).toBe(true);
    expect(satisfiesCoreApi('^1.2.0', '1.2.5')).toBe(true);
  });
  it('refuses another major, or a core older than the range', () => {
    expect(satisfiesCoreApi('^1.0.0', '2.0.0')).toBe(false);
    expect(satisfiesCoreApi('^2.0.0', '1.9.9')).toBe(false);
    expect(satisfiesCoreApi('^1.3.0', '1.2.9')).toBe(false);
    expect(satisfiesCoreApi('^1.2.3', '1.2.2')).toBe(false);
  });
  it('pins the minor under a 0.x major, as npm does', () => {
    expect(satisfiesCoreApi('^0.2.0', '0.2.7')).toBe(true);
    expect(satisfiesCoreApi('^0.2.0', '0.3.0')).toBe(false);
  });
  it('treats a bare version as exact', () => {
    expect(satisfiesCoreApi('1.0.0', '1.0.0')).toBe(true);
    expect(satisfiesCoreApi('1.0.0', '1.0.1')).toBe(false);
  });
  it('throws on a range it cannot read, never guesses', () => {
    expect(() => satisfiesCoreApi('>=1', '1.0.0')).toThrow(/coreApi range/);
    expect(() => satisfiesCoreApi('~1.0.0', '1.0.0')).toThrow(/coreApi range/);
    expect(() => satisfiesCoreApi('*', '1.0.0')).toThrow(/coreApi range/);
  });
  it('the shipped core version is plain semver', () => {
    expect(CORE_API_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('assertCoreApi (the loader check before an entry is imported)', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-coreapi-'));
  afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const entryWith = (name: string, pkg: unknown): string => {
    const dir = path.join(tmp, name, 'api');
    fs.mkdirSync(dir, { recursive: true });
    if (pkg !== undefined) fs.writeFileSync(path.join(dir, 'package.json'), typeof pkg === 'string' ? pkg : JSON.stringify(pkg));
    return path.join(dir, 'index.ts');
  };

  it('loads an extension built for this core', () => {
    const entry = entryWith('ok', { neleus: { coreApi: '^1.0.0' } });
    expect(declaredCoreApi(entry)).toBe('^1.0.0');
    expect(() => assertCoreApi(entry, '1.0.0')).not.toThrow();
  });
  it('refuses an extension built for another core major', () => {
    const entry = entryWith('future', { neleus: { coreApi: '^2.0.0' } });
    expect(() => assertCoreApi(entry, '1.0.0')).toThrow(/needs core API \^2\.0\.0; this core provides 1\.0\.0/);
  });
  it('lets an extension that declares nothing through (not on the plugin-sdk yet)', () => {
    expect(declaredCoreApi(entryWith('legacy', { private: true }))).toBeNull();
    expect(declaredCoreApi(entryWith('bare', undefined))).toBeNull();
  });
  it('refuses a coreApi that is not a string, and a package.json it cannot parse', () => {
    expect(() => assertCoreApi(entryWith('num', { neleus: { coreApi: 1 } }))).toThrow(/must be a string/);
    expect(() => assertCoreApi(entryWith('broken', '{ not json'))).toThrow();
  });
});

describe("ensureSdkLinks (an extension gets THIS core's plugin-sdk, never another checkout's)", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-sdklink-'));
  // A source tree (an unsigned module): the module verifier lets it load only in a development tree.
  fs.writeFileSync(path.join(root, '.neleus-dev-tree'), 'test\n');
  const link = path.join(root, 'modules', 'demo', 'api', 'node_modules', '@neleus', 'plugin-sdk');
  const want = fs.realpathSync(path.join(apiPackageDir(), 'src', 'plugin-sdk'));
  // Remove the links first, so the cleanup can never walk into a link's target.
  const unlink = (p: string) => { try { fs.unlinkSync(p); } catch { try { fs.rmdirSync(p); } catch { /* absent */ } } };
  afterAll(() => { unlink(link); fs.rmSync(root, { recursive: true, force: true }); });

  it("links each extension to the running core's plugin-sdk", () => {
    fs.mkdirSync(path.join(root, 'modules', 'demo', 'api'), { recursive: true });
    ensureSdkLinks(root);
    expect(fs.realpathSync(link)).toBe(want);
  });
  it('replaces a link that points at another checkout', () => {
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'neleus-other-sdk-'));
    unlink(link);
    fs.symlinkSync(other, link, 'junction');
    expect(fs.realpathSync(link)).not.toBe(want);
    ensureSdkLinks(root);
    expect(fs.realpathSync(link)).toBe(want);
    fs.rmSync(other, { recursive: true, force: true });
  });
  it("refuses a real folder in the link's place", () => {
    unlink(link);
    fs.mkdirSync(path.join(link, 'x'), { recursive: true });
    expect(() => ensureSdkLinks(root)).toThrow(/does not resolve to this core's plugin-sdk/);
    fs.rmSync(link, { recursive: true, force: true });
  });
});
