/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Node Routes — the inline working-doc body on the node write path (POST /api/nodes, PATCH /api/nodes/:id).
 *
 * THE DEFECT THIS REMOVES. `description` is a SUMMARY field: it lands in the CSV export column, in list
 * rows and in search results. A governed body pasted there is under no change control, carries no
 * check-in history and no content hash. In practice whole policy bodies end up in that
 * column, and CONTROLLED_DOCUMENT nodes end up with no working doc at all.
 *
 * Those are not lapses of discipline. They are ONE BAD AFFORDANCE applied many times: the create call
 * exposes `description`, while a working doc costs a separate checkout + check-in round trip. When the
 * wrong thing is one call and the right thing is three, the wrong thing wins. A friction differential
 * that large is a defect in the surface, not in the caller.
 *
 * THE ORDER MATTERS. First REMOVE the friction (`workingDocBody`), so the right thing is one call and
 * strictly easier than the wrong one. Only THEN gate the wrong one (`oversizedDescriptionRefusal`).
 * Gating first would block callers with no way through, and the threshold would be widened by whoever
 * got blocked — which is how a control becomes decorative.
 */

import { Request } from 'express';
import { extractAuditContext } from '../../services/auditService';
import { checkinWorkingDoc } from '../../services/nodeWorkingDocService';
import type { AuthUser } from './shared';

/**
 * A summary should fit a list row; beyond this, a description is a body wearing a summary's clothes.
 * Any external check that measures oversized descriptions must use this same number.
 */
export const MAX_DESCRIPTION = 1000;

/** A 400 payload, or null when the write may proceed. */
export interface WriteRefusal {
  error: string;
  message: string;
  reason: string;
}

/**
 * Validate the `workingDocBody` field itself.
 *
 * An empty/blank string is REFUSED rather than ignored. Ignoring it would be silent-skip — the caller
 * believes a body landed, nothing says otherwise, and the node has no governed body. A missing
 * input treated as "nothing to do" is the failure mode to avoid; make it loud.
 */
export function workingDocBodyRefusal(value: unknown): WriteRefusal | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.trim().length === 0) {
    return {
      error: 'Invalid workingDocBody',
      message:
        'workingDocBody must be a non-empty string (the markdown body of the governed working document). '
        + 'Omit the field entirely if there is no body to land.',
      reason: 'INVALID_WORKING_DOC_BODY',
    };
  }
  return null;
}

/**
 * Refuse a CONTROLLED_DOCUMENT write that puts a BODY in `description`, naming the field that takes it
 * instead. The scope is deliberately narrow:
 *
 *   • Only when `description` is being WRITTEN by THIS request. Descriptions already oversized are
 *     grandfathered until backfilled, so the gate can never brick a PATCH of an unrelated field — a gate
 *     that blocks work it did not cause gets disabled, not obeyed.
 *   • Only for CONTROLLED_DOCUMENT. A RECORD's description is not a governed body.
 *   • REGARDLESS of whether `workingDocBody` accompanies it: an oversized description is still wrong in
 *     the export column even when the body also has a governed home. The two are not alternatives.
 */
export function oversizedDescriptionRefusal(args: {
  /** The description as sent in THIS request; undefined when the request does not write one. */
  description: unknown;
  /** The record class the node will have AFTER this write. */
  recordClass: string | null | undefined;
}): WriteRefusal | null {
  const { description, recordClass } = args;
  if (recordClass !== 'CONTROLLED_DOCUMENT') return null;
  if (typeof description !== 'string' || description.length <= MAX_DESCRIPTION) return null;
  return {
    error: 'Description too long for a controlled document',
    message:
      `A controlled document's description is a summary (max ${MAX_DESCRIPTION} chars); this one is `
      + `${description.length}. \`description\` is the CSV export / list / search column — a body there is `
      + 'not under change control and has no check-in history. Send the body as `workingDocBody` on this '
      + 'same call (it lands in the governed working document with a hash-chained CHECKIN row) and leave a '
      + 'summary in `description`.',
    reason: 'DESCRIPTION_IS_A_BODY',
  };
}

/**
 * Land `workingDocBody` on a node that was just created or updated. Returns the resulting working doc.
 *
 * AUTHORIZATION. The body rides on the authorization ALREADY granted for this write: the caller cleared
 * `authorizeDomain` for this node's domain a moment ago (and on PATCH, the accountable-human gate against this very node id), and
 * `workingDocBody` is semantically the same content as `description` — merely stored in the governed
 * place. There is no second act to authorize, so this does NOT re-run authorizeDomain the way the
 * standalone /working-doc routes must; those are entered cold, with no prior decision to inherit.
 *
 * NOT ATOMIC with the node write, and not pretending to be: `createNode` already performs its insert, its
 * extension and its audit row as three separate statements, so there is no single transaction to join.
 * What matters is that failure is LOUD — the caller gets a 500 naming the node that now exists WITHOUT
 * its body, never a 2xx with the body quietly dropped.
 *
 * ORDER, on the UPDATE path: this runs BEFORE the node is modified. A PATCH carrying a workingDocBody is
 * typically a MIGRATION — body out of `description`, summary in — so landing the body second means a
 * failure has already replaced the body with its own summary. Loud, and still destructive. Body first, and
 * a failure leaves the node untouched. On CREATE the node must exist to hold a working doc, so the order
 * is forced; nothing is lost there, because the content is new.
 */
export async function landWorkingDocBody(
  req: Request,
  user: AuthUser,
  nodeId: string,
  body: string
) {
  return checkinWorkingDoc(nodeId, body, {
    human: { userId: user.userId, groupId: user.groupId, role: user.role },
    agentId: req.actingAgentId ?? null,
    context: extractAuditContext(req),
  });
}

/** The 500 payload for a node that landed but whose body did not — names the orphan explicitly. */
export function workingDocLandingFailure(node: { id: string; omnitrexId?: string }, err: unknown) {
  return {
    error: 'Node written, working document NOT written',
    message:
      `Node ${node.omnitrexId ?? node.id} exists, but its workingDocBody failed to check in: `
      + `${err instanceof Error ? err.message : String(err)}. The body has NO governed home. Retry with `
      + `POST /api/nodes/${node.id}/working-doc/checkin, or archive the node and start again.`,
    nodeId: node.id,
    reason: 'WORKING_DOC_CHECKIN_FAILED',
  };
}
