/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * The licence every first-party file declares, in ONE place: the holder, the SPDX identifier and the licence
 * name. File headers carry the holder alone; the full legal form of the holder appears only in NOTICE and the
 * other root texts. A change of licence or holder is a change here, then a rewrite of the headers (the header check,
 * tools/selfcheck/licence-headers.mjs with licence-headers.test.mjs, reads these values, so every header that
 * was not rewritten turns it red).
 */
export const LICENCE = Object.freeze({
  year: '2026',
  holder: 'Omnitrex',
  spdx: 'LicenseRef-PolyForm-Internal-Use-1.0.0',
  name: 'the PolyForm Internal Use License 1.0.0',
  /** sha256 of LICENSE.md (and LICENSES/<spdx>.txt) with CRLF folded to LF: the PolyForm file, byte for byte. */
  textSha256: '3a4a1539d3e265d98a43af998a13e28d4f04fcc35c283bec1e9bf7a86b266ef7',
  /** The licence of the upstream code our vendored fork modifies (vendor/openclaw-runtime/LICENSE). */
  upstreamSpdx: 'MIT',
});

export const COPYRIGHT_LINE = `Copyright (c) ${LICENCE.year} ${LICENCE.holder}`;
export const SPDX_LINE = `SPDX-License-Identifier: ${LICENCE.spdx}`;
export const LICENSED_LINE = `Licensed under ${LICENCE.name}; see LICENSE.md`;
/** Line 2 of the header of an upstream file we modified: the anchored form the identity sweep admits. */
export const MODIFIED_LINE = `Modifications and additions: ${COPYRIGHT_LINE}, ${LICENCE.spdx}`;

/** The three header lines of a first-party file. */
export const HEADER_LINES = Object.freeze([COPYRIGHT_LINE, SPDX_LINE, LICENSED_LINE]);

/** The header of an upstream file we modified: the upstream notice stays, our changes are claimed under ours. */
export const MODIFIED_HEADER_LINES = Object.freeze([
  `Upstream OpenClaw code: Copyright (c) ${LICENCE.year} OpenClaw Foundation, ${LICENCE.upstreamSpdx} (vendor/openclaw-runtime/LICENSE).`,
  MODIFIED_LINE,
  '(PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.',
  `SPDX-License-Identifier: ${LICENCE.upstreamSpdx} AND ${LICENCE.spdx}`,
]);

/** Comment syntax per file kind: [open, line prefix, close]. */
const STYLES = {
  block: ['/**', ' * ', ' */'],
  line: [null, '// ', null],
  hash: [null, '# ', null],
  sql: [null, '-- ', null],
  html: ['<!--', '  ', '-->'],
};

/** The comment style a file takes, by its path; null when the file cannot carry a comment. */
export function commentStyle(file) {
  const base = file.split('/').pop();
  if (/^tsconfig(\.[\w-]+)?\.json$/.test(base)) return 'line';
  if (base === '.gitignore' || base === '.env.example' || base === '.npmignore') return 'hash';
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.')).toLowerCase() : '';
  if (['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs', '.css', '.prisma'].includes(ext)) return 'block';
  if (['.sh', '.ps1', '.py', '.yml', '.yaml'].includes(ext)) return 'hash';
  if (ext === '.sql') return 'sql';
  if (ext === '.html') return 'html';
  if (ext === '.bat' || ext === '.cmd') return 'bat';
  return null;
}

/** The header text for a file, with `eol` line endings; `lines` defaults to the first-party header. */
export function headerFor(file, { lines = HEADER_LINES, eol = '\n' } = {}) {
  const style = commentStyle(file);
  if (!style) return null;
  if (style === 'bat') return lines.map((l) => `REM ${l}`).join(eol) + eol;
  const [open, prefix, close] = STYLES[style];
  return [open, ...lines.map((l) => `${prefix}${l}`), close].filter((l) => l !== null).join(eol) + eol;
}
