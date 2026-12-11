/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * provision-sovereign-tools.mjs — pre-provision PINNED, CHECKSUM-VERIFIED rg/fd binaries for the
 * agent runtime.
 *
 * THE INVARIANT: the rg/fd binaries the runtime executes for its grep/find tools are exactly the
 * pinned, hash-verified binaries this script installs; the runtime never fetches a helper binary
 * itself. Enforced by runtime-neleus.mjs assertToolsPinned at gateway boot and before every bridge
 * spawn.
 *
 * THE FIX, two halves that only work in this order:
 *   1. THIS SCRIPT (run by setup, deliberate egress): download the PINNED version of
 *      each tool, verify its SHA-256 against the pin recorded below, cross-check the publisher's
 *      own .sha256 sidecar where published, then install into the runtime's governed bin dir
 *      (<repo>/.neleus-runtime/agent/bin — getToolPath() checks it before PATH and before any
 *      network). A receipt with pins + measured hashes lands in var/sovereign-tools.receipt.json.
 *   2. runtime-neleus.mjs sets OPENCLAW_OFFLINE=1 and REFUSES to boot the gateway when the
 *      binaries are absent or do not match their pins, with an error naming this script. So the
 *      runtime starts only with the pinned binaries in place, and always offline.
 *
 * Setup (tools/setup/neleus-setup.mjs) runs this once; the gateway then boots offline with the wall
 * already in place.
 *
 * USAGE
 *   node tools/provision-sovereign-tools.mjs            # verify pins, install, write receipt
 *   node tools/provision-sovereign-tools.mjs --mint     # print measured hashes for NEW pins
 *   node tools/provision-sovereign-tools.mjs --mint --platform linux-x64   # mint another platform's pins (mint only)
 *   node tools/provision-sovereign-tools.mjs --check    # no network: report installed state
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repoRoot } from '../packages/repo-root/index.mjs';
import { TOOL_BINARY_SHA256 } from '../apps/brain/sovereign-tool-pins.mjs';
import { retryAsync, networkReason, retryableStatus, downloadFailedMessage } from './setup/net-retry.mjs';

const ROOT = repoRoot();
const BIN_DIR = path.join(ROOT, '.neleus-runtime', 'agent', 'bin');
const RECEIPT = path.join(ROOT, 'var', 'sovereign-tools.receipt.json');
const MINT = process.argv.includes('--mint');
const CHECK = process.argv.includes('--check');

/**
 * The pins. Versions are chosen deliberately (stable releases, reviewed changelogs), hashes are
 * SHA-256 of the release archive, minted via --mint and cross-checked against the
 * publisher's .sha256 sidecar (ripgrep publishes one; fd does not, so fd's pin is our own
 * trust-on-first-verify measurement). A version bump REQUIRES re-minting and a diff of the
 * upstream release notes — that review is the "vetted" in "vetted rg/fd".
 */
const PINS = {
  rg: {
    repo: 'BurntSushi/ripgrep',
    version: '14.1.1',
    binary: 'rg',
    assets: {
      'win32-x64': {
        name: 'ripgrep-14.1.1-x86_64-pc-windows-msvc.zip',
        sha256: 'd0f534024c42afd6cb4d38907c25cd2b249b79bbe6cc1dbee8e3e37c2b6e25a1', // minted, sidecar agreed
        sidecar: true, // publisher ships <asset>.sha256 — cross-checked when true
      },
      'linux-x64': {
        name: 'ripgrep-14.1.1-x86_64-unknown-linux-musl.tar.gz',
        sha256: '4cf9f2741e6c465ffdb7c26f38056a59e2a2544b51f7cc128ef28337eeae4d8e', // minted cross-platform (see --platform), sidecar agreed
        sidecar: true,
      },
    },
    url: (a) => `https://github.com/BurntSushi/ripgrep/releases/download/14.1.1/${a}`,
  },
  fd: {
    repo: 'sharkdp/fd',
    version: 'v10.2.0',
    binary: 'fd',
    assets: {
      'win32-x64': {
        name: 'fd-v10.2.0-x86_64-pc-windows-msvc.zip',
        sha256: '92ac9e6b0a0c6ecdab638ffe210dc786403fff4c66373604cf70df27be45e4fe', // fd publishes no sidecar — our measurement is the pin
        sidecar: false,
      },
      'linux-x64': {
        name: 'fd-v10.2.0-x86_64-unknown-linux-gnu.tar.gz',
        sha256: '5f9030bcb0e1d03818521ed2e3d74fdb046480a45a4418ccff4f070241b4ed25', // minted cross-platform (see --platform); no sidecar and no GitHub asset digest, so our measurement is the pin
        sidecar: false,
      },
    },
    url: (a) => `https://github.com/sharkdp/fd/releases/download/v10.2.0/${a}`,
  },
};

// --platform names the TARGET whose pins are minted (so the linux-x64 pins can be minted from a Windows box).
// Mint only: installing another platform's binary here would be meaningless, so it refuses.
const platArgAt = process.argv.indexOf('--platform');
const platArg = platArgAt > 0 ? process.argv[platArgAt + 1] : null;
if (platArgAt > 0 && !/^(win32|linux|darwin)-(x64|arm64)$/.test(platArg || '')) { console.error('[sovereign-tools] REFUSED — --platform expects e.g. linux-x64'); process.exit(1); }
if (platArg && !MINT) { console.error('[sovereign-tools] REFUSED — --platform is mint-only; install runs for this host'); process.exit(1); }
const platKey = platArg || `${process.platform}-${os.arch()}`;
const exe = platKey.startsWith('win32-') ? '.exe' : '';
const log = (...a) => console.log('[sovereign-tools]', ...a);
const die = (msg) => { console.error('[sovereign-tools] REFUSED —', msg); process.exit(1); };

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

// A network failure is retried with backoff (3 retries) and then reported in one plain line, never a stack trace.
// A checksum mismatch is checked after the download and is never retried.
async function fetchBytes(url, what) {
  try {
    return await retryAsync(async () => {
      const res = await fetch(url, { redirect: 'follow', headers: { 'User-Agent': 'neleus-sovereign-tools-provision' } });
      if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { retry: retryableStatus(res.status) });
      return Buffer.from(await res.arrayBuffer());
    }, { onRetry: (n, ms, e) => log(`  ${what}: download failed (${networkReason(e)}), trying again in ${ms / 1000} s`) });
  } catch (e) {
    console.error(`[sovereign-tools] ${downloadFailedMessage(what, url, networkReason(e), process.env)}`);
    process.exit(1);
  }
}

function extractBinary(archivePath, binaryName, destDir) {
  // Windows 10+ ships bsdtar, which reads both .zip and .tar.gz — one code path, no dependency.
  // Relative paths + cwd, because bsdtar parses "C:\..." as a remote host ("Cannot connect to C").
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sovtools-'));
  fs.copyFileSync(archivePath, path.join(tmp, path.basename(archivePath)));
  // Explicit System32 bsdtar on Windows — a Git Bash GNU tar earlier in PATH cannot read zip.
  const tarBin = process.platform === 'win32' ? path.join(process.env.SYSTEMROOT || 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
  const r = spawnSync(tarBin, ['-xf', path.basename(archivePath)], { cwd: tmp, stdio: 'pipe' });
  if (r.status !== 0) die(`extract failed: ${r.stderr?.toString().slice(0, 300)}`);
  fs.rmSync(path.join(tmp, path.basename(archivePath)), { force: true });
  // The archives nest the binary one directory down; find it rather than hardcoding layout.
  const want = binaryName + exe;
  let found = null;
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.name === want) found = p;
    }
  };
  walk(tmp);
  if (!found) die(`${want} not present in archive ${path.basename(archivePath)}`);
  fs.mkdirSync(destDir, { recursive: true });
  const dest = path.join(destDir, want);
  fs.copyFileSync(found, dest);
  if (process.platform !== 'win32') fs.chmodSync(dest, 0o755);
  fs.rmSync(tmp, { recursive: true, force: true });
  return dest;
}

if (CHECK) {
  let ok = true;
  for (const [tool, pin] of Object.entries(PINS)) {
    const p = path.join(BIN_DIR, pin.binary + exe);
    if (fs.existsSync(p)) log(`${tool}: PRESENT ${p} sha256=${sha256(fs.readFileSync(p)).slice(0, 16)}…`);
    else { log(`${tool}: ABSENT (${p})`); ok = false; }
  }
  process.exit(ok ? 0 : 1);
}

const receipt = { provisionedAt: new Date().toISOString(), platform: platKey, tools: {} };
for (const [tool, pin] of Object.entries(PINS)) {
  const asset = pin.assets[platKey];
  if (!asset) die(`no pinned asset for platform ${platKey} (tool ${tool})`);
  log(`${tool} ${pin.version} — downloading pinned asset ${asset.name}`);
  const bytes = await fetchBytes(pin.url(asset.name), tool);
  const measured = sha256(bytes);

  if (MINT) {
    log(`  MINT ${tool} ${platKey}: sha256 = ${measured}`);
  } else {
    if (asset.sha256 === 'MINT_ME') die(`pin for ${tool}/${platKey} is unminted — run --mint, review, record`);
    if (measured !== asset.sha256) die(`${tool}: sha256 MISMATCH — pinned ${asset.sha256}, measured ${measured}. Do NOT install; investigate upstream.`);
  }

  if (asset.sidecar) {
    // Sidecar formats vary (GNU "hash  file" vs BSD "SHA256 (file) = hash") — take the hex digest wherever it sits.
    const sidecarRaw = (await fetchBytes(pin.url(asset.name) + '.sha256', `${tool} checksum`)).toString('utf8');
    const sidecar = (sidecarRaw.match(/\b[0-9a-f]{64}\b/i) || [])[0]?.toLowerCase();
    if (!sidecar) die(`${tool}: publisher .sha256 sidecar carries no digest: ${sidecarRaw.slice(0, 120)}`);
    if (sidecar !== measured) die(`${tool}: publisher .sha256 (${sidecar}) disagrees with downloaded bytes (${measured})`);
    log(`  publisher sidecar cross-check: agrees`);
  }

  // the extracted BINARY is pinned too (apps/brain/sovereign-tool-pins.mjs), because that is
  // what the runtime verifies before executing it. --mint extracts into a throwaway dir and prints it.
  // A fresh private directory, never a predictable name in the shared temp dir another user could pre-create.
  const tmpArchiveDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sovtools-dl-'));
  const tmpArchive = path.join(tmpArchiveDir, asset.name);
  fs.writeFileSync(tmpArchive, bytes);
  // Never extract over the live binary. Stage beside BIN_DIR (same volume, so the
  // final rename is atomic), verify the staged bytes, and only then rename them into place.
  fs.mkdirSync(path.dirname(BIN_DIR), { recursive: true });
  const destDir = fs.mkdtempSync(MINT ? path.join(os.tmpdir(), 'sovtools-mint-') : path.join(path.dirname(BIN_DIR), '.bin-staging-'));
  const staged = extractBinary(tmpArchive, pin.binary, destDir);
  fs.rmSync(tmpArchiveDir, { recursive: true, force: true });
  const installedHash = sha256(fs.readFileSync(staged));
  if (MINT) {
    log(`  MINT ${tool} ${platKey}: binary sha256 = ${installedHash}`);
    fs.rmSync(destDir, { recursive: true, force: true });
  } else {
    const binPin = TOOL_BINARY_SHA256[platKey]?.[tool];
    if (!binPin || binPin === 'MINT_ME') { fs.rmSync(destDir, { recursive: true, force: true }); die(`binary pin for ${tool}/${platKey} is unminted in apps/brain/sovereign-tool-pins.mjs — run --mint, review, record`); }
    if (installedHash !== binPin) { fs.rmSync(destDir, { recursive: true, force: true }); die(`${tool}: extracted binary sha256 ${installedHash} != pinned ${binPin}; nothing installed, the live binary is untouched. Investigate before re-provisioning.`); }
    fs.mkdirSync(BIN_DIR, { recursive: true });
    const dest = path.join(BIN_DIR, path.basename(staged));
    fs.renameSync(staged, dest);
    fs.rmSync(destDir, { recursive: true, force: true });
    log(`  installed ${dest} (binary pin verified before the rename)`);
    receipt.tools[tool] = { version: pin.version, asset: asset.name, archiveSha256: measured, installedBinarySha256: installedHash };
  }
}

if (!MINT) {
  fs.mkdirSync(path.dirname(RECEIPT), { recursive: true });
  fs.writeFileSync(RECEIPT, JSON.stringify(receipt, null, 2));
  log(`receipt -> ${RECEIPT}`);
  log('DONE — the agent runtime may now set OPENCLAW_OFFLINE=1 (runtime-neleus.mjs asserts presence at boot).');
}
