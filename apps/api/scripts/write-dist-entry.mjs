/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// After tsc: the build mirrors the folder that holds apps/ (so installed extensions compile into the same tree),
// which puts the server at dist/apps/api/src/server.js. dist/server.js stays the one entry point.
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dist = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const SOURCE = 'apps/api/src/server'; // the source file the compiled entry mirrors under dist/
writeFileSync(path.join(dist, 'server.js'), `module.exports = require(${JSON.stringify(`./${SOURCE}`)});\n`);
