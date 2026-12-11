/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Licence tokens and the entitlement of a module code. Pure: no I/O, no clock of its own (the caller passes `now`).
 *
 * A LICENCE TOKEN is a compact JWS, the text of a licence file (import it as the file or paste it):
 *   base64url(header) "." base64url(payload) "." base64url(Ed25519 signature over the first two parts)
 *   header   { alg: "EdDSA", typ: "neleus-licence", kid }   kid: a licence key in module-trust.json `licence`
 *   payload  { lic, inst, org, modules: [{ code, versions }], iat, nbf, exp, grace, dist }
 *            iat, nbf and exp are seconds since the epoch; grace is days (30 when absent or malformed).
 *
 * THE STATES of a module code at `now`, over every valid token for this install that lists the code:
 *   active    now < exp
 *   grace     exp <= now < exp + grace days      (the renewal banner)
 *   readonly  exp + grace <= now                 (loaded, readable and exportable; no writes, no crons)
 *   none      no valid token lists the code      (still loaded, but every route answers 403, reads included; it
 *                                                  leaves the navigation, no crons; data exportable with the module CLI)
 * The best state wins (active over grace over readonly; the later exp breaks a tie), so two tokens with
 * different terms give a code the better of the two, and two codes on different tokens have independent states.
 * A token not yet valid (now < nbf), for another install, signed by an unknown key or malformed counts for nothing.
 * A token signed by a RETIRED licence key (module-trust.json `licenceRetired`: verify-only, after a planned rotation)
 * grants at most readonly: the read-only right and security installs survive the rotation (the Module EULA),
 * nothing more.
 * `renewDue` is true from exp - 30 days on.
 *
 * THE CLOCK. The caller keeps a monotonic `lastSeen` and passes now = max(wall clock, lastSeen) (effectiveNow), so
 * setting the clock back never extends a term. Importing a freshly signed token (issued after every token held) repairs
 * a forward clock jump: lastSeen becomes max(token iat, wall clock) when the wall clock is not earlier than that iat
 * (lastSeenAfterImport).
 * There is no remote check and no kill switch: a token expires on its own clock and nothing else ends it.
 */
const crypto = require('node:crypto');

const DAY = 86400;
const DEFAULT_GRACE_DAYS = 30;
const RENEW_NOTICE_DAYS = 30;
const RANK = { none: 0, readonly: 1, grace: 2, active: 3 };

const b64u = (buf) => Buffer.from(buf).toString('base64url');
const fromB64u = (s) => Buffer.from(s, 'base64url');
const isSeconds = (n) => Number.isInteger(n) && n >= 0;

/**
 * Verify the token text against the licence keys (kid -> KeyObject) and, when given, the retired licence keys (verify
 * only). Returns { ok: true, claims, kid, retired } (retired: signed by a retired key, so it grants at most readonly)
 * or { ok: false, reason }. Never throws for a bad token.
 */
function verifyLicenceToken(text, keys, retiredKeys) {
  const fail = (reason) => ({ ok: false, reason });
  const token = String(text ?? '').trim();
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return fail('not a licence token (three base64url parts)');
  let header, claims;
  try { header = JSON.parse(fromB64u(parts[0]).toString('utf8')); claims = JSON.parse(fromB64u(parts[1]).toString('utf8')); } catch { return fail('the token parts are not JSON'); }
  if (header?.alg !== 'EdDSA' || header.typ !== 'neleus-licence' || typeof header.kid !== 'string') return fail('header needs alg EdDSA, typ neleus-licence and a kid');
  const retired = !keys.has(header.kid) && !!retiredKeys?.has(header.kid);
  const key = keys.get(header.kid) ?? (retired ? retiredKeys.get(header.kid) : undefined);
  if (!key) return fail(`signed by unknown key "${header.kid.slice(0, 64)}"`); // the kid is unauthenticated text: capped
  let good = false;
  try { good = crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'), key, fromB64u(parts[2])); } catch { good = false; }
  if (!good) return fail('signature does not match');
  if (typeof claims?.lic !== 'string' || !claims.lic) return fail('lic is missing');
  if (typeof claims.inst !== 'string' || !claims.inst) return fail('inst is missing');
  if (!isSeconds(claims.iat) || !isSeconds(claims.nbf) || !isSeconds(claims.exp)) return fail('iat, nbf and exp must be whole seconds');
  if (claims.exp <= claims.nbf) return fail('exp must be after nbf');
  if (!Array.isArray(claims.modules) || claims.modules.some((m) => typeof m?.code !== 'string' || !/^[A-Z][A-Z0-9_]*$/.test(m.code))) return fail('modules must list codes');
  return { ok: true, claims, kid: header.kid, retired };
}

/** The grace of a token in days: its own `grace` when it is a whole number of days, else the standard 30. */
const graceDays = (claims) => (Number.isInteger(claims.grace) && claims.grace >= 0 && claims.grace <= 366 ? claims.grace : DEFAULT_GRACE_DAYS);

/** The state one verified token gives `code` at `now` (seconds), for install `inst`. A token of a retired key
 *  (`retired` true) gives at most readonly. */
function tokenState(claims, code, inst, now, retired = false) {
  if (claims.inst !== inst || now < claims.nbf || !claims.modules.some((m) => m.code === code)) return 'none';
  if (retired) return 'readonly';
  if (now < claims.exp) return 'active';
  if (now < claims.exp + graceDays(claims) * DAY) return 'grace';
  return 'readonly';
}

/**
 * The entitlement of `code` at `now` (seconds) over held tokens [{ claims, floor, retired? }]: { state, exp, lic, renewDue },
 * where exp is in seconds (null when none). Each token is judged at max(now, its floor): the clock it had seen when a
 * jump reset moved lastSeen back, so a reset can only ever revive the token that caused it. The best state wins;
 * the later exp breaks a tie. A token's `versions` claim is carried but not judged here (the version check belongs
 * to the install of a versioned package).
 */
function entitlementOf(held, code, inst, now) {
  let best = null;
  let bestState = 'none';
  let bestAt = now;
  for (const { claims: c, floor, retired } of held) {
    const at = Math.max(now, floor ?? 0);
    const s = tokenState(c, code, inst, at, !!retired);
    if (RANK[s] > RANK[bestState] || (s !== 'none' && s === bestState && c.exp > best.exp)) { best = c; bestState = s; bestAt = at; }
  }
  if (!best) return { state: 'none', exp: null, lic: null, renewDue: false };
  // A renewal imported in advance (a valid token for this install and code that starts by the time this term ends and
  // runs past it) means nothing is due: the notice goes away the moment the renewal file is imported.
  const renewed = held.some(({ claims: c, retired }) => c !== best && !retired && c.inst === inst && c.modules.some((m) => m.code === code) && c.nbf <= best.exp && c.exp > best.exp);
  return { state: bestState, exp: best.exp, lic: best.lic, renewDue: !renewed && bestAt >= best.exp - RENEW_NOTICE_DAYS * DAY, grace: graceDays(best) };
}

/** The time the entitlement is judged at: the wall clock, never earlier than the last time seen. */
function effectiveNow(wall, lastSeen) {
  return Math.max(wall, lastSeen ?? 0);
}

/**
 * lastSeen after importing a token issued at `iat`, given the newest iat of the tokens already held (`newestIat`,
 * null for none). A FRESH token (issued after every token held) with a wall clock not earlier than its iat resets
 * lastSeen to max(iat, wall): the repair of a forward jump. Anything else (an old token re-imported, a wall clock
 * behind the token) only lets lastSeen grow, so a clock set back can never be laundered through an import.
 */
function lastSeenAfterImport(lastSeen, iat, wall, newestIat) {
  const fresh = newestIat === null || newestIat === undefined || iat > newestIat;
  if (fresh && wall >= iat) return Math.max(iat, wall);
  return Math.max(lastSeen ?? 0, iat);
}

/** Write a licence token (tests and the issuance tooling; the production licence key never lives in a checkout). */
function signLicenceToken(claims, { privateKey, kid }) {
  const h = b64u(JSON.stringify({ alg: 'EdDSA', typ: 'neleus-licence', kid }));
  const p = b64u(JSON.stringify(claims));
  return `${h}.${p}.${b64u(crypto.sign(null, Buffer.from(`${h}.${p}`, 'ascii'), privateKey))}`;
}

/**
 * Does a package `version` (x.y.z) fall inside a token's `versions` claim for its code? The claim is absent or "*"
 * (any version), an exact "x.y.z", or a caret "^x", "^x.y" or "^x.y.z" (same major and not older; missing parts are
 * 0; for major 0 the minor is pinned, as npm does). Anything else is false: an unreadable range never widens a licence.
 */
function versionInRange(range, version) {
  const v = String(version).match(/^(\d+)\.(\d+)\.(\d+)$/);
  if (!v) return false;
  if (range === undefined || range === null || range === '*') return true;
  const r = String(range).match(/^(\^)?(\d+)(?:\.(\d+)(?:\.(\d+))?)?$/);
  if (!r) return false;
  const [vM, vm, vp] = v.slice(1).map(Number);
  const [rM, rm, rp] = [r[2], r[3] ?? '0', r[4] ?? '0'].map(Number);
  if (!r[1]) return r[3] !== undefined && r[4] !== undefined && vM === rM && vm === rm && vp === rp;
  if (vM !== rM || (rM === 0 && r[3] !== undefined && vm !== rm)) return false;
  return vm > rm || (vm === rm && vp >= rp);
}

const utcDay = (sec) => new Date(sec * 1000).toISOString().slice(0, 10);

/**
 * The notice the administrators of an install see for one module code's entitlement `e` (the
 * Module EULA): the in-app banner and the admin e-mail say the same text. null when nothing is due; otherwise
 * { level, lastDay, graceEnd, text }, level 'renew' (active, from exp - 30 days), 'grace' or 'readonly'. Dates are
 * UTC days: lastDay is the last day of the paid term (exp is 00:00 of the day after), graceEnd the last grace day,
 * from the token's own grace (e.grace, the standard 30 when absent), the same number the state is judged by.
 * A state of none says nothing: a module without a licence answers 403 on every route and leaves the navigation, and
 * its data stays exportable with `npm run module -- export <code>`.
 */
function licenceNotice(code, e) {
  if (!e || e.exp === null || e.exp === undefined) return null;
  const level = e.state === 'readonly' ? 'readonly' : e.state === 'grace' ? 'grace' : e.state === 'active' && e.renewDue ? 'renew' : null;
  if (!level) return null;
  const lastDay = utcDay(e.exp - DAY);
  const g = Number.isInteger(e.grace) && e.grace >= 0 && e.grace <= 366 ? e.grace : DEFAULT_GRACE_DAYS;
  const graceEnd = utcDay(e.exp + (g - 1) * DAY);
  const where = 'import the new licence file under Settings, Licences';
  const text = {
    renew: `The licence for ${code} ends on ${lastDay}. To keep using it, renew with the module's publisher or your partner, then ${where}.`,
    grace: `The licence for ${code} ended on ${lastDay}. ${code} keeps working until ${graceEnd}; after that it becomes read-only. Nothing is deleted. To renew, contact the module's publisher or your partner, then ${where}.`,
    readonly: `The licence for ${code} ended on ${lastDay}. ${code} is now read-only: you can view and export its data, but not add or change records. Nothing is deleted. To renew, contact the module's publisher or your partner, then ${where}.`,
  }[level];
  return { level, lastDay, graceEnd, text };
}

module.exports = {
  DAY, DEFAULT_GRACE_DAYS, RENEW_NOTICE_DAYS,
  verifyLicenceToken, graceDays, tokenState, entitlementOf, effectiveNow, lastSeenAfterImport, signLicenceToken, versionInRange, licenceNotice,
};
