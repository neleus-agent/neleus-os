/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// The bulk-upload loop, kept pure so a guard can drive it without a DOM.
//
// One file per call, in order, over the same governed route a single upload uses: every file gets the
// route's own checks (domain write, hash at ingest, chain row), and a refusal is reported for THAT file
// and the loop carries on. Nothing is batched server-side, so nothing can half-land silently.

export const UPLOAD_MAX_BYTES = 25 * 1024 * 1024; // the API's per-file cap (ATTACHMENT_MAX_BYTES)

/**
 * items: [{ name, size, send: () => Promise<{ ok, error?, attachment? }> }]
 * onUpdate(rows): called with a fresh copy of the per-file rows after every change.
 * Returns the final rows: { name, status: 'queued'|'uploading'|'done'|'refused', detail }.
 */
export async function uploadEach(items, onUpdate = () => {}) {
  const rows = items.map((it) => ({ name: it.name, status: 'queued', detail: '' }));
  const emit = () => onUpdate(rows.map((r) => ({ ...r })));
  emit();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.size > UPLOAD_MAX_BYTES) {
      rows[i] = { ...rows[i], status: 'refused', detail: `Over the ${UPLOAD_MAX_BYTES / 1024 / 1024} MB per-file limit (${(it.size / 1024 / 1024).toFixed(1)} MB)` };
      emit();
      continue;
    }
    rows[i] = { ...rows[i], status: 'uploading' };
    emit();
    let r;
    try { r = await it.send(); } catch (e) { r = { ok: false, error: (e && e.message) || String(e) }; }
    rows[i] = r && r.ok
      ? { ...rows[i], status: 'done', detail: ((r.attachment && (r.attachment.sha256 || r.attachment.contentSha256)) || '').slice(0, 12) }
      : { ...rows[i], status: 'refused', detail: (r && r.error) || 'upload refused' };
    emit();
  }
  return rows;
}

// ── The batch outlives the component that started it ──────────────────────────
// The Attachments accordion unmounts its body when collapsed. Held in component state, a running batch
// would lose its progress, the reopened section would look idle, and a second pick could start over the first.
// The rows live here instead, per node, for as long as the window does.

const batches = new Map(); // nodeId -> rows
const listeners = new Set();

export const batchFor = (nodeId) => batches.get(nodeId) || null;

export function setBatch(nodeId, rows) {
  if (rows) batches.set(nodeId, rows); else batches.delete(nodeId);
  for (const fn of listeners) fn(nodeId);
}

export function subscribeBatches(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const isRunning = (rows) => !!rows && rows.some((r) => r.status === 'queued' || r.status === 'uploading');

/** The one-line status a screen reader hears: progress while running, the outcome after. */
export function batchSummary(rows) {
  if (!rows || !rows.length) return '';
  const done = rows.filter((r) => r.status === 'done').length;
  const refused = rows.filter((r) => r.status === 'refused').length;
  if (isRunning(rows)) return `Uploading ${Math.min(done + refused + 1, rows.length)} of ${rows.length}`;
  return refused ? `${done} attached, ${refused} refused` : `${done} attached`;
}
