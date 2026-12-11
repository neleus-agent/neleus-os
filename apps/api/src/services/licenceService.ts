/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Entitlement: what the licence tokens of this install allow a module code to do right now.
 *
 * The token format and the states are in packages/shared/licence.cjs; the public licence keys in
 * packages/shared/module-trust.json (`licence`). This file keeps the install row (InstallLicence: inst, the monotonic
 * lastSeen and the imported tokens; a cache of inst in apps/api/var) and answers per module code:
 *   active | grace   the module loads, reads and writes; its crons run
 *   readonly         the module loads and its data stays readable and exportable; writes 403, crons stop
 *   none             the module stays loaded, but every route (reads included) answers 403, it leaves the navigation
 *                    and its crons stop; its data stays exportable with `npm run module -- export <code>`
 * Only a LICENCE-GATED code is judged (a module a signed package registers; extensions/index.ts
 * licenceGatedCodes). A module from source in a development tree, or a code the core builds in, is always
 * active here: its tenant switch is the only gate it has. The core itself never locks, and nothing remote ends a
 * licence (no remote revocation, no online check; a key revoked in the trust file arrives with a core update).
 *
 * The clock: every judgement uses max(wall clock, lastSeen); lastSeen only grows, persisted at most once a minute,
 * except that importing a freshly signed token (issued after every token held) resets it to max(token iat, wall clock)
 * when the wall clock is not earlier than that iat, which repairs a forward clock jump. A clock set back never extends
 * a licence, also not through re-importing an old token.
 * A judgement that moves lastSeen forward by more than a day logs LICENCE_CLOCK_ADVANCE: it is downtime
 * or a clock that jumped ahead; the second one drops paid modules to grace or readonly until a clock-repair licence
 * from the module's publisher (same terms, issued now) is imported.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Prisma } from '@prisma/client';
import prisma from '../lib/prisma';
import type * as Licence from '../../../../packages/shared/licence.cjs';
import { apiPackageDir, bootTrust, extensionRoot, licenceGatedCodes, moduleVerifier } from '../extensions';
import { createSystemAuditLog } from './auditService';

let lib: typeof Licence | null = null;
/** packages/shared/licence.cjs, required from the installation root (as the module verifier is). */
function licenceLib(): typeof Licence {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  lib ??= require(path.join(extensionRoot(), 'packages', 'shared', 'licence.cjs')) as typeof Licence;
  return lib;
}

const ROW = 'install';
const TOUCH_EVERY_MS = 60_000;
/** How long the row is trusted in memory: a token imported by another process (setup, a second API) is seen within this. */
const RELOAD_EVERY_MS = 60_000;
const sec = (ms: number) => Math.floor(ms / 1000);
/** A forward move of lastSeen larger than this is logged. */
const CLOCK_ADVANCE_LOG_MS = 86_400_000;

/** One held token: its text and its floor (seconds), the clock it had seen before any later jump reset. */
interface Held { token: string; floor: number }
interface Judged { claims: Licence.LicenceClaims; floor: number; id: string; retired: boolean }
interface State { inst: string; lastSeenMs: number; held: Held[]; judged: Judged[]; touchedAt: number; loadedAt: number }
let cache: State | null = null;

/** The var/ cache of inst, for readers without a database (it is only ever a copy of the row). In the API's own
 *  var/ (gitignored), like the audit-chain anchors; NELEUS_LICENCE_INST_CACHE moves it. */
export function instCacheFile(): string {
  return process.env.NELEUS_LICENCE_INST_CACHE || path.join(apiPackageDir(), 'var', 'licence-inst');
}

function writeInstCache(inst: string): void {
  try {
    const f = instCacheFile();
    if (fs.existsSync(f) && fs.readFileSync(f, 'utf8').trim() === inst) return;
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, inst + '\n');
  } catch { /* a cache only: the database row is the truth */ }
}

/** The licence keys this core trusts: the signing keys, and the retired ones (verify-only, at most readonly). */
function licenceKeys() {
  const t = moduleVerifier().readTrust(extensionRoot());
  return { keys: t.licence, retired: t.licenceRetired };
}

/** The tokens column as held entries; anything malformed is dropped (never trusted, never fatal). */
function heldOf(json: unknown): Held[] {
  return (Array.isArray(json) ? json : []).filter((h): h is Held => typeof h?.token === 'string' && Number.isInteger(h?.floor));
}

/** The identity of a token, so the same token spelt another way (base64url slack) is held once. */
function tokenIdentity(token: string, claims: Licence.LicenceClaims): string {
  return `${claims.lic}|${claims.iat}|${Buffer.from(token.split('.')[2] ?? '', 'base64url').toString('hex')}`;
}

function verifiedHeld(held: Held[], inst: string): Judged[] {
  const { keys, retired } = licenceKeys();
  const out: Judged[] = [];
  for (const h of held) {
    const v = licenceLib().verifyLicenceToken(h.token, keys, retired);
    if (v.ok && v.claims.inst === inst) out.push({ claims: v.claims, floor: h.floor, id: tokenIdentity(h.token, v.claims), retired: v.retired });
  }
  return out;
}

/**
 * The install row, created on first use (setup's first boot) with a fresh inst. The row is the truth: a restore on
 * another machine brings its inst along, and the var/ cache is rewritten from it.
 */
export async function ensureInstallLicence(nowMs = Date.now()): Promise<State> {
  let row = await prisma.installLicence.findUnique({ where: { id: ROW } });
  if (!row) {
    row = await prisma.installLicence.upsert({ where: { id: ROW }, create: { id: ROW, inst: crypto.randomUUID(), lastSeen: new Date(nowMs) }, update: {} });
  }
  writeInstCache(row.inst);
  cache = stateOfRow(row);
  return cache;
}

/** The judged state of an install row. */
function stateOfRow(row: { inst: string; lastSeen: Date; tokens: unknown }): State {
  // A reload keeps the in-memory clock when it is only the not-yet-persisted minute ahead of the row; a row further
  // behind than that was moved back on purpose (a jump repair in another process) and wins.
  const rowMs = row.lastSeen.getTime();
  const lastSeenMs = cache?.inst === row.inst && cache.lastSeenMs > rowMs && cache.lastSeenMs - rowMs <= TOUCH_EVERY_MS ? cache.lastSeenMs : rowMs;
  const held = heldOf(row.tokens);
  return { inst: row.inst, lastSeenMs, held, judged: verifiedHeld(held, row.inst), touchedAt: 0, loadedAt: Date.now() };
}

/** The install state, reloaded from the row when the cached copy is older than RELOAD_EVERY_MS. */
async function current(wallMs = Date.now()): Promise<State> {
  if (cache && Math.abs(Date.now() - cache.loadedAt) < RELOAD_EVERY_MS) return cache;
  return ensureInstallLicence(wallMs);
}

/** Forget the cached row (tests; another process imported a token). */
export function resetLicenceCache(): void {
  cache = null;
}

/** The judging time for `wallMs`: never earlier than lastSeen. Moves lastSeen forward (at most one write a minute). */
async function judgeTime(state: State, wallMs: number): Promise<number> {
  if (wallMs > state.lastSeenMs) {
    if (wallMs - state.lastSeenMs > CLOCK_ADVANCE_LOG_MS) {
      // Support needs to see this. Either the install was down that long, or the clock jumped ahead (a bad time
      // source, a VM resume, a mistyped year), which a clock-repair licence from the publisher undoes (INSTALL.md).
      console.warn(`[licence] LICENCE_CLOCK_ADVANCE delta_seconds=${sec(wallMs - state.lastSeenMs)} from=${new Date(state.lastSeenMs).toISOString()} to=${new Date(wallMs).toISOString()}`);
    }
    state.lastSeenMs = wallMs;
    if (wallMs - state.touchedAt >= TOUCH_EVERY_MS) {
      state.touchedAt = wallMs;
      await prisma.installLicence.updateMany({ where: { id: ROW, lastSeen: { lt: new Date(wallMs) } }, data: { lastSeen: new Date(wallMs) } });
    }
  }
  return sec(licenceLib().effectiveNow(wallMs, state.lastSeenMs));
}

/** notice: the renewal, grace or read-only notice for this code (licence.cjs licenceNotice), the banner and admin e-mail text. */
export type EntitlementView = Licence.Entitlement & { code: string; licenceRequired: boolean; notice?: Licence.LicenceNotice | null };

/** The entitlement of `code` now. An ungated code is always active (its tenant switch is its only gate). */
export async function entitlement(code: string, wallMs = Date.now()): Promise<EntitlementView> {
  if (!licenceGatedCodes().has(code)) return { code, licenceRequired: false, state: 'active', exp: null, lic: null, renewDue: false };
  const state = await current(wallMs);
  const now = await judgeTime(state, wallMs);
  return { code, licenceRequired: true, ...licenceLib().entitlementOf(state.judged, code, state.inst, now) };
}

/** May `code` be read (loaded, shown, read, exported) now? */
export async function entitlementAllowsRead(code: string): Promise<boolean> {
  return (await entitlement(code)).state !== 'none';
}

/** May `code` write and run background work now? */
export async function entitlementAllowsWrite(code: string): Promise<boolean> {
  const s = (await entitlement(code)).state;
  return s === 'active' || s === 'grace';
}

/**
 * May the licensed SERVICE `code` (an add-on that registers no module) serve now? From a
 * signed package: only while its licence is active or in grace (a lapsed licence stops a service; there is no data to
 * keep readable). From source in a development tree: yes, as every ungated code. From an unsigned folder
 * elsewhere: only when `code` is on the core's allow-list of built-in codes (module-verify.cjs BUILT_IN_CODES; default
 * deny), so an add-on copied out of its package and loaded as a local extension does not serve for free. Like every check in a source core this is a contract boundary
 * (the Module EULA), not a sandbox.
 */
export async function featureEntitled(code: string): Promise<boolean> {
  if (licenceGatedCodes().has(code)) return entitlementAllowsWrite(code);
  if (bootTrust().devTree) return true;
  return moduleVerifier().isBuiltInCode(code);
}

/** Every licence-gated code of this install, plus every code a valid token lists, with its entitlement. */
export async function listEntitlements(wallMs = Date.now()): Promise<EntitlementView[]> {
  const state = await current(wallMs);
  const codes = new Set<string>([...licenceGatedCodes(), ...state.judged.flatMap((j) => j.claims.modules.map((m) => m.code))]);
  const now = await judgeTime(state, wallMs);
  return [...codes].sort().map((code) => {
    const e = licenceLib().entitlementOf(state.judged, code, state.inst, now);
    return { code, licenceRequired: licenceGatedCodes().has(code), ...e, notice: licenceLib().licenceNotice(code, e) };
  });
}

/** The install id (for the licence request a customer sends). */
export async function installId(): Promise<string> {
  return (await current()).inst;
}

export class LicenceImportError extends Error {}

/**
 * Import a licence token (the text of a licence file, or pasted). Refused unless it verifies against a trusted
 * licence key and names this install. Every term is kept; importing the same token twice is a no-op. A fresh token
 * repairs a forward clock jump (lastSeen reset). Audited.
 */
export async function importLicenceToken(text: string, actor: { userId: string; groupId?: string }, wallMs = Date.now()): Promise<{ lic: string; codes: string[]; exp: number; added: boolean }> {
  await ensureInstallLicence(wallMs); // the row exists from here on
  const token = String(text ?? '').trim();
  const { keys, retired } = licenceKeys();
  const v = licenceLib().verifyLicenceToken(token, keys, retired);
  if (!v.ok) throw new LicenceImportError(`licence refused: ${v.reason}`);
  const added = await prisma.$transaction(async (tx) => {
    // Two imports at once (two administrators, or setup and the API) are serialised on the row, and each reads
    // the tokens column only after it holds the lock, so neither drops the token the other just wrote.
    await tx.$queryRaw`SELECT "id" FROM "InstallLicence" WHERE "id" = ${ROW} FOR UPDATE`;
    const row = await tx.installLicence.findUnique({ where: { id: ROW } });
    if (!row) throw new LicenceImportError('licence refused: the install row is missing');
    const state = stateOfRow(row);
    if (v.claims.inst !== state.inst) throw new LicenceImportError(`licence refused: it is for install ${v.claims.inst}, this install is ${state.inst}`);
    const isNew = !state.judged.some((j) => j.id === tokenIdentity(token, v.claims));
    // Freshness is judged against the newest valid token held, so re-importing an old one never resets lastSeen.
    const iats = state.judged.map((j) => j.claims.iat);
    const newestIat = iats.length ? Math.max(...iats) : null;
    const before = sec(state.lastSeenMs);
    const after = licenceLib().lastSeenAfterImport(before, v.claims.iat, sec(wallMs), newestIat);
    // A jump reset moves the clock back for the NEW token only: every token already held keeps the clock it had seen
    // as its floor, so a token held (or hoarded and imported) before the reset can never be revived by it.
    const held: Held[] = state.held.map((h) => ({ token: h.token, floor: after < before ? Math.max(h.floor, before) : h.floor }));
    if (isNew) held.push({ token, floor: after });
    // Never below the clock already seen (milliseconds included) unless this import IS the jump reset: a whole-second
    // write of the same second would otherwise move lastSeen back by its milliseconds.
    const lastSeen = new Date(after < before ? after * 1000 : Math.max(after * 1000, state.lastSeenMs));
    await tx.installLicence.update({ where: { id: ROW }, data: { lastSeen, tokens: held as unknown as Prisma.InputJsonValue } });
    await createSystemAuditLog('LICENCE_IMPORTED', actor, 'InstallLicence', ROW, { lic: v.claims.lic, kid: v.kid, retiredKey: v.retired, codes: v.claims.modules.map((m) => m.code), exp: v.claims.exp, dist: v.claims.dist ?? null, added: isNew, lastSeen: lastSeen.toISOString() }, tx);
    return isNew;
  });
  resetLicenceCache();
  return { lic: v.claims.lic, codes: v.claims.modules.map((m) => m.code), exp: v.claims.exp, added };
}
