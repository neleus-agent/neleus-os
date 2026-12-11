/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The environment the integrated terminal (and every command run in it) starts with: the OS environment the
// user's own shell would have, never the app's secrets. The desktop loads the repository's .env into its own
// process.env (the audit key, database URLs, tokens), and a shell started with that environment would hand them
// to any command (`Get-ChildItem env:`). So the terminal gets the inherited environment minus every name the
// .env set and every name that looks like app configuration or a secret. Pure: no Electron, no fs.
'use strict';
const { parseEnv } = require('node:util');

// Names never passed to a terminal, wherever they came from.
const SECRET_NAME = /^NELEUS_|_KEY$|_TOKEN$|_SECRET$|PASSWORD|^DATABASE_URL$|^MIGRATION_DATABASE_URL$|^SENTRY_DSN$/i;

/** The variable names a .env text sets (empty for an unreadable text). */
function dotenvNames(text) {
  try { return Object.keys(parseEnv(String(text ?? ''))); } catch { return []; }
}

/**
 * The environment for a terminal: `env` minus every name in `dropNames` (the names the .env set) and every name
 * matching SECRET_NAME. Names in `keepNames` pass even so (the one or two settings a child needs from the app).
 * Windows names are case-insensitive, so every comparison is too.
 */
function terminalEnv(env, dropNames = [], keepNames = []) {
  const drop = new Set(dropNames.map((n) => String(n).toUpperCase()));
  const keep = new Set(keepNames.map((n) => String(n).toUpperCase()));
  const out = {};
  for (const [name, value] of Object.entries(env || {})) {
    if (value === undefined) continue;
    const up = name.toUpperCase();
    if (!keep.has(up) && (drop.has(up) || SECRET_NAME.test(name))) continue;
    out[name] = value;
  }
  return out;
}

module.exports = { terminalEnv, dotenvNames, SECRET_NAME };
