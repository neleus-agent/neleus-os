<!--
Copyright (c) 2026 Omnitrex
SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
-->
# packages/shared: code every surface runs from one copy

The modules here hold the rules more than one surface must apply the same way: the module verifier, the
analytics-read catalogue, the vault id pattern, the command denylist, the licence check and so on. They are
written for Node as it is, with no build step, and they have three kinds of consumer:

| Consumer | How it loads a shared module |
| --- | --- |
| the brain, setup and the tools (native ESM) | `import` by relative path |
| the desktop main process and preload (native CommonJS) | `require` by relative path |
| the core connectors (`catalogue/connectors/<name>`, an ESM bundle built by tsup) | `import` by relative path, kept **unbundled** |

## The consumer contract for connectors

A connector's build never copies a shared module into its `dist/`. Each core connector's `tsup.config.ts`
carries the plugin `keep-packages-shared-external`: an import that resolves into `packages/shared/` stays an
`import` in `dist/index.js`, rewritten relative to `dist/`, and Node loads the shared file itself at runtime.
Two reasons:

- **One copy.** A bundled copy of the module verifier or the read catalogue freezes last build's rules inside
  the connector. The verifier must be one code path for every surface, so it is never copied.
- **CommonJS stays CommonJS.** `module-verify.cjs` is CommonJS on purpose (the desktop main process and
  preload `require` it). Inlined into an ESM bundle, esbuild turns its `require('node:crypto')` into a shim
  that throws `Dynamic require of "crypto" is not supported` at start. Loaded natively, Node's ESM to CommonJS
  interop handles it, as it does for the brain.

What a module a connector imports may use: Node builtins and other modules in this folder, nothing from a
package's `node_modules` (a connector's own dependencies are not on the shared module's resolution path).
ESM or CommonJS are both fine, because the module is loaded natively.

Modules a connector imports today, each marked in its header with a `Connector import:` line:

- `vault-id.mjs` (analytics-read, grc-write)
- `analytics-read-catalogue.mjs` (analytics-read)
- `module-verify.cjs` (through the catalogue)
- `sidecar-gate.mjs` (analytics-read, grc-write, llm), and `sidecar-proof.cjs` and `harden-secret-file.cjs` through it
- `brain-loopback.cjs` (delegate: the brain proves it holds the gate token before the delegate call is sent)
- `model-listener-owner.mjs` (llm: a loopback model server must run as the current OS user)

Adding a connector import of another module here: give it the same header line and check the rule above.

## How the rule is enforced

- `npm run check` step `connector-dists` (`tools/selfcheck/connector-dists.mjs`) fails when a built connector
  inlines a `packages/shared` module, imports one by a path that does not resolve from `dist/`, or calls
  esbuild's `__require(...)` shim.
- Setup (`tools/setup/connector-smoke.mjs`, also under `npm run setup -- --check`) starts every core connector
  the way the runtime does and requires its tools, and rebuilds a connector whose sources changed since its
  `dist/.build-stamp`.
- The brain (`apps/brain/runtime-connector-health.mjs`) starts every server the runtime declares, at brain start,
  at each gateway boot and again for the down ones on each turn, and names a failure in `/api/health`, the chat
  and the audit chain. Both it and setup use `mcp-stdio-probe.mjs` here, the one stdio probe: it lives in this
  folder because `tools/` does not ship in the packaged desktop build.

## Known constraint

A connector runs from inside an installed tree, where `packages/shared` sits beside it (the export ships both).
A connector published on its own later (an `@neleus/` package) cannot reach this folder and would need its own
packaging of the shared modules it imports. That is not solved here.
