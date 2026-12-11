/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// Stat-before-read size cap for the readImage IPC handlers — the PURE decision logic.
// No fs, no Electron: just (size, cap) → allow (null) | structured refusal, so a unit test
// can exercise it directly. Refusals return the {…}|{error} shape the renderer already knows
// — a thrown Error cannot carry size/cap across ipcMain.handle (only its message survives).
'use strict';

const DEFAULT_IMG_CAP_MB = 15;

// Effective cap in BYTES. Override via NELEUS_IMG_CAP_MB (positive number of MB); absent/junk → default.
function imageCapBytes(env = process.env) {
  const raw = env && env.NELEUS_IMG_CAP_MB;
  const mb = Number(raw);
  const eff = raw != null && String(raw).trim() !== '' && Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_IMG_CAP_MB;
  return Math.floor(eff * 1024 * 1024);
}

// size ≤ cap → null (the read may proceed); anything else (over-cap OR a non-finite size) → structured
// refusal — fail-closed, the caller must NOT read the file.
function checkImageCap(size, cap) {
  if (Number.isFinite(size) && size <= cap) return null;
  return { error: 'too-large', size, cap };
}

module.exports = { DEFAULT_IMG_CAP_MB, imageCapBytes, checkImageCap };
