/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The read-only analytics window holds a read-only credential, and every tool it serves reports a failed read
 * as an error. Source-level on purpose: setup-machine-keys.ts mints against the database and the connector
 * needs its own node_modules, so neither is imported. Each check has a plant that must turn it red.
 */
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { extensionRoot } from '../../extensions';

const ROOT = extensionRoot();
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const KEY = 'analytics-read-key';
const WRITER_KEY = 'grc-api-key';

/** The scopes setup mints for the analytics key, or null when setup does not mint it. */
function analyticsScopes(setupSrc: string): string[] | null {
  const m = new RegExp(`file:\\s*'${KEY}'[^}]*?scopes:\\s*\\[([^\\]]*)\\]`).exec(setupSrc);
  return m ? [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]) : null;
}
const readOnly = (scopes: string[] | null) => !!scopes && scopes.length > 0 && scopes.every((s) => s.endsWith(':read'));

/** Every place that reads or gates on the analytics key: it must name its own key, never the writer key. */
const READERS: { file: string; marker: RegExp }[] = [
  { file: 'catalogue/connectors/analytics-read/src/client.ts', marker: /readFile\(path\.join\(ROOT, "secrets", "([^"]+)"\)/ },
  { file: 'apps/brain/runtime-neleus.mjs', marker: /const haveAnalyticsKeyFile = fs\.existsSync\(path\.join\(ROOT, 'secrets', '([^']+)'\)\)/ },
];
const keyNamed = (src: string, marker: RegExp) => marker.exec(src)?.[1] ?? null;

/** Each `server.tool(` registration in the connector, as the text up to the next one. */
function toolBlocks(src: string): string[] {
  return src.split(/(?=server\.tool\()/).slice(1);
}
const everyToolWrapped = (src: string) => {
  const blocks = toolBlocks(src);
  return blocks.length > 0 && blocks.every((b) => /catch \(e\) \{ return readFailed\(e\); \}/.test(b));
};

describe('analytics-read: a read-only credential', () => {
  const setup = read('apps/api/prisma/setup-machine-keys.ts');

  it('setup mints its own key with read scopes only', () => {
    // links:read because read_graph returns links, and the graph mount needs it (apiKeyScopeGate).
    expect(analyticsScopes(setup)).toEqual(['nodes:read', 'links:read']);
    expect(readOnly(analyticsScopes(setup))).toBe(true);
  });

  it('plant: a write scope on the key turns the check red', () => {
    const planted = setup.replace(/(file: 'analytics-read-key'[^}]*?scopes: \[)'nodes:read', 'links:read'\]/, "$1'nodes:read', 'links:read', 'nodes:write']");
    expect(planted).not.toBe(setup);
    expect(readOnly(analyticsScopes(planted))).toBe(false);
  });

  it.each(READERS)('$file reads secrets/analytics-read-key, not the writer key', ({ file, marker }) => {
    expect(keyNamed(read(file), marker)).toBe(KEY);
  });

  it('plant: a reader pointed back at the writer key turns the check red', () => {
    const src = read(READERS[0].file).replace(`"secrets", "${KEY}"`, `"secrets", "${WRITER_KEY}"`);
    expect(keyNamed(src, READERS[0].marker)).not.toBe(KEY);
  });

});

describe('analytics-read: every tool reports a failed read as an error', () => {
  const server = read('catalogue/connectors/analytics-read/src/server.ts');

  it('wraps every server.tool handler in readFailed', () => {
    expect(toolBlocks(server).length).toBeGreaterThanOrEqual(4);
    expect(everyToolWrapped(server)).toBe(true);
  });

  it('plant: an unwrapped handler turns the check red', () => {
    const planted = server.replace(
      'async (a) => { try { return toContent(await readNode(a.id)); } catch (e) { return readFailed(e); } });',
      'async (a) => toContent(await readNode(a.id)));',
    );
    expect(planted).not.toBe(server);
    expect(everyToolWrapped(planted)).toBe(false);
  });
});
