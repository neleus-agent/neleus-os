/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 * Written for Neleus; not part of upstream OpenClaw.
 */
// pnpm install hook: keep the dependency tree 100% permissive.
//
// lightningcss (MPL-2.0, weak copyleft) is declared as a hard `dependencies`
// entry of vite@8 (rolldown-vite), but vite only loads it when the CSS pipeline
// is explicitly switched to it via `css.transformer` / `build.cssMinify:
// 'lightningcss'`. No Vite config this tree builds with selects it,
// so Vite uses its default esbuild-based CSS minifier and lightningcss is
// installed-but-unused. Strip it from vite's manifest so it is never fetched,
// removing the only non-permissive package from the tree with no behavior change.
function readPackage(pkg) {
  if (pkg.name === "vite" && pkg.dependencies && pkg.dependencies.lightningcss) {
    delete pkg.dependencies.lightningcss;
  }
  return pkg;
}

module.exports = {
  hooks: {
    readPackage,
  },
};
