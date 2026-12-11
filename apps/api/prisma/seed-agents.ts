/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * seed-agents.ts — the agent registry seeder.
 *
 *   cd apps/api
 *   npm run seed:agents
 *
 * WHY THIS EXISTS: the ops `Agent` table lives in the sidecar database, and something has to carry
 * the persona files (`agents/*.md` frontmatter) into it. The persona frontmatter is the
 * source of truth; this upserts each agent's scalar registry row from it. Idempotent.
 *
 * SCOPE (deliberately surgical — no RBAC/renderer changes):
 *   - Upserts Department (by name) and Agent (by name) scalar fields.
 *   - NEVER writes the OmniVault two-lock columns (groupId, humanOwnerId, visibility,
 *     maxClearanceTier) or the RBAC relations (domainPermissions, userGrants) — those are owned by
 *     the setup/grant scripts and the permission gate. An upsert only sets the fields it names, so
 *     those columns are left exactly as they are.
 *
 * After running: `node apps/brain/sync-agents.mjs` (from repo root) rewrites `.neleus/agents/` from the
 * now-updated enabled roster. The sidecar must be up for that step.
 */
import 'dotenv/config';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { repoRoot } from '../../../packages/repo-root/index.mjs';
import { listPersonas, knowledgeDirsFor, knowledgeRoots, knowledgeFolderNames, personaOverlay, mergeFrontmatter, parseFrontmatter } from '../../../packages/shared/agent-catalogue.mjs';
import { PrismaClient, AgentLifecycle, AgentKnowledgeKind, Floor } from '@prisma/client';
import { pgAdapter } from '../src/lib/pgAdapter';
import { CHIEF_AGENT_NAMES } from '../src/services/domainPrincipalService';
import { loadExtensions, floorRegistry } from '../src/extensions';
import { rosterFilter } from '../src/services/rosterFilter';
import { recordAgentSpecVersion, type ProvenanceEntry } from '../src/services/agentSpecVersionService';

const ROOT = repoRoot(); // marker-based: a relative climb lands in the wrong folder when the file moves
// Personas and knowledge are located by PRESENCE (packages/shared/agent-catalogue.mjs): the personas the checkout
// carries, and the knowledge of whatever knowledge root is installed beside them. With no knowledge installed the
// seed registers the personas alone.

const prisma = new PrismaClient({ adapter: pgAdapter() });

const arr = (v: any): any[] => (Array.isArray(v) ? v : v == null ? [] : [v]);
// The floor set. A persona states it as `floors: [GRC, PERSONAL]`, or with the legacy
// one-word `floor:` (business/private/both), mapped to the floors that answer to that word.
// An explicit `floors:` list wins. Anything unreadable maps to NO floor (admitted nowhere) with a WARN —
// never to a default, because this value is the agent floor wall's input. The floors are the registry's:
// the core's and those the installed extensions register, so main() loads the extensions before it reads one.
function floorsOf(fm: any, file: string): Floor[] {
  const floors = floorRegistry();
  if (fm.floors !== undefined) {
    const known = floors.floorCodes();
    const list = arr(fm.floors).map((v) => String(v).toUpperCase());
    const bad = list.filter((v) => !known.includes(v));
    if (!bad.length && list.length) return [...new Set(list as Floor[])];
    console.warn(`[seed-agents] WARN ${file}: floors ${JSON.stringify(fm.floors)} is not a non-empty list of ${known.join('/')} — seeded on NO floor`);
    return [];
  }
  const set = floors.legacyFloorSet(String(fm.floor ?? '').toLowerCase()) as Floor[] | undefined;
  if (set) return set;
  console.warn(`[seed-agents] WARN ${file}: floor ${JSON.stringify(fm.floor)} is not business/private/both — seeded on NO floor`);
  return [];
}

// sha256(hex) + byte size of a file's exact bytes (buffer, not utf8) — the drift detector.
async function fileFacts(abs: string): Promise<{ sha256: string; bytes: number }> {
  const buf = await readFile(abs);
  return { sha256: createHash('sha256').update(buf).digest('hex'), bytes: buf.length };
}

// Vendored-subtree exclusion: third-party doc trees vendored INSIDE an agent's knowledge
// folder are upstream material, not that agent's curated KB, and must not be indexed as AgentKnowledge.
// Convention: a directory named `node_modules`, `vendor`, or `vendored` is never walked, and neither is a
// directory that holds a `.vendored` marker file (a third-party tree kept under its own name).
const VENDORED_DIRS = new Set(['node_modules', 'vendor', 'vendored']);
const VENDORED_MARKER = '.vendored';

// Recursively collect every *.md under `base`, returned as POSIX paths RELATIVE to base (sorted by caller).
// Used to index an agent's WHOLE knowledge folder — curated depth (a skill per subject with its
// references/) lives one or more levels down, not just at the top level.
// Vendored subtrees (VENDORED_DIRS and the marker above) are skipped at any depth.
async function walkMd(base: string): Promise<string[]> {
  const out: string[] = [];
  const rec = async (dir: string, prefix: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true });
    if (prefix && entries.some((e) => e.isFile() && e.name === VENDORED_MARKER)) return; // marked vendored subtree
    for (const e of entries) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name; // POSIX literal, never path.join
      if (e.isDirectory()) {
        if (VENDORED_DIRS.has(e.name.toLowerCase())) continue; // vendored subtree — not agent KB
        await rec(path.join(dir, e.name), rel);
      } else if (e.isFile() && e.name.endsWith('.md')) out.push(rel);
    }
  };
  await rec(base, '');
  return out;
}

// Upsert ONE AgentKnowledge pointer, keeping syncedAt honest: only (re)write when the row is new or
// the on-disk sha changed. Returns the outcome so the per-agent line can report create/update/skip.
async function syncKnowledgeRow(
  agentId: string,
  kind: AgentKnowledgeKind,
  relPath: string, // repo-relative POSIX
  absPath: string,
): Promise<'created' | 'updated' | 'unchanged'> {
  const { sha256, bytes } = await fileFacts(absPath);
  const existing = await prisma.agentKnowledge.findUnique({
    where: { agentId_path: { agentId, path: relPath } },
  });
  if (!existing) {
    await prisma.agentKnowledge.create({ data: { agentId, kind, path: relPath, sha256, bytes } });
    return 'created';
  }
  if (existing.sha256 !== sha256 || existing.kind !== kind || existing.bytes !== bytes) {
    await prisma.agentKnowledge.update({
      where: { id: existing.id },
      data: { kind, sha256, bytes, syncedAt: new Date() },
    });
    return 'updated';
  }
  return 'unchanged'; // sha unchanged → leave syncedAt as-is (honest "last content change")
}

// Spec versioning inputs. A version is appended only when the persona,
// knowledge, registry fields or grants changed. SEED_AGENTS_REASON names why (default below);
// SEED_AGENTS_ACTOR names who; SEED_AGENTS_PROVENANCE is a JSON file { "<agent name>": [ProvenanceEntry] }
// recording where absorbed content came from (agent consolidation merges).
async function specOpts(): Promise<{ reason: string | null; actor: string; provenance: Record<string, ProvenanceEntry[]> }> {
  const file = process.env.SEED_AGENTS_PROVENANCE?.trim();
  const provenance = file ? JSON.parse(await readFile(path.resolve(file), 'utf8')) : {};
  return {
    reason: process.env.SEED_AGENTS_REASON?.trim() || null,
    actor: process.env.SEED_AGENTS_ACTOR?.trim() || 'seed:agents',
    provenance,
  };
}

async function main() {
  loadExtensions(); // before any floor is classified: an installed extension may register a floor, or a chief of its own
  const spec = await specOpts();
  const specLog: string[] = [];
  // SEED_AGENTS_ROSTER: see src/services/rosterFilter.ts (split out for its unit test).
  const personas = listPersonas(ROOT);
  const files = await rosterFilter(personas.map((p) => p.file), process.env.SEED_AGENTS_ROSTER, ROOT);
  const knowledgeInstalled = knowledgeRoots(ROOT);
  console.log(`[seed-agents] parsing ${files.length} agent file(s) from ${[...new Set(personas.map((p) => path.posix.dirname(p.rel)))].join(', ')}/`);
  console.log(knowledgeInstalled.length
    ? `[seed-agents] knowledge from ${knowledgeInstalled.map((k) => k.rel).join(', ')}`
    : '[seed-agents] no knowledge installed: personas only');

  let agents = 0;
  const seenDepts = new Set<string>();

  // ── AgentKnowledge pointer-sync + honest status backfill (this seeder is the single writer) ──
  const kb = { persona: 0, skill: 0, document: 0, pruned: 0, agentsWithKb: 0 };
  const consumedSlugs = new Set<string>(); // knowledge/<slug> dirs matched to an agent
  const statusChanges: Array<{ name: string; to: AgentLifecycle }> = [];
  // KNOWN TENSION (do NOT silently reinterpret the locked boolean map):
  // `enabled=true ⇒ live` is the human operational flip and stands REGARDLESS of eval evidence. An agent
  // can be enabled (→ live) without any eval run, so some become `live` with NO passing capability run.
  // The eval is separate evidence surfaced in the book-of-work; we report the gap, we do not downgrade.
  const liveWithoutPassingEval: string[] = [];

  for (const file of files.sort()) {
    const persona = personas.find((p) => p.file === file)!;
    const raw = await readFile(persona.abs, 'utf8');
    let fm: any;
    try {
      ({ data: fm } = parseFrontmatter(raw));
      // An installation may carry an overlay for this persona (its model, the connectors and grants only it
      // has); the persona itself is one text everywhere. Lists join, maps merge, an overlay scalar wins.
      const overlay = personaOverlay(ROOT, persona.slug);
      if (overlay) fm = mergeFrontmatter(fm, parseFrontmatter(await readFile(overlay.abs, 'utf8')).data);
    } catch (e: any) {
      // Malformed YAML frontmatter — skip this one file, don't abort the whole registry sync (robustness).
      console.warn(`[seed-agents] WARN skip ${file}: unparseable frontmatter — ${e?.message?.split('\n')[0] || e}`);
      continue;
    }
    if (!fm.name) {
      console.warn(`[seed-agents] skip ${file}: no \`name\` in frontmatter`);
      continue;
    }

    const deptName = String(fm.department || 'Unassigned');
    const dept = await prisma.department.upsert({
      where: { name: deptName },
      update: {},
      create: { name: deptName },
    });
    seenDepts.add(deptName);

    const rbac = fm.rbac && !Array.isArray(fm.rbac) ? fm.rbac : {};
    // Only the scalar registry fields — NOT the OmniVault/RBAC columns (see header).
    const scalars = {
      title: fm.title ?? null,
      nicknames: arr(fm.nickname).map(String),
      scope: fm.scope ?? null,
      boundary: fm.boundary ?? null,
      floors: floorsOf(fm, file),
      connectors: arr(fm.connectors).map(String),
      rbacRead: rbac.read != null ? String(rbac.read) : null,
      rbacWrite: rbac.write != null ? String(rbac.write) : null,
      rbacPrivate: rbac.private != null ? String(rbac.private) : null,
      model: fm.model ?? null,
      enabled: !!fm.enabled,
      reviewed: !!fm.reviewed,
      councilSeat: !!fm.council_seat, // the Council's six seats — machine-readable lead flag
      personaPath: persona.rel,
      skills: arr(fm.skills).map(String),
      departmentId: dept.id,
    };

    const agent = await prisma.agent.upsert({
      where: { name: String(fm.name) },
      create: { name: String(fm.name), ...scalars },
      update: scalars,
    });
    agents++;


    // ── (1) AgentKnowledge pointer sync — POINTER, not copy (sha256 = drift detector) ────────────
    // Slug = the persona filename stem (ziggy.md → "ziggy"); matches the on-disk knowledge/<slug> dir.
    const slug = file.replace(/\.md$/i, '');
    const syncedPaths: string[] = [];
    const perAgent = { persona: 0, skill: 0, document: 0 };

    // The persona itself → kind `persona`, path === personaPath (repo-relative, incl. .md).
    const personaRel = persona.rel;
    await syncKnowledgeRow(agent.id, AgentKnowledgeKind.persona, personaRel, persona.abs);
    syncedPaths.push(personaRel);
    perAgent.persona++;

    // knowledge/<slug>/**/*.md (RECURSIVE — the whole of the agent's OWN folder, so curated depth is
    // counted honestly: <subject>/SKILL.md + <subject>/references/*.md, and so on):
    //   filename SKILL.md or *-SKILL.md → skill ; every other .md → document.
    // Vendored subtrees inside an agent's folder are EXCLUDED by
    // walkMd via VENDORED_DIRS; the per-agent
    // prune below removes any previously-indexed vendored rows on the next run. Non-agent top-level dirs
    // (knowledge/shared) are unaffected — they are never under a <slug> and stay skipped.
    // An agent's folder may exist in more than one installed knowledge root; every one is indexed. No folder
    // at all is fine: the persona works without knowledge.
    for (const slugDir of knowledgeDirsFor(ROOT, slug)) {
      consumedSlugs.add(slug);
      for (const relFromSlug of (await walkMd(slugDir.abs)).sort()) { // POSIX paths relative to slugDir, any depth
        const base = path.basename(relFromSlug);
        const kind = /(^|-)SKILL\.md$/i.test(base) ? AgentKnowledgeKind.skill : AgentKnowledgeKind.document;
        const rel = `${slugDir.rel}/${relFromSlug}`; // POSIX literal (never path.join → no backslashes)
        await syncKnowledgeRow(agent.id, kind, rel, path.join(slugDir.abs, relFromSlug));
        syncedPaths.push(rel);
        if (kind === AgentKnowledgeKind.skill) perAgent.skill++;
        else perAgent.document++;
      }
    }

    // knowledge/shared/<name>/** declared by `knowledge_shared: [<name>]` — cross-seat method packs the
    // persona reads by path (one method pack read by every seat that works the same kind of artefact).
    // Indexed against each declaring agent so its spec version covers them.
    for (const sharedName of arr(fm.knowledge_shared).map(String)) {
      if (!/^[a-z0-9-]+$/.test(sharedName)) {
        console.warn(`[seed-agents] WARN ${file}: knowledge_shared ${JSON.stringify(sharedName)} is not a plain folder name — skipped`);
        continue;
      }
      const sharedDirs = knowledgeDirsFor(ROOT, `shared/${sharedName}`);
      // Missing is only worth a warning where knowledge is installed at all.
      if (!sharedDirs.length && knowledgeInstalled.length) {
        console.warn(`[seed-agents] WARN ${file}: knowledge_shared folder shared/${sharedName}/ is in no installed knowledge root — skipped`);
      }
      for (const sharedDir of sharedDirs) {
        for (const relFromShared of (await walkMd(sharedDir.abs)).sort()) {
          const base = path.basename(relFromShared);
          const kind = /(^|-)SKILL\.md$/i.test(base) ? AgentKnowledgeKind.skill : AgentKnowledgeKind.document;
          const rel = `${sharedDir.rel}/${relFromShared}`;
          await syncKnowledgeRow(agent.id, kind, rel, path.join(sharedDir.abs, relFromShared));
          syncedPaths.push(rel);
          if (kind === AgentKnowledgeKind.skill) perAgent.skill++;
          else perAgent.document++;
        }
      }
    }

    // PRUNE stale pointers for THIS agent only — a removed SKILL doc must not linger in the index.
    const pruned = await prisma.agentKnowledge.deleteMany({
      where: { agentId: agent.id, path: { notIn: syncedPaths } },
    });
    kb.persona += perAgent.persona;
    kb.skill += perAgent.skill;
    kb.document += perAgent.document;
    kb.pruned += pruned.count;
    if (perAgent.persona + perAgent.skill + perAgent.document > 0) kb.agentsWithKb++;

    // ── Spec version: append one only if persona, knowledge, fields or grants changed ──
    const kbRows = await prisma.agentKnowledge.findMany({ where: { agentId: agent.id }, select: { kind: true, path: true, sha256: true } });
    const personaRow = kbRows.find((r) => r.kind === AgentKnowledgeKind.persona);
    const grantRows = await prisma.agentDomainPermission.findMany({
      where: { agentId: agent.id },
      select: { domainCode: true, role: true, groupId: true },
    });
    const { departmentId: _deptId, ...specFields } = scalars;
    const recorded = await recordAgentSpecVersion(
      prisma,
      agent.id,
      {
        personaPath: personaRow?.path ?? null,
        personaSha256: personaRow?.sha256 ?? null,
        knowledge: kbRows.filter((r) => r.kind !== AgentKnowledgeKind.persona).map((r) => ({ path: r.path, sha256: r.sha256 })),
        spec: { name: String(fm.name), department: deptName, ...specFields },
        grants: grantRows.map((g) => ({ domainCode: g.domainCode, role: String(g.role), groupId: g.groupId })),
      },
      {
        reason: spec.reason ?? 'seed: re-seeded from catalogue (no reason given)',
        actor: spec.actor,
        provenance: spec.provenance[String(fm.name)] ?? null,
      },
    );
    if (recorded) specLog.push(`${agent.name} v${recorded.version} (${recorded.changed.join('+')})`);

    // ── (2) Status backfill — honest initial lifecycle state (the locked boolean map) ────────────
    // enabled ⇒ live · reviewed ⇒ passed · latest eval fail ⇒ needs_rework · latest pass ⇒ passed ·
    // persona-but-no-eval ⇒ in_progress · else planned. GUARD: apply ONLY when current status is the
    // default `planned` — NEVER downgrade an already-advanced status (governed → live/retired is the lifecycle service's job).
    const runs = await prisma.agentEvalRun.findMany({
      where: { agentId: agent.id },
      orderBy: [{ ranAt: 'desc' }, { createdAt: 'desc' }], // head of the supersede chain = newest run
    });
    const latest = runs[0];
    const hasPassingRun = runs.some((r) => r.passed);

    let derived: AgentLifecycle;
    if (agent.enabled) derived = AgentLifecycle.live;
    else if (agent.reviewed) derived = AgentLifecycle.passed;
    else if (latest) derived = latest.passed ? AgentLifecycle.passed : AgentLifecycle.needs_rework;
    else derived = AgentLifecycle.in_progress; // persona exists (we are iterating it) but no eval run

    if (agent.enabled && !hasPassingRun) liveWithoutPassingEval.push(agent.name); // the tension figure

    if (agent.status === AgentLifecycle.planned && derived !== AgentLifecycle.planned) {
      await prisma.agent.update({ where: { id: agent.id }, data: { status: derived } });
      statusChanges.push({ name: agent.name, to: derived });
    }

    const flags = [agent.enabled ? 'enabled' : 'dormant', agent.reviewed ? 'reviewed' : 'unreviewed'];
    const curStatus = agent.status === AgentLifecycle.planned ? derived : agent.status;
    console.log(
      `  · ${agent.name.padEnd(12)} ${deptName.padEnd(22)} [${flags.join(', ')}] model=${agent.model || 'inherit'}` +
        `  status=${curStatus} kb=${perAgent.persona}p/${perAgent.skill}s/${perAgent.document}d`,
    );
  }

  // Knowledge dirs with no matching agent → WARN + skip (don't crash). e.g. `security/`, `shared/`.
  // `shared` is read through knowledge_shared, never as an agent's own folder.
  const orphans = knowledgeFolderNames(ROOT).filter((d) => d !== 'shared' && !consumedSlugs.has(d));
  for (const d of orphans) console.warn(`[seed-agents] WARN knowledge dir has no matching agent, skipped: knowledge/${d}/`);

  console.log(
    `[seed-agents] knowledge — ${kb.persona} persona + ${kb.skill} skill + ${kb.document} document pointer(s) ` +
      `across ${kb.agentsWithKb} agent(s); ${kb.pruned} stale pointer(s) pruned.`,
  );
  if (statusChanges.length) {
    console.log(`[seed-agents] status backfill — set ${statusChanges.length} agent(s) from planned:`);
    const byStatus = statusChanges.reduce<Record<string, number>>((m, s) => ((m[s.to] = (m[s.to] || 0) + 1), m), {});
    console.log(`             ${Object.entries(byStatus).map(([s, n]) => `${s}=${n}`).join(' · ')}`);
  } else {
    console.log('[seed-agents] status backfill — no changes (all agents already advanced beyond planned).');
  }
  if (liveWithoutPassingEval.length) {
    console.warn(
      `[seed-agents] ⚠ TENSION (flag for review): ${liveWithoutPassingEval.length} agent(s) are enabled ⇒ live ` +
        `WITHOUT a passing eval run — per the locked boolean map (enabled⇒live), this is correct, NOT a downgrade. ` +
        `e.g. ${liveWithoutPassingEval.slice(0, 6).join(', ')}`,
    );
  }

  // councilSeat drift check: the frontmatter-seeded flag vs the code-side
  // CHIEF_AGENT_NAMES constant that domainPrincipalService validates against. Drift = loud warn, not
  // silent — the constant and the personas must agree or seat validation diverges from the chart.
  const seatRows = await prisma.agent.findMany({ where: { councilSeat: true }, select: { name: true } });
  const seatSet = new Set(seatRows.map((r) => r.name));
  const constSet = new Set(CHIEF_AGENT_NAMES);
  const onlySeeded = [...seatSet].filter((n) => !constSet.has(n));
  const onlyConst = [...constSet].filter((n) => !seatSet.has(n));
  if (onlySeeded.length || onlyConst.length) {
    console.warn(
      `[seed-agents] ⚠ councilSeat DRIFT: frontmatter-only=[${onlySeeded.join(', ')}] ` +
      `constant-only=[${onlyConst.join(', ')}] — reconcile catalogue frontmatter vs domainPrincipalService.CHIEF_AGENT_NAMES.`
    );
  } else {
    console.log(`[seed-agents] councilSeat — ${seatSet.size}/${constSet.size} board seats agree with CHIEF_AGENT_NAMES.`);
  }

  console.log(
    specLog.length
      ? `[seed-agents] spec versions recorded (${specLog.length}): ${specLog.join(', ')}`
      : '[seed-agents] spec versions — no changes, nothing recorded.',
  );
  console.log(`[seed-agents] done — ${agents} agents across ${seenDepts.size} departments.`);
}

main()
  .then(() => prisma.$disconnect())
  .catch(async (e) => {
    console.error('[seed-agents] FAILED:', e?.message || e);
    await prisma.$disconnect();
    process.exit(1);
  });
