/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The module package FILE (`<name>-<version>.nmod`): one gzip of a JSON document holding every file of a signed
 * package folder, the form a module is delivered in (by hand, by e-mail) and that `neleus module install <file>`
 * reads (tools/setup/module-cli.mjs). Built by the publisher's packaging tool, which does not ship with the core.
 *
 *   gzip( { "format": "neleus-module-package", "schema": 1, "name": "<folder name>",
 *           "files": [ { "path": "<forward-slash relative path>", "data": "<base64>" }, ... ] } )
 *
 * The file is only a carrier: what may load is decided by the signed manifest inside it (module-verify.cjs), which
 * install checks on the unpacked folder BEFORE anything is placed. Unpacking itself is still hostile-input safe:
 * every path is relative with no `.`/`..`/empty segment and no character Windows treats specially, no node_modules,
 * no two paths that differ only in case, a bounded size and count; files are created new (never through an existing
 * file or link) inside a fresh folder. A tar archive was not used: extracting one safely needs either a new dependency
 * or the platform's tar binary, whose handling of links and paths differs per OS.
 * Pure node (fs, path, zlib), synchronous.
 */
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const FORMAT = 'neleus-module-package';
const MAX_BYTES = 256 * 1024 * 1024; // unpacked, all files together
const MAX_FILES = 20000;
const NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const safePath = (rel) => typeof rel === 'string' && rel.length > 0 && rel.length <= 400
  && rel.split('/').every((s) => s && s !== '.' && s !== '..' && !/[\\:*?"<>|\0]/.test(s) && s.toLowerCase() !== 'node_modules'
    // Windows device names (CON, AUX with any extension, COM1) and a segment ending in a dot or space (Windows drops it: two paths alias)
    && !/^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i.test(s) && !/[. ]$/.test(s));

/** Every plain file under `dir`, as sorted forward-slash relative paths. A link or anything else is an error. */
function listPlain(dir, rel = '') {
  const out = [];
  for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${d.name}` : d.name;
    const st = fs.lstatSync(path.join(dir, r));
    if (st.isSymbolicLink()) throw new Error(`${r} is a link`);
    if (st.isDirectory()) out.push(...listPlain(dir, r));
    else if (st.isFile()) out.push(r);
    else throw new Error(`${r} is not a plain file`);
  }
  return out.sort();
}

/** Write the package file for the signed package folder `dir` to `file`. Returns { file, files, bytes }. */
function packPackage(dir, file) {
  const name = path.basename(dir);
  if (!NAME.test(name)) throw new Error(`package name "${name}" must be lower case letters, digits, . _ -`);
  const rels = listPlain(dir);
  if (!rels.includes('manifest.json') || !rels.includes('manifest.sig')) throw new Error(`${dir} is not a signed package (manifest.json and manifest.sig)`);
  for (const r of rels) if (!safePath(r)) throw new Error(`${r}: not a path a package may hold`);
  const doc = { format: FORMAT, schema: 1, name, files: rels.map((r) => ({ path: r, data: fs.readFileSync(path.join(dir, ...r.split('/'))).toString('base64') })) };
  const gz = zlib.gzipSync(Buffer.from(JSON.stringify(doc), 'utf8'), { level: 9 });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, gz);
  return { file, files: rels.length, bytes: gz.length };
}

/** Read a package file: { name, files: [{ path, data: Buffer }] }. Throws with the reason on anything malformed. */
function readPackageFile(file) {
  const raw = fs.readFileSync(file);
  if (raw.length > MAX_BYTES) throw new Error('the package file is too large');
  let doc;
  try { doc = JSON.parse(zlib.gunzipSync(raw, { maxOutputLength: Math.ceil((MAX_BYTES * 4) / 3) + 1024 * 1024 }).toString('utf8')); } catch (e) { throw new Error(`not a module package file (${e.message})`); }
  if (doc?.format !== FORMAT || doc.schema !== 1) throw new Error('not a module package file (format)');
  if (typeof doc.name !== 'string' || !NAME.test(doc.name)) throw new Error('the package name is malformed');
  if (!Array.isArray(doc.files) || !doc.files.length || doc.files.length > MAX_FILES) throw new Error('the package lists no files, or too many');
  const seen = new Set();
  let total = 0;
  const files = doc.files.map((f) => {
    if (!safePath(f?.path)) throw new Error(`the package holds an unsafe path "${f?.path}"`);
    const low = f.path.toLowerCase();
    if (seen.has(low)) throw new Error(`the package holds ${f.path} twice`);
    seen.add(low);
    if (typeof f.data !== 'string') throw new Error(`${f.path} has no data`);
    const data = Buffer.from(f.data, 'base64');
    total += data.length;
    if (total > MAX_BYTES) throw new Error('the package unpacks too large');
    return { path: f.path, data };
  });
  // A file may not also be a folder of another (a/b and a/b/c).
  for (const p of seen) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) if (seen.has(parts.slice(0, i).join('/'))) throw new Error(`${p} lies under a file of the package`);
  }
  if (!seen.has('manifest.json') || !seen.has('manifest.sig')) throw new Error('the package is not signed (manifest.json and manifest.sig)');
  return { name: doc.name, files };
}

/** Unpack `file` into `<parent>/<name>`, which must not exist. Returns that folder. */
function unpackPackage(file, parent) {
  const { name, files } = readPackageFile(file);
  const dir = path.join(parent, name);
  fs.mkdirSync(parent, { recursive: true });
  fs.mkdirSync(dir); // throws when it exists: never unpack over anything
  for (const f of files) {
    const target = path.join(dir, ...f.path.split('/'));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.data, { flag: 'wx' });
  }
  return dir;
}

/**
 * THE WATERMARK. A package built for one licence carries that licence id twice: in the signed manifest
 * (`watermark: { lic }`, bound by the release signature, so an installed copy cannot lose it and still load) and as a
 * banner comment `/*! neleus-wm:<lic> *\/` at the top of every built script, so code copied out of the package
 * carries it as well.
 */
const WATERMARK_BANNER = (lic) => `/*! neleus-wm:${lic} */`;
const WATERMARK_RE = /\/\*! neleus-wm:([A-Za-z0-9._:-]{1,128}) \*\//g;

/** The watermark of the package folder `dir`: { manifest: lic | null, embedded: { lic: [files] } }. */
function readWatermark(dir) {
  let manifest = null;
  try { manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).watermark?.lic ?? null; } catch { /* none */ }
  const embedded = {};
  // An installed package also holds the loaders' plugin-sdk link (api/node_modules): never walked.
  const walk = (rel) => {
    for (const d of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const r = rel ? `${rel}/${d.name}` : d.name;
      if (d.name === 'node_modules' || d.isSymbolicLink()) continue;
      if (d.isDirectory()) walk(r);
      else if (/\.(c|m)?js$/.test(r)) for (const m of fs.readFileSync(path.join(dir, ...r.split('/')), 'utf8').matchAll(WATERMARK_RE)) (embedded[m[1]] ??= []).push(r);
    }
  };
  walk('');
  return { manifest, embedded };
}

module.exports = { FORMAT, packPackage, readPackageFile, unpackPackage, safePath, WATERMARK_BANNER, WATERMARK_RE, readWatermark };
