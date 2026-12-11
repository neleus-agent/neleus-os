/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Canonical destructive-command denylist — ONE source of truth, imported by both:
//  • apps/brain/broker.mjs  → gates the AGENT's run_command (a guard in front of the broker's default-deny, not a boundary).
//  • apps/desktop/renderer/app.js   → the `!` user-command fast-path floor (a footgun guard so a person typing a
//                        command directly can't fat-finger a catastrophe — rm -rf, disk wipe, force-push).
// Keep it conservative: these patterns BLOCK outright. Anything not matched here still passes (for the
// agent it then hits the allowlist/approval logic in the broker; for a user `!` command it just runs).

// A raw disk device: /dev/sda, /dev/nvme0n1, /dev/disk2, /dev/disk/by-id/...
const DISK_DEV = String.raw`\/dev\/(?:[shv]d[a-z]|xvd[a-z]|nvme\d|mmcblk\d|r?disk(?:\d|\/))`;
// docker, podman or podman-remote, then any global flags before the subcommand, including the ones that take a
// separate value (`docker --context ci rm`, `docker -H unix:///x volume rm`, `podman --connection c rm`).
// Each step of the flag loop reads one flag token, or a value-taking flag and its value (a token that is not
// itself a flag), so a run of flags is read one way only and a long one costs time in proportion to its length.
const CONTAINER_CLI = String.raw`\b(?:podman(?:-remote)?|docker)(?:\s+(?:(?:--(?:context|connection|url|host|identity|config|log-level|root|runroot|tmpdir|runtime|storage-driver)|-[Hc])\s+(?!-)\S+|-\S+))*`;
const COMPOSE = String.raw`(?:${CONTAINER_CLI}\s+compose|\b(?:podman|docker)-compose)\b`;
export const CMD_DENY = [
  /\brm\s+-[a-z]*r[a-z]*f/i, /\brmdir\s+\/s/i, /\bdel\s+\/[a-z]/i, /\b(Remove-Item|ri|rd|rmdir)\b[^|\n]*-Recurse[^|\n]*-Force/i,
  /\bmkfs/i, /\bdiskpart/i,
  /:\(\)\s*\{/,
  // A raw disk written to: a redirect (`>`, `>>`, `>|`, quoted or not) or a dd of= onto a disk device, or PhysicalDrive0.
  new RegExp(String.raw`>\|?\s*["']?${DISK_DEV}`, 'i'),
  new RegExp(String.raw`\bdd\b[^|;&\n]*\bof=["']?(?:${DISK_DEV}|\S*PhysicalDrive\d)`, 'i'),
  /\b(curl|wget|iwr|irm|Invoke-WebRequest|Invoke-RestMethod)\b[\s\S]*\|[\s\S]*\b(sh|bash|zsh|dash|ksh|pwsh|powershell|iex|Invoke-Expression|node|python[23]?|perl|ruby)\b/i,
  /\b(iex|Invoke-Expression)\b/i, /\bgit\b[^|\n]*\bpush\b[^|\n]*--force/i, /\bgit\s+reset\s+--hard/i,
  // Data stores, never a verb: removing a container, pod, volume or the podman machine; a compose
  // down that takes its volumes; DROP/TRUNCATE/pg_promote sent through psql; dropdb; a prisma reset; and a database
  // failover or promotion. Global flags may sit between the tool and its subcommand (`podman --remote volume rm`).
  new RegExp(String.raw`${CONTAINER_CLI}\s+(?:(?:container|pod)\s+)?(?:rm|remove|prune)\b`, 'i'),
  new RegExp(String.raw`${CONTAINER_CLI}\s+volume\s+(?:rm|remove|prune)\b`, 'i'),
  new RegExp(String.raw`${CONTAINER_CLI}\s+system\s+(?:reset|prune)\b`, 'i'),
  new RegExp(String.raw`${CONTAINER_CLI}\s+machine\s+(?:rm|remove|reset)\b`, 'i'),
  new RegExp(String.raw`${COMPOSE}[^|;&\n]*\bdown\b[^|;&\n]*\s(?:-[a-z]*v[a-z]*|--volumes)\b`, 'i'),
  new RegExp(String.raw`${COMPOSE}[^|;&\n]*\srm\b`, 'i'),
  // Any DROP through psql, SQL comments between the words included (`DROP/**/TABLE`), TRUNCATE and pg_promote.
  /^(?=[\s\S]*\bpsql\b)[\s\S]*\b(?:DROP(?:\s|\/\*[\s\S]*?\*\/|--[^\n]*(?:\n|$))+\w+|TRUNCATE|pg_promote)\b/i,
  /\bdropdb\b/i, /\bprisma\b[^|;&\n]*\b(?:migrate\s+reset|db\s+push\b[^|;&\n]*--force-reset)\b/i,
  /\bpg_ctl\b[^|;&\n]*\bpromote\b/i, /\b(?:patronictl|repmgr)\b[^|;&\n]*\b(?:failover|switchover|promote)\b/i,
];

// The regexes above read flags in one fixed order, so `rm -fr`, `rm -r -f`, `Remove-Item -Force -Recurse`,
// `git push -f` and `git push origin +main` walked past them. flagDenied() reads the same commands
// the way the shell does: it splits the line into simple commands, splits combined short flags, treats long
// and short spellings alike (and PowerShell parameter prefixes), and ignores their order. It is a guard,
// not a boundary: a command it does not recognise (an alias, a script, an interpreter one-liner) still passes here.
// Refused in any order and any accepted abbreviation of a long option: a recursive delete (with or without force),
// `git clean` in any form but a dry run, `find ... -delete`, and a nested PowerShell started with -EncodedCommand
// (its payload cannot be read, so it cannot be judged).
const SEGMENT_SPLIT = /\$\(|[;&|\n\r()`{}]+/;
const unquote = (t) => t.replace(/^['"]+|['"]+$/g, '');
const baseName = (t) => t.replace(/^.*[\\/]/, '').replace(/\.(?:exe|cmd|bat|com)$/i, '').toLowerCase();
const isPrefixOf = (word) => (s) => s.length >= 1 && word.startsWith(s);
const isRecurseParam = isPrefixOf('recurse');
const isForceParam = isPrefixOf('force');
const RM_SHORT_CLUSTER = /^[rfvidp]+$/; // GNU/BSD rm short flags; -Filter, -Include, -Path are not clusters
// GNU getopt_long (rm) and git's parse-options accept any unambiguous prefix of a long option, with or without
// `=value`: `rm --recu` is `rm --recursive`, `git reset --har` is `git reset --hard`. A token counts
// as a denied long option when its name is a prefix of it, from LONG_PREFIX_MIN characters after the dashes. The
// minimum is 1, because the tools accept that too (`rm --r` is unambiguous). A prefix shared with a harmless option
// (`git push --fo`, also `--follow-tags`) is still denied: the tool rejects it as ambiguous, so nothing real is lost.
const LONG_PREFIX_MIN = 1;
const isLongOptionPrefix = (tok, name) => {
  const m = /^--([^=]+)(?:=[\s\S]*)?$/.exec(String(tok).toLowerCase());
  return !!m && m[1].length >= LONG_PREFIX_MIN && name.startsWith(m[1]);
};
// powershell/pwsh accept any prefix of -EncodedCommand (-e, -en, -enc ...) and the alias -ec, with - or /.
const isEncodedParam = (t) => { const m = /^[-/]([a-z]+)$/i.exec(t); return !!m && (m[1].toLowerCase() === 'ec' || isPrefixOf('encodedcommand')(m[1].toLowerCase())); };

/** The deletion flags among `args`: recursive, force, and cmd.exe /x switches, in any order and spelling. */
function deletionFlags(args) {
  const f = { recursive: false, force: false, slash: new Set() };
  for (const raw of args) {
    const a = raw.toLowerCase().replace(/:.*$/, ''); // -Recurse:$true -> -recurse
    if (isLongOptionPrefix(a, 'recursive')) f.recursive = true;   // --recursive --recu --r
    else if (isLongOptionPrefix(a, 'force')) f.force = true;      // --force --for --f
    else if (/^(?:\/[a-z])+$/.test(a)) for (const ch of a.replace(/\//g, '')) f.slash.add(ch); // /s /q, or /s/q written together
    else if (/^-[a-z]+$/.test(a)) {
      const p = a.slice(1);
      if (isRecurseParam(p)) f.recursive = true;    // -r -rec -Recurse
      else if (isForceParam(p)) f.force = true;     // -f -fo -Force
      else if (RM_SHORT_CLUSTER.test(p)) {          // a cluster of short flags: -fr -Rf -rvf
        if (p.includes('r')) f.recursive = true;
        if (p.includes('f')) f.force = true;
      }
    }
  }
  return f;
}

const GIT_PUSH_FORCE_LONG = ['force', 'force-with-lease', 'force-if-includes', 'mirror'];

// git's global options that take their value as the NEXT token (`git -C repo clean`, `git -c k=v clean`).
const GIT_GLOBAL_WITH_VALUE = new Set(['-c', '-C', '--git-dir', '--work-tree', '--namespace', '--config-env', '--super-prefix', '--attr-source']);
/** The index in `rest` (the tokens after `git`) of git's real subcommand, or -1. */
function gitSubcommand(rest) {
  for (let k = 0; k < rest.length; k++) {
    if (GIT_GLOBAL_WITH_VALUE.has(rest[k])) { k++; continue; }
    if (!rest[k].startsWith('-')) return k;
  }
  return -1;
}
/** True when these `git clean` arguments ask for a dry run (-n, --dry-run or a prefix of it) that nothing later undoes. */
function gitCleanDryRun(args) {
  let dry = false;
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '--' || a === '--end-of-options') break;          // only paths follow
    if (/^-[a-zA-Z]+$/.test(a)) {                                // a short cluster: -e takes the rest of it, or the next token
      const e = a.indexOf('e');
      if ((e < 0 ? a : a.slice(0, e)).includes('n')) dry = true;
      if (e === a.length - 1) k++;
    } else if (a.includes('=')) continue;                        // --dry-run takes no value; git rejects one
    else if (isLongOptionPrefix(a, 'exclude')) k++;             // --exclude <pattern>
    else if (isLongOptionPrefix(a, 'dry-run')) dry = true;
    else if (/^--no-/i.test(a) && isLongOptionPrefix(`--${a.slice(5)}`, 'dry-run')) dry = false; // --no-dry-run
  }
  return dry;
}

// Power, disk-format and disk-wipe commands are judged by command NAME, not by a word anywhere in the line: a bare
// /\bformat\b/ refused a format check, `git log --format=%H` and `... | Format-Table`. A name counts only in
// command position: first in its segment, or after wrapper words (sudo, cmd /c, powershell -Command, bash -c ...),
// environment assignments, or a PowerShell assignment (`$null = Format-Volume ...`).
const POWER_NAMES = new Set(['shutdown', 'reboot', 'restart-computer', 'stop-computer', 'format-volume', 'clear-disk', 'initialize-disk', 'remove-partition']);
const WRAPPERS = new Set(['sudo', 'doas', 'nohup', 'env', 'exec', 'time', 'command', 'call', 'start', 'cmd', 'powershell', 'pwsh', 'bash', 'sh']);
const atCommandPosition = (tokens, i) =>
  tokens.slice(0, i).every((t) => WRAPPERS.has(baseName(t)) || /^[-/]/.test(t) || /^[A-Za-z_]\w*=/.test(t) || /^\$[\w:]+=?$/.test(t) || t === '=');
const DRIVE_ARG = /^(?:[a-z]:\\?|\/dev\/\S+|\\\\\.\\\S+)$/i; // C:  C:\  /dev/sda  \\.\PhysicalDrive0
const DELETERS = new Set(['rm', 'remove-item', 'ri', 'del', 'erase', 'rd', 'rmdir']);
const GIT_SUBS = new Set(['push', 'send-pack', 'reset', 'clean']);
// Reading the installation's secrets: a file reader or a copy given a path under `secrets` or a `.env` file
// (`type secrets\grc-api-key`, `Get-Content .env`, `cp .env x`), the path also as a flag value (`-Path:.env`).
const SECRET_READERS = new Set(['cat', 'type', 'more', 'less', 'head', 'tail', 'get-content', 'gc', 'cp', 'copy', 'copy-item', 'cpi', 'xcopy', 'robocopy', 'select-string', 'sls', 'findstr', 'grep']);
const SECRET_PATH = /(?:^|[\\/])(?:secrets(?:[\\/]|$)|\.env(?:$|[.\\/]))/i;
const namesSecret = (t) => SECRET_PATH.test(t.replace(/^-[\w-]*[:=]/, ''));

/** The push/send-pack, reset and clean rules for the git subcommand at rest[sub] (none when sub < 0). */
function gitSubDenied(rest, sub) {
  if (sub < 0) return false;
  const args = rest.slice(sub + 1);
  if (rest[sub] === 'reset') return args.some((t) => isLongOptionPrefix(t, 'hard'));
  if (rest[sub] === 'clean') return args.some((t) => isLongOptionPrefix(t, 'force') || /^-[a-zA-Z]*f[a-zA-Z]*$/.test(t));
  if (rest[sub] === 'push' || rest[sub] === 'send-pack') {
    for (let k = 0; k < args.length; k++) {
      const a = args[k];
      if (GIT_PUSH_FORCE_LONG.some((o) => isLongOptionPrefix(a, o))) return true; // --force --forc --mirr --force-w=x
      if (a === '-o' || a === '--push-option') { k++; continue; } // takes a value, never a refspec
      if (/^-[a-zA-Z]+$/.test(a) && a.includes('f')) return true;  // -f, -uf, -fu
      if (a.startsWith('+')) return true;                          // +main, +HEAD:main (forced refspec)
    }
  }
  return false;
}

/**
 * One simple command, as tokens. True when it is a destructive form in any flag order. `splatRecurse` says the
 * command line builds a PowerShell hashtable with a Recurse key, so a deleter given a splat (`@p`) recurses.
 */
function segmentDenied(tokens, splatRecurse = false) {
  for (let i = 0; i < tokens.length; i++) {
    const name = baseName(tokens[i]);
    const rest = tokens.slice(i + 1);
    if (POWER_NAMES.has(name) && atCommandPosition(tokens, i)) return true;
    if ((name === 'format' || name === 'format.com') && atCommandPosition(tokens, i) && rest.some((t) => DRIVE_ARG.test(t))) return true;
    if (DELETERS.has(name) && splatRecurse && rest.some((t) => /^@\w+$/.test(t))) return true; // Remove-Item x @p
    if (['rm', 'remove-item', 'ri', 'del', 'erase'].includes(name)) {
      const f = deletionFlags(rest);
      if (f.recursive) return true;                                          // rm -r x: force or not, a tree goes
      if ((name === 'del' || name === 'erase') && f.slash.size) return true; // del /s /q /f, any order
    }
    if (name === 'rd' || name === 'rmdir') {
      const f = deletionFlags(rest);
      if (f.slash.has('s') || f.recursive) return true;
    }
    if (name === 'find' && rest.some((t) => t.toLowerCase() === '-delete')) return true;
    if (SECRET_READERS.has(name) && rest.some(namesSecret)) return true;
    if ((name === 'powershell' || name === 'pwsh') && rest.some(isEncodedParam)) return true;
    if (name === 'git') {
      // `git clean` deletes without -f once clean.requireForce is off, and -c, --config-env, GIT_CONFIG_* or the
      // repository's own config can switch it off. So switching it off is refused anywhere in a git command, and
      // `git clean` itself is refused in any form except an explicit dry run.
      if (rest.some((t) => t.toLowerCase().includes('clean.requireforce'))) return true;
      const real = gitSubcommand(rest);
      if (real >= 0 && rest[real] === 'clean' && !gitCleanDryRun(rest.slice(real + 1))) return true;
      // Judge both the real subcommand and the first subcommand-looking word, so a global option's value that
      // looks like one (`git --namespace push reset --hard`, `git -C reset push -f`) hides neither.
      if (gitSubDenied(rest, real) || gitSubDenied(rest, rest.findIndex((t) => GIT_SUBS.has(t)))) return true;
    }
  }
  return false;
}

// PowerShell takes an en dash, em dash or horizontal bar as a parameter dash (`Remove-Item x -Recurse` written with
// U+2013), so they are read as `-` before any rule runs.
const asciiDashes = (c) => String(c ?? '').replace(/[\u2013\u2014\u2015]/g, '-');

// A command word is read by its name, whatever spelling starts it: a full or quoted path and an .exe/.cmd/.bat/.com
// suffix (`& "C:\Program Files\RedHat\Podman\podman.exe" volume rm x`, `docker.exe rm -f web`) become the bare
// name before any rule runs. A quoted token is rewritten only when it names an executable file or a guarded
// command, so a quoted argument such as "/dev/sda" or "DROP TABLE t" is left as written.
const GUARDED_NAMES = /^(?:podman(?:-remote|-compose)?|docker(?:-compose)?|git|rm|dd|del|erase|rd|rmdir|mkfs(?:\.\w+)?|diskpart|format|find|psql|dropdb|pg_ctl|patronictl|repmgr|prisma|npx|curl|wget|powershell|pwsh|cmd|bash|sh)$/i;
const EXE_SUFFIX = /\.(?:exe|cmd|bat|com)$/i;
function commandWords(s) {
  return s
    .replace(/(["'])([^"'\n]*)\1/g, (m, q, body) => {
      const name = body.replace(/^.*[\\/]/, '');
      if (!EXE_SUFFIX.test(name) && !(/[\\/]/.test(body) && GUARDED_NAMES.test(name))) return m;
      return name.replace(EXE_SUFFIX, '');
    })
    .replace(/(^|[\s&(;|])(?:[^\s"'|;&()]*[\\/])?([\w.-]+?)\.(?:exe|cmd|bat|com)(?=[\s;|&)]|$)/gi, '$1$2');
}
const normalise = (c) => commandWords(asciiDashes(c));

// A PowerShell splat recurses when the same line gives its hashtable a Recurse key, quoted or not, in the literal
// or later (`@{'Recurse'=$true}`, `$p.Recurse = $true`, `$p['Recurse'] = $true`, `$p.Add('Recurse', $true)`).
const SPLAT_RECURSE = /@\{[^}]*?["']?\brec\w*["']?\s*=|\$\w+(?:\.["']?rec\w*["']?|\[\s*["']rec\w*["']\s*\])\s*=|\.Add\(\s*["']rec\w*["']/i;

export function flagDenied(c) {
  const s = normalise(c);
  const splatRecurse = SPLAT_RECURSE.test(s);
  return s
    .split(SEGMENT_SPLIT)
    .some((seg) => segmentDenied(seg.replace(/^\s*(\$[\w:]+)\s*=(?!=)/, '$1 = ').trim().split(/\s+/).filter(Boolean).map(unquote), splatRecurse));
}

// A command longer than this is refused unread: no real command line needs it, and the time the rules take grows
// with the length of what they read.
export const CMD_MAX_LENGTH = 4096;
export const execDenied = (c) => {
  if (String(c ?? '').length > CMD_MAX_LENGTH) return true;
  const s = normalise(c);
  return CMD_DENY.some((re) => re.test(s)) || flagDenied(s);
};
