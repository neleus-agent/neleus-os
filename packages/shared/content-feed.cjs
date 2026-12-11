/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Signed content feeds: the file format and the import decision. Pure: no I/O, no clock of its own.
 *
 * A FEED is content that belongs to a licensed module and goes out of date (question sets, control mappings, regulatory
 * content). It is delivered as one text file (`<feed>-<seq>-<lic>.nfeed`), a compact JWS like a licence file:
 *   base64url(header) "." base64url(payload) "." base64url(Ed25519 signature over the first two parts)
 *   header   { alg: "EdDSA", typ: "neleus-feed", kid }   kid: a FEED key of module-trust.json (`feed`: the release
 *            key family, under a key id of its own). Only a feed key signs a feed: a module package key, a licence key
 *            or a retired licence key never verifies one, and a feed key never verifies a package or a licence.
 *   payload  { schema: 2, feed, code, seq, issuedAt, lic, title?, provenance, withdraws?, content }
 *            feed      the feed id, lower case (e.g. "example-feed")
 *            code      the module code the feed belongs to (its entitlement decides the import)
 *            seq       the feed's sequence number, a whole number from 1 that only ever grows (the rollback guard)
 *            issuedAt  seconds since the epoch, information only (it never moves the licence clock)
 *            lic       THE WATERMARK: the licence the feed was issued under. It is inside the signed bytes, so a copy
 *                      cannot lose it and still verify, and import accepts the feed only on an install that holds a
 *                      licence file with that lic listing `code`.
 *            provenance  how the content was made, inside the signed bytes so it travels with every copy (AI Act
 *                      article 50(2)): { authoring: "ai-assisted" | "human", aiSystem (required when ai-assisted: the
 *                      system that helped, never a persona), humanReview: { by: the publisher that reviewed it and
 *                      takes editorial responsibility, date: YYYY-MM-DD } }. Required: a feed without it is refused.
 *            withdraws a list of earlier seq numbers of the same feed that this edition withdraws as defective (within
 *                      the correction period of the Module EULA). Each is below seq. The module retires what those
 *                      editions created and applies this edition's content as the correction.
 *            content   the module's own content document; the module that owns `code` validates and applies it.
 * The signature is checked against the same trust file and the same rules as a package (module-verify.cjs): a
 * revoked kid or key is never trusted; only the `feed` keys verify a feed.
 *
 * THE IMPORT DECISION (importDecision), in order:
 *   1. the install holds a valid licence file with lic = the feed's lic that lists the feed's code (else refused:
 *      a feed issued for another licence);
 *   2. the module code is active or in grace (the Module EULA: no new feed after the grace period, so readonly and
 *      none refuse every new content; there is no security exception for feeds, security fixes ship as module
 *      releases). Content imported before stays in the module, readable and exportable. The one exception is
 *      a WITHDRAWAL (an edition with `withdraws`): in readonly it is still imported, as a withdrawal only (the
 *      defective content is retired, no new content is added), so a customer is never left holding a defective
 *      edition the publisher withdrew;
 *   3. seq is not below the last seq imported for this feed id (a lower one is a rollback, refused); the same seq again
 *      is allowed and re-applies, so a database restored from a backup can take the same feed again.
 */
const crypto = require('node:crypto');
const licence = require('./licence.cjs');

const TYP = 'neleus-feed';
const MAX_FEED_BYTES = 32 * 1024 * 1024;
const FEED_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CODE = /^[A-Z][A-Z0-9_]*$/;
const LIC = /^[A-Za-z0-9._:-]{1,128}$/;
const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const NAME = /^[^|\u0000-\u001f]{1,80}$/; // a name that fits a tag: no separator, no control character
const isDay = (s) => typeof s === 'string' && DAY.test(s) && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;

/** Why a provenance record is malformed, or null. */
function provenanceProblem(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) return 'provenance is required (how the content was made and who reviewed it)';
  if (p.authoring !== 'ai-assisted' && p.authoring !== 'human') return 'provenance.authoring must be "ai-assisted" or "human"';
  if (p.authoring === 'ai-assisted' && (typeof p.aiSystem !== 'string' || !NAME.test(p.aiSystem))) return 'provenance.aiSystem must name the AI system that helped (at most 80 characters, no |)';
  if (p.authoring === 'human' && p.aiSystem !== undefined) return 'provenance.aiSystem is only for ai-assisted content';
  const r = p.humanReview;
  if (!r || typeof r !== 'object' || typeof r.by !== 'string' || !NAME.test(r.by) || !isDay(r.date)) return 'provenance.humanReview must be { by: the reviewing publisher, date: YYYY-MM-DD }';
  return null;
}

const b64u = (buf) => Buffer.from(buf).toString('base64url');

/** Write a feed file's text (the publisher's build tool; the production release key never lives in a checkout). */
function signFeed(payload, { privateKey, kid }) {
  const problem = payloadProblem(payload);
  if (problem) throw new Error(`not a feed payload: ${problem}`);
  const h = b64u(JSON.stringify({ alg: 'EdDSA', typ: TYP, kid }));
  const p = b64u(JSON.stringify(payload));
  return `${h}.${p}.${b64u(crypto.sign(null, Buffer.from(`${h}.${p}`, 'ascii'), privateKey))}`;
}

/** Why a payload is not a feed payload, or null. */
function payloadProblem(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) return 'the payload is not an object';
  if (f.schema !== 2) return 'schema must be 2';
  if (typeof f.feed !== 'string' || !FEED_ID.test(f.feed)) return 'feed must be a lower-case feed id';
  if (typeof f.code !== 'string' || !CODE.test(f.code)) return 'code must be a module code';
  if (!Number.isSafeInteger(f.seq) || f.seq < 1) return 'seq must be a whole number from 1';
  if (!Number.isSafeInteger(f.issuedAt) || f.issuedAt < 0) return 'issuedAt must be whole seconds';
  if (typeof f.lic !== 'string' || !LIC.test(f.lic)) return 'lic (the watermark) must be a licence id';
  if (f.title !== undefined && (typeof f.title !== 'string' || f.title.length > 200)) return 'title must be a short text';
  const prov = provenanceProblem(f.provenance);
  if (prov) return prov;
  if (f.withdraws !== undefined && (!Array.isArray(f.withdraws) || !f.withdraws.length || f.withdraws.length > 100
    || f.withdraws.some((n) => !Number.isSafeInteger(n) || n < 1 || n >= f.seq) || new Set(f.withdraws).size !== f.withdraws.length)) return 'withdraws must list distinct earlier seq numbers of this feed';
  if (!f.content || typeof f.content !== 'object' || Array.isArray(f.content)) return 'content must be an object';
  return null;
}

/**
 * Verify a feed file's text against the trust of the installation (module-verify.cjs readTrust: `release` kid ->
 * KeyObject without any revoked key, `revoked` kids). Returns { ok: true, feed, kid } or { ok: false, reason }.
 * Never throws for a bad feed.
 */
function verifyFeed(text, trust) {
  const fail = (reason) => ({ ok: false, reason });
  try {
    const raw = String(text ?? '');
    if (Buffer.byteLength(raw, 'utf8') > MAX_FEED_BYTES) return fail('the feed file is too large');
    const parts = raw.trim().split('.');
    if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return fail('not a feed file (three base64url parts)');
    let header, feed;
    try { header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8')); } catch { return fail('the feed header is not JSON'); }
    if (header?.alg !== 'EdDSA' || header.typ !== TYP || typeof header.kid !== 'string' || !header.kid) return fail(`header needs alg EdDSA, typ ${TYP} and a kid`);
    const kid = header.kid.slice(0, 64); // unauthenticated text: capped in every message
    if (trust?.error) return fail(`this core's trust file is unreadable, so no feed can verify: ${trust.error}`);
    if (trust?.revoked?.has(header.kid)) return fail(`signed by revoked key "${kid}"`);
    const key = trust?.feed?.get(header.kid);
    if (!key) return fail(trust?.release?.has(header.kid)
      ? `signed by "${kid}", a module package key: a feed is signed only by a feed key of this core's trust file`
      : `signed by unknown key "${kid}" (a feed is signed by a feed key of this core's trust file)`);
    let good = false;
    try { good = crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'), key, Buffer.from(parts[2], 'base64url')); } catch { good = false; }
    if (!good) return fail('signature does not match: the feed was changed after it was signed, or signed by another key');
    try { feed = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return fail('the feed payload is not JSON'); }
    const problem = payloadProblem(feed);
    if (problem) return fail(`the feed payload is malformed: ${problem}`);
    return { ok: true, feed, kid: header.kid };
  } catch (e) {
    return fail(`could not be verified: ${e.message}`);
  }
}

/**
 * May the verified `feed` be imported? `held` is the install's VERIFIED licence tokens [{ claims, floor, retired? }]
 * (as for installDecision), `inst` the Install ID, `now` seconds (already max(wall, lastSeen)), `last` the record of
 * the last import of this feed id ({ seq } or null). Returns { ok, why, state, reapply, withdrawOnly }.
 */
function importDecision(feed, held, inst, now, last) {
  const watermarked = held.some((h) => h.claims.inst === inst && h.claims.lic === feed.lic && h.claims.modules.some((m) => m.code === feed.code));
  if (!watermarked) return { ok: false, state: null, why: `this feed was issued under licence ${feed.lic}, which this installation does not hold for ${feed.code}: import that licence file first, or ask for the feed issued under your own licence` };
  const e = licence.entitlementOf(held, feed.code, inst, now);
  const withdrawal = Array.isArray(feed.withdraws) && feed.withdraws.length > 0;
  const older = last && Number.isSafeInteger(last.seq) && feed.seq < last.seq;
  if (e.state === 'readonly' && withdrawal && !older) return { ok: true, state: e.state, reapply: !!last && feed.seq === last.seq, withdrawOnly: true, why: `licence ${e.lic} (readonly): ${feed.feed} ${feed.seq} withdraws edition ${feed.withdraws.join(', ')} as defective; the withdrawal is applied, no new content is added after the grace period` };
  if (e.state === 'readonly') return { ok: false, state: e.state, why: `the licence for ${feed.code} has lapsed (read-only): no new feed is imported after the grace period. Content imported before stays readable and exportable. Renew, import the new licence file, then import the feed again` };
  if (e.state !== 'active' && e.state !== 'grace') return { ok: false, state: e.state, why: `no valid licence of this installation lists ${feed.code}: import the licence file first` };
  if (last && Number.isSafeInteger(last.seq) && feed.seq < last.seq) return { ok: false, state: e.state, why: `${feed.feed} ${feed.seq} is older than ${feed.feed} ${last.seq}, imported before (a feed never goes back)` };
  const reapply = !!last && feed.seq === last.seq;
  return { ok: true, state: e.state, reapply, withdrawOnly: false, why: `licence ${e.lic} (${e.state})${reapply ? `; ${feed.feed} ${feed.seq} was imported before and is applied again` : ''}` };
}

module.exports = { TYP, MAX_FEED_BYTES, FEED_ID, signFeed, payloadProblem, provenanceProblem, verifyFeed, importDecision };
