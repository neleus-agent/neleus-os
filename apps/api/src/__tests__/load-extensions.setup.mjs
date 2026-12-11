/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Integration suites run against an installation: whatever is installed beside core contributes. This set-up
// file runs after setup.ts (its database guards and pool size come first) and loads the installed extensions
// through vitest's own module graph: a native require cannot load a .ts entry, and would load a second copy of
// the core modules an extension registers into. It is .mjs, not .ts, because the API compiles as CommonJS and
// only an ES module may wait at the top level. Unit tests exercise core alone and load nothing here.
import { expect } from 'vitest';
import { loadExtensionsWith } from '../extensions/index.ts';

const IS_UNIT = (expect.getState().testPath ?? '').replace(/\\/g, '/').includes('/__tests__/unit/');
if (!IS_UNIT) await loadExtensionsWith((entry) => import(/* @vite-ignore */ entry));
