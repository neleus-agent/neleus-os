/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { defineConfig } from 'vitest/config';
import { repoRoot } from '../../packages/repo-root/index.mjs';

// The installed extensions the module verifier lets load (packages/shared/module-verify.cjs): a refused folder
// brings no test and no test set-up, since both run its code.
const extensionRoot = repoRoot();
const moduleVerify = createRequire(import.meta.url)('../../packages/shared/module-verify.cjs');
const extensionDirs: string[] = moduleVerify.loadableExtensions(extensionRoot).map((x: { kind: string; name: string }) => `${x.kind}/${x.name}`);

// An installed extension may bring a test set-up of its own (<kind>/<name>/api/test-setup.ts); it runs after the
// core's, in every test file. With nothing installed the list is empty.
const extensionSetups = extensionDirs.map((d) => path.join(extensionRoot, ...d.split('/'), 'api', 'test-setup.ts')).filter((p) => fs.existsSync(p));

export default defineConfig({
  test: {
    // The core's tests, and the tests of whatever is installed beside it.
    include: ['src/**/*.test.ts', ...extensionDirs.map((d) => `../../${d}/api/**/*.test.ts`)],
    globalSetup: ['src/__tests__/globalSetup.ts'],
    testTimeout: 30000,
    setupFiles: ['src/__tests__/setup.ts', 'src/__tests__/load-extensions.setup.mjs', ...extensionSetups],
    coverage: {
      provider: 'v8',
      // Scoped to the security/critical-path modules under UNIT test (this run is
      // the unit subset — no DB). encryptedStorage is
      // exercised by the integration suite, not unit tests, so it lives in the
      // integration-coverage scope, not here. Widen as more critical-path units
      // land.
      include: [
        'src/services/encryptionService.ts',
        'src/services/encryption/**/*.ts',
        'src/services/fieldVisibility.ts',
        'src/utils/jwt.ts',
        'src/utils/password.ts',
        'src/utils/apiResponse.ts',
        'src/validators/authValidator.ts',
      ],
      thresholds: {
        statements: 80,
        functions: 85,
        lines: 80,
        branches: 75,
      },
    },
  },
});
