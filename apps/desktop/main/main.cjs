/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus desktop shell — Electron main process.
// The one Neleus application: a top bar of pages (Chat · Principals · Domains · …), extensible.
//
//   npm run app
//   NELEUS_WORKSPACE=C:\some\dir npm run app   → point the IDE/terminal at another root
//
// v1 runs in-process: this main hosts the integrated terminal (node-pty), the file bridge (Monaco/
// editor), and registry queries via the GRC sidecar API (neleus_grc). The brain + broker run as a
// separate sidecar process (see "the brain" below); the renderer still loads with no brain running.
//
// Written as .cjs on purpose (package.json is "type":"module"; Electron's main is simplest in CJS).
const { app, BrowserWindow, shell, Menu, ipcMain, globalShortcut, dialog, safeStorage, screen } = require('electron');
const { spawn, spawnSync } = require('node:child_process');
const readline = require('node:readline');
const http = require('node:http');
const net = require('node:net'); // port-free probe for the port-safe brain restart
const fs = require('node:fs');
const path = require('node:path');
const { createSidecarClient } = require('./sidecar-client.cjs');
const { createPasskeyCeremony } = require('./passkey-ceremony.cjs');
const { loadMainExtensions, buildPreloadSource } = require('./extensions.cjs');
const { createBrainConfig } = require('./brain-config.cjs');
const { terminalEnv, dotenvNames } = require('./shell-env.cjs');
// The brain's model configuration from Settings > Brain (key encrypted by the OS keystore). Created on first
// use, because the data folder is only known once the app is ready.
let brainConfigStore = null;
const brainConfig = () => (brainConfigStore ||= createBrainConfig({ dir: app.getPath('userData'), safeStorage, fs, path }));
// The installed extensions' main-process half; filled when the app is ready.
let extensions = { loaded: [], permissions: new Set(), startAll() {}, stopAll() {} };

// '..'x3 from apps/desktop/main, counted not marker-based: main.cjs is CJS and @neleus/repo-root is
// ESM-only, so the resolver cannot be required here. In a packaged build ROOT is the app's resources
// folder; this edition runs from the source tree, where it is the repository root.
const ROOT = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', '..');

// ---- Windows app identity ----
// The AppUserModelID is what Windows uses to GROUP taskbar buttons, attach jump lists, and attribute
// toast notifications. Unset, Electron inherits electron.exe's identity and the shell shows its default
// icon regardless of what the window carries. This MUST run before any window or notification exists,
// which is why it is at module top level and not inside whenReady(): the ordering is load-bearing.
//
// ⚠ 'eu.neleus.app' is a CONTRACT, not a label. A future installer must register this exact string as
// the shortcut's System.AppUserModel.ID; changing it later orphans every pinned taskbar shortcut.
app.setAppUserModelId('eu.neleus.app');

// The taskbar/alt-tab icon. A committed generated asset (never hand-edited), kept INSIDE this app
// so the path stays inside apps/desktop and survives packaging.
const APP_ICON = path.join(__dirname, '..', 'assets', 'neleus.ico');

// Brand values main needs but cannot read from CSS (generated from the design tokens into this
// app). Committed generated asset; never hand-edited.
const BRAND = require('../assets/brand.generated.json');
const isDev = !app.isPackaged;
// Developer tools show the app's internals and run code in its window, and the app runs unpackaged for every
// member, so "not packaged" alone would offer them to all. They open only when the app was started with
// NELEUS_DEVTOOLS=1.
const devToolsOn = () => isDev && process.env.NELEUS_DEVTOOLS === '1';
// The terminal/editor root: the repository when run from source; the user's home folder in a packaged build
// (set when the app is ready). Set NELEUS_WORKSPACE to point the file tree and the terminal at another folder.
let WORKSPACE = process.env.NELEUS_WORKSPACE || ROOT;

// Load .env for the desktop's runtime config (NELEUS_* ports/paths for the brain and the sidecar).
// The registry does not read a DB from here — it goes through the sidecar API (neleus_grc).
// The names it sets are remembered so the terminal host never inherits them (shell-env.cjs).
let DOTENV_NAMES = [];
try {
  const envFile = path.join(ROOT, '.env');
  DOTENV_NAMES = dotenvNames(fs.readFileSync(envFile, 'utf8'));
  process.loadEnvFile(envFile);
} catch { /* no .env → NELEUS_* fall back to defaults, app still runs */ }

// ---- the profile folder, one per install ----
// Setup records a profile name in a new install's .env (NELEUS_PROFILE, profile-dir.cjs); the stored session,
// quick sign-in, the window state and the model configuration then live in a folder of that name, not in the
// one folder every copy of the app shares for this operating-system user. With no name recorded the default
// folder stays, so an install already in use keeps what it stored. The ordering is load-bearing: after the
// .env is read, before anything asks for the folder, and before the single-instance lock at the bottom of this
// file, which is taken per profile folder. A --user-data-dir on the command line wins.
const { profileFolder } = require('./profile-dir.cjs');
const PROFILE = profileFolder(process.env.NELEUS_PROFILE);
if (process.env.NELEUS_PROFILE && !PROFILE) console.warn('[neleus] NELEUS_PROFILE is not a plain folder name (lower-case letters, digits and dashes); the default profile folder is used');
if (PROFILE && !app.commandLine.hasSwitch('user-data-dir')) {
  try {
    const dir = path.join(app.getPath('appData'), PROFILE);
    fs.mkdirSync(dir, { recursive: true });
    app.setPath('userData', dir);
  } catch (e) { console.warn(`[neleus] the profile folder "${PROFILE}" could not be used (${e.code || e.message}); the default profile folder is used`); }
}

// External-link opener: Neleus routes ALL of its link opens (working-doc
// work links, target=_blank anchors) through one place. Default is the OS default browser
// (shell.openExternal). Opt-in: NELEUS_BROWSER_PATH names a browser executable to use for http/https links.
function resolveBrowser() {
  const envPath = process.env.NELEUS_BROWSER_PATH;
  try { if (envPath && fs.existsSync(envPath)) return envPath; } catch { /* ignore */ }
  return null;
}
const PREFERRED_BROWSER = resolveBrowser();
function openExternalUrl(url) {
  let httpOk = false;
  try { const u = new URL(String(url)); httpOk = (u.protocol === 'http:' || u.protocol === 'https:'); } catch { /* not a URL */ }
  // Only web links leave the app: a file:, a custom-scheme or a malformed URL from any caller (the IPC bridge,
  // a window.open, a navigation) would otherwise reach the OS handler for that scheme.
  if (!httpOk) return;
  if (PREFERRED_BROWSER) {
    try { spawn(PREFERRED_BROWSER, [String(url)], { detached: true, stdio: 'ignore', windowsHide: true }).unref(); return; }
    catch { /* fall through to the OS default */ }
  }
  shell.openExternal(url);
}

let win = null;
const liveTabs = new Set(); // tabIds with a running PTY in the host — multi-terminal: one PTY per tab
const tabOwner = new Map(); // tabId → id of the signed-in administrator who started it; keystrokes go only to that user's tabs
const agentExecs = new Map(); // ptyId → { reqId, chunks } — agent commands routed to the pty-host
const execLog = new Map();    // reqId → { chunks, size, running, exitCode, command } — retained for read_command

// ---- window-state persistence — tiny JSON in userData ----
const stateFile = () => path.join(app.getPath('userData'), 'window-state.json');
function loadState() {
  try { return JSON.parse(fs.readFileSync(stateFile(), 'utf8')); } catch { return {}; }
}
function saveState() {
  if (!win) return;
  try {
    const b = win.getBounds();
    fs.writeFileSync(stateFile(), JSON.stringify({ ...b, maximized: win.isMaximized() }));
  } catch {}
}

// ---- the integrated terminal — driven by the PTY host sidecar (pty-host.mjs, beside this file) ----
// The host owns node-pty under system Node (correct ABI); we bridge JSON over its stdio. One PTY per
// tab id → multi-terminal select & kill. If the host can't start (no system node / no node-pty), the
// terminal degrades gracefully with an in-app notice and the rest of the app is unaffected.
let ptyHost = null, ptyHostDead = false;
const NODE_BIN = process.env.NELEUS_NODE || 'node'; // system node v24 (Electron's own ABI can't load node-pty)
function defaultShell() {
  if (process.platform === 'win32') return process.env.NELEUS_SHELL || 'powershell.exe';
  return process.env.NELEUS_SHELL || process.env.SHELL || 'bash';
}
function startPtyHost() {
  if (ptyHost || ptyHostDead) return ptyHost;
  try {
    // ROOT-anchored (== __dirname in dev) so the packaged rebase carries it out of the asar.
    // The host and every shell it starts get the user's OS environment, never the app's .env secrets; the
    // host's own containment settings are the only app settings it is given.
    const hostEnv = terminalEnv(process.env, DOTENV_NAMES, ['NELEUS_PTY_JOB_MEMORY_MB', 'NELEUS_PTY_JOB_MAX_PROCS']);
    ptyHost = spawn(NODE_BIN, [path.join(ROOT, 'apps', 'desktop', 'main', 'pty-host.mjs')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'inherit'], env: hostEnv, windowsHide: true });
  } catch (e) { ptyHostDead = true; console.warn('[neleus] pty-host spawn failed:', e.message); return null; }
  ptyHost.on('error', (e) => { ptyHostDead = true; console.warn('[neleus] pty-host error:', e.message); });
  ptyHost.on('exit', () => {
    ptyHost = null;
    for (const id of liveTabs) sendWin('term:exit', { id, code: -1 }); liveTabs.clear();
    // Flush any in-flight agent execs so the brain's runInPty promise resolves NOW instead of
    // hanging until its 125s timeout — a dead terminal host would otherwise freeze the whole agent turn.
    for (const [, rec] of agentExecs) {
      const lg = execLog.get(rec.reqId); if (lg) { lg.running = false; lg.exitCode = -1; }
      try { brain?.send({ type: 'exec_result', id: rec.reqId, output: capOutput(stripAnsi(rec.chunks.join(''))) + '\n(terminal host died)', exitCode: -1 }); } catch {}
      sendWin('agent:exec:exit', { id: rec.reqId, code: -1 });
    }
    agentExecs.clear();
  });
  const rl = readline.createInterface({ input: ptyHost.stdout });
  rl.on('line', (line) => {
    let m; try { m = JSON.parse(line); } catch { return; }
    // Agent-exec ptys accumulate output (returned to the brain) and stream to a watchable tab.
    if (agentExecs.has(m.id)) {
      const rec = agentExecs.get(m.id);
      const lg = execLog.get(rec.reqId);
      if (m.type === 'data') {
        rec.chunks.push(m.data); sendWin('agent:exec:data', { id: rec.reqId, data: m.data });
        if (lg) { lg.chunks.push(m.data); lg.size += m.data.length; while (lg.size > 200000 && lg.chunks.length > 1) lg.size -= lg.chunks.shift().length; } // keep a bounded tail for read_command
        return;
      }
      if (m.type === 'exit') {
        agentExecs.delete(m.id);
        if (lg) { lg.running = false; lg.exitCode = m.code; }
        const output = capOutput(stripAnsi(rec.chunks.join('')));
        try { brain?.send({ type: 'exec_result', id: rec.reqId, output, exitCode: m.code }); } catch {}
        sendWin('agent:exec:exit', { id: rec.reqId, code: m.code });
        return;
      }
    }
    if (m.type === 'data') { if (ownTab(m.id)) sendWin('term:data', { id: m.id, data: m.data }); } // a shell's output is shown only to the member who opened it
    else if (m.type === 'exit') { liveTabs.delete(m.id); sendWin('term:exit', { id: m.id, code: m.code }); }
    else if (m.type === 'fatal') ptyHostDead = true;
  });
  return ptyHost;
}
function hostSend(obj) { try { ptyHost?.stdin.write(JSON.stringify(obj) + '\n'); } catch {} }
function sendWin(channel, payload) { try { win?.webContents.send(channel, payload); } catch {} }
// A lane whose preflight fails is a DEGRADED state the operator must SEE —
// a console.warn nobody reads is the inert-control pattern. Notices buffer here (lanes start
// before the window exists); the renderer pulls the buffer on boot and listens for later ones.
// The app keeps running degraded; this only makes it visible.
const laneNotices = [];
function laneDown(lane, msg) {
  laneNotices.push({ lane, msg });
  console.error(`[neleus] LANE DOWN — ${lane}: ${msg}`);
  sendWin('lane:down', { lane, msg });
}
ipcMain.handle('lanes:notices', () => laneNotices);
function registerTerminalIpc() {
  // A shell is started for a signed-in administrator only (adminSurfaceCheck); anyone else gets the refusal in
  // the tab that asked, and no shell. The chat's `!` commands start their shell here too.
  ipcMain.on('term:start', async (e, { id, cols, rows } = {}) => {
    if (!id) return;
    const { refused, userId } = await adminSurfaceCheck('terminal');
    if (e.sender.isDestroyed()) return;
    if (refused) { e.sender.send('term:data', { id, data: `\r\n${refused}\r\n` }); e.sender.send('term:exit', { id, code: -1 }); return; }
    // The id already has a shell: the caller's own (nothing to start), or another member's, which a new block never joins.
    if (liveTabs.has(id)) {
      if (tabOwner.get(id) !== userId) { e.sender.send('term:data', { id, data: '\r\nThis terminal was opened by another member.\r\n' }); e.sender.send('term:exit', { id, code: -1 }); }
      return;
    }
    const host = startPtyHost();
    if (!host) { e.sender.send('term:data', { id, data: '\r\n\x1b[33mTerminal backend unavailable (system `node` not found on PATH).\x1b[0m\r\n  Set NELEUS_NODE or install Node, then reopen this tab.\r\n' }); e.sender.send('term:exit', { id, code: -1 }); return; }
    liveTabs.add(id); tabOwner.set(id, userId);
    hostSend({ type: 'start', id, shell: defaultShell(), cwd: WORKSPACE, cols, rows });
  });
  // Keystrokes reach only a shell term:start opened, and only while the user who opened it is still signed in.
  ipcMain.on('term:input', (_e, { id, data } = {}) => {
    if (!liveTabs.has(id) || !tabOwner.get(id) || tabOwner.get(id) !== sidecar?.status().user?.id) return;
    hostSend({ type: 'input', id, data });
  });
  // Resize and close act the same way: only on a shell term:start opened, only while its opener is signed in. An
  // agent's command terminal is stopped through its own handlers, never here.
  ipcMain.on('term:resize', (_e, { id, cols, rows } = {}) => { if (ownTab(id)) hostSend({ type: 'resize', id, cols, rows }); });
  ipcMain.on('term:kill', (_e, { id } = {}) => { if (!ownTab(id)) return; liveTabs.delete(id); tabOwner.delete(id); hostSend({ type: 'kill', id }); });
}
// A shell term:start opened, while the member who opened it is the one signed in. Its output goes to the window
// only then too (the pty host's data handler asks here).
function ownTab(id) { return liveTabs.has(id) && !!tabOwner.get(id) && tabOwner.get(id) === sidecar?.status().user?.id; }

// ---- run an agent command in the watchable PTY (brain → main → pty-host → brain) ----
// The broker (in the brain) has already authorised the command before it reaches here. We run it as a
// one-shot PTY, accumulate its output to return to the agent, and mirror it live to the renderer.
const stripAnsi = (s) => String(s).replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '').replace(/\x1b\][\s\S]*?(?:\x07|\x1b\\)/g, '');
// Cap the output handed to the agent: keep the head AND tail (the interesting bits — a build's first
// error and its final summary — usually live at the ends). The terminal block shows the full stream.
function capOutput(s, max = 30000) {
  if (s.length <= max) return s;
  const head = s.slice(0, Math.floor(max * 0.6));
  const tail = s.slice(-Math.floor(max * 0.35));
  return `${head}\n…[${s.length - head.length - tail.length} chars truncated]…\n${tail}`;
}
// Shell truth: -Command makes PowerShell RE-PARSE the agent's string ($vars interpolated away, nested
// quotes shredded), and the exit code reported is POWERSHELL's own, not the payload's (a
// non-terminating error still exits 0). -EncodedCommand carries the EXACT string (base64 UTF-16LE);
// the appended `exit $LASTEXITCODE` (own line, so a trailing comment can't swallow it) propagates the
// real exit code of the last native command ($LASTEXITCODE unset → exit 0, unchanged for pure cmdlets).
// The arguments follow the shell NELEUS_SHELL names (shell-invocation.cjs), never PowerShell flags to bash.
const { shellInvocation } = require('./shell-invocation.cjs');
const execShellLine = (command) => shellInvocation(command);
function resolveExecCwd(rel) { // confine the agent's cwd to the workspace root
  try { const abs = path.resolve(WORKSPACE, rel || '.'); if (abs === WORKSPACE || abs.startsWith(WORKSPACE + path.sep)) return abs; } catch {}
  return WORKSPACE;
}
function onBrainMessage(msg) {
  if (!msg) return;
  if (msg.type === 'exec_stop') { const ptyId = `agent-${msg.id}`; if (agentExecs.has(ptyId)) hostSend({ type: 'kill', id: ptyId }); return; }
  if (msg.type === 'exec_read') {
    const lg = execLog.get(String(msg.handle));
    const output = lg ? capOutput(stripAnsi(lg.chunks.join(''))) : '';
    try { brain?.send({ type: 'exec_read_result', id: msg.id, found: !!lg, running: lg?.running ?? false, exitCode: lg?.exitCode ?? null, output }); } catch {}
    return;
  }
  if (msg.type !== 'exec') return;
  const reqId = String(msg.id || '');
  const command = String(msg.command || '').trim();
  const replyErr = (output) => { try { brain?.send({ type: 'exec_result', id: reqId, output, exitCode: -1 }); } catch {} };
  if (!reqId) return;
  if (!command) return replyErr('(empty command)');
  const host = startPtyHost();
  if (!host) return replyErr('(terminal backend unavailable: system `node` / node-pty missing)');
  const cwd = resolveExecCwd(msg.cwd);
  const ptyId = `agent-${reqId}`;
  // The exec is born carrying its chat's sessionKey (server.mjs runInPty stamps it). Translate
  // to the live streamId so the renderer routes the terminal block by IDENTITY instead of guessing
  // from "which pane is asking" (ambiguous with concurrent turns). An untagged exec (older brain)
  // leaves streamId null → the renderer falls back to its which-pane-is-asking heuristic.
  const execChatKey = msg.sessionKey ? String(msg.sessionKey) : null;
  let execStreamId = null;
  if (execChatKey) { for (const [sid, k] of streamKey) if (k === execChatKey) { execStreamId = sid; break; } }
  agentExecs.set(ptyId, { reqId, chunks: [] });
  execLog.set(reqId, { chunks: [], size: 0, running: true, exitCode: null, command });
  while (execLog.size > 30) execLog.delete(execLog.keys().next().value); // retain only the last ~30 commands
  sendWin('agent:exec:start', { id: reqId, command, cwd, streamId: execStreamId });
  const { shell, args } = execShellLine(command);
  hostSend({ type: 'exec', id: ptyId, shell, args, cwd, cols: 120, rows: 30 });
}

// ---- the file bridge — read/write/list for the editor + folder tree ----
// The path guard lives in fs-guard.cjs: confined to the workspace root, the protected trees (.env / .git /
// secrets / creds and the app's profile folder) refused by written and by real path, and left out of listings.
const { createFsGuard } = require('./fs-guard.cjs');
const fsGuard = createFsGuard({ fs, path, workspace: () => WORKSPACE, protectedDirs: () => [app.getPath('userData')] });
const safeResolve = fsGuard.safeResolve;
const IMG_MIME = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.gif': 'image/gif', '.bmp': 'image/bmp', '.ico': 'image/x-icon' };
// Stat-before-read size cap: base64 inflates ~1.33× and ships as ONE IPC string, then is
// copied again into img.src — a 40–60MB source janks/OOMs the renderer. Refuse over-cap files BEFORE
// reading a byte, AFTER confinement (safeResolve). Default 15MB; NELEUS_IMG_CAP_MB overrides.
const { imageCapBytes, checkImageCap } = require('./image-cap.cjs');
function registerFileIpc() {
  // Every file call is for a signed-in administrator only (adminSurfaceCheck), checked before any path is resolved.
  const adminOnly = async () => { const { refused } = await adminSurfaceCheck('files'); if (refused) throw new Error(refused); };
  ipcMain.handle('fs:read', async (_e, rel) => { await adminOnly(); return { path: rel, data: await fs.promises.readFile(safeResolve(rel), 'utf8') }; });
  // Explorer image preview — read an image the file-tree points at (WORKSPACE-relative, so confined via
  // safeResolve, not media-only) and return a data: URL. Binary-safe: reads bytes, never utf8.
  ipcMain.handle('fs:readImage', async (_e, rel) => {
    await adminOnly();
    const abs = safeResolve(rel);
    const mime = IMG_MIME[path.extname(abs).toLowerCase()];
    if (!mime) throw new Error('not an image');
    const refusal = checkImageCap((await fs.promises.stat(abs)).size, imageCapBytes());
    if (refusal) return refusal; // {error:'too-large', size, cap} — refused BEFORE the read
    const buf = await fs.promises.readFile(abs);
    return `data:${mime};base64,${buf.toString('base64')}`;
  });
  ipcMain.handle('fs:write', async (_e, rel, data) => {
    await adminOnly();
    const abs = safeResolve(rel);
    // Safety net: fs:write is utf8-only, so writing a binary file as text CORRUPTS it. Refuse binaries
    // regardless of the UI (belt-and-braces with the renderer's editor guard).
    if (/\.(png|jpe?g|webp|gif|bmp|ico|mp4|webm|mov|mkv|avi|m4v|mp3|wav|flac|ogg|m4a|aac|pdf|zip|gz|tgz|tar|7z|rar|exe|dll|bin|wasm|ttf|otf|woff2?|onnx|node|psd|heic)$/i.test(abs)) {
      throw new Error('refusing to write a binary file as text (fs:write is utf8-only, so this would corrupt it)');
    }
    await fs.promises.writeFile(abs, data, 'utf8'); return { ok: true };
  });
  ipcMain.handle('fs:list', async (_e, rel) => {
    await adminOnly();
    const ents = await fs.promises.readdir(safeResolve(rel), { withFileTypes: true });
    return ents
      .filter((d) => !d.name.startsWith('.') && fsGuard.listable(rel, d.name))
      .map((d) => ({ name: d.name, dir: d.isDirectory() }))
      .sort((a, b) => (a.dir === b.dir ? a.name.localeCompare(b.name) : a.dir ? -1 : 1));
  });
}

// ---- the registry — no IPC bridge ----
// The desktop does not talk to the database directly and has no `registry:*` IPC channel. Every
// consumer — the OmniVault island's Vault and Agents views — reaches GET /api/registry on the GRC
// sidecar (:3001) over `sidecar.request`; the sidecar shapes the payload into what the renderer
// expects. A live IPC channel nothing invokes is reach without a reason, so there is none.

// ---- the brain — spawned as a sidecar (system node), SSE proxied to the renderer over IPC ----
// The renderer (file://) can't fetch the brain directly (CORS/CSP), so main is the proxy: it parses
// the brain's SSE and forwards each event to the renderer. This keeps the renderer sandboxed and
// mirrors the opencode client/server split. The brain runs under system node (an installed harness may spawn
// its own CLI; no native addon, but we keep node consistent with the PTY host).
const BRAIN_PORT = Number(process.env.NELEUS_PORT || 4180);
let brain = null;
let brainSecret = null; // the loopback secret handed to THIS brain child at spawn; the key its proof is checked with
const brainReqs = new Map(); // streamId → in-flight SSE request — one per concurrent chat pane
// Per-stream event journal: a record of the events forwarded to the renderer for the IN-FLIGHT turn, so a
// renderer that reloads mid-turn (dev live-reload, a manual reload, or a crash) can re-attach and REPLAY
// the running conversation instead of losing it while the brain keeps going. Reset at each new turn and
// cleared when the turn ends/aborts. Completed turns are NOT journaled here — the renderer rehydrates
// those from the session file. This decouples the renderer (a view) from the durable turn state (here).
//
// KEYED BY chatKey, NOT streamId. A streamId (`p1`, `p2`, …) is a per-window-lifetime routing
// tag: `paneSeq` restarts at 0 on every reload, so the ids a reloaded renderer mints have NO relationship
// to the ids the journal was written under. Matching a journal stream to a pane by its ORDER INDEX in
// the slot store would guess which conversation a replay belongs to from where its pane happens to sit
// in the grid: reorder the panes, or restore fewer than were recorded, and the in-flight turn replays
// into the WRONG chat.
// chatKey is the conversation's own identity, minted by the renderer before the first byte is sent
// and persisted in the slot store. Keying the journal by it makes the match exact instead of
// positional.
const brainJournal = new Map(); // chatKey → { streamId, turnId, seq, events: [{ _seq, ...evt }] }
// The live routing tag for an in-flight turn's conversation. Every place that only knows the streamId (a
// severed socket, an abort from a closing pane) resolves the journal through here.
const streamKey = new Map();    // streamId → chatKey (for the CURRENT in-flight turn on that stream)
const journalKeyOf = (streamId) => streamKey.get(streamId) || streamId;
function journalReset(chatKey) { brainJournal.delete(chatKey); }
// per-stream sequence HIGH-WATER mark that SURVIVES turn-end. journalReset() deletes the
// journal when a turn ends, so the next turn must NOT re-source its seq from the (now-absent) journal or
// _seq restarts at 1 while the renderer's monotonic seenSeq watermark keeps climbing → every event of the
// next turn is swallowed (spinner-forever / no-response). This map is the durable seq baseline: seeded on
// each brain:ask, bumped as events are sent, and cleared ONLY on abort / pane close / brain death — never
// at normal turn-end.
const streamSeqHigh = new Map(); // chatKey → highest _seq ever emitted live on that conversation
// ---- the per-lane status feed. Main OWNS the state machine (it sees every brain
// event on its way to the renderer, journal-tagged by chatKey); the renderer only renders. The
// transitions live in packages/shared/lane-status.mjs (ESM, hence the dynamic import) so they can be
// tested on their own — the load-bearing refusal being this: a brain that cannot be
// reached must surface lanes as error/unknown, never as a confident idle.
const laneStates = new Map(); // chatKey → { state, unread, pending, turnId, since }
let laneMachine = null;       // { laneInit, laneNext, LANE_EVENT_TYPES } once the import lands (ms after boot)
let brainReachable = false;   // toggled by teardown (false) and a successful /api/turns read (true)
// apps/desktop/main → repo root is THREE levels up. The depth is this file's own, not the importer's.
// A test resolves this exact expression and
// stats the file, so a future move breaks CI instead of silently muting the feed.
import(require('node:url').pathToFileURL(path.join(__dirname, '..', '..', '..', 'packages', 'shared', 'lane-status.mjs')).href)
  .then((m) => { laneMachine = m; })
  .catch((err) => console.error('[lane-status] transitions module failed to load — the feed stays silent:', err?.message || err));
function laneObserve(chatKey, evt) {
  if (!laneMachine || !chatKey) return;
  const prev = laneStates.get(chatKey) || laneMachine.laneInit();
  const next = laneMachine.laneNext(prev, { at: Date.now(), ...evt });
  if (next === prev) return;
  laneStates.set(chatKey, next);
  sendWin('lane:status', { chatKey, ...next });
}
function laneObserveAll(type) { for (const chatKey of [...laneStates.keys()]) laneObserve(chatKey, { type }); }
const askKeyById = new Map(); // ask_question card id → owning chatKey (answers arrive keyless over IPC)
// Journaled terminal-pair sender for a stream whose per-ask send() closure is out of reach
// (brain death, restart teardown, a severed SSE). Follows the exact journal pattern of brain:ask's
// send() — tag with the per-stream seq, journal, forward — so a renderer reloading mid-teardown still
// replays consistently; then the stream's runtime state is dropped (the turn is over).
function failStream(streamId, message) {
  const chatKey = journalKeyOf(streamId);
  const j = brainJournal.get(chatKey) || { seq: 0, events: [] };
  j.seq = Math.max(j.seq, streamSeqHigh.get(chatKey) || 0); // stay monotonic even if the journal was already reset
  for (const evt of [{ type: 'error', message }, { type: '_end' }]) {
    const tagged = { ...evt, _seq: ++j.seq };
    j.events.push(tagged);
    streamSeqHigh.set(chatKey, j.seq);
    sendWin('brain:event', { streamId, ...tagged });
  }
  brainReqs.delete(streamId);
  journalReset(chatKey);
  streamSeqHigh.delete(chatKey); // brain death/teardown resets the stream's seq baseline
  streamKey.delete(streamId);
  laneObserve(chatKey, { type: 'error' }); // a severed stream is a red lane, latched until the next turn
}
// Fail LOUDLY before destroying: every live stream gets the terminal pair first, so panes
// recover instantly (spinner off, Send re-enabled) instead of hanging on a silently-severed SSE.
function destroyBrainReqs(message = 'brain stream interrupted') {
  for (const [streamId, r] of [...brainReqs.entries()]) {
    failStream(streamId, message);
    try { r.destroy(); } catch {}
  }
  brainReqs.clear(); brainJournal.clear(); streamSeqHigh.clear(); streamKey.clear(); // brain death clears the seq baseline for every stream
  // The brain is gone: quiet lanes become UNKNOWN (never a confident idle);
  // the mid-turn ones already latched error via failStream above.
  brainReachable = false;
  laneObserveAll('brain_down');
}
// External kill: when the brain is tree-killed from outside, the supervisor must respawn it and say
// so — and it must never spawn a child doomed to EADDRINUSE against a foreign :4180 holder while
// health reads green off the foreigner.
// brainBlockReason carries WHY the app owns no brain into the ask-failure message (the one surface the
// operator provably sees — this app is routinely launched consoleless, so console.warn reaches nobody).
let brainRespawns = [];        // timestamps of recent auto-respawns (sliding-window cap)
let brainBlockReason = null;   // set when startBrain refuses / supervision halts; cleared on spawn
let brainStarting = false;     // async re-entry guard (startBrain awaits the port probe before spawning)
async function startBrain() {
  if (brain || brainStarting) return;
  brainStarting = true;
  try {
    // Port-holder honesty (mirror of startSidecar's already-up probe): never spawn a child destined to
    // EADDRINUSE-exit against a process we do not own. The brain's own port mutex (server.mjs hard-exit)
    // remains the backstop for the probe-to-spawn race.
    if (!(await portFree(BRAIN_PORT))) {
      brainBlockReason = `:${BRAIN_PORT} is held by a process the app does not own, so the app has no brain of its own (free the port, then Restart brain)`;
      console.warn('[neleus] brain NOT spawned —', brainBlockReason);
      return;
    }
    let child;
    try {
      // 'ipc' adds a message channel so the brain can ask main to run a command in the watchable PTY.
      // The model configuration from Settings rides on top of the environment (nothing configured there: none).
      // The loopback secret is minted HERE and handed to the child, so the app can check the listener's proof
      // against a value only it and its own child hold before it sends anything (apps/desktop/main/brain-guard.cjs).
      const secret = mintLoopbackToken(process.env);
      child = brain = spawn(NODE_BIN, [path.join(ROOT, 'apps', 'brain', 'server.mjs')], { cwd: ROOT, stdio: ['ignore', 'inherit', 'inherit', 'ipc'], env: { ...process.env, ...brainConfig().env(), NELEUS_LOOPBACK_TOKEN: secret }, windowsHide: true });
      brainSecret = secret;
    } catch (e) { brainBlockReason = 'brain spawn failed: ' + e.message; console.warn('[neleus]', brainBlockReason); return; }
    brainBlockReason = null;
    brain.on('exit', (code) => {
      console.log('[neleus] brain exited', code);
      // Identity guard: only tear down if THIS child is still the current brain (a restart may already
      // have nulled the guard and spawned a successor — its streams must not be failed by the old corpse).
      if (brain !== child) return;
      brain = null;
      destroyBrainReqs(`brain exited unexpectedly (code ${code ?? '?'})`); // live turns fail loudly, not silently
      // Bounded auto-respawn: an externally-killed brain comes back by itself; a crash-looping one halts
      // supervision loudly instead of burning CPU forever. ≤5 respawns per rolling 60s.
      const now = Date.now();
      brainRespawns = brainRespawns.filter((t) => now - t < 60000);
      if (brainRespawns.length < 5) {
        brainRespawns.push(now);
        setTimeout(() => { if (!brain) startBrain(); }, 1500);
      } else {
        brainBlockReason = 'brain is crash-looping (5 respawns in 60s) and supervision has halted. Check the brain logs, then Restart brain';
        console.warn('[neleus]', brainBlockReason);
      }
    });
    // An async spawn failure (ENOENT-class) emits 'error' with NO 'exit' — clearing the handle here is
    // what keeps startBrain's `if (brain)` guard from wedging on a dead-on-arrival child forever (the
    // one genuine believes-a-brain-is-running blocker in this file).
    brain.on('error', (e) => {
      console.warn('[neleus] brain error:', e.message);
      if (brain === child) { brain = null; destroyBrainReqs('brain failed to spawn: ' + e.message); }
    });
    brain.on('message', onBrainMessage);
  } finally { brainStarting = false; }
}
// Is anything still listening on the brain port? (connect refused → the port is released)
function portFree(port) {
  return new Promise((resolve) => {
    const s = net.createConnection({ host: '127.0.0.1', port });
    let settled = false;
    const done = (free) => { if (settled) return; settled = true; try { s.destroy(); } catch {} resolve(free); };
    s.once('connect', () => done(false)); // something still listens
    s.once('error', () => done(true));    // ECONNREFUSED → free
    s.setTimeout(500, () => done(true));
  });
}
// Reload server.mjs without bouncing the app. The brain binds :4180, so we must NOT re-spawn until the
// old process has exited (else EADDRINUSE). A blind timer would race a slow-dying brain into
// EADDRINUSE — so we TREE-kill up front (taskkill /T /F, so the brain's harness CLI + connector
// grandchildren die with it instead of orphaning on Windows), then poll every 300ms (up to
// 15s) for the exit event OR health-down + port-free; we spawn only after exit/port-free (or the 15s ceiling).
function restartBrain() {
  const b = brain;
  brain = null;                         // free the startBrain() guard
  destroyBrainReqs();                   // terminal pair + drop for all in-flight SSE streams (every pane)
  if (!b) { startBrain(); return; }
  let exited = false, spawned = false;
  b.once('exit', () => { exited = true; });
  // TREE-kill up front. A plain b.kill() reaps only the brain node process and
  // ORPHANS its grandchildren on Windows — the harness CLI + the connector node.exe processes of any
  // in-flight turn. Escalating to a tree-kill only after a delay does not work either: a plain kill makes
  // the brain exit in ~300ms, so the escalation never fires and the whole fleet leaks on every restart.
  // treeKill (taskkill /T /F) takes the entire subtree, same as stopAll on quit.
  try { treeKill(b); } catch { exited = true; }
  const t0 = Date.now();
  const tick = async () => {
    if (spawned) return;
    const elapsed = Date.now() - t0;
    const released = exited || (!(await brainHealth()) && await portFree(BRAIN_PORT));
    if (released || elapsed >= 15000) { spawned = true; startBrain(); return; }
    setTimeout(tick, 300);
  };
  setTimeout(tick, 300);
}
// Healthy = the listener proved it is the brain this app spawned (a fresh challenge every call). Any 200 is not
// enough: a foreign listener on the port answers 200 too.
function brainHealth() {
  return brainGuard.probe();
}
// Poll /api/health until it comes up (or the deadline). Used to hold a cold-launch ask until
// the brain is ready instead of failing it — so the first message after launch is not lost.
async function waitForBrainHealth(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  do { if (await brainHealth()) return true; await new Promise((r) => setTimeout(r, 400)); } while (Date.now() < deadline);
  return false;
}
// Every request to the brain port goes through brainGuard (apps/desktop/main/brain-guard.cjs): only to a brain
// this app spawned and still holds, only after the listener proved it holds the secret handed to that child, and
// only then with the loopback header (packages/shared/brain-loopback.cjs is the contract). A brain the app did
// not start gets nothing from the app; tools and eval clients still reach one through the token file.
const { LOOPBACK_HEADER, MEMBER_HEADER, MEMBER_ADMIN_HEADER, mintLoopbackToken, proveBrain } = require(path.join(ROOT, 'packages', 'shared', 'brain-loopback.cjs'));
const { createBrainGuard, askRefusal, configWriteRefusal, adminOnlyRefusal } = require('./brain-guard.cjs');
const brainGuard = createBrainGuard({
  port: BRAIN_PORT,
  ownBrain: () => (brain && brainSecret ? { child: brain, secret: brainSecret } : null),
  blockReason: () => brainBlockReason,
  prove: ({ host, port, secret }) => proveBrain({ host, port, secret, purpose: 'loopback', timeoutMs: 1200 }),
  loopbackHeader: LOOPBACK_HEADER,
});
function brainJson(method, apiPath, body, headers) { // headers = the member the call is made for (memberFor)
  return new Promise((resolve) => {
    brainGuard.request({
      method, path: apiPath, body: body || null, headers: headers || null,
      onResponse: (res) => { let buf = ''; res.setEncoding('utf8'); res.on('data', (c) => (buf += c)); res.on('end', () => { try { resolve(JSON.parse(buf || '{}')); } catch { resolve({}); } }); },
      onError: (e) => resolve({ error: 'brain unreachable: ' + e.message }),
    }).then((r) => {
      if (!r.ok) { resolve({ error: 'brain unavailable: ' + r.reason }); return; }
      // A zombie brain (socket open, never answering) must not leave renderer awaits pending forever.
      r.req.setTimeout(5000, () => { try { r.req.destroy(); } catch {} resolve({ error: 'brain timeout' }); });
    });
  });
}
// Who may change the model configuration: the signed-in user as the API reports it (never as the renderer
// claims), against the owner of the installation's machine key. The owner is read once per app run.
let keyOwnerIdMemo = null;
async function machineKeyOwnerId() {
  if (keyOwnerIdMemo) return keyOwnerIdMemo;
  let key = String(process.env.NELEUS_GRC_API_KEY || '').trim();
  if (!key) { try { key = fs.readFileSync(path.join(ROOT, 'secrets', 'grc-api-key'), 'utf8').trim(); } catch { key = ''; } }
  if (!key) return null;
  const proof = await proveOwnSidecar();
  if (!proof.ok) return null;
  try {
    const res = await fetch(`http://127.0.0.1:${SIDECAR_PORT}/api/auth/me`, { headers: { 'X-API-Key': key, 'X-Acting-Group-Id': 'key-tenant', 'X-Acting-Agent-Id': 'Neleus', 'user-agent': 'NeleusDesktop' }, signal: AbortSignal.timeout(10000) });
    if (!res.ok) return null;
    const j = await res.json();
    keyOwnerIdMemo = (j && ((j.data && j.data.user && j.data.user.id) || (j.user && j.user.id))) || null;
    return keyOwnerIdMemo;
  } catch { return null; }
}
async function brainConfigWriteRefusal() {
  if (!sidecar || !sidecar.status().loggedIn) return configWriteRefusal({ me: null });
  const r = await sidecar.apiRequest('GET', '/api/auth/me');
  const me = r.status === 200 && r.json ? ((r.json.data && r.json.data.user) || r.json.user || null) : null;
  if (me && me.role === 'ADMIN') return null;
  return configWriteRefusal({ me, keyOwnerId: me ? await machineKeyOwnerId() : null });
}
// The terminal and the file view: a signed-in administrator only, by the role the API reports for the session, as
// for the model settings above. No session, no answer or an error is a refusal. -> { refused, userId }
async function adminSurfaceCheck(surface) {
  let me = null;
  try {
    if (sidecar && sidecar.status().loggedIn) {
      const r = await sidecar.apiRequest('GET', '/api/auth/me');
      me = r.status === 200 && r.json ? ((r.json.data && r.json.data.user) || r.json.user || null) : null;
    }
  } catch { me = null; }
  const refused = adminOnlyRefusal({ me }, surface);
  return { refused, userId: refused || !me ? null : me.id };
}
// ---- the signed-in member: what is held for them, and what ends when they leave ----
// Chats, running turns, pending approvals and questions, build mode, standing approvals, tiers and terminals belong
// to the member who is signed in. Who that is comes from this process's own session (never from the renderer). When
// it changes (sign-out, a sign-in as someone else, a session that ended) everything held for the previous member
// ends before anything is done for the next one: memberSync runs after every sign-in and sign-out and before every
// member call below, so nothing here or in the brain is ever served to a member it was not held for.
const SIGN_IN_FIRST = 'Sign in to Neleus first.';
const currentMemberId = () => (sidecar && sidecar.status().user && sidecar.status().user.id) || null;
let boundMemberId = null;               // the member this process and the brain currently hold chat state for
let memberSyncing = Promise.resolve();  // one at a time: a teardown finishes before the next caller is answered
function memberSync() {
  memberSyncing = memberSyncing.then(async () => {
    const now = currentMemberId();
    if (boundMemberId && boundMemberId !== now) await memberTeardown(boundMemberId);
    boundMemberId = now;
  }).catch((e) => console.warn('[neleus] member teardown failed:', e && e.message));
  return memberSyncing;
}
// Everything held for `prev` ends: running turns (their streams are closed, which stops them in the brain), the
// replay journals and lane states the renderer could re-read, every terminal and agent command, and in the brain
// every pending approval and question, build mode, standing approvals and tiers. A brain that does not confirm is
// restarted, so it holds nothing either way.
async function memberTeardown(prev) {
  destroyBrainReqs('The member signed out, so this turn was stopped.');
  laneStates.clear(); askKeyById.clear(); execLog.clear();
  for (const ptyId of agentExecs.keys()) hostSend({ type: 'kill', id: ptyId });
  for (const id of liveTabs) hostSend({ type: 'kill', id });
  liveTabs.clear(); tabOwner.clear();
  const r = await brainJson('POST', '/api/member/teardown', {}, { [MEMBER_HEADER]: prev });
  if (!r || r.ok !== true) restartBrain();
}
// The member a brain call is made for, as the headers the brain reads (packages/shared/brain-loopback.cjs): the id,
// and the administrator mark when the API reports the role (adminSurfaceCheck). headers is null with nobody signed
// in; refused is the administrators-only refusal for `surface`, for the callers that need the role itself.
async function memberFor(surface = 'autonomy') {
  await memberSync();
  const id = currentMemberId();
  const { refused, userId } = await adminSurfaceCheck(surface);
  const same = !!id && currentMemberId() === id && (!userId || userId === id); // the session did not change while the role was read
  return { refused, headers: same ? { [MEMBER_HEADER]: id, ...(userId === id ? { [MEMBER_ADMIN_HEADER]: '1' } : {}) } : null };
}
// The same without the role, for the calls that need only who asks (no API round trip, so a poll can use it).
async function memberIdHeader() {
  await memberSync();
  const id = currentMemberId();
  return id ? { [MEMBER_HEADER]: id } : null;
}
// The controls that widen what agents may do (build mode and its authenticator enrolment, standing approvals, the
// autonomy tier) and the brain restart: a signed-in administrator only, by adminSurfaceCheck, like the terminal. A
// refusal comes back as { error } for the renderer to show. Narrowing (build mode off, an approval disarmed, a chat
// or the default back to Guarded) stays open to every member, so a chat can always be made safer. Every call that
// reaches the brain names the signed-in member (memberFor): the brain acts on that member's own chats only, binds
// build mode to the member who armed it and records them on the change. Nobody signed in: nothing is sent.
function registerAgentControlIpc() {
  const refusal = async (surface) => (await adminSurfaceCheck(surface)).refused;
  const control = async (widen, send) => {
    const m = await memberFor('autonomy');
    if (widen && m.refused) return { error: m.refused };
    return m.headers ? send(m.headers) : { error: SIGN_IN_FIRST };
  };
  ipcMain.handle('brain:restart', async () => { // kill + re-spawn server.mjs (port-safe), app stays up
    const refused = await refusal('restart');
    if (refused) return { ok: false, error: refused };
    restartBrain(); return { ok: true };
  });
  ipcMain.handle('brain:build:enroll', () => control(true, (h) => brainJson('POST', '/api/build-mode/enroll', {}, h)));
  ipcMain.handle('brain:build:set', (_e, { on, code, sessionKey } = {}) =>
    control(on !== false, (h) => brainJson('POST', '/api/build-mode', sessionKey == null ? { on, code } : { on, code, sessionKey }, h)));
  // Standing "approve all like this": arm/disarm an auto-approve kind.
  ipcMain.handle('brain:autoapprove:set', (_e, { kind, on, sessionKey } = {}) =>
    control(on !== false, (h) => brainJson('POST', '/api/auto-approve', { kind, on, sessionKey }, h)));
  // Per-chat autonomy tier, and the operator's default (Settings GUI).
  ipcMain.handle('brain:tier:set', (_e, { sessionKey, tier } = {}) =>
    control(tier !== 'guarded', (h) => brainJson('POST', '/api/neleus/tier', { sessionKey, tier }, h)));
  ipcMain.handle('brain:tier:setdefault', (_e, tier) =>
    control(tier !== 'guarded', (h) => brainJson('POST', '/api/neleus/tier', { userDefault: true, tier }, h)));
}
// The chat surfaces that belong to the signed-in member: their chat history, their running turns, the approvals
// and questions their turns raise, and the per-chat status chips. With nobody signed in each one answers empty and
// nothing reaches the brain. With a member signed in the brain is told who asks (memberFor, memberIdHeader) and
// answers for that member's own chats only; a decision on an approval counts only from the member whose turn asked.
function registerMemberIpc() {
  const sessionPath = (key) => '/api/sessions/' + encodeURIComponent(String(key || ''));
  const asMember = async (empty, send) => { const m = await memberFor(); return m.headers ? send(m.headers) : empty; };
  // Chat history: browse/resume/rename/delete past conversations.
  ipcMain.handle('brain:sessions:list', () => asMember({ sessions: [] }, (h) => brainJson('GET', '/api/sessions', null, h)));
  ipcMain.handle('brain:sessions:get', (_e, key) => asMember({ error: SIGN_IN_FIRST }, (h) => brainJson('GET', sessionPath(key), null, h)));
  ipcMain.handle('brain:sessions:rename', (_e, { key, title } = {}) => asMember({ ok: false, error: SIGN_IN_FIRST }, (h) => brainJson('POST', sessionPath(key) + '/rename', { title }, h)));
  ipcMain.handle('brain:sessions:delete', (_e, key) => asMember({ ok: false, error: SIGN_IN_FIRST }, (h) => brainJson('DELETE', sessionPath(key), null, h)));
  // /resume's live filter: the picker's way in to the brain's session search. Renderer-only recall: the
  // broker's sessions-denylist keeps agents out of the same files.
  ipcMain.handle('brain:sessions:search', (_e, q) => asMember({ query: String(q || ''), hits: [] }, (h) => brainJson('GET', '/api/sessions/search?q=' + encodeURIComponent(String(q || '')), null, h)));
  // eager, lane-aware context reset (/clear ⟳): acts NOW on the named lane (omitted ⇒
  // the chat's locked lane, resolved server-side), durable across a crash, 409-refused while a turn runs.
  ipcMain.handle('brain:sessions:reset', (_e, { key, lane } = {}) => asMember({ error: SIGN_IN_FIRST }, (h) => brainJson('POST', sessionPath(key) + '/reset', lane ? { lane } : {}, h)));
  // Build mode is PER CHAT: sessionKey is forwarded straight through ('' = a pane with no key yet, which
  // the broker folds to its __default__ session). Omitting it entirely keeps the legacy global behaviour.
  ipcMain.handle('brain:build:status', (_e, sessionKey) => asMember({ error: SIGN_IN_FIRST }, (h) => brainJson('GET', '/api/build-mode' + (sessionKey == null ? '' : '?sessionKey=' + encodeURIComponent(sessionKey)), null, h)));
  // Standing "approve all like this": status for the UI chip.
  ipcMain.handle('brain:autoapprove:status', (_e, sessionKey) => asMember({ kinds: [] }, (h) => brainJson('GET', '/api/auto-approve?sessionKey=' + encodeURIComponent(String(sessionKey || '')), null, h)));
  // Per-chat autonomy tier: read a chat's tier.
  ipcMain.handle('brain:tier:status', (_e, sessionKey) => asMember({ error: SIGN_IN_FIRST }, (h) => brainJson('GET', '/api/neleus/tier?sessionKey=' + encodeURIComponent(String(sessionKey || '')), null, h)));
  // Reload-resilience: a freshly (re)loaded renderer calls this to rebuild any IN-FLIGHT turns. Returns the
  // journaled events per live CONVERSATION, so the renderer matches a replay to its pane by the chat's own
  // key rather than by where that pane sits in the grid. `streamId` rides along because the request in
  // flight is still tagged with it: the restored pane ADOPTS that id, so the rest of the turn keeps
  // arriving — and a follow-up send supersedes the right request instead of racing it on a fresh id.
  // `turnId` is what the renderer reconciles the overlay against. Completed turns aren't here.
  // The journals are the signed-in member's own: a member change clears them (memberTeardown) before this answers.
  ipcMain.handle('brain:attach', async () => {
    const out = {};
    if (!(await memberIdHeader())) return out;
    for (const streamId of brainReqs.keys()) {
      const chatKey = journalKeyOf(streamId);
      const j = brainJournal.get(chatKey);
      if (j && j.events.length) out[chatKey] = { streamId, turnId: j.turnId || null, events: j.events, ...(j.trimmed ? { trimmed: true } : {}) };
    }
    return out;
  });
  // The journal above is heap-only, so it answers "is this chat busy?" only while THIS main
  // process has held the socket the whole time. The brain outlives both, so ask it directly. Read-only.
  // A successful read doubles as the feed's reachability + reseed signal: unknown lanes resolve
  // to idle, and every turn the brain reports busy is marked working (boot after a brain that outlived us).
  ipcMain.handle('brain:turns', async () => {
    const h = await memberIdHeader();
    if (!h) return { turns: [] };
    const r = await brainJson('GET', '/api/turns', null, h);
    if (r && Array.isArray(r.turns)) {
      brainReachable = true;
      laneObserveAll('brain_up');
      for (const t of r.turns) laneObserve(t.key, { type: 'turn', turnId: t.turnId });
    }
    return r;
  });
  ipcMain.on('brain:permission', async (_e, { id, decision } = {}) => {
    const h = await memberIdHeader();
    if (h) brainGuard.request({ method: 'POST', path: '/api/neleus/permission', body: { id, decision }, headers: h, onError: () => {} });
  });
  // The operator's answer to an ask_question card → back to the brain so the tool result returns.
  ipcMain.on('brain:answer', async (_e, { id, answer } = {}) => {
    const h = await memberIdHeader();
    if (!h) return;
    brainGuard.request({ method: 'POST', path: '/api/neleus/answer', body: { id, answer }, headers: h, onError: () => {} });
    // The ask card settles here (no resolved-event rides the stream for answers)
    const k = askKeyById.get(String(id)); if (k) { askKeyById.delete(String(id)); laneObserve(k, { type: 'answer' }); }
  });
  // ---- the lane feed's pull surface ----
  // A lane MOUNTED mid-session (the register hands a background chat to the chat view) replays its
  // in-flight turn exactly like a reloaded renderer does — same journal, same turnId reconciliation —
  // but for ONE conversation, without disturbing the others. Completed turns are not here by design:
  // the session record on disk is the source of truth; `trimmed` says the buffer hit its memory cap
  // mid-turn and the pane should say so instead of pretending the replay is whole.
  ipcMain.handle('brain:attachChat', async (_e, chatKey) => {
    if (!(await memberIdHeader())) return null;
    const k = String(chatKey || '');
    const j = brainJournal.get(k);
    if (!j || !j.events.length) return null;
    return { streamId: j.streamId, turnId: j.turnId || null, events: j.events, ...(j.trimmed ? { trimmed: true } : {}) };
  });
}
function registerBrainIpc() {
  ipcMain.handle('brain:health', () => brainHealth());
  ipcMain.handle('brain:health:info', () => brainJson('GET', '/api/health')); // the body behind the liveness bit ({ driver, model }); the bar's model fallback
  registerAgentControlIpc(); // brain:restart and the controls that widen what agents may do: administrators only
  // Settings > Brain: the model configuration. get never returns a key; set restarts the brain onto the new one.
  ipcMain.handle('brain:config:get', () => brainConfig().summary());
  // Writes are for an administrator or the key owner only (brainConfigWriteRefusal); get stays readable.
  ipcMain.handle('brain:config:set', async (_e, cfg = {}) => {
    const refused = await brainConfigWriteRefusal();
    if (refused) return { ok: false, error: refused };
    const r = brainConfig().save({ provider: cfg.provider, model: cfg.model, baseUrl: cfg.baseUrl, key: cfg.key, clear: cfg.clear === true });
    if (r.ok) restartBrain();
    return r;
  });
  ipcMain.handle('brain:config:euonly', async (_e, on) => {
    const refused = await brainConfigWriteRefusal();
    if (refused) return { ok: false, error: refused };
    const r = brainConfig().setEuOnly(on === true);
    if (r.ok) restartBrain();
    return r;
  });
  ipcMain.handle('brain:agents', () => brainJson('GET', '/api/agents')); // roster for "@agent" direct addressing
  registerMemberIpc(); // chat history, running turns, approvals and the per-chat status chips: the signed-in member's own
  // Multiplex: each chat pane carries a streamId. We keep ONE in-flight request per stream
  // (kill only that stream's prior request, not the others), and TAG every event with its streamId so
  // the renderer routes it to the originating pane. The brain server is already concurrency-safe.
  ipcMain.on('brain:ask', async (e, payload = {}) => {
    await memberSync(); // what was held for a previous member ends before this member's turn starts
    const streamId = payload.streamId || 'default';
    // The journal's identity is the CONVERSATION, not the pane's routing tag. The renderer
    // mints its key before the first send, so `sessionKey` is normally present here; the
    // streamId fallback covers a keyless caller.
    const chatKey = payload.sessionKey ? String(payload.sessionKey) : streamId;
    // A pane that switched conversations (newChat / openSession) keeps its streamId. Retire the previous
    // binding's journal so an abandoned turn's replay can never surface in the chat that replaced it.
    const prevKey = streamKey.get(streamId);
    // ENFORCE AT THE DESTRUCTION SITE, not only in the UI. Destroying the in-flight request
    // unconditionally would be a defect on the SAME conversation:
    // the running turn's SSE is severed here AND the new POST is then refused by the brain's turn lock
    // with `turn_in_flight` — two losses from one keystroke. The renderer's composer guard is real but it
    // is only UX; a renderer whose `asking` fell out of sync (a mid-turn reload) sails
    // straight past it. So the floor lives here: on the same chat, REFUSE and leave the running turn alone.
    //
    // A DIFFERENT chatKey is not this case. The pane switched conversations — newChat, or reopening from
    // History — which is the user abandoning the old turn deliberately, so it is destroyed.
    // A request that is already destroyed cannot be superseded either; refusing on a dead socket would
    // wedge the pane permanently, which is why liveness is checked rather than mere presence.
    const inflight = brainReqs.get(streamId);
    if (inflight && !inflight.destroyed && prevKey === chatKey) {
      // Distinct code from the brain's `turn_in_flight`: that one means "your message was NOT processed,
      // retry it", and the renderer auto-retries. THIS means "a turn is genuinely running in this pane",
      // where retrying would just bounce again — so it is handled as the composer guard would have.
      try { e.sender.send('brain:event', { streamId, type: 'error', code: 'stream_busy', message: 'A turn is already running in this chat, so this message was NOT sent.' }); } catch {}
      return;
    }
    if (prevKey && prevKey !== chatKey) { journalReset(prevKey); streamSeqHigh.delete(prevKey); }
    streamKey.set(streamId, chatKey);
    try { brainReqs.get(streamId)?.destroy(); } catch {}
    // A new turn drops the prior turn's replay record BUT the per-stream sequence keeps counting: the
    // renderer's seenSeq dedupe watermark is a high-water mark that survives across turns, so a seq
    // restart makes it swallow every event of the next turn until seq climbs past the previous turn's
    // count (= "no response" on short turns, tail-only rendering on long ones).
    // Seed the new turn's seq from the DURABLE high-water map, NOT the journal (which the
    // previous turn's journalReset already deleted). This keeps _seq monotonic across turns so the
    // renderer's seenSeq watermark never swallows a shorter later turn.
    const prevSeq = streamSeqHigh.get(chatKey) || 0;
    journalReset(chatKey);
    laneObserve(chatKey, { type: 'ask' }); // optimistic working; the brain's 'turn' event confirms
    // Seed the journal with the user's prompt as a REPLAY-ONLY marker (never sent live — the live renderer
    // already drew the prompt locally), so a reloaded renderer rebuilds the full turn: prompt + reply + board.
    brainJournal.set(chatKey, { streamId, turnId: null, seq: prevSeq + 1, events: [{ _seq: prevSeq + 1, type: '_user', text: String(payload.message || '') }] });
    // Every forwarded event is tagged with a per-stream sequence number and journaled, so a reloaded
    // renderer can replay the in-flight turn and dedupe against any events it already saw live.
    const send = (evt) => {
      const j = brainJournal.get(chatKey) || { streamId, turnId: null, seq: 0, events: [] };
      // The brain's opening `turn` event names THIS turn. Lifting it onto the journal entry
      // is what lets the renderer reconcile the replay against the same turn already rendered from disk
      // (session-store writes an in-progress placeholder at turn start, so a mid-turn reload ALWAYS has
      // one) instead of drawing it twice.
      if (evt && evt.type === 'turn' && evt.turnId) j.turnId = String(evt.turnId);
      const tagged = { ...evt, _seq: ++j.seq };
      j.events.push(tagged);
      streamSeqHigh.set(chatKey, j.seq); // keep the durable seq baseline current so it survives this turn's end
      // Bound memory on a very long turn, but NEVER splice away the _user marker at index 0 —
      // a reloaded marathon turn needs it to rebuild the prompt bubble. Drop the oldest events AFTER it.
      // The trim is FLAGGED, never silent — attach hands `trimmed` to the renderer, which says so
      // in the pane; the full turn still lands in the session record when it completes (disk is truth).
      if (j.events.length > 8000) { j.trimmed = true; j.events.splice(1, j.events.length - 8000); }
      j.streamId = streamId;
      brainJournal.set(chatKey, j);
      // The status feed reads the SAME tagged stream the renderer gets, keyed by chatKey.
      if (laneMachine && evt && laneMachine.LANE_EVENT_TYPES.has(evt.type)) laneObserve(chatKey, { type: evt.type, turnId: evt.turnId });
      // ask_question has no resolved-event on the stream (the brain settles it silently), so remember
      // which chat owns the card; brain:answer below observes the decrement through this memo.
      if (evt && evt.type === 'ask_question' && evt.id) askKeyById.set(String(evt.id), chatKey);
      try { e.sender.send('brain:event', { streamId, ...tagged }); } catch {}
    };
    // Runtime-flip: the renderer picks the lane per chat ('neleus' = the sovereign lane, or the lane id an installed
    // harness extension names). Main forwards any value shaped like a lane id and drops anything else, so the process
    // default stands; the brain decides whether that lane exists here and fails closed (gateRequestedDriver).
    const driver = typeof payload.driver === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(payload.driver) ? payload.driver : undefined;
    // The per-turn model REQUEST rides the same whitelist pattern as driver: recognised shape only,
    // never free text (`:` and `/` occur in local and hosted model ids). The server's chat-model gate
    // (explicit per-lane catalogue) is the real decision.
    const model = (typeof payload.model === 'string' && /^[\w./:-]{1,120}$/.test(payload.model)) ? payload.model : undefined;
    // the app session travels with the turn (token + tenant), so the brain's vault tools
    // act as the LOGGED-IN user in the LOGGED-IN tenant instead of riding the estate machine key.
    const session = (sidecar && typeof sidecar.session === 'function') ? sidecar.session() : null;
    // No signed-in session, no turn: a turn without one would run on the machine lane with the key owner's authority.
    const noSession = askRefusal(session);
    if (noSession) { failStream(streamId, noSession); return; }
    const data = JSON.stringify({ message: payload.message, sessionKey: payload.sessionKey, resumeId: payload.resumeId, reset: payload.reset, origin: payload.origin || 'chat', ...(driver ? { driver } : {}), ...(model ? { model } : {}), ...(session ? { session } : {}) }); // the desktop app is the chat surface; tag its turns 'chat'
    // The brain resolves the turn's member from the session token; the id this process holds rides along and must match.
    const memberId = currentMemberId();
    // The FIRST message after a launch or brain restart can race the brain's
    // readiness. A cold ECONNREFUSED must not fail the turn and lose the typed message. Fire the request;
    // on connection-refused on the first attempt only, wait for /api/health and retry ONCE — the brain
    // never received the POST, so the retry can't double-run the turn. The spinner keeps showing meanwhile.
    // Every attempt, the retry included, goes through brainGuard: the listener proves it is this app's brain
    // before the session token or the prompt leaves. While the proof runs, a placeholder holds the stream's
    // slot, so an abort or a newer turn in the meantime still wins and this one is never sent.
    let retried = false;
    // The one retry: wait for a brain that proves itself, then send once (the brain never received the turn).
    // `slot` = the placeholder still registered for this stream, if any: an abort or a newer turn meanwhile wins.
    const retryWhenUp = async (slot) => {
      retried = true;
      // The guard holds no proof now; waitForBrainHealth and fire() each prove the new listener.
      const up = await waitForBrainHealth(20000);
      if (slot && (brainReqs.get(streamId) !== slot || slot.destroyed)) return; // aborted or superseded while waiting
      if (up) { fire(); return; }
      failStream(streamId, 'brain unreachable: ' + (brainBlockReason || 'not responding after startup wait')); // say WHY the app owns no brain when supervision knows
    };
    const fire = async () => {
      const pending = { destroyed: false, destroy() { this.destroyed = true; } };
      brainReqs.set(streamId, pending);
      let req = null;
      const opened = await brainGuard.request({ method: 'POST', path: '/api/neleus', body: data, headers: memberId ? { [MEMBER_HEADER]: memberId } : null, onResponse: (res) => {
        res.setEncoding('utf8');
        let buf = '';
        res.on('data', (chunk) => {
          buf += chunk;
          let idx;
          while ((idx = buf.indexOf('\n\n')) >= 0) {
            const raw = buf.slice(0, idx); buf = buf.slice(idx + 2);
            const line = raw.split('\n').find((l) => l.startsWith('data: '));
            if (line) { try { send(JSON.parse(line.slice(6))); } catch {} }
          }
        });
        res.on('end', () => { send({ type: '_end' }); brainReqs.delete(streamId); journalReset(chatKey); streamKey.delete(streamId); laneObserve(chatKey, { type: 'end' }); }); // turn done → drop the journal (history rehydrates from the session file); 'end' settles the lane without laundering a latched error
        // The brain died mid-stream: 'end' never fires, only 'error'/'close'. If this request is
        // still the registered in-flight stream (identity check — a NEWER turn on the same streamId, or
        // an abort/teardown, deregisters it first), fail it loudly so the pane recovers instantly.
        res.on('error', () => { if (brainReqs.get(streamId) === req) failStream(streamId, 'brain stream interrupted'); });
        res.on('close', () => { if (brainReqs.get(streamId) === req) failStream(streamId, 'brain stream interrupted'); });
      }, onError: async (err) => {
        if (brainReqs.get(streamId) !== req) return; // superseded by a newer turn / aborted — ignore
        if (!retried && err.code === 'ECONNREFUSED') { brainReqs.delete(streamId); await retryWhenUp(null); return; }
        failStream(streamId, 'brain unreachable: ' + err.message);
      } });
      if (brainReqs.get(streamId) !== pending || pending.destroyed) { // aborted or superseded while the proof ran
        if (opened.ok) { try { opened.req.destroy(); } catch {} }
        return;
      }
      // Not listening yet (spawned, not yet bound: launch, auto-respawn, Settings > Brain save): the proof itself was
      // refused, so no request exists; the same one wait-and-retry applies, the placeholder still holding the slot.
      if (!opened.ok && opened.code === 'ECONNREFUSED' && !retried) { await retryWhenUp(pending); return; }
      if (!opened.ok) { failStream(streamId, 'brain unavailable: ' + opened.reason); return; }
      req = opened.req;
      brainReqs.set(streamId, req);
    };
    fire();
  });
  // A closed chat pane aborts its in-flight stream (the brain finishes server-side, ignored).
  ipcMain.on('brain:abort', (_e, { streamId } = {}) => { const k = journalKeyOf(streamId); try { brainReqs.get(streamId)?.destroy(); } catch {} brainReqs.delete(streamId); journalReset(k); streamSeqHigh.delete(k); streamKey.delete(streamId); }); // abort/pane-close resets the seq baseline
  // Stop button on an inline command → kill its PTY. The host's exit then flows back to the
  // brain (partial output + exit code) and to the renderer block as agent:exec:exit, like a normal finish.
  ipcMain.on('agent:exec:interrupt', (_e, { id } = {}) => { const ptyId = `agent-${id}`; if (agentExecs.has(ptyId)) hostSend({ type: 'kill', id: ptyId }); });
  // The renderer's only write into the feed: "the operator looked at this lane" (clears unread).
  ipcMain.on('lane:viewed', (_e, chatKey) => laneObserve(String(chatKey || ''), { type: 'viewed' }));
  // Boot/resync snapshot. `brainReachable` rides along so the register can refuse to paint confident
  // idles while the brain is gone — lanes already say error/unknown, this is the belt.
  ipcMain.handle('lane:statusAll', () => ({ brainReachable, lanes: Object.fromEntries(laneStates) }));
}

// ---- the GRC sidecar auth (:3001) — per-user JWT login ----
// The desktop authenticates the operator to the sidecar with email+password and holds the
// resulting JWT (access+refresh). Tokens are OS-encrypted at rest via Electron safeStorage
// (the password itself is never stored). This is the per-user, revocable, audited seam;
// enterprise SSO/OIDC can later layer on the sidecar's existing /oauth/login unchanged.
const SIDECAR_PORT = Number(process.env.NELEUS_SIDECAR_PORT || 3001);
let sidecar = null;
// The API proves it is this installation's before it gets a credential (packages/shared/sidecar-proof.cjs): with
// the secret this app handed it at spawn, or, for an API this app did not start, the one it wrote to var/.
const sidecarProof = require(path.join(ROOT, 'packages', 'shared', 'sidecar-proof.cjs'));
let sidecarSecret = null; // set when this app spawns the API
// The spawned API's own secret first; the file second, for an API restarted by something else since.
async function proveOwnSidecar() {
  const fileSecret = sidecarProof.readSidecarSecret(ROOT, SIDECAR_PORT);
  const first = await sidecarProof.proveSidecar({ port: SIDECAR_PORT, secret: sidecarSecret || fileSecret });
  if (first.ok || !sidecarSecret || !fileSecret || fileSecret === sidecarSecret) return first;
  return sidecarProof.proveSidecar({ port: SIDECAR_PORT, secret: fileSecret });
}
function registerAuthIpc() {
  const AUTH_FILE = () => path.join(app.getPath('userData'), 'neleus-auth.enc');
  const vault = {
    load() {
      try {
        const buf = fs.readFileSync(AUTH_FILE());
        if (safeStorage.isEncryptionAvailable()) return JSON.parse(safeStorage.decryptString(buf));
      } catch { /* no/again unreadable token file → treated as logged out */ }
      return null;
    },
    save(obj) {
      try {
        // Refuse to persist secrets unencrypted; if the OS keystore is unavailable the
        // session stays in-memory only (re-login after restart) rather than hit disk in cleartext.
        if (safeStorage.isEncryptionAvailable()) fs.writeFileSync(AUTH_FILE(), safeStorage.encryptString(JSON.stringify(obj)));
      } catch { /* best-effort */ }
    },
    clear() { try { fs.unlinkSync(AUTH_FILE()); } catch { /* already gone */ } },
  };
  sidecar = createSidecarClient({ port: SIDECAR_PORT, vault, prove: proveOwnSidecar });
  // Every change of who is signed in goes through memberSync: what was held for the previous member (running turns,
  // pending approvals, build mode, standing approvals, tiers, terminals) ends before the call returns.
  ipcMain.handle('auth:login', async (_e, { email, password } = {}) => { const r = await sidecar.login(String(email || ''), String(password || '')); await memberSync(); return r; });
  ipcMain.handle('auth:logout', async () => { const out = sidecar.logout(); await memberSync(); return out; }); // the session is gone the moment logout is called; the teardown does not wait for the API
  ipcMain.handle('auth:refresh', async () => { const r = await sidecar.refresh(); await memberSync(); return r; });
  ipcMain.handle('auth:status', async () => { await memberSync(); return sidecar.status(); });
  // Passkeys. The ceremony runs in main's hidden neleus.localhost window; the renderer
  // only ever sees {ok, user} / {ok, cancelled} — never a token, challenge or credential.
  // QUICK_FILE remembers, non-secret, that this device has quick sign-in so the button paints first.
  const passkey = createPasskeyCeremony({ getParentWindow: () => win });
  const QUICK_FILE = () => path.join(app.getPath('userData'), 'neleus-quick-signin.json');
  const quick = {
    load() { try { return JSON.parse(fs.readFileSync(QUICK_FILE(), 'utf8')); } catch { return null; } },
    save(obj) { try { fs.writeFileSync(QUICK_FILE(), JSON.stringify(obj)); } catch { /* best-effort */ } },
    clear() { try { fs.unlinkSync(QUICK_FILE()); } catch { /* already gone */ } },
  };
  ipcMain.handle('auth:passkeyAvailable', async () => {
    const available = await passkey.available();
    const q = quick.load();
    return { available, enrolled: !!(available && q && q.quickSignIn === 'hello'), email: (q && q.email) || null, name: (q && q.name) || null, passkeyId: (q && q.passkeyId) || null };
  });
  ipcMain.handle('auth:passkeyLogin', async () => {
    const r = await sidecar.passkeyLogin(passkey.run);
    await memberSync();
    if (r.rejected) quick.clear();
    const { credentialId, ...out } = r;
    return out;
  });
  ipcMain.handle('auth:passkeyRegister', async (_e, { password, label } = {}) => {
    const r = await sidecar.passkeyRegister(String(password || ''), passkey.run, label ? String(label) : 'This device');
    if (r.ok) {
      const { user } = sidecar.status();
      quick.save({ quickSignIn: 'hello', email: (user && user.email) || null, name: (user && user.firstName) || null,
        credentialId: r.credentialId, passkeyId: r.passkey.id });
    }
    const { credentialId, ...out } = r;
    return out;
  });
  // Change password, as a typed channel (the generic passthrough refuses every /api/auth path). On success the API
  // has signed the account out everywhere and retired its passkeys, so this device's quick sign-in goes too.
  ipcMain.handle('auth:changePassword', async (_e, { currentPassword, newPassword } = {}) => {
    const email = sidecar.status().user?.email; // read first: a success ends the local session
    const r = await sidecar.changePassword(String(currentPassword || ''), String(newPassword || ''));
    // Only this member's: on a shared computer the quick sign-in can be someone else's, whose passkey still works.
    const q = quick.load();
    if (r.ok && q && (!q.email || q.email === email)) quick.clear();
    if (r.ok) await memberSync();
    return r;
  });
  ipcMain.handle('auth:passkeyList', () => sidecar.passkeyList());
  ipcMain.handle('auth:passkeyRevoke', async (_e, { id } = {}) => {
    const r = await sidecar.passkeyRevoke(String(id || ''));
    await memberSync(); // a revoke ends the local session too
    const q = quick.load();
    if (r.ok && q && q.passkeyId === String(id)) quick.clear();
    return r;
  });
  // Authenticated passthrough to the sidecar — the channel the desktop's ops + vault calls
  // route through. Attaches Bearer + auto-refreshes on 401.
  //
  // ⚠ THE PATH COMES FROM THE RENDERER AND THE BEARER DOES NOT. preload exposes
  // `sidecar.request(method, path, body)` with an ARBITRARY path, and sidecar-client attaches the
  // operator's access token to whatever path it is handed. So the auth surface must be refused HERE,
  // in main: without this, the typed auth:login / auth:logout / auth:refresh / auth:status channels
  // are decorative — a compromised renderer would simply POST /api/auth/login through the generic
  // passthrough and get the same reach, with the operator's own credentials attached.
  //
  // Refuse, never silently rewrite: a rewritten path returns a plausible answer to a call that should
  // never have been made, and the caller cannot tell. Matched case-insensitively after stripping any
  // scheme/host, because '/API/Auth/login' and '//api/auth/login' reach the same route.
  const AUTH_PATH = /^\/+api\/auth\//i;
  ipcMain.handle('sidecar:request', (_e, { method, path: apiPath, body } = {}) => {
    const p = String(apiPath || '/');
    if (AUTH_PATH.test(p.replace(/^[a-z]+:\/\/[^/]*/i, ''))) {
      throw new Error(`sidecar:request refused: ${p}. The auth surface is reachable only through the typed auth:* channels, never the generic passthrough.`);
    }
    // A request can find the session ended (the API refused its refresh): what was held for that member ends now.
    return sidecar.apiRequest(String(method || 'GET'), p, body).finally(() => { memberSync(); });
  });
  // Export a frozen working-doc snapshot to a stamped PDF, stored back as a DERIVED-RENDER
  // tamper-evident evidence attachment. ALL binary work is main-only (printToPDF is main-process): download the
  // source markdown via verify-on-read → render stamped HTML → printToPDF (hidden offscreen window) →
  // upload the PDF as a derived render (isDerivedRender=true, renderOfAttachmentId=<source>).
  ipcMain.handle('omnivault:exportSnapshotPdf', (_e, { nodeId, attachmentId } = {}) =>
    exportSnapshotPdf(String(nodeId || ''), String(attachmentId || '')));
  ipcMain.handle('sidecar:health', () => sidecarHealth()); // is the auto-started :3001 up?
  // The connection facts the sign-in surface states before you type. Read from the running process,
  // never hardcoded in the renderer: a stated port that is not the port actually in use would be
  // worse than saying nothing, since the whole point is to be believed during a failure.
  ipcMain.handle('app:info', () => ({ sidecarPort: SIDECAR_PORT, version: app.getVersion(), packaged: app.isPackaged, devTools: devToolsOn() }));
  // The evidence lane. Binary work is main-only: the renderer has no file picker, no multipart and no save
  // dialog of its own. Neither handler invents an evidence path: pick+upload posts to the governed
  // node-attachment route, and download goes through the verify-on-read route.
  ipcMain.handle('evidence:pickAndUpload', (_e, { nodeId, description } = {}) =>
    evidencePickAndUpload(String(nodeId || ''), String(description || '')));
  ipcMain.handle('evidence:pickMany', () => evidencePickMany());
  ipcMain.handle('evidence:uploadPicked', (_e, { nodeId, handle } = {}) => evidenceUploadPicked(String(nodeId || ''), String(handle || '')));
  ipcMain.handle('evidence:uploadBytes', (_e, { nodeId, fileName, bytes } = {}) => evidenceUploadBytes(String(nodeId || ''), fileName, bytes));
  ipcMain.handle('evidence:download', (_e, { nodeId, attachmentId, fileName } = {}) =>
    evidenceDownloadToDisk(String(nodeId || ''), String(attachmentId || ''), String(fileName || '')));
}

// ── evidence lane ────────────────────────────────────────────────────────────
// The MIME type multer records is the one we state here, so state it as honestly as a file extension
// allows. Unknown extensions get application/octet-stream rather than a guess: the plaintext sha256
// the engine takes at ingest is over the BYTES, and a wrong content-type would only mislead the
// reviewer about what they are opening.
const EVIDENCE_MIME = {
  '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.md': 'text/markdown',
  '.csv': 'text/csv', '.json': 'application/json', '.xml': 'application/xml', '.zip': 'application/zip',
  '.doc': 'application/msword', '.xls': 'application/vnd.ms-excel',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  // The remaining types of the server's allow-list for attachments. These MUST match it: main states the type,
  // the server judges it, and the upload's magic-byte check refuses a label the bytes contradict.
  '.mp4': 'video/mp4', '.m4v': 'video/mp4', '.mov': 'video/quicktime',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
  '.srt': 'application/x-subrip', '.vtt': 'text/plain',
  '.webp': 'image/webp',
};

/**
 * Native file picker → the GOVERNED attachment route on a node. Returns the created attachment
 * (id + fileName + contentSha256), which the caller may then cite over the ordinary JSON channel.
 *
 * category: 'EVIDENCE' — the file is attached as proof, and the record says so where the
 * retention/disposition queues can read it.
 */
async function evidencePickAndUpload(nodeId, description) {
  if (!sidecar) return { ok: false, error: 'sidecar not initialised' };
  if (!nodeId) return { ok: false, error: 'nodeId required' };
  try {
    const picked = await dialog.showOpenDialog(win, {
      title: 'Attach a file to this record',
      properties: ['openFile'],
    });
    // A cancel is a choice, not a failure — the caller must not render it as an error.
    if (picked.canceled || !picked.filePaths?.length) return { ok: false, canceled: true };
    const filePath = picked.filePaths[0];
    return await uploadEvidenceBuffer(nodeId, path.basename(filePath), fs.readFileSync(filePath), description);
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'evidence upload failed' };
  }
}

/** One file to the GOVERNED attachment route. Every upload lane ends here, so the per-file checks
 *  (domain write, hash at ingest, retention floor, ATTACHED chain row) are the route's, identically. */
async function uploadEvidenceBuffer(nodeId, fileName, fileBuffer, description) {
  const up = await sidecar.apiUploadMultipart(`/api/nodes/${encodeURIComponent(nodeId)}/attachments`, {
    fileBuffer,
    fileName,
    contentType: EVIDENCE_MIME[path.extname(fileName).toLowerCase()] || 'application/octet-stream',
    fields: { category: 'EVIDENCE', ...(description ? { description } : {}) },
  });
  if (up.status === 401) return { ok: false, error: 'session expired: sign in again' };
  if (up.status === 403 && !(up.json && up.json.error)) return { ok: false, error: "You can't add files to this record." };
  if (up.status !== 201 || !up.json) {
    return { ok: false, error: (up.json && up.json.error) || up.error || `upload refused (HTTP ${up.status})` };
  }
  return { ok: true, attachment: up.json.attachment || up.json };
}

// Bulk upload: several files by picker or by drop. The renderer loops one
// file per call over the SAME governed route, so it can show progress and refusals per file.
// The handle rules (single use, expiry, size caps, no renderer path) live in evidence-handles.cjs,
// so a test can drive them without Electron.
const { createEvidenceLane } = require('./evidence-handles.cjs');
const evidenceLane = createEvidenceLane({
  pick: () => dialog.showOpenDialog(win, { title: 'Attach files', properties: ['openFile', 'multiSelections'] }),
  upload: (nodeId, name, buf) => uploadEvidenceBuffer(nodeId, name, buf),
  ready: () => !!sidecar,
});
const evidencePickMany = () => evidenceLane.pickMany();
const evidenceUploadPicked = (nodeId, handle) => evidenceLane.uploadPicked(nodeId, handle);
const evidenceUploadBytes = (nodeId, fileName, bytes) => evidenceLane.uploadBytes(nodeId, fileName, bytes);

/**
 * Open the exact bytes of an attachment. Goes through the by-id download route, which funnels into
 * the verify-on-read choke point: the plaintext hash is recomputed against the one anchored in the
 * tamper-evident chain, a mismatch quarantines the record and 409s (never serving the bytes), and a
 * crypto-shredded record 410s. Those refusals are surfaced verbatim — a reviewer told "download
 * failed" would learn nothing, while "integrity check failed — record quarantined" is the finding.
 */
async function evidenceDownloadToDisk(nodeId, attachmentId, fileName) {
  if (!sidecar) return { ok: false, error: 'sidecar not initialised' };
  if (!nodeId || !attachmentId) return { ok: false, error: 'nodeId and attachmentId required' };
  try {
    const r = await sidecar.apiDownloadBinary(
      `/api/nodes/${encodeURIComponent(nodeId)}/attachments/${encodeURIComponent(attachmentId)}/download`);
    if (r.status === 401) return { ok: false, error: 'session expired: sign in again' };
    if (r.status !== 200 || !r.buffer) {
      let msg = `evidence unavailable (HTTP ${r.status})`;
      try { const j = JSON.parse(r.buffer.toString('utf8')); if (j && j.error) msg = j.error; } catch { /* binary, as expected */ }
      return { ok: false, error: r.error || msg };
    }
    const name = fileName || `evidence-${attachmentId}`;
    const res = await dialog.showSaveDialog(win, {
      title: 'Save evidence', defaultPath: path.join(app.getPath('downloads'), name),
    });
    if (res.canceled || !res.filePath) return { ok: false, canceled: true };
    fs.writeFileSync(res.filePath, r.buffer);
    return { ok: true, path: res.filePath, bytes: r.buffer.length };
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'evidence download failed' };
  }
}

// Snapshot → stamped PDF → derived-render evidence attachment. Main-only (binary + printToPDF).
function escapeHtml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
async function exportSnapshotPdf(nodeId, attachmentId) {
  if (!sidecar) return { ok: false, error: 'sidecar not initialised' };
  if (!nodeId || !attachmentId) return { ok: false, error: 'nodeId and attachmentId required' };
  let pdfWin = null;
  try {
    // Source metadata (version, hash, frozen time, omnitrexId parsed off the filename) from the JSON channel.
    const meta = await sidecar.apiRequest('GET', `/api/nodes/${encodeURIComponent(nodeId)}/attachments`);
    const list = (meta && meta.json && (meta.json.attachments || meta.json.data)) || [];
    const src = list.find((a) => a.id === attachmentId);
    if (!src) return { ok: false, error: 'source snapshot not found on node' };
    const version = src.version ?? (String(src.fileName || '').match(/-workingdoc-v(\d+)\.md$/i)?.[1]) ?? '?';
    const omnitrexId = String(src.fileName || '').replace(/-workingdoc-v\d+\.md$/i, '') || nodeId;
    const shaShort = src.contentSha256 ? String(src.contentSha256).slice(0, 12) : '(none)';
    const frozenAt = src.createdAt ? new Date(src.createdAt).toISOString() : '(unknown)';

    // 1. Download the source markdown via verify-on-read (binary).
    const dl = await sidecar.apiDownloadBinary(`/api/nodes/${encodeURIComponent(nodeId)}/attachments/${encodeURIComponent(attachmentId)}/download`);
    if (dl.status !== 200 || !dl.buffer) return { ok: false, error: `source download failed (HTTP ${dl.status})` };
    const markdown = dl.buffer.toString('utf8');

    // 2. Stamped HTML — governance header + the EXACT markdown bytes verbatim in an escaped <pre>.
    const html = `<!doctype html><html><head><meta charset="utf-8"><style>
      @page { margin: 18mm 16mm; }
      body { font-family: -apple-system, "Segoe UI", Arial, sans-serif; color: #111; font-size: 12px; }
      .gov-hd { border-bottom: 2px solid #222; padding-bottom: 10px; margin-bottom: 16px; }
      .gov-hd h1 { font-size: 15px; margin: 0 0 4px; }
      .gov-hd .sub { color: #555; font-size: 11px; }
      .gov-hd dl { display: grid; grid-template-columns: max-content 1fr; gap: 2px 12px; margin: 8px 0 0; font-size: 11px; }
      .gov-hd dt { color: #666; } .gov-hd dd { margin: 0; font-family: "Courier New", monospace; }
      pre { white-space: pre-wrap; word-wrap: break-word; font-family: "Courier New", monospace; font-size: 11px;
            line-height: 1.45; border: 1px solid #ddd; padding: 12px; border-radius: 4px; background: #fafafa; }
      .gov-ft { margin-top: 16px; padding-top: 8px; border-top: 1px solid #ccc; color: #777; font-size: 10px; }
    </style></head><body>
      <div class="gov-hd">
        <h1>${escapeHtml(omnitrexId)} (v${escapeHtml(String(version))})</h1>
        <div class="sub">Neleus: governed record / PDF render</div>
        <dl>
          <dt>Record</dt><dd>${escapeHtml(omnitrexId)}</dd>
          <dt>Version</dt><dd>v${escapeHtml(String(version))}</dd>
          <dt>Source SHA-256</dt><dd>${escapeHtml(shaShort)}…</dd>
          <dt>Frozen</dt><dd>${escapeHtml(frozenAt)}</dd>
        </dl>
      </div>
      <pre>${escapeHtml(markdown)}</pre>
      <div class="gov-ft">Rendered from tamper-evident snapshot ${escapeHtml(attachmentId)} · verify-on-read protected · Neleus governed record.</div>
    </body></html>`;

    // 3. printToPDF via a hidden offscreen BrowserWindow. Every snapshot, an HTML document included, is printed as
    // escaped text in the <pre> above: a stored body is never loaded as a live page (no script, no file: origin,
    // no network), so a hostile upload cannot run in the export window. No JavaScript is needed to print it.
    pdfWin = new BrowserWindow({ show: false, webPreferences: { offscreen: true, sandbox: true, contextIsolation: true, nodeIntegration: false, javascript: false } });
    await pdfWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const pdfBuffer = await pdfWin.webContents.printToPDF({ printBackground: true });

    // 4. Upload as a DERIVED RENDER (multipart).
    const pdfName = `${omnitrexId}-workingdoc-v${version}.pdf`;
    const up = await sidecar.apiUploadMultipart(`/api/nodes/${encodeURIComponent(nodeId)}/attachments`, {
      fileBuffer: pdfBuffer,
      fileName: pdfName,
      contentType: 'application/pdf',
      fields: {
        category: 'EVIDENCE',
        isDerivedRender: 'true',
        renderOfAttachmentId: attachmentId,
        description: `PDF render of ${omnitrexId} v${version}`,
      },
    });
    if (up.status !== 201 || !up.json) return { ok: false, error: `upload failed (HTTP ${up.status}): ${(up.json && up.json.error) || up.error || ''}` };

    // 5. Convenience copy in ~/Downloads (best-effort; the governed copy above stays canonical).
    // Collision-safe suffixing, then reveal in the file manager so the user sees where it landed.
    let localPath = null;
    try {
      const dlDir = app.getPath('downloads');
      let candidate = path.join(dlDir, pdfName);
      for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(dlDir, pdfName.replace(/\.pdf$/i, ` (${i}).pdf`));
      fs.writeFileSync(candidate, pdfBuffer);
      shell.showItemInFolder(candidate);
      localPath = candidate;
    } catch { /* Downloads copy is a convenience only — never fail a completed governed export over it */ }
    return { ok: true, attachment: up.json.attachment || up.json, localPath };
  } catch (e) {
    return { ok: false, error: (e && e.message) || String(e) };
  } finally {
    if (pdfWin && !pdfWin.isDestroyed()) pdfWin.destroy();
  }
}

// ---- the GRC sidecar PROCESS (:3001) — the desktop starts & supervises it ----
// The desktop is an auth CLIENT to :3001 (above) and also OWNS the sidecar's
// lifecycle, so a fresh launch brings the API up on its own — no "sidecar down → sign-in failed".
// Dev mode: run the TypeScript entry directly via tsx — a SINGLE process, clean to kill (unlike
// `npm run dev` / ts-node-dev --respawn, which fork a file-watcher grandchild that outlives a .kill()).
// Best-effort: if api/ deps are missing it degrades to "start :3001 yourself".
const API_DIR = path.join(ROOT, 'apps', 'api');
let sidecarProc = null, sidecarDead = false;
function sidecarHealth() {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${SIDECAR_PORT}/api/health`, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.setTimeout(1200, () => { req.destroy(); resolve(false); });
  });
}
function waitForSidecar(tries = 40) { // ~20s of 500ms polls — a tsx cold start can take a few seconds
  sidecarHealth().then((ok) => {
    if (ok) return console.log(`[neleus] GRC sidecar healthy on :${SIDECAR_PORT}`);
    if (tries <= 0) return console.warn(`[neleus] GRC sidecar not healthy yet on :${SIDECAR_PORT} — check api/ logs`);
    setTimeout(() => waitForSidecar(tries - 1), 500);
  });
}
function startSidecar() {
  if (sidecarProc || sidecarDead) return;
  // If a sidecar is already up (e.g. you started :3001 by hand), use it — don't spawn a duplicate (EADDRINUSE) —
  // but only once it proves it is this installation's API; until then nothing is sent to it.
  sidecarHealth().then(async (up) => {
    if (!up) return spawnSidecar();
    const p = await proveOwnSidecar();
    if (p.ok) return console.log(`[neleus] GRC sidecar already running on :${SIDECAR_PORT} — verified, using it (not spawning)`);
    console.warn(`[neleus] a process on :${SIDECAR_PORT} answers but is not verified as this installation's API (${p.reason}) — no credentials will be sent to it`);
    laneDown('GRC sidecar', `a process on :${SIDECAR_PORT} could not prove it is this installation's API, so nothing is sent to it. Stop it, then restart Neleus.`);
  });
}
function spawnSidecar() {
  if (sidecarProc || sidecarDead) return;
  // Dist-aware: packaged ships the BUILT api (api package.json "main": dist/server.js —
  // no src/, no tsx there); dev runs tsx over src/. Single-line `app.isPackaged ?`
  // ternaries on purpose — the spawn-lane instrument splits them to check each mode's lane.
  if (!fs.existsSync(path.join(API_DIR, 'node_modules')) || !fs.existsSync(app.isPackaged ? path.join(API_DIR, 'dist', 'server.js') : path.join(API_DIR, 'src', 'server.ts'))) {
    sidecarDead = true; laneDown('GRC sidecar', 'not auto-started: run `npm install` in apps/api/ (start :3001 manually meanwhile)'); return;
  }
  // The sidecar must load ITS OWN api/.env (DATABASE_URL → neleus_grc), so strip that key from the
  // child env: whatever this process inherited must not decide which database the sidecar opens.
  // The desktop itself has no database client — it reaches data through the sidecar API — so the
  // root .env should carry no DATABASE_URL at all.
  //
  // The delete is not redundant even so: it also covers a DATABASE_URL exported in the
  // operator's shell, which no amount of tidying the .env can reach.
  const childEnv = { ...process.env }; delete childEnv.DATABASE_URL;
  sidecarSecret = sidecarProof.mintSidecarSecret({}); // fresh per boot; the API proves it on /api/health
  childEnv[sidecarProof.SECRET_ENV] = sidecarSecret;
  try {
    sidecarProc = process.env.NELEUS_SIDECAR_CMD // optional full-command override (advanced/CI)
      ? spawn(process.env.NELEUS_SIDECAR_CMD, { cwd: API_DIR, stdio: ['ignore', 'inherit', 'inherit'], env: childEnv, shell: true, windowsHide: true })
      : spawn(NODE_BIN, app.isPackaged ? [path.join('dist', 'server.js')] : ['--import', 'tsx', path.join('src', 'server.ts')], { cwd: API_DIR, stdio: ['ignore', 'inherit', 'inherit'], env: childEnv, windowsHide: true });
  } catch (e) { sidecarDead = true; console.warn('[neleus] GRC sidecar spawn failed:', e.message); return; }
  sidecarProc.on('exit', (c) => { console.log('[neleus] GRC sidecar exited', c); sidecarProc = null; });
  sidecarProc.on('error', (e) => { sidecarDead = true; console.warn('[neleus] GRC sidecar error:', e.message); });
  waitForSidecar();
}

// ---- frameless window controls + the custom File/View/Help menus ----
// The native frame + OS menu are gone (frame:false, setApplicationMenu(null)); the renderer draws its
// own top bar and reaches these via window.neleus.win.*. The menu actions mirror the old role-based
// items so Reload/Zoom/Fullscreen/DevTools/About/Quit still work from the custom File/View/Help menus.
function registerWindowIpc() {
  ipcMain.on('win:minimize', () => win?.minimize());
  ipcMain.on('win:maximize', () => { if (!win) return; win.isMaximized() ? win.unmaximize() : win.maximize(); });
  ipcMain.on('win:close', () => win?.close());
  ipcMain.handle('win:isMaximized', () => !!win?.isMaximized());
  ipcMain.on('app:menu', (_e, action) => {
    const wc = win?.webContents;
    switch (action) {
      case 'reload': wc?.reload(); break;
      case 'forceReload': wc?.reloadIgnoringCache(); break;
      case 'resetZoom': if (wc) wc.zoomLevel = 0; break;
      case 'zoomIn': if (wc) wc.zoomLevel = Math.min(wc.zoomLevel + 0.5, 5); break;
      case 'zoomOut': if (wc) wc.zoomLevel = Math.max(wc.zoomLevel - 0.5, -5); break;
      case 'toggleFullscreen': win?.setFullScreen(!win.isFullScreen()); break;
      case 'toggleDevTools': if (devToolsOn()) wc?.toggleDevTools(); break; // only when started with NELEUS_DEVTOOLS=1, never in a packaged build
      case 'about': dialog.showMessageBox(win, { type: 'info', title: 'Neleus', message: 'Neleus', detail: `The one surface: a conversational command-line.\nElectron ${process.versions.electron} · Node ${process.versions.node}`, buttons: ['OK'] }); break;
      case 'quit': app.quit(); break;
    }
  });
  // External link opener: open an external http(s) URL in the user's real browser. Validated to
  // http/https only so the bridge can't be coerced into launching file:/ or a custom-scheme handler.
  ipcMain.handle('app:openExternal', async (_e, url) => {
    try {
      const u = new URL(String(url));
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'blocked scheme' };
      openExternalUrl(u.href); // → NELEUS_BROWSER_PATH when set, else OS default
      return { ok: true };
    } catch (e) { return { ok: false, error: String(e?.message || e) }; }
  });
}

// ---- the window ----
// The window is sandboxed, so its preload cannot read the installed extensions itself: main joins the core
// preload and theirs into one file in the app's data folder, rewritten at every window creation.
function writePreload() {
  const file = path.join(app.getPath('userData'), 'preload', 'neleus-preload.cjs');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, buildPreloadSource(ROOT, path.join(__dirname, 'preload.cjs'), path.join(__dirname, '..', 'renderer')));
  return file;
}
async function createWindow() {
  const s = loadState();
  // Guard against a stale off-screen position (e.g. saved on a since-disconnected monitor/beamer): if a
  // grabbable slice of the custom top bar — the ONLY drag surface on this frameless shell — isn't visible
  // on any currently-connected display, drop x/y so Electron re-centres on the primary display. Keeps
  // width/height; a still-valid position (incl. a real second monitor) is left untouched. screen is only
  // queried here — createWindow runs post app-ready.
  let { x, y } = s;
  if (Number.isFinite(x) && Number.isFinite(y)) {
    const w = s.width || 1440;
    // px height of the renderer's top bar. MUST track `#app { grid-template-rows: 42px … }` and
    // `#topbar { height: 42px }` in renderer/styles.css — this governs off-screen-window recovery, so
    // when it is too small the "is a grabbable slice of the drag surface visible?" test passes on a
    // sliver that is not actually the bar.
    const TB = 42;
    const reachable = screen.getAllDisplays().some(d => {
      const wa = d.workArea; // usable area (excludes taskbar)
      const ox = Math.max(0, Math.min(x + w, wa.x + wa.width) - Math.max(x, wa.x));
      const oy = Math.max(0, Math.min(y + TB, wa.y + wa.height) - Math.max(y, wa.y));
      return ox >= 120 && oy >= TB * 0.75; // a grabbable slice of the top bar is visible on some display
    });
    if (!reachable) { x = undefined; y = undefined; console.warn('[neleus] saved window position is off-screen — recentering on the primary display'); }
  }
  win = new BrowserWindow({
    width: s.width || 1440,
    height: s.height || 900,
    x, y,
    minWidth: 1024,
    minHeight: 680,
    icon: APP_ICON,
    frame: false, // frameless: we draw our own top bar (logo · menus · toolbar · — □ ✕). See #topbar.
    // The colour Windows paints from window creation until the renderer's first paint. A hardcoded
    // value that differs from the canvas would flash for ~200ms on every launch. Taken from the
    // generated brand module rather than pasted, so it cannot drift from the token: main is CJS and
    // can neither read CSS vars nor import the ESM design-system package.
    backgroundColor: BRAND.windowBackground,
    title: 'Neleus',
    webPreferences: {
      preload: writePreload(), // core preload + the installed extensions' preloads (extensions.cjs buildPreloadSource)
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true, // the preload can require only 'electron'; everything else goes over IPC
    },
  });
  if (s.maximized) win.maximize();

  // Deny every browser permission by default. An installed extension may ask for one (extensions.cjs
  // allowPermission); the app itself needs none.
  win.webContents.session.setPermissionRequestHandler((_wc, permission, cb) => cb(extensions.permissions.has(permission)));
  win.webContents.session.setPermissionCheckHandler((_wc, permission) => extensions.permissions.has(permission));

  win.webContents.setWindowOpenHandler(({ url }) => { openExternalUrl(url); return { action: 'deny' }; });
  // The window never navigates away from the app. A file dropped
  // outside a drop zone would otherwise load file://<it> into a window that carries the preload bridge.
  // A web link goes to the browser instead; anything else is refused.
  win.webContents.on('will-navigate', (e, url) => {
    const here = win.webContents.getURL().split('#')[0];
    if (url.split('#')[0] === here) return;
    e.preventDefault();
    if (/^https?:/i.test(url)) openExternalUrl(url);
  });
  // frameless: the custom top bar reflects max/restore state, so push it on every transition.
  for (const ev of ['maximize', 'unmaximize']) win.on(ev, () => sendWin('win:maximized', win.isMaximized()));
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, saveState);
  win.on('close', saveState);
  win.on('closed', () => { for (const id of [...liveTabs]) hostSend({ type: 'kill', id }); liveTabs.clear(); win = null; });

  await win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));
  // Shared e2e-stability gate: the dev live-reload watches renderer/, so ANY concurrent editor
  // saving a js/html file mid-test full-reloads the window and destroys the Playwright page —
  // wrecking UI-flow steps in every Electron e2e. Set NELEUS_NO_LIVERELOAD=1 in an e2e launch to
  // run immune. By default the watcher stays on for normal `npm run app` dev.
  if (isDev && !process.env.NELEUS_NO_LIVERELOAD) watchRendererForReload();
}

// dev-only live reload: save any renderer/ file → the window refreshes.
function watchRendererForReload() {
  // anchored like loadFile above (a ROOT/renderer path would watch nothing).
  const DIR = path.join(__dirname, '..', 'renderer');
  let timer = null;
  try {
    fs.watch(DIR, { recursive: true }, (_evt, file) => {
      if (!file || !/\.(js|mjs|css|html)$/i.test(file)) return;
      // CSS-only edits hot-swap the stylesheet in place (no reload at all) — zero disruption to an active
      // chat. JS/HTML edits still full-reload, but that's now non-destructive: the renderer re-attaches and
      // replays any in-flight turn (brain:attach) so the conversation survives.
      if (/\.css$/i.test(file)) { try { win && win.webContents.send('dev:css-reload'); } catch {} return; }
      clearTimeout(timer);
      timer = setTimeout(() => { try { win && win.webContents.reloadIgnoringCache(); } catch {} }, 150);
    });
    console.log('[neleus] dev live-reload: watching renderer/ (css → hot-swap, js/html → safe reload)');
  } catch (e) { console.warn('[neleus] live-reload watch failed:', e.message); }
}

// ---- single-instance lock ----
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    if (app.isPackaged && !process.env.NELEUS_WORKSPACE) {
      WORKSPACE = app.getPath('home');
      // The brain (spawned below, with this process's environment) judges paths against NELEUS_WORKSPACE, so it
      // must learn the folder the terminal runs in.
      process.env.NELEUS_WORKSPACE = WORKSPACE;
    }
    Menu.setApplicationMenu(null); // frameless: the custom top bar replaces the native menu (see registerWindowIpc)
    // Whatever is installed beside the app registers its own channels and child processes (extensions.cjs).
    extensions = loadMainExtensions(ROOT, {
      electron: require('electron'), root: ROOT, nodeBin: NODE_BIN, getWindow: () => win, sendWin, laneDown,
      sidecar: () => sidecar, treeKill, contentTypes: EVIDENCE_MIME,
    });
    if (extensions.loaded.length) console.log('[neleus] extensions: ' + extensions.loaded.join(', '));
    registerTerminalIpc();
    registerFileIpc();
    registerBrainIpc();
    registerAuthIpc();
    registerWindowIpc();
    startSidecar(); // bring the GRC sidecar (:3001) up with the app, before the brain
    startBrain();
    extensions.startAll();
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}

// On Windows a plain .kill() leaves grandchildren alive (brain → harness CLI + stdio
// connectors; sidecar → tsx), which orphan on quit. Tree-kill by PID.
// spawnSync so it completes even on the synchronous process 'exit' path.
function treeKill(proc) {
  if (!proc || !proc.pid) return;
  // PID-reuse guard: never taskkill the stored PID of a child that
  // already exited — the OS may have reissued it to a foreign process by now.
  if (proc.exitCode !== null || proc.signalCode) return;
  try {
    if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(proc.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
    else proc.kill();
  } catch {}
}
function stopAll() { extensions.stopAll(); try { globalShortcut.unregisterAll(); } catch {} treeKill(ptyHost); liveTabs.clear(); destroyBrainReqs(); treeKill(brain); treeKill(sidecarProc); }
app.on('window-all-closed', () => { stopAll(); if (process.platform !== 'darwin') app.quit(); });
app.on('before-quit', stopAll);
process.on('exit', stopAll);
