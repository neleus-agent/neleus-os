/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus subagent sync — the DB registry is the source of truth for WHICH agents are live.
// Reads enabled agents from the GRC sidecar (:3001, unified `neleus_grc`) and writes one subagent file per
// agent to the roster folder (`.neleus/agents/`, ROSTER_DIR in ./extensions.mjs), so Neleus (the main loop)
// can delegate to exactly the enabled spine. An installed extension may ask for the same roster in another
// folder as well (api.rosterDir). Neleus itself is the orchestrator (the main session), not a subagent, so it
// is excluded.
//
// This reads no database directly. It calls
// GET /api/registry/agents?enabled=true on the sidecar with a least-privilege machine API key
// (scope `registry:read`) read from `secrets/registry-api-key` (or the NELEUS_REGISTRY_API_KEY env).
// The sidecar must be up (the desktop auto-starts it; otherwise `npm run dev`).
//
//   node apps/brain/sync-agents.mjs
import { readFile, writeFile, mkdir, readdir, unlink, rename } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { repoRoot } from '../../packages/repo-root/index.mjs';
import { listPersonas, personaOverlay, mergeFrontmatter, parseFrontmatter } from '../../packages/shared/agent-catalogue.mjs';
import { extensionGrants, extensionRosterDirs } from './extensions.mjs';
import { floorCodes, legacyFloorSet } from '../../packages/shared/floor-registry.mjs';
import { sidecarGate } from '../../packages/shared/sidecar-gate.mjs';

const ROOT = repoRoot();
// Run by hand (npm run agents:sync) this file is its own process, and the API port of this install is in the root
// .env. Imported (the brain, a test), it reads no file: the importing process carries the environment.
const DIRECT = !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (DIRECT) { try { process.loadEnvFile(path.join(ROOT, '.env')); } catch { /* no .env: the default port */ } }
const OUTS = extensionRosterDirs().map((d) => path.join(ROOT, ...d.split('/')));

const SIDECAR_PORT = Number(process.env.NELEUS_SIDECAR_PORT || 3001);
const SIDECAR = `http://127.0.0.1:${SIDECAR_PORT}`;
// The registry key leaves for the API only after the listener proves it holds this installation's per-boot API
// secret (packages/shared/sidecar-gate.mjs); a listener that cannot prove it receives nothing.
const ensureSidecarProven = sidecarGate({ root: ROOT, url: SIDECAR });

// The machine key: env override wins (CI), else the gitignored secrets/ file (minted by
// `npm run setup`). Fail loud rather than silently sync nothing.
async function registryApiKey() {
  const fromEnv = process.env.NELEUS_REGISTRY_API_KEY?.trim();
  if (fromEnv) return fromEnv;
  try {
    const k = (await readFile(path.join(ROOT, 'secrets', 'registry-api-key'), 'utf8')).trim();
    if (k) return k;
  } catch { /* falls through to the error below */ }
  throw new Error('no registry API key — set NELEUS_REGISTRY_API_KEY or run `npm run setup`');
}

// Fetch the enabled roster from the sidecar (replaces prisma.agent.findMany). Returns raw agent rows,
// the same scalar shape the direct Prisma read produced.
export async function fetchEnabledAgents() {
  const key = await registryApiKey();
  await ensureSidecarProven();
  let res;
  try {
    // 'key-tenant' = explicit home-tenant declaration (tenant-less machine calls refuse).
    // Bounded: a listener that accepts and never answers must not hold a turn (the brain syncs before one).
    res = await fetch(`${SIDECAR}/api/registry/agents?enabled=true`, { headers: { 'X-API-Key': key, 'X-Acting-Group-Id': 'key-tenant' }, signal: AbortSignal.timeout(15000) });
  } catch (e) {
    throw new Error(`sidecar unreachable at ${SIDECAR} — is it running? (${e.message})`);
  }
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`registry API ${res.status} ${res.statusText}${body ? ' — ' + body.slice(0, 200) : ''}`);
  }
  const json = await res.json();
  const agents = json?.data?.agents;
  if (!Array.isArray(agents)) throw new Error('registry API returned no agents array');
  return agents;
}

// Opt-in catalogue source: build the same rows straight from
// catalogue/agents/*.md in THIS installation, so it can render its own personas without seeding
// or reading the live DB registry. Mirrors the scalar mapping of apps/api/prisma/seed-agents.ts
// (enabled, title, scope, boundary, floors, model, nickname, personaPath). Default stays the DB.
//   node apps/brain/sync-agents.mjs --from-catalogue    (or SYNC_AGENTS_SOURCE=catalogue)
const FROM_CATALOGUE = process.argv.includes('--from-catalogue') || process.env.SYNC_AGENTS_SOURCE === 'catalogue';
// The floors are the registry's: the core's and those the installed extensions register (extensions.mjs, imported
// above, has loaded them before this module runs).
const asList = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]);
function catalogueFloors(fm) {
  if (fm.floors !== undefined) {
    const list = asList(fm.floors).map((v) => String(v).toUpperCase());
    const known = floorCodes();
    return list.length && list.every((v) => known.includes(v)) ? [...new Set(list)] : [];
  }
  return legacyFloorSet(String(fm.floor ?? '').toLowerCase()) || [];
}
async function catalogueAgents() {
  const rows = [];
  // Every persona folder the checkout carries, each with its installation overlay merged (as seed-agents.ts).
  for (const p of listPersonas(ROOT)) {
    let fm = parseFrontmatter(await readFile(p.abs, 'utf8')).data;
    const ov = personaOverlay(ROOT, p.slug);
    if (ov) fm = mergeFrontmatter(fm, parseFrontmatter(await readFile(ov.abs, 'utf8')).data);
    if (!fm.name || !fm.enabled) continue;
    rows.push({
      name: String(fm.name),
      title: fm.title ?? null,
      scope: fm.scope ?? null,
      boundary: fm.boundary ?? null,
      floors: catalogueFloors(fm),
      model: fm.model ?? null,
      nicknames: asList(fm.nickname).map(String),
      personaPath: p.rel,
    });
  }
  return rows;
}

// Hub-and-spoke: subagents hold NO connectors — only read/analysis tools (the broker gates them anyway).
// Bob holds no web tools (WebSearch/WebFetch): web + write + shell in one seat is the lethal-trifecta
// shape, so web research runs through the hub. Keep this conservative.
// Shell: the engineering specialists run commands to do their job — Bob builds/tests what he
// writes, Hephaestus runs tests/lint to review. Every command still hits the broker gate (allowlist /
// one-click approval / destructive-denylist), exactly like Neleus's own run_command.
const SHELL = ['mcp__neleus__run_command', 'mcp__neleus__stop_command', 'mcp__neleus__read_command'];
// Model providers (Bob). ONE OpenAI-compatible surface (`mcp__llm__*`) over the provider rows the
// installation configured (a local model server, or hosted rows flagged EU / non-EU) — offload a generation
// as a broker-gated TOOL. The connector enforces per-provider sovereignty itself. All three tools are
// benign (run = a completion; list_* = reads) → the broker auto-allows the whole connector.
const LLM = ['run', 'list_models', 'list_providers'].map((t) => `mcp__llm__${t}`);
// The core's own grants. Every other connector tool an agent holds comes from the installed extension that
// brings the connector (extensionGrants): with none installed, an agent holds exactly what is listed here.
const TOOLS_FOR = (name) => {
  const base = ['Read', 'Grep', 'Glob', 'TodoWrite'];
  // Bob — engineering (architecture, build, frontend/design system, dependency vetting). Write tools
  // (broker-gated; default-denied unless build mode is armed, then per-edit Approve/Deny), shell to
  // build/test his work, and the external-LLM connector (a second opinion / bulk offload; the broker
  // auto-allows + audits it). WebSearch/WebFetch are held (see the SHELL note).
  if (name === 'Bob') return [...base, 'Write', 'Edit', 'MultiEdit', ...SHELL, ...LLM, ...extensionGrants(name)];
  // Hephaestus reviews — no write, but shell so he can run tests/lint/typecheck against the change.
  if (name === 'Hephaestus') return [...base, ...SHELL, ...extensionGrants(name)];
  return [...base, ...extensionGrants(name)];
};
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// The always-baked binding operating-policy floor. Appended to EVERY synced subagent so it boots
// with the governance rules in context (deterministic, zero runtime cost). Keep it terse — it costs
// context on every spawn (and counts against the very checkpoint budget it references).
const POLICY_FLOOR = [
  '',
  '## Operating policy (binding)',
  'You operate under NELEUS governance. These rules are binding; some are hard-enforced by the broker.',
  '1. **Return contract.** Your deliverable IS the typed envelope named in the Output section of your persona: `status` (ok | blocked | changes_requested) leading, then the sections of that envelope. Fold your progress (done, still open, next steps, open questions, evidence refs) into it; return the bare **done · in-progress · next-steps · open-questions · evidence-refs** payload only at a context checkpoint or when your persona names no envelope. When the task itself fixes an exact output format (for example "Return ONLY the JSON object"), that format wins over the envelope.',
  '2. **You do not write the vault.** You hold no vault-write tools by design. To record anything, put it in your return payload — Neleus (sole vault-writer) persists it. This is the sanctioned path, not a limitation to work around.',
  '3. **Context checkpoint (~45%).** Near ~45% of your context budget, STOP starting new work; return your progress payload so Neleus persists it and hands off to a fresh agent. The broker will DENY new work-expanding tool calls past budget — that is expected; just return your progress.',
  '4. **No floating markdown — body vs evidence.** A living document\'s **body** belongs in its node\'s **working doc** (mutable, versioned, hash-chained); the node\'s `notes` is a **short pointer** naming where the body lives, never the body itself. At a trigger (decision made, status → terminal, sign-off) that body is **frozen** into a tamper-evident evidence attachment — the claim as it stood at that moment. So mark each payload item **body** (→ working doc) or **evidence** (→ frozen record) and let Neleus persist it: don\'t leave conclusions in loose files, don\'t hand-build an evidence blob, don\'t duplicate derivable status.',
  '5. **Separation of duties.** Never approve/verify/authorise your own output; never propose AND verify the same governed action. Accountability is human; you execute and attribute.',
  '6. **Escalate, don\'t guess.** Put unknowns in open-questions rather than inventing facts (cite the exact source or flag the gap). Irreversible/high-consequence actions need human sign-off — surface them, don\'t take them.',
  // Rule 1 still wins: an exact output format set by the task overrides the envelope.
  '7. **Envelope selection.** When your persona names several typed envelopes, pick the one named for the lens the task asks for, state its `type` field first, and fill every named field of it (`type`, `from`, `task_id`, `status`, `summary`, `payload`, `provenance`, `ts`), with an empty value or "none" rather than a dropped field. One envelope per lens: never fold two lenses into one envelope; a task that spans two lenses returns two envelopes, or one plus a referral to the seat that owns the other.',
  '8. **Search discipline.** Pass the narrowest directory as the `path` argument of Grep and Glob (for example `apps/api/src`, `apps/brain`); never embed the directory in the pattern, and never search from the workspace root. On a scope refusal, retry one level down in a folder the refusal names as allowed, or Read a known file.',
  '9. **Never an empty turn.** A refusal, a missing tool or a blocked read never ends your turn with nothing. Deliver the provisional work with each unverified point marked CONFIRM, then state exactly what is needed to finish it. Status follows the truth: `blocked` when you could not do the task, `changes_requested` when you delivered part of it, `ok` only when it is complete; a refusal is never `ok`.',
].join('\n');

// The floor above reaches only the synced SUBAGENT files; Neleus itself (the main loop,
// excluded from the sync below) would otherwise never receive the doctrine it must apply. This is the same floor
// phrased for the sole vault-writer; brain/server.mjs imports it and appends it to Neleus's system
// prompt (systemAppend), mirroring the subagent injection. Kept here next to POLICY_FLOOR so both
// floors live in ONE source and doctrine drift shows up in a single diff.
export const NELEUS_POLICY_FLOOR = [
  '',
  '## Operating policy (binding)',
  'You operate under NELEUS governance. These rules are binding on you exactly as their subagent counterparts bind every specialist you spawn.',
  '1. **No floating markdown — body vs evidence.** A living document\'s **body** belongs in its node\'s **working doc** (mutable, versioned, hash-chained); the node\'s `notes` is a **short pointer** naming where the body lives, never the body itself. At a trigger (decision made, status → terminal, sign-off) that body is **frozen** into a tamper-evident evidence attachment — the claim as it stood at that moment. As sole vault-writer, persist every recordable result as **body** (→ working doc) or **evidence** (→ frozen record): no conclusions in loose files, no hand-built evidence blobs, no duplicated derivable status.',
  '2. **Separation of duties.** Never approve/verify/authorise your own output; never propose AND verify the same governed action. Accountability is human; you execute and attribute.',
  '3. **Escalate, don\'t guess.** Put unknowns to the principal rather than inventing facts (cite the exact source or flag the gap). Irreversible/high-consequence actions need human sign-off — surface them, don\'t take them.',
].join('\n');

const enabledAgents = () => (FROM_CATALOGUE ? catalogueAgents() : fetchEnabledAgents()); // enabled=true, ordered by name asc (server-side)

/**
 * Write the roster folders from the enabled agents. The agents are read FIRST: when the registry cannot be read
 * this throws before a file is touched, so a roster that was good stays as it is. Returns { written, skipped }.
 * `outs`, `fetchAgents` and `log` are replaced in tests.
 */
export async function syncRoster({ outs = OUTS, fetchAgents = enabledAgents, log = console, ifChanged = false, remove = unlink } = {}) {
  const agents = await fetchAgents();
  if (!Array.isArray(agents)) throw new Error('the agent registry returned no list of agents');
  // A turn's re-check (ifChanged): when the registry answers what the last sync here wrote, no file is touched.
  const registryPrint = JSON.stringify([outs, agents]);
  if (ifChanged && registryPrint === lastRegistryPrint) return { written: 0, skipped: 0, unchanged: true };
  lastRegistryPrint = null;
  // The folder is never empty or half written for a reader: each file is written beside its place and moved in
  // (so it is the old text or the new, never a part), and only then are the synced files of agents that are no
  // longer written removed (see the end of this function).
  for (const OUT of outs) await mkdir(OUT, { recursive: true });
  const kept = new Set();

  if (FROM_CATALOGUE) log.log(`[sync] source: catalogue/agents/*.md in ${ROOT} (opt-in; the DB registry was not read)`);
  const live = agents.filter((a) => a.name !== 'Neleus'); // Neleus is the main loop, not a subagent
  let written = 0;

  let skipped = 0;
  for (const a of live) {
    // Pull the behaviour text (the persona body) from the source .md the registry points at.
    // A missing/unreadable/empty persona must never be swallowed by a bare catch{}, or
    // the agent syncs BODY-LESS, silently. Refuse per-agent instead: warn loudly and skip — a visibly
    // absent subagent beats a functioning-looking empty one. (Not the whole-sync abort: the roster folders
    // are already cleared at this point, so aborting here would leave an EMPTY roster.)
    let body = '';
    try {
      body = parseFrontmatter(await readFile(path.join(ROOT, a.personaPath), 'utf8')).content.trim();
      // An installation overlay's body (its installation notes: seats and routing only this installation
      // carries) follows the persona text; the persona itself stays one text for every installation.
      const ov = personaOverlay(ROOT, path.basename(a.personaPath, '.md'));
      const ovBody = ov ? parseFrontmatter(await readFile(ov.abs, 'utf8')).content.trim() : '';
      if (body && ovBody) body = `${body}

${ovBody}`;
    } catch (e) {
      log.warn(`[sync] WARN ${a.name} NOT synced: persona unreadable at ${a.personaPath} — ${e?.message || e}`);
      skipped++;
      continue;
    }
    if (!body) {
      log.warn(`[sync] WARN ${a.name} NOT synced: persona at ${a.personaPath} has an empty body`);
      skipped++;
      continue;
    }

    const desc = clip(`${a.title ? a.title + '. ' : ''}${a.scope || ''} Boundary: ${a.boundary || 'see persona'}`, 380);
    const fm = [
      '<!-- neleus:synced — generated from the DB registry by brain/sync-agents.mjs. Edit catalogue/agents/*.md, not this. -->',
      '---',
      `name: ${slug(a.name)}`,
      `description: ${JSON.stringify(desc)}`,
      `tools: ${TOOLS_FOR(a.name).join(', ')}`,
      // The floor SET — the brain's install-mode roster filter reads it (agentFloorsAllowed).
      // No default: an agent the registry sends without floors is written with none and loads nowhere
      // but a `full` install. (A default such as 'both' would load a floorless agent into every install.)
      `floors: [${(Array.isArray(a.floors) ? a.floors : []).join(', ')}]`,
      `model: ${a.model || 'inherit'}`,
      // Nicknames feed the brain's @-mention resolver (e.g. @hef → hephaestus). Emit only when present.
      ...(Array.isArray(a.nicknames) && a.nicknames.length
        ? [`nicknames: [${a.nicknames.map((n) => String(n).trim()).filter(Boolean).join(', ')}]`]
        : []),
      '---',
      '',
    ].join('\n');

    for (const OUT of outs) {
      const file = path.join(OUT, `${slug(a.name)}.md`);
      await writeFile(`${file}.part`, fm + body + POLICY_FLOOR + '\n', 'utf8');
      await rename(`${file}.part`, file);
    }
    kept.add(`${slug(a.name)}.md`);
    written++;
    log.log(`  · ${slug(a.name).padEnd(12)} ← ${a.name}  [${TOOLS_FOR(a.name).join(' ')}]  model=${a.model || 'inherit'}`);
  }

  log.log(`[sync] wrote ${written} subagent file(s) to ${outs.map((o) => path.relative(ROOT, o).split(path.sep).join('/')).join(', ')} (Neleus excluded — it is the main loop)${skipped ? ` — ⚠ ${skipped} agent(s) SKIPPED (unreadable/empty persona, see WARN lines above)` : ''}.`);
  // Remove the previously synced files (marked with our header) that this sync did not write, so a disabled agent
  // disappears, and so does one whose persona could not be read.
  let left = 0;
  for (const OUT of outs) {
    for (const f of (await readdir(OUT).catch(() => []))) {
      if (!f.endsWith('.md') || kept.has(f)) continue;
      try { if ((await readFile(path.join(OUT, f), 'utf8')).startsWith('<!-- neleus:synced')) await remove(path.join(OUT, f)); } catch (e) {
        left++;
        log.warn(`[sync] WARN ${f} could not be removed (${e?.code || e?.message || e}); the next check tries again`);
      }
    }
  }
  // A file that could not be removed (held open by another program) keeps the next check from reading "unchanged".
  if (!left) lastRegistryPrint = registryPrint;
  return { written, skipped };
}
let lastRegistryPrint = null; // what the registry answered for the roster on disk (null: not known, or a write is under way)

// The brain keeps the roster current itself: nothing else in an install runs this sync. It syncs once at start,
// as soon as the API answers and proves itself (fetchEnabledAgents sends the key only then), and a turn that finds
// no sync has worked yet tries once more. A failed sync never throws here: the brain starts and answers without it.
// An agent enabled or disabled in the registry while the brain runs shows without a restart: a turn whose roster
// was last checked more than ROSTER_MAX_AGE_MS ago asks the registry again first, and writes only on a change.
const QUIET = { log() {}, warn: (...a) => console.warn(...a) };
export const ROSTER_MAX_AGE_MS = 30_000;
let rosterSynced = false;   // a sync has worked in this process: an empty roster after that is the truth
let rosterProblem = null;   // why the last sync failed; null when it worked or none ran yet
let rosterInFlight = null;  // one sync at a time (a start sync and a turn's retry share it)
let rosterCheckedAt = 0;    // when the last sync ended, worked or not: the next re-check waits from here
/** A sync has worked here and the registry was last asked more than ROSTER_MAX_AGE_MS ago. */
export const rosterStale = (now = Date.now()) => rosterSynced && now - rosterCheckedAt > ROSTER_MAX_AGE_MS;
/** Resolves when no sync is under way: a sync clears the roster folder before it writes, and nobody reads it half written. */
export const rosterSettled = () => rosterInFlight || Promise.resolve();
/** Sync once; resolves true when the roster is as the registry says. `sync` is replaced in tests. */
export function refreshRoster({ sync = syncRoster, ifChanged = false } = {}) {
  rosterInFlight ||= (async () => {
    try {
      const r = await sync({ log: QUIET, ifChanged });
      rosterSynced = true; rosterProblem = null;
      if (!r.unchanged) console.log(`[neleus-brain] roster: ${r.written} specialist(s) written from the agent registry`);
      return true;
    } catch (e) {
      rosterProblem = String(e?.message || e);
      return false;
    } finally { rosterCheckedAt = Date.now(); rosterInFlight = null; }
  })();
  return rosterInFlight;
}
/** { synced, problem }: whether a sync has worked in this process, and why the last one failed (or null). */
export const rosterSyncState = () => ({ synced: rosterSynced, problem: rosterProblem });
const failedLine = (problem) => `[neleus-brain] roster sync FAILED: ${problem || 'no reason given'}. The specialists stay unavailable until the roster is written: the next turn tries again, or run npm run agents:sync.`;
// Waits between the tries at start: the API may still be starting when the brain does (about two minutes in all).
const START_WAITS_MS = [2000, 3000, 5000, 10000, 15000, 20000, 30000, 30000];
/** At brain start: try until the API answers, and say so loudly when it never did. Never throws. */
export async function syncRosterAtStart({ refresh = refreshRoster, waits = START_WAITS_MS, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), log = console } = {}) {
  for (let i = 0; ; i++) {
    if (await refresh()) return true;
    if (i >= waits.length) break;
    await sleep(waits[i]);
  }
  log.error(failedLine(rosterSyncState().problem));
  return false;
}
/**
 * The roster a turn uses: `load()` as it is, unless it is empty and no sync has worked yet in this process; then
 * one more sync first. Returns { roster, problem }: `problem` is why the roster is empty when the cause is a failed
 * sync (the turn's preamble then says so), null otherwise. Never throws for a failed sync.
 * Before it loads, a roster that was last checked too long ago is checked against the registry again (a failed
 * re-check leaves the roster on disk as it was), and a sync that is under way is waited for.
 */
export async function rosterForTurn(load, { refresh = refreshRoster, state = rosterSyncState, stale = rosterStale, settled = rosterSettled, log = console } = {}) {
  if (stale()) await refresh({ ifChanged: true });
  else await settled();
  const roster = await load();
  if (roster.names.length || state().synced) return { roster, problem: null };
  if (await refresh()) return { roster: await load(), problem: null };
  const problem = state().problem || 'the roster sync failed';
  log.error(failedLine(problem));
  return { roster, problem };
}

export { TOOLS_FOR };

// Run the sync only when invoked directly (`node apps/brain/sync-agents.mjs`), so importing TOOLS_FOR from
// another module has no side effects (no registry fetch).
if (DIRECT) {
  syncRoster().catch((e) => { console.error('[sync] FAILED:', e.message || e); process.exitCode = 1; });
}
