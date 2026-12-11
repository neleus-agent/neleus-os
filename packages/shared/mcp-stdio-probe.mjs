/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Start one stdio MCP server, list its tools, and say whether the expected ones are there. ONE copy for
// the two surfaces that ask: setup's connector smoke (tools/setup/connector-smoke.mjs) and the brain's runtime
// connector health (apps/brain/runtime-connector-health.mjs), which ships in the packaged desktop build where tools/
// does not.
import { spawn } from 'node:child_process';
import fs from 'node:fs';

/** The connectors the brain's runtime declares (apps/brain/runtime-neleus.mjs runtimeMcpServers) plus llm. */
export const CORE_CONNECTORS = ['analytics-read', 'grc-write', 'delegate', 'llm'];

const FIXED_TOOLS = {
  'grc-write': ['grc_create_node', 'grc_update_node', 'grc_create_link', 'grc_attach_evidence', 'grc_set_status'],
  delegate: ['delegate'],
  llm: ['run', 'list_models', 'list_providers'],
};

/** The tool names a core connector must list. analytics-read: the three core reads plus every installed extension's
 *  declared read, from the same catalogue the connector loads (imported on first use, so a malformed extension read
 *  fails this call, not the importer's load). Rejects for a name that is not a core connector. */
export async function expectedTools(root, name) {
  if (name === 'analytics-read') {
    const cat = await import('./analytics-read-catalogue.mjs');
    return [...cat.ANALYTICS_READ_CORE_OPS, ...cat.extensionAnalyticsReads(root).map((r) => r.name)];
  }
  if (!FIXED_TOOLS[name]) throw new Error(`${name} is not a core connector`);
  return FIXED_TOOLS[name];
}

// A stdio MCP child inherits only the MCP SDK's OS allowlist from its parent (the runtime's stdio transport), never
// the NELEUS_* variables.
const OS_ENV = process.platform === 'win32'
  ? ['APPDATA', 'HOMEDRIVE', 'HOMEPATH', 'LOCALAPPDATA', 'PATH', 'PROCESSOR_ARCHITECTURE', 'SYSTEMDRIVE', 'SYSTEMROOT', 'TEMP', 'USERNAME', 'USERPROFILE', 'PROGRAMFILES']
  : ['HOME', 'LOGNAME', 'PATH', 'SHELL', 'TERM', 'USER'];

/** The OS variables a stdio MCP child inherits. */
export function inheritedEnv() {
  const env = {};
  for (const k of OS_ENV) if (process.env[k] != null) env[k] = process.env[k];
  return env;
}

/** After the child exits, stdout may still hold its last answer: wait this long for it before judging. */
const EXIT_DRAIN_MS = 200;

/**
 * Start `command args` (default: node with args[0] as the script) and list its tools. Resolves
 * { ok, tools, missing, detail, stderr }; never rejects. ok only when initialize answered, tools/list answered and
 * every name in `expect` is listed.
 */
export function probeStdio({ command = process.execPath, args = [], expect = [], env = {}, cwd, timeoutMs = 10000 }) {
  return new Promise((resolve) => {
    let stderr = '';
    let buf = '';
    let done = false;
    let timer = null;
    const script = args[0];
    if (command === process.execPath && typeof script === 'string' && /\.[cm]?js$/.test(script) && !fs.existsSync(script)) {
      resolve({ ok: false, tools: [], missing: expect, detail: `${script} is missing: build it with npm run setup`, stderr }); return;
    }
    let child;
    try { child = spawn(command, args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }); }
    catch (e) { resolve({ ok: false, tools: [], missing: expect, detail: `could not start: ${e.message}`, stderr }); return; }
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      try { child.kill(); } catch {}
      resolve({ ...r, stderr: stderr.trim() });
    };
    timer = setTimeout(() => finish({ ok: false, tools: [], missing: expect, detail: `no tools/list answer within ${timeoutMs} ms` }), timeoutMs);
    const send = (msg) => { try { child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`); } catch { /* exit is reported below */ } };
    child.on('error', (e) => finish({ ok: false, tools: [], missing: expect, detail: `could not start: ${e.message}` }));
    child.on('exit', (code, sig) => setTimeout(() => finish({ ok: false, tools: [], missing: expect, detail: `exited (${sig || `code ${code}`}) before listing its tools` }), EXIT_DRAIN_MS));
    child.stdin.on('error', () => {});
    child.stderr.on('data', (d) => { stderr = (stderr + d).slice(-8000); });
    child.stdout.on('data', (d) => {
      buf += d;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { finish({ ok: false, tools: [], missing: expect, detail: `wrote non-JSON to stdout: ${line.slice(0, 200)}` }); return; }
        if (msg.error) { finish({ ok: false, tools: [], missing: expect, detail: `answered ${msg.id === 1 ? 'initialize' : 'tools/list'} with an error: ${JSON.stringify(msg.error)}` }); return; }
        if (msg.id === 1) {
          send({ method: 'notifications/initialized' });
          send({ id: 2, method: 'tools/list', params: {} });
        } else if (msg.id === 2) {
          const tools = (msg.result?.tools || []).map((t) => t.name);
          const missing = expect.filter((n) => !tools.includes(n));
          finish({ ok: missing.length === 0, tools, missing, detail: missing.length ? `does not list ${missing.join(', ')}` : `${tools.length} tool(s)` });
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'neleus-stdio-probe', version: '1' } } });
  });
}
