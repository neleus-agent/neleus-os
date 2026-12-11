/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
/**
 * Tool binary manager for agent-side helper commands.
 *
 * Locates helper binaries such as fd and ripgrep. NELEUS: this fork never downloads them.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { platform } from "node:os";
import { join } from "node:path";
import chalk from "chalk";
import { getBinDir } from "../config.js";

const TOOLS_DIR = getBinDir();

function isOfflineModeEnabled(): boolean {
  const value = process.env.OPENCLAW_OFFLINE;
  if (!value) {
    return false;
  }
  return value === "1" || value.toLowerCase() === "true" || value.toLowerCase() === "yes";
}

// NELEUS: the brain passes the sha256 of the rg/fd binaries it vouches for as
// NELEUS: OPENCLAW_TOOL_SHA256='{"rg":"<hex>","fd":"<hex>"}'. When it is set, only the local
// NELEUS: tools-dir binary may run, and only if its bytes hash to the pin right before use: no
// NELEUS: PATH fallback. Set but malformed = every tool refused (fail closed).
const SHA256_HEX = /^[0-9a-f]{64}$/;

function readToolPins(): Record<string, string> | null {
  const raw = process.env.OPENCLAW_TOOL_SHA256;
  if (raw === undefined || raw === "") {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, string>;
    }
  } catch {
    // fall through: malformed pins refuse everything
  }
  return {};
}

function localToolPath(config: ToolConfig): string {
  return join(TOOLS_DIR, config.binaryName + (platform() === "win32" ? ".exe" : ""));
}

function pinnedToolPath(tool: "fd" | "rg", pins: Record<string, string>, silent: boolean): string | undefined {
  const config = TOOLS[tool];
  const want = pins[tool];
  const refuse = (why: string): undefined => {
    if (!silent) {
      console.log(chalk.yellow(`${config?.name ?? tool} refused: ${why}`));
    }
    return undefined;
  };
  if (!config) {
    return undefined;
  }
  if (typeof want !== "string" || !SHA256_HEX.test(want)) {
    return refuse("no valid sha256 pin for it in OPENCLAW_TOOL_SHA256");
  }
  const p = localToolPath(config);
  let got: string;
  try {
    got = createHash("sha256").update(readFileSync(p)).digest("hex");
  } catch {
    return refuse(`pinned binary missing or unreadable at ${p}`);
  }
  if (got !== want) {
    return refuse(`${p} is not the pinned binary`);
  }
  return p;
}

interface ToolConfig {
  name: string;
  binaryName: string;
  systemBinaryNames?: string[]; // Alternative system command names to try on PATH
}

const TOOLS: Record<string, ToolConfig> = {
  fd: { name: "fd", binaryName: "fd", systemBinaryNames: ["fd", "fdfind"] },
  rg: { name: "ripgrep", binaryName: "rg" },
};

// Check if a command exists in PATH by trying to run it
function commandExists(cmd: string): boolean {
  try {
    const result = spawnSync(cmd, ["--version"], { stdio: "pipe" });
    // Check for ENOENT error (command not found)
    return result.error === undefined || result.error === null;
  } catch {
    return false;
  }
}

// Get the path to a tool (system-wide or in our tools dir)
export function getToolPath(tool: "fd" | "rg"): string | null {
  const config = TOOLS[tool];
  if (!config) {
    return null;
  }

  // Check our tools directory first
  const localPath = localToolPath(config);
  if (existsSync(localPath)) {
    return localPath;
  }

  // NELEUS: offline means the tools dir only; never run whatever is on PATH.
  if (isOfflineModeEnabled()) {
    return null;
  }

  // Check system PATH - if found, just return the command name (it's in PATH)
  const systemBinaryNames = config.systemBinaryNames ?? [config.binaryName];
  for (const systemBinaryName of systemBinaryNames) {
    if (commandExists(systemBinaryName)) {
      return systemBinaryName;
    }
  }

  return null;
}

// Ensure a tool is available. Returns the path to the tool, or undefined if unavailable.
// NELEUS: helper binaries arrive only through the pinned, checksum-verified provisioner
// NELEUS: (tools/provision-sovereign-tools.mjs); this function never fetches one.
export async function ensureTool(tool: "fd" | "rg", silent = false): Promise<string | undefined> {
  // NELEUS: pinned mode decides alone: hash-checked local binary or nothing.
  const pins = readToolPins();
  if (pins) {
    return pinnedToolPath(tool, pins, silent);
  }

  const existingPath = getToolPath(tool);
  if (existingPath) {
    return existingPath;
  }

  if (!silent) {
    const config = TOOLS[tool];
    console.log(
      chalk.yellow(
        `${config?.name ?? tool} not found. This runtime never downloads binaries; provision it with tools/provision-sovereign-tools.mjs.`,
      ),
    );
  }
  return undefined;
}
