/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * A machine key that setup mints again replaces the earlier one. When a key's file is missing (a restore onto
 * another computer, a deleted secrets folder) setup mints a new key; the owner's earlier keys of that name are
 * revoked first, so a copy of the old file stops working instead of staying valid until it expires.
 *
 * The revocation is proved on the service with a fake database client. The setup script mints against a real
 * database when it is imported, so its part is source-level, with plants that must turn the check red.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

const { prismaMock } = vi.hoisted(() => ({ prismaMock: { apiKey: { updateMany: vi.fn() } } }));
vi.mock('../../lib/prisma', () => ({ prisma: prismaMock }));

import { revokeApiKeysNamed } from '../../services/apiKeyService';
import { extensionRoot } from '../../extensions';

beforeEach(() => { vi.clearAllMocks(); });

describe('revokeApiKeysNamed', () => {
  it('revokes every key of that name the user still holds, and only those', async () => {
    prismaMock.apiKey.updateMany.mockResolvedValue({ count: 2 });
    expect(await revokeApiKeysNamed('u1', 'g1', 'brain-grc-writer')).toBe(2);
    expect(prismaMock.apiKey.updateMany).toHaveBeenCalledTimes(1);
    const { where, data } = prismaMock.apiKey.updateMany.mock.calls[0][0];
    expect(where).toEqual({ userId: 'u1', groupId: 'g1', name: 'brain-grc-writer', revokedAt: null });
    expect(data.isActive).toBe(false);
    expect(data.revokedAt).toBeInstanceOf(Date);
  });

  it('CONTROL: with no earlier key it revokes nothing and says so', async () => {
    prismaMock.apiKey.updateMany.mockResolvedValue({ count: 0 });
    expect(await revokeApiKeysNamed('u1', 'g1', 'brain-grc-writer')).toBe(0);
  });
});

describe('setup revokes the earlier key before it mints the replacement', () => {
  const setup = fs.readFileSync(path.join(extensionRoot(), 'apps/api/prisma/setup-machine-keys.ts'), 'utf8');
  /** In the minting loop: a key whose file exists is skipped, then the name is revoked, then the key is minted. */
  const revokesFirst = (src: string) => {
    const loop = src.slice(src.indexOf('for (const k of [...MACHINE_KEYS'));
    const skip = loop.indexOf('if (existsSync(file))');
    const revoke = loop.indexOf('await revokeApiKeysNamed(user.id, user.groupId, k.name)');
    const mint = loop.indexOf('await createApiKey(');
    return skip >= 0 && skip < revoke && revoke < mint;
  };

  it('the loop skips an existing file, revokes the name, then mints', () => {
    expect(revokesFirst(setup)).toBe(true);
  });

  it('each revoked key is named by its prefix and gets its own audit row, between the revocation and the minting', () => {
    const loop = setup.slice(setup.indexOf('for (const k of [...MACHINE_KEYS'));
    const read = loop.indexOf('const earlier = await prisma.apiKey.findMany(');
    const revoke = loop.indexOf('await revokeApiKeysNamed(user.id, user.groupId, k.name)');
    const print = loop.indexOf("earlier.map((e) => e.keyPrefix).join(', ')");
    const audit = loop.indexOf("await createSystemAuditLog('REVOKE_API_KEY', { userId: user.id, groupId: user.groupId }, 'ApiKey', e.id,");
    const mint = loop.indexOf('await createApiKey(');
    expect(read).toBeGreaterThan(loop.indexOf('if (existsSync(file))'));
    expect([read < revoke, revoke < print, print < audit, audit < mint]).toEqual([true, true, true, true]);
    // The earlier keys are read with the same condition the revocation uses, so the list is the revoked set.
    expect(loop.slice(read, revoke)).toContain('where: { userId: user.id, groupId: user.groupId, name: k.name, revokedAt: null }');
    // Setup's own output shows the line (it prints only the lines it knows).
    const tool = fs.readFileSync(path.join(extensionRoot(), 'tools/setup/neleus-setup.mjs'), 'utf8');
    expect(tool).toMatch(/exec\(l\);\s+if \(v\) info\(`revoked \$\{v\[1\]\}`\);/);
  });

  it('plant: minting without the revocation turns the check red', () => {
    const planted = setup.replace(/^.*await revokeApiKeysNamed\(.*$/m, '');
    expect(planted).not.toBe(setup);
    expect(revokesFirst(planted)).toBe(false);
  });

  it('plant: revoking before the existing-file skip (which would cut off a working install) turns the check red', () => {
    const line = /^.*await revokeApiKeysNamed\(.*$/m.exec(setup)![0];
    const planted = setup.replace(line, '').replace(/^(\s*)if \(existsSync\(file\)\)/m, `${line}\n$1if (existsSync(file))`);
    expect(planted).not.toBe(setup);
    expect(revokesFirst(planted)).toBe(false);
  });
});
