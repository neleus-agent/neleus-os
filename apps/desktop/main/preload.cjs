/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Neleus preload — the isolated bridge between the sandboxed renderer and the main process
// (contextIsolation ON). Exposes ONLY a whitelisted API on window.neleus; channels are fixed
// strings, so the renderer can never pick an arbitrary IPC channel.
//
// The window is SANDBOXED (sandbox: true), so this script may require nothing but 'electron': no fs, no path,
// no extension file. Main reads the installed extensions' preloads and hands them in as `__neleusExtensions`
// (extensions.cjs buildPreloadSource); run on its own, this file is the core API with no extensions.
const { contextBridge, ipcRenderer } = require('electron');

const api = {
  shell: 'desktop',
  version: process.versions.electron,
  platform: process.platform,
  // Frameless window — the custom top bar draws its own min/max/close + File/View/Help menus.
  win: {
    minimize: () => ipcRenderer.send('win:minimize'),
    maximize: () => ipcRenderer.send('win:maximize'),
    close: () => ipcRenderer.send('win:close'),
    isMaximized: () => ipcRenderer.invoke('win:isMaximized'),
    onMaximized: (cb) => { const h = (_e, v) => cb(v); ipcRenderer.on('win:maximized', h); return () => ipcRenderer.removeListener('win:maximized', h); },
    menu: (action) => ipcRenderer.send('app:menu', action), // reload/forceReload/resetZoom/zoomIn/zoomOut/toggleFullscreen/toggleDevTools/about/quit
  },
  // Tools/Apps launcher — open an external tool in the real browser. main validates
  // the scheme (http/https only) → { ok } | { ok:false, error }.
  openExternal: (url) => ipcRenderer.invoke('app:openExternal', url),
  // Integrated terminal — one PTY per tab id (multi-terminal: select & kill).
  term: {
    start: (id, size) => ipcRenderer.send('term:start', { id, ...size }),
    input: (id, data) => ipcRenderer.send('term:input', { id, data }),
    resize: (id, size) => ipcRenderer.send('term:resize', { id, ...size }),
    kill: (id) => ipcRenderer.send('term:kill', { id }),
    onData: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('term:data', h); return () => ipcRenderer.removeListener('term:data', h); },
    onExit: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('term:exit', h); return () => ipcRenderer.removeListener('term:exit', h); },
  },
  // File bridge — folder tree + editor (main confines every path to the workspace root).
  fs: {
    read: (rel) => ipcRenderer.invoke('fs:read', rel),
    write: (rel, data) => ipcRenderer.invoke('fs:write', rel, data),
    list: (rel) => ipcRenderer.invoke('fs:list', rel),
    // Explorer image preview — a workspace-relative image (from the file tree) as a data: URL.
    readImage: (rel) => ipcRenderer.invoke('fs:readImage', rel),
  },
  // (There is no registry bridge: the island reads GET /api/registry over `sidecar.request` and
  // writes floor assignment the same way — see omnivault/app/api.js.)
  // Agent shell commands stream here so the chat can show a live, watchable terminal per command.
  exec: {
    onStart: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('agent:exec:start', h); return () => ipcRenderer.removeListener('agent:exec:start', h); },
    onData: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('agent:exec:data', h); return () => ipcRenderer.removeListener('agent:exec:data', h); },
    onExit: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('agent:exec:exit', h); return () => ipcRenderer.removeListener('agent:exec:exit', h); },
    interrupt: (id) => ipcRenderer.send('agent:exec:interrupt', { id }), // Ctrl-C: kill the running command
  },
  // Brain — talk to Neleus (the orchestrator). main proxies the SSE stream as 'brain:event' messages.
  brain: {
    health: () => ipcRenderer.invoke('brain:health'),
    // the SAME probe's BODY, not just its liveness bit: { driver, model, … }. The bar's
    // model readout falls back to the deployment's lane default, which only this endpoint knows (it is
    // env-derived server-side — the client-side catalogue would guess wrong under NELEUS_RUNTIME_MODEL).
    healthInfo: () => ipcRenderer.invoke('brain:health:info'),
    restart: () => ipcRenderer.invoke('brain:restart'), // kill + re-spawn server.mjs without bouncing the app
    // The model configuration (Settings > Brain). get: { provider, model, baseUrl, hasKey, keystore, governedList, euOnly },
    // never a key. set({ provider, model, baseUrl, key } | { clear: true }) saves (key encrypted) and restarts the brain.
    // euOnly(on) chooses EU providers only (and this machine), or every provider, and restarts the brain.
    config: {
      get: () => ipcRenderer.invoke('brain:config:get'),
      set: (cfg) => ipcRenderer.invoke('brain:config:set', cfg),
      euOnly: (on) => ipcRenderer.invoke('brain:config:euonly', on === true),
    },
    agents: () => ipcRenderer.invoke('brain:agents'), // { subagents: [...] } — roster for "@agent" addressing
    ask: (payload) => ipcRenderer.send('brain:ask', payload),
    abort: (streamId) => ipcRenderer.send('brain:abort', { streamId }), // stop one pane's stream
    attach: () => ipcRenderer.invoke('brain:attach'), // reload-resilience: replay any in-flight turn after a (re)load
    attachChat: (chatKey) => ipcRenderer.invoke('brain:attachChat', chatKey), // one lane's in-flight replay (mid-session mount)
    turns: () => ipcRenderer.invoke('brain:turns'), // which chats the BRAIN still has in flight (read-only; never resends)

    permission: (id, decision) => ipcRenderer.send('brain:permission', { id, decision }),
    answer: (id, answer) => ipcRenderer.send('brain:answer', { id, answer }), // reply to an ask_question card
    onEvent: (cb) => { const h = (_e, evt) => cb(evt); ipcRenderer.on('brain:event', h); return () => ipcRenderer.removeListener('brain:event', h); },
    // Chat history — browse/resume/rename/delete past conversations (files under brain/sessions/).
    sessions: {
      list: () => ipcRenderer.invoke('brain:sessions:list'),
      get: (key) => ipcRenderer.invoke('brain:sessions:get', key),
      rename: (key, title) => ipcRenderer.invoke('brain:sessions:rename', { key, title }),
      delete: (key) => ipcRenderer.invoke('brain:sessions:delete', key),
      // eager per-lane context reset; lane omitted ⇒ the chat's locked lane (server-resolved).
      reset: (key, lane) => ipcRenderer.invoke('brain:sessions:reset', { key, lane }),
      // /resume's live filter → { query, hits:[{key,title,updatedAt,snippet,…}] }.
      search: (q) => ipcRenderer.invoke('brain:sessions:search', q),
    },
    // Build mode — the TOTP step-up that arms agent writes; each write still needs per-edit approval.
    // PER CHAT: sessionKey scopes the gate to one conversation, like tier/autoApprove above.
    build: {
      status: (sessionKey) => ipcRenderer.invoke('brain:build:status', sessionKey),
      enroll: () => ipcRenderer.invoke('brain:build:enroll'),
      set: (on, code, sessionKey) => ipcRenderer.invoke('brain:build:set', { on, code, sessionKey }),
    },
    // Standing approvals ("approve all like this") — arm/disarm auto-approve for a kind; status for the UI chip.
    autoApprove: (kind, on, sessionKey) => ipcRenderer.invoke('brain:autoapprove:set', { kind, on, sessionKey }),
    autoApproveStatus: (sessionKey) => ipcRenderer.invoke('brain:autoapprove:status', sessionKey),
    // Per-chat autonomy tier (Guarded/Balanced/Autonomous) — set/read per chat; set the operator default.
    tier: {
      set: (sessionKey, tier) => ipcRenderer.invoke('brain:tier:set', { sessionKey, tier }),
      status: (sessionKey) => ipcRenderer.invoke('brain:tier:status', sessionKey),
      setDefault: (tier) => ipcRenderer.invoke('brain:tier:setdefault', tier),
    },
  },
  // The per-lane status feed (working/needs_input/idle/error/unknown + unread). Main owns the
  // transitions (packages/shared/lane-status.mjs); the renderer only renders. The
  // register and second bar are the intended consumers.
  lane: {
    onStatus: (cb) => { const h = (_e, s) => cb(s); ipcRenderer.on('lane:status', h); return () => ipcRenderer.removeListener('lane:status', h); },
    viewed: (chatKey) => ipcRenderer.send('lane:viewed', chatKey), // the operator looked at the lane → unread clears
    statusAll: () => ipcRenderer.invoke('lane:statusAll'), // { brainReachable, lanes } — boot/resync snapshot
  },
  // Auth — per-user sign-in to the GRC sidecar (:3001). main holds the JWT (safeStorage); the
  // renderer only ever sees {ok,user}/{loggedIn,user}, never the tokens.
  auth: {
    login: (email, password) => ipcRenderer.invoke('auth:login', { email, password }),
    logout: () => ipcRenderer.invoke('auth:logout'),
    refresh: () => ipcRenderer.invoke('auth:refresh'),
    status: () => ipcRenderer.invoke('auth:status'),
    // Passkeys / Windows Hello. Same rule: results only, never tokens or credentials.
    passkeyAvailable: () => ipcRenderer.invoke('auth:passkeyAvailable'), // { available, enrolled, email }
    passkeyLogin: () => ipcRenderer.invoke('auth:passkeyLogin'),
    passkeyRegister: (password, label) => ipcRenderer.invoke('auth:passkeyRegister', { password, label }),
    passkeyList: () => ipcRenderer.invoke('auth:passkeyList'),
    passkeyRevoke: (id) => ipcRenderer.invoke('auth:passkeyRevoke', { id }),
    changePassword: (currentPassword, newPassword) => ipcRenderer.invoke('auth:changePassword', { currentPassword, newPassword }), // { ok } | { ok:false, status, error }; ok ends this session
  },
  // Authenticated passthrough to the sidecar API (ops + vault data).
  sidecar: {
    request: (method, path, body) => ipcRenderer.invoke('sidecar:request', { method, path, body }),
    // Is :3001 actually answering? Read by the sign-in surface BEFORE the operator types, because
    // "the sidecar isn't up yet" is the most common real failure on a sovereign offline-capable tool
    // and it must not be indistinguishable from a wrong password.
    health: () => ipcRenderer.invoke('sidecar:health'),
    // Where it is and what build we are — the two facts the sign-in surface states out loud.
    info: () => ipcRenderer.invoke('app:info'),
    // Main downloads the frozen snapshot, prints a stamped PDF, and re-uploads it as a
    // derived-render evidence attachment (binary work is main-only; the renderer only gets JSON back).
    exportSnapshotPdf: (nodeId, attachmentId) => ipcRenderer.invoke('omnivault:exportSnapshotPdf', { nodeId, attachmentId }),
  },
  // The evidence lane: the renderer has no file picker, no multipart body and no save dialog. `pickAndUpload`
  // posts the bytes to the governed record-attachment route (hash at ingest, retention floor, chain row) and
  // hands back the record; `download` fetches through the verify-on-read choke point and offers a native save.
  evidence: {
    pickAndUpload: (nodeId, description) => ipcRenderer.invoke('evidence:pickAndUpload', { nodeId, description }),
    // Bulk upload: pickMany returns names, sizes and opaque handles (never paths); the
    // renderer then uploads one file per call, a picked handle or a dropped file's bytes.
    pickMany: () => ipcRenderer.invoke('evidence:pickMany'),
    uploadPicked: (nodeId, handle) => ipcRenderer.invoke('evidence:uploadPicked', { nodeId, handle }),
    uploadBytes: (nodeId, fileName, bytes) => ipcRenderer.invoke('evidence:uploadBytes', { nodeId, fileName, bytes }),
    download: (nodeId, attachmentId, fileName) => ipcRenderer.invoke('evidence:download', { nodeId, attachmentId, fileName }),
  },
  // Child processes whose start preflight failed — degraded, never silent.
  // notices() replays the buffer (lanes start before the window); onDown streams later failures.
  lanes: {
    notices: () => ipcRenderer.invoke('lanes:notices'),
    onDown: (cb) => { const h = (_e, p) => cb(p); ipcRenderer.on('lane:down', h); return () => ipcRenderer.removeListener('lane:down', h); },
  },
  // Dev-only: CSS hot-swap signal (the live-reload watcher re-attaches the stylesheet instead of reloading).
  dev: {
    onCssReload: (cb) => { const h = () => cb(); ipcRenderer.on('dev:css-reload', h); return () => ipcRenderer.removeListener('dev:css-reload', h); },
  },
};

// Installed extensions (extensions.cjs). Each may add bridges (one key on window.neleus each; a core key is
// never replaced) and capabilities, and may name a renderer entry the shell imports at start-up. With nothing
// installed, window.neleus is exactly the core API above and both lists below are empty.
const capabilities = {};
const shell = [];
const islandChunks = []; // prebuilt vault-island chunks (renderer/omnivault/app/chunks.js loads them)
// `__neleusExtensions` is declared by main's generated preload (extensions.cjs buildPreloadSource).
const installed = typeof __neleusExtensions === 'undefined' ? [] : __neleusExtensions;
for (const ext of installed) {
  if (ext.factory) {
    const made = ext.factory(ipcRenderer) || {};
    for (const [key, bridge] of Object.entries(made.bridges || {})) {
      if (key in api) throw new Error(`extension ${ext.kind}/${ext.name} tried to replace window.neleus.${key}`);
      api[key] = bridge;
    }
    Object.assign(capabilities, made.capabilities || {});
  }
  if (ext.shell) shell.push({ kind: ext.kind, name: ext.name, url: ext.shell });
  // The module verifier (packages/shared/module-verify.cjs, through findDesktopExtensions) already judged the folder:
  // a refused one has no preload or shell here, and its chunk carries `refused`, so the island names it.
  if (ext.islandChunk) islandChunks.push({ kind: ext.kind, name: ext.name, url: ext.islandChunk, islandApi: ext.islandApi, ...(ext.refused ? { refused: ext.refused } : {}) });
}
api.capabilities = capabilities;
api.extensions = shell;
api.islandChunks = islandChunks;

contextBridge.exposeInMainWorld('neleus', api);

