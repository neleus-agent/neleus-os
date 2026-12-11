/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * SHA-256 of the INSTALLED rg/fd binaries the sovereign lane executes.
 *
 * tools/provision-sovereign-tools.mjs pins the release ARCHIVES it downloads; this pins the binary that
 * comes out of each one, so the runtime can verify what it is about to execute instead of trusting that
 * a file with the right name exists in .neleus-runtime/agent/bin (a directory anything on the box can
 * write). Minted with `node tools/provision-sovereign-tools.mjs --mint` from a fresh archive whose own
 * pin verified, and cross-checked against an install receipt. A version bump re-mints both.
 * A platform with no pin here is refused, never trusted.
 */
export const TOOL_BINARY_SHA256 = Object.freeze({
  // minted from rg 14.1.1 / fd v10.2.0 (archive pins verified, rg sidecar agreed); equal to the
  // install receipt's installedBinarySha256 and to the binaries on a provisioned Windows box.
  'win32-x64': Object.freeze({
    rg: 'f162b54de2adfc72d78adb1dbada2dedda111ae0a5e2f6e9500f4f909664c5d2',
    fd: 'c089c9ee1e412a111d65c917a95c757b4e192041f316a52535bfaa3e9e03429f',
  }),
  // minted from a Windows box with --mint --platform linux-x64 (rg 14.1.1 musl, fd v10.2.0 gnu):
  // the rg archive agreed with its publisher sidecar; fd publishes none, so its pin is our trust-on-first-verify
  // measurement, as on win32. Provisioning on a Linux host verifies both against these pins and refuses a mismatch.
  'linux-x64': Object.freeze({
    rg: 'f401154e2393f9002ac77e419f9ee5521c18f4f8cd3e32293972f493ba06fce7',
    fd: 'eea818be74986760a1436c72135041c6ac3d709eea268554a11356e71f066a8e',
  }),
});
