<!--
Copyright (c) 2026 Omnitrex
SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
-->
# mcp-grc-write

Built with `npm run build` (tsup) into `dist/index.js`, which the brain's runtime starts over stdio.
`npm test` starts the built `dist/index.js` the way the runtime does and requires its tools
(`tools/setup/connector-smoke.mjs`), then checks that `grc_create_node` refuses a human-owned terminal status
(`test/create-status.test.mjs`), so build first.

**Known constraint.** The build keeps every import from `packages/shared` unbundled (see
`packages/shared/README.md`), so `dist/index.js` loads those modules from the tree at runtime. The connector
runs only from inside an installed tree. Publishing it on its own (an `@neleus/` package) would need its own
packaging of those shared modules first.
