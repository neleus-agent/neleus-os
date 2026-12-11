/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The install's machine keys, minted for the install's OWNER (called by tools/setup/neleus-setup.mjs).
 *
 *   SETUP_OWNER_EMAIL=<owner> DATABASE_URL=<owner-role url> npx tsx prisma/setup-machine-keys.ts
 *
 * This is the install's single minting step: the core keys below, with fixed scopes, attached to the owner the
 * install just created, labelled CUSTOM rather than a vendor name. An installed extension that needs a key of its
 * own declares it in <kind>/<name>/setup/machine-keys.json (same fields as MACHINE_KEYS); setup passes those
 * files in SETUP_EXTENSION_KEY_FILES (path-delimited) and they are minted here the same way.
 *
 * Each plaintext key is written ONCE to secrets/<file> (gitignored, 0600) and never printed. A key whose file
 * already exists is skipped, so a re-run of setup never rotates or duplicates a key. A key whose file is missing is
 * minted afresh, and the owner's earlier keys of that name are revoked first.
 * To rotate one (keys expire after 365 days): revoke it in the app, delete its secrets/<file>, re-run setup
 * (SECURITY.md, "Rotating the machine keys"). This script is the only minter of MACHINE_SCOPES: the API refuses them.
 */
import { writeFileSync, readFileSync, existsSync, chmodSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { repoRoot } from '../../../packages/repo-root/index.mjs';
import { PrismaClient } from '@prisma/client';
import { pgAdapter } from '../src/lib/pgAdapter';
import { createApiKey, revokeApiKeysNamed, type ApiKeyScope } from '../src/services/apiKeyService';
import { createSystemAuditLog } from '../src/services/auditService';
import { normaliseEmail } from '../src/utils/email';

const prisma = new PrismaClient({ adapter: pgAdapter() });
const SECRETS = path.join(repoRoot(), 'secrets');

export const MACHINE_KEYS: { file: string; name: string; scopes: ApiKeyScope[]; description: string }[] = [
  { file: 'grc-api-key', name: 'brain-grc-writer',
    scopes: ['nodes:write', 'nodes:read', 'links:write', 'links:read', 'audit:read'],
    description: 'The brain\'s vault reader and writer (apps/brain/grc.mjs).' },
  { file: 'analytics-read-key', name: 'connector-analytics-read', scopes: ['nodes:read', 'links:read'],
    description: 'The read-only analytics window (catalogue/connectors/analytics-read); it holds no write scope.' },
  { file: 'registry-api-key', name: 'brain-sync-agents', scopes: ['registry:read'],
    description: 'The brain\'s agent-registry read (apps/brain/sync-agents.mjs).' },
  { file: 'provider-resolve-key', name: 'connector-provider-resolve', scopes: ['providers:resolve'],
    description: 'The llm connector\'s provider lookup.' },
];

type MachineKey = (typeof MACHINE_KEYS)[number];
/** The keys installed extensions declare (SETUP_EXTENSION_KEY_FILES), validated before anything is minted. */
function extensionKeys(): MachineKey[] {
  const files = (process.env.SETUP_EXTENSION_KEY_FILES || '').split(path.delimiter).filter(Boolean);
  const out: MachineKey[] = [];
  for (const f of files) {
    const list = JSON.parse(readFileSync(f, 'utf8')) as MachineKey[];
    for (const k of list) {
      if (!k || !/^[a-z0-9][a-z0-9-]*$/.test(k.file) || !k.name || !Array.isArray(k.scopes) || !k.scopes.length) throw new Error(`${f}: a key needs file, name and scopes`);
      if ([...MACHINE_KEYS, ...out].some((x) => x.file === k.file || x.name === k.name)) throw new Error(`${f}: key ${k.name} clashes with one already declared`);
      out.push({ file: k.file, name: k.name, scopes: k.scopes, description: k.description || '' });
    }
  }
  return out;
}

async function main() {
  const email = normaliseEmail(process.env.SETUP_OWNER_EMAIL);
  if (!email) throw new Error('set SETUP_OWNER_EMAIL (the owner setup created)');
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) throw new Error(`no user ${email}: run the owner step first`);
  mkdirSync(SECRETS, { recursive: true });

  for (const k of [...MACHINE_KEYS, ...extensionKeys()]) {
    const file = path.join(SECRETS, k.file);
    if (existsSync(file)) { console.log(`  skip     secrets/${k.file} (exists)`); continue; }
    // The file is gone but an earlier key of this name may still be valid (a restore onto another computer, a
    // deleted secrets folder): it is revoked before its replacement is minted, so one name never has two live keys.
    // Which keys that is, is read first: each one is named in the output by its prefix (the part the app shows,
    // never the key) and gets its own row on the audit trail, like a key revoked in the app.
    const earlier = await prisma.apiKey.findMany({ where: { userId: user.id, groupId: user.groupId, name: k.name, revokedAt: null }, select: { id: true, keyPrefix: true } });
    const revoked = await revokeApiKeysNamed(user.id, user.groupId, k.name);
    if (revoked) console.log(`  revoked  ${revoked} earlier ${k.name} key${revoked === 1 ? '' : 's'} (${earlier.map((e) => e.keyPrefix).join(', ') || 'prefix not read'}): secrets/${k.file} was missing`);
    for (const e of revoked ? earlier : []) {
      await createSystemAuditLog('REVOKE_API_KEY', { userId: user.id, groupId: user.groupId }, 'ApiKey', e.id, { name: k.name, keyPrefix: e.keyPrefix, by: 'setup', reason: 'replaced by a new key: its file in secrets was missing' });
    }
    const { apiKey, plainTextKey } = await createApiKey(user.id, user.groupId, {
      name: k.name, scopes: k.scopes, expiresInDays: 365, agentType: 'CUSTOM', description: k.description,
    });
    writeFileSync(file, plainTextKey + '\n', { encoding: 'utf8', mode: 0o600 });
    try { chmodSync(file, 0o600); } catch { /* best-effort on Windows */ }
    console.log(`  minted   secrets/${k.file}  (${apiKey.keyPrefix}…, ${k.scopes.join(' ')})`);
  }
  // When the first of THESE keys expires (the owner's working keys of the names above; a key a person made in
  // the app is not one of them). Setup prints it, so a routine update shows the date before the day arrives.
  const first = await prisma.apiKey.findFirst({
    where: { userId: user.id, groupId: user.groupId, name: { in: [...MACHINE_KEYS, ...extensionKeys()].map((k) => k.name) }, isActive: true, revokedAt: null, expiresAt: { not: null } },
    orderBy: { expiresAt: 'asc' }, select: { expiresAt: true },
  });
  if (first?.expiresAt) console.log(`  expires  ${first.expiresAt.toISOString().slice(0, 10)}`);
}

main()
  .catch((e) => { console.error('setup-machine-keys failed:', e instanceof Error ? e.message : e); process.exitCode = 1; })
  .finally(async () => { await prisma.$disconnect(); });
