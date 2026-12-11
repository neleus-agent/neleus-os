/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The shell and arguments for one agent command line: the PURE decision, no Electron, so a test can call it.
// NELEUS_SHELL overrides the shell, and the arguments follow the shell it names: PowerShell gets the exact string
// as -EncodedCommand (base64 UTF-16LE, plus `exit $LASTEXITCODE` so the payload's exit code is the one reported),
// a POSIX shell gets `-lc`. Any other override (cmd.exe, a typo) is not given PowerShell-only flags: it falls back
// to the platform default, which is the shell the exec denylist was written for.
'use strict';

const shellBase = (s) => String(s).replace(/^.*[\\/]/, '').replace(/\.exe$/i, '').toLowerCase();
const POWERSHELL = new Set(['powershell', 'pwsh']);
const POSIX = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', 'fish']);

function argsFor(shell, command) {
  const base = shellBase(shell);
  if (POWERSHELL.has(base)) {
    const enc = Buffer.from(command + '\nexit $LASTEXITCODE', 'utf16le').toString('base64');
    return ['-NoProfile', '-NonInteractive', '-EncodedCommand', enc];
  }
  if (POSIX.has(base)) return ['-lc', command];
  return null;
}

/** { shell, args } for `command` on `platform` with environment `env`. */
function shellInvocation(command, platform = process.platform, env = process.env) {
  const fallback = platform === 'win32' ? 'powershell.exe' : (env.SHELL && argsFor(env.SHELL, command) ? env.SHELL : 'bash');
  const override = env.NELEUS_SHELL && String(env.NELEUS_SHELL).trim();
  const shell = override && argsFor(override, command) ? override : fallback;
  return { shell, args: argsFor(shell, command) };
}

module.exports = { shellInvocation };
