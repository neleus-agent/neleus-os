/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "esbuild";
import { defineConfig } from "tsup";

// packages/shared is never bundled into a connector (the contract is in packages/shared/README.md).
// Every import that resolves into it stays an external import, rewritten relative to dist/, so Node loads the ONE
// shared copy at runtime (the module verifier included) and a .cjs module is never wrapped in an ESM bundle.
// The package.json dependencies (@modelcontextprotocol/sdk, zod) are not bundled either: tsup keeps them external
// by default, so they load from this connector's own node_modules at runtime (setup installs it). All four core
// connectors carry this same plugin, and the `connector-dists` step of `npm run check` fails a dist that inlines
// shared code.
const SHARED = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../packages/shared") + path.sep;
const keepSharedExternal: Plugin = {
  name: "keep-packages-shared-external",
  setup(build) {
    build.onResolve({ filter: /^\.\.?\// }, (args) => {
      const abs = path.resolve(args.resolveDir, args.path);
      if (!abs.toLowerCase().startsWith(SHARED.toLowerCase())) return undefined;
      const outDir = path.resolve(build.initialOptions.outdir ?? "dist");
      return { path: path.relative(outDir, abs).split(path.sep).join("/"), external: true };
    });
  },
};

export default defineConfig({
  // index = the MCP stdio server (bin). sovereignty = the driving-model gate, published as its own entry
  // so the brain (and the runtime) can import the predicates WITHOUT importing —
  // and thereby starting — the server. One source of truth, two consumers, no fork.
  entry: ["src/index.ts", "src/sovereignty.ts"],
  format: ["esm"],
  target: "node20",
  outDir: "dist",
  clean: true,
  dts: true,
  sourcemap: true,
  splitting: false,
  banner: {
    js: "#!/usr/bin/env node",
  },
  esbuildPlugins: [keepSharedExternal],
});
