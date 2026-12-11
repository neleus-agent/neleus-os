/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Where the agent catalogue lives, found by PRESENCE.
 *
 * The core carries the personas (catalogue/agents/<slug>.md) and nothing else. Knowledge is an add-on: when a
 * knowledge root is installed beside the core its packs are read, and when none is installed every persona
 * still works, with no knowledge at all. An installation may also carry further personas in an extra persona
 * folder. A reader never names a folder itself; it asks here, so every reader agrees on the layout.
 *
 * Every path this module returns comes in two forms: `abs` (for reading) and `rel` (POSIX, relative to the
 * folder that holds catalogue/, the form stored in the agent registry).
 *
 * Node built-ins, the repo-root resolver, and gray-matter (front matter is parsed here, YAML only).
 */
import fs from 'node:fs';
import path from 'node:path';
import matter from 'gray-matter';
import { repoRoot } from '../repo-root/index.mjs';
import moduleVerify from './module-verify.cjs';

/** The extension folders the module verifier lets load (module-verify.cjs), as '<kind>/<name>': a persona carries
 *  tools, model and floors, so a refused or tampered extension folder brings no persona and no knowledge. */
const LOADABLE = new Set(moduleVerify.loadableExtensions(repoRoot()).map((x) => `${x.kind}/${x.name}`));
/** The extension kinds beyond `modules` and `addons` whose `agents` extension may load (sorted). */
const MARKED_KINDS = moduleVerify.extensionKinds(repoRoot()).slice(2).filter((kind) => LOADABLE.has(`${kind}/agents`));

/** Persona folders, in precedence order. The first always exists in a checkout; the rest only where installed. */
export const PERSONA_DIRS = ['catalogue/agents', ...MARKED_KINDS.map((kind) => `${kind}/agents`)];
/** The add-ons that carry persona knowledge: every `addons/<name>/knowledge` folder, found by presence (sorted).
 *  The core names no add-on; none is found in a core-only checkout. */
const ADDON_KNOWLEDGE = (() => {
  const dir = path.join(repoRoot(), 'addons');
  let names = [];
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory() && d.name !== 'node_modules').map((d) => d.name); } catch { /* no addons/ folder */ }
  return names.filter((n) => LOADABLE.has(`addons/${n}`)).filter((n) => { try { return fs.statSync(path.join(dir, n, 'knowledge')).isDirectory(); } catch { return false; } })
    .sort().map((n) => `addons/${n}/knowledge`);
})();
/** Knowledge roots, in precedence order. None exists in a core-only checkout. */
export const KNOWLEDGE_ROOTS = [...ADDON_KNOWLEDGE, ...MARKED_KINDS.map((kind) => `${kind}/agents/knowledge`)];

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const entry = (root, rel) => ({ abs: path.join(root, ...rel.split('/')), rel });

/** The persona folders that exist under `root`. */
export function personaDirs(root) {
  return PERSONA_DIRS.map((rel) => entry(root, rel)).filter((d) => isDir(d.abs));
}

/** The knowledge roots that exist under `root` (empty when no knowledge is installed). */
export function knowledgeRoots(root) {
  return KNOWLEDGE_ROOTS.map((rel) => entry(root, rel)).filter((d) => isDir(d.abs));
}

/**
 * Every persona file, sorted by file name: [{ file, slug, abs, rel }]. A slug present in two folders is an
 * error (one seat, one persona): the caller would otherwise seed whichever sorted last.
 */
export function listPersonas(root) {
  const out = [];
  const seen = new Map();
  for (const dir of personaDirs(root)) {
    for (const file of fs.readdirSync(dir.abs).filter((f) => f.endsWith('.md')).sort()) {
      const slug = file.replace(/\.md$/i, '');
      if (seen.has(slug)) throw new Error(`persona "${slug}" exists in both ${seen.get(slug)} and ${dir.rel}`);
      seen.set(slug, dir.rel);
      out.push({ file, slug, abs: path.join(dir.abs, file), rel: `${dir.rel}/${file}` });
    }
  }
  return out.sort((a, b) => a.file.localeCompare(b.file));
}

/** The persona file of one slug, or null. */
export function findPersona(root, slug) {
  return listPersonas(root).find((p) => p.slug === slug) ?? null;
}

/**
 * A persona overlay: installation-specific frontmatter (the model it runs on, the connectors and grants only
 * this installation carries) and, in its body, installation notes. It lives in `overlays/<slug>.md` of an
 * extra persona folder, so the core persona stays one text for every installation. Returns the first found.
 */
export function personaOverlay(root, slug) {
  for (const rel of PERSONA_DIRS.slice(1)) {
    const e = entry(root, `${rel}/overlays/${slug}.md`);
    if (fs.existsSync(e.abs)) return e;
  }
  return null;
}

/**
 * Merge overlay frontmatter over a persona's: lists are joined (persona order first, no duplicates), maps are
 * merged key by key, and a scalar in the overlay wins. Returns a new object; neither input is changed.
 */
export function mergeFrontmatter(base, overlay) {
  const out = { ...base };
  for (const [k, v] of Object.entries(overlay ?? {})) {
    const b = out[k];
    if (Array.isArray(v)) out[k] = [...new Set([...(Array.isArray(b) ? b : b == null ? [] : [b]), ...v])];
    else if (v && typeof v === 'object' && b && typeof b === 'object' && !Array.isArray(b)) out[k] = { ...b, ...v };
    else out[k] = v;
  }
  return out;
}

/**
 * Parse a persona or overlay file's front matter: YAML only. gray-matter picks its engine from the text after the
 * opening `---`, and its default `js`/`javascript` engine runs that block through eval, so a persona file would be
 * code. Every engine but YAML refuses before anything is parsed, and a block that names any other language throws.
 * Every reader of a persona or overlay file parses through here.
 */
const refuseEngine = (lang) => () => { throw new Error(`front matter refused: only YAML is accepted, not ${lang}`); };
const YAML_ONLY = { engines: { javascript: refuseEngine('javascript'), js: refuseEngine('js'), json: refuseEngine('json'), coffee: refuseEngine('coffee') } };
export function parseFrontmatter(raw) {
  const file = matter(String(raw), YAML_ONLY);
  if (file.language !== 'yaml' && file.language !== 'yml') throw new Error(`front matter refused: only YAML is accepted, not ${file.language}`);
  return { data: file.data, content: file.content };
}

/** The folders that hold `name`'s knowledge (an agent slug, or `shared/<pack>`), across every installed root. */
export function knowledgeDirsFor(root, name) {
  return knowledgeRoots(root).map((k) => entry(root, `${k.rel}/${name}`)).filter((d) => isDir(d.abs));
}

/** Top-level folder names across the installed knowledge roots (agent slugs, plus `shared`). */
export function knowledgeFolderNames(root) {
  const names = new Set();
  for (const k of knowledgeRoots(root)) {
    for (const e of fs.readdirSync(k.abs, { withFileTypes: true })) if (e.isDirectory()) names.add(e.name);
  }
  return [...names].sort();
}

/** True when `rel` (POSIX, repo-relative) lies inside a persona folder or a knowledge root, installed or not. */
export function isCataloguePath(rel) {
  const p = String(rel).replace(/\\/g, '/');
  return [...PERSONA_DIRS, ...KNOWLEDGE_ROOTS].some((d) => p === d || p.startsWith(`${d}/`));
}
