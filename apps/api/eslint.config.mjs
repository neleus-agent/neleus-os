/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  // `prisma/_*.ts` is the gitignored scratch pattern. eslint 9 does NOT read .gitignore, so
  // without this line those files would be linted locally but be absent on a CI runner, and a
  // baseline minted from a local tree would pin file/rule pairs CI can never find.
  // The ratchet must measure what CI measures.
  { ignores: ['dist/**', 'node_modules/**', 'coverage/**', '*.js', 'prisma/_*.ts'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      // pre-existing `any`s — re-enable once they are typed
      '@typescript-eslint/no-explicit-any': 'off',
      // `declare global { namespace Express { ... } }` is the standard Express augmentation pattern
      '@typescript-eslint/no-namespace': ['error', { allowDeclarations: true }],
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    // Plain Node ESM helper scripts (api/scripts/*.mjs) are linted by js.configs.recommended, which
    // declares no environment — so every `process`/`console` would read as no-undef, a config gap,
    // not code debt. One of the affected files is the port guard (assert-port-free.mjs), i.e.
    // load-bearing. Declared explicitly rather than via the
    // `globals` package, which is not a dependency here and would be a new one to vet.
    files: ['**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        Buffer: 'readonly',
        URL: 'readonly',
        fetch: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
      },
    },
  },
  {
    // Routes must not raw-enumerate nodes/users without gating the private floor.
    files: ['src/routes/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "CallExpression[callee.property.name='findMany'][callee.object.property.name=/^(node|user)$/]",
          message:
            'Node/User enumeration in a route must gate the private floor: use listNodesForRequester / filterPrivateFloorMembers, or add an eslint-disable-next-line with a justification that this query cannot enumerate the Personal cell.',
        },
      ],
    },
  },
);
