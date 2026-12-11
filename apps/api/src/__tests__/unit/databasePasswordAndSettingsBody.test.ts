/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Low-severity hardening: the .env.example database password is refused at boot, and the body merged into a
 * tenant's settings is a bounded plain object.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/prismaFactory', () => ({ createPrismaClient: () => ({}) }));

import { databasePasswordProblems } from '../../config/secretPosture';
import { groupSettingsBodyProblem } from '../../routes/groups';

describe('databasePasswordProblems', () => {
  it('REFUSAL: the .env.example placeholder password', () => {
    expect(databasePasswordProblems({ DATABASE_URL: 'postgresql://neleus_app:password@localhost:5433/neleus_grc' })).toHaveLength(1);
  });
  it('CONTROL: a generated password, and no DATABASE_URL at all', () => {
    expect(databasePasswordProblems({ DATABASE_URL: 'postgresql://neleus_app:Zq8xV1nP0aLr@localhost:5433/neleus_grc' })).toEqual([]);
    expect(databasePasswordProblems({})).toEqual([]);
  });
});

describe('groupSettingsBodyProblem', () => {
  it('REFUSAL: non-objects, arrays, prototype keys, too many keys, oversize', () => {
    expect(groupSettingsBodyProblem(null)).not.toBeNull();
    expect(groupSettingsBodyProblem([1])).not.toBeNull();
    expect(groupSettingsBodyProblem(JSON.parse('{"__proto__": {"x": 1}}'))).not.toBeNull();
    expect(groupSettingsBodyProblem({ constructor: 1 })).toBeNull(); // a plain name, harmless as an own JSON key
    expect(groupSettingsBodyProblem(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, 1])))).not.toBeNull();
    expect(groupSettingsBodyProblem({ big: 'x'.repeat(17 * 1024) })).not.toBeNull();
  });
  it('CONTROL: a small settings object passes', () => {
    expect(groupSettingsBodyProblem({ theme: 'dark', locale: 'nl-NL' })).toBeNull();
  });
});
