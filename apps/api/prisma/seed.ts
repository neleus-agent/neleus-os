/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Neleus — fresh seed.
 *
 * Creates exactly ONE tenant (Group) + ONE ADMIN user — a clean start that doubles as
 * an onboarding-flow test. Domains/layers come from seed-domains.
 *
 * Credential hygiene:
 *   - No plaintext credential is ever printed to stdout/logs.
 *   - The admin password comes from SEED_ADMIN_PASSWORD: npm run setup always passes one
 *     for a new admin and keeps it in secrets/owner-password. Only a seed run by hand
 *     without it generates a strong one and writes it to a GITIGNORED file
 *     ("credentials-admin.local", matched by the .gitignore "credentials*" rule).
 *   - Idempotent: re-running never silently resets an existing admin's password
 *     unless SEED_ADMIN_PASSWORD is explicitly provided, and never renames an existing
 *     tenant unless SEED_GROUP_NAME is given.
 */
import 'dotenv/config';
import { PrismaClient } from '@prisma/client';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomInt } from 'node:crypto';
import { pgAdapter } from '../src/lib/pgAdapter';
import { hashPassword, operatorPasswordProblems } from '../src/utils/password';
import { normaliseEmail, userWhereForEmail } from '../src/utils/email';
import { mintOmnitrexIdPrefix } from '../src/services/omnitrexIdService';
import { seatOwnerOnEveryDomain } from '../src/services/domainPrincipalService';

const prisma = new PrismaClient({ adapter: pgAdapter() });

// Stored in its one form (trimmed, lower case), the form sign-in looks up.
const ADMIN_EMAIL = normaliseEmail(process.env.SEED_ADMIN_EMAIL) || (() => { throw new Error('seed: set SEED_ADMIN_EMAIL (there is no default admin email)'); })();
// No personal default name. A new admin is "Owner" unless setup passes a name; a re-seed
// changes an existing admin's name only when SEED_ADMIN_FIRST/LAST are given, so it never renames anyone.
const ADMIN_FIRST = process.env.SEED_ADMIN_FIRST?.trim() || undefined;
const ADMIN_LAST = process.env.SEED_ADMIN_LAST?.trim() || undefined;
// No default tenant either: setup passes the organisation's code (how a re-seed finds the tenant) and, on a first
// install or a rename the owner asked for, its name. Without a name an existing tenant keeps the one it has.
const GROUP_NAME = process.env.SEED_GROUP_NAME?.trim() || undefined;
const GROUP_CODE = process.env.SEED_GROUP_CODE?.trim() || (() => { throw new Error('seed: set SEED_GROUP_CODE (there is no default tenant code)'); })();

/** Generate a strong password meeting the app's strength rules (upper/lower/digit/special, len>=8). */
function generateStrongPassword(length = 24): string {
  const upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  const lower = 'abcdefghijkmnpqrstuvwxyz';
  const digit = '23456789';
  const special = '!@#$%^&*()-_=+';
  const all = upper + lower + digit + special;
  const pick = (set: string) => set[randomInt(set.length)];
  const chars = [pick(upper), pick(lower), pick(digit), pick(special)];
  while (chars.length < length) chars.push(pick(all));
  // Fisher–Yates shuffle so the guaranteed chars aren't always first.
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

async function main() {
  // A given admin password is checked before anything is written: a weak one refuses the whole seed.
  const givenPassword = process.env.SEED_ADMIN_PASSWORD;
  if (givenPassword) {
    const problems = operatorPasswordProblems(givenPassword);
    if (problems.length) throw new Error(`SEED_ADMIN_PASSWORD is too weak: ${problems.join('; ')} (or use 16+ characters)`);
  }

  // 1) Tenant (Group)
  // omnitrexIdPrefix is the opaque per-tenant token in every node's {PREFIX}-{LAYER}-{SEQ}
  // ID; it is minted once at group creation and is immutable (see omnitrexIdService).
  if (!GROUP_NAME && !(await prisma.group.findUnique({ where: { code: GROUP_CODE } }))) {
    throw new Error('seed: set SEED_GROUP_NAME (a new tenant needs a name; there is no default)');
  }
  const group = await prisma.group.upsert({
    where: { code: GROUP_CODE },
    update: GROUP_NAME ? { name: GROUP_NAME } : {},
    create: { name: GROUP_NAME ?? GROUP_CODE, code: GROUP_CODE, omnitrexIdPrefix: await mintOmnitrexIdPrefix() },
  });
  // Heal a pre-existing tenant created before prefix-minting was wired in (idempotent).
  if (!group.omnitrexIdPrefix) {
    const prefix = await mintOmnitrexIdPrefix();
    await prisma.group.update({ where: { id: group.id }, data: { omnitrexIdPrefix: prefix } });
    group.omnitrexIdPrefix = prefix;
  }

  // 2) ADMIN user
  // A row an earlier seed stored with capitals is found too, and its address is rewritten to the stored form below.
  const existing = await prisma.user.findUnique({ where: await userWhereForEmail(prisma.user, ADMIN_EMAIL) });
  const envPassword = process.env.SEED_ADMIN_PASSWORD;

  let passwordToSet: string | null = null;
  let generated = false;
  if (!existing) {
    passwordToSet = envPassword || generateStrongPassword();
    generated = !envPassword;
  } else if (envPassword) {
    passwordToSet = envPassword; // explicit reset only
  }

  const baseFields = {
    role: 'ADMIN' as const,
    isActive: true,
    emailVerified: true,
    isPlatformStaff: false,
    groupId: group.id,
  };

  let user;
  if (!existing) {
    user = await prisma.user.create({
      data: {
        email: ADMIN_EMAIL, passwordHash: await hashPassword(passwordToSet!), ...baseFields,
        firstName: ADMIN_FIRST ?? 'Owner', lastName: ADMIN_LAST ?? '',
      },
    });
  } else {
    user = await prisma.user.update({
      where: { id: existing.id },
      data: {
        email: ADMIN_EMAIL,
        ...baseFields,
        ...(ADMIN_FIRST ? { firstName: ADMIN_FIRST } : {}),
        ...(ADMIN_LAST ? { lastName: ADMIN_LAST } : {}),
        ...(passwordToSet ? { passwordHash: await hashPassword(passwordToSet) } : {}),
      },
    });
  }

  // 2b) The seeded ADMIN is the group's OWNER unless the group already has one.
  //     Never moves ownership: an existing owner stays the owner.
  const owner = await prisma.user.findFirst({ where: { groupId: group.id, isOwner: true }, select: { id: true } });
  if (!owner) await prisma.user.update({ where: { id: user.id }, data: { isOwner: true } });

  // 3) Surface the generated password to a gitignored file ONLY (never stdout).
  let credNote = '';
  if (generated && passwordToSet) {
    const credPath = join(process.cwd(), 'credentials-admin.local');
    writeFileSync(
      credPath,
      [
        'Neleus seed — admin credentials (LOCAL ONLY, gitignored). Delete after noting.',
        `email:    ${ADMIN_EMAIL}`,
        `password: ${passwordToSet}`,
        `group:    ${group.name} (${GROUP_CODE})`,
        '',
      ].join('\n'),
      { encoding: 'utf8', mode: 0o600 },
    );
    credNote = ` Generated password written to: ${credPath}`;
  } else if (envPassword) {
    credNote = ' Password set from SEED_ADMIN_PASSWORD env.';
  } else {
    credNote = ' Existing admin — password left unchanged.';
  }

  // 4) The owner holds a seat on every domain, on the FIRST run only, meaning the group has no
  //    seats at all yet (create-only; run seed-domains first, or there is nothing to seat). A re-seed of an
  //    install that is already seated seats nobody: that would change who is accountable for its domains.
  //    It runs after step 3, so a failure here can never lose the generated admin password.
  if ((await prisma.domainPrincipal.count({ where: { groupId: group.id } })) === 0) {
    const seated = await prisma.$transaction((tx) => seatOwnerOnEveryDomain(tx, group.id, owner?.id ?? user.id));
    console.log(seated ? `Seeded ${seated} owner seat(s).` : 'No domains in the catalogue yet: run seed:domains, then seed again to seat the owner.');
  }

  // No plaintext credential in this log.
  console.log(
    `Seed OK — tenant "${group.name}" (${group.code}); admin <${user.email}> [${user.role}].` + credNote,
  );
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error('Seed failed:', e?.message || e);
    await prisma.$disconnect();
    process.exit(1);
  });
