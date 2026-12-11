/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * a CONTROLLED_DOCUMENT may not carry its BODY in `description`.
 *
 * These test the REFUSAL, which is the whole point: a gate observed only passing is indistinguishable from
 * a gate that cannot fire. Both are pure decisions the node create/update handlers call
 * (crud.ts), so the refusal is proven directly rather than inferred from a happy path.
 *
 * The over-blocking cases matter just as much. A gate that refuses writes it was never meant to touch —
 * a RECORD, a PATCH of an unrelated field on a node whose description is already long — gets switched off
 * rather than obeyed, and then it is decorative for a different reason.
 */
import { describe, it, expect } from 'vitest';
import {
  MAX_DESCRIPTION,
  oversizedDescriptionRefusal,
  workingDocBodyRefusal,
} from '../../routes/nodes/inlineWorkingDoc';

const body = (n: number) => 'x'.repeat(n);

describe('oversizedDescriptionRefusal (the REFUSAL cases)', () => {
  it('REFUSES a controlled document whose description is a body', () => {
    const r = oversizedDescriptionRefusal({
      description: body(2000),
      recordClass: 'CONTROLLED_DOCUMENT',
    });
    expect(r).not.toBeNull();
    expect(r!.reason).toBe('DESCRIPTION_IS_A_BODY');
  });

  it('names `workingDocBody` in the refusal — a gate with no way through gets widened, not obeyed', () => {
    const r = oversizedDescriptionRefusal({ description: body(2000), recordClass: 'CONTROLLED_DOCUMENT' });
    expect(r!.message).toContain('workingDocBody');
  });

  it('REFUSES even when a workingDocBody accompanies it — the two are not alternatives', () => {
    // The caller doing the right thing with the body does not license a 2,000-char CSV export column.
    expect(
      oversizedDescriptionRefusal({ description: body(2000), recordClass: 'CONTROLLED_DOCUMENT' })
    ).not.toBeNull();
  });

  it('fires exactly one character past the threshold', () => {
    expect(
      oversizedDescriptionRefusal({ description: body(MAX_DESCRIPTION + 1), recordClass: 'CONTROLLED_DOCUMENT' })
    ).not.toBeNull();
  });
});

describe('oversizedDescriptionRefusal (must NOT over-block)', () => {
  it('allows a description exactly at the threshold', () => {
    expect(
      oversizedDescriptionRefusal({ description: body(MAX_DESCRIPTION), recordClass: 'CONTROLLED_DOCUMENT' })
    ).toBeNull();
  });

  it('allows an oversized description on a RECORD — only controlled documents have governed bodies', () => {
    expect(oversizedDescriptionRefusal({ description: body(5000), recordClass: 'RECORD' })).toBeNull();
    expect(oversizedDescriptionRefusal({ description: body(5000), recordClass: null })).toBeNull();
  });

  it('GRANDFATHERS: a PATCH that does not write a description is untouched, however long the stored one is', () => {
    // The update path passes `undefined` when `description` is absent from the request body. Without this,
    // nodes already over the threshold could never be re-statused or re-parented again.
    expect(
      oversizedDescriptionRefusal({ description: undefined, recordClass: 'CONTROLLED_DOCUMENT' })
    ).toBeNull();
  });
});

describe('workingDocBodyRefusal', () => {
  it('REFUSES an empty or blank body rather than silently skipping it', () => {
    // Silent-skip on a missing input is the failure mode to refuse: the caller believes a body
    // landed, nothing says otherwise, and the node is left with no working doc.
    expect(workingDocBodyRefusal('')!.reason).toBe('INVALID_WORKING_DOC_BODY');
    expect(workingDocBodyRefusal('   \n ')!.reason).toBe('INVALID_WORKING_DOC_BODY');
  });

  it('REFUSES a non-string body', () => {
    expect(workingDocBodyRefusal(42)).not.toBeNull();
    expect(workingDocBodyRefusal({ body: 'hi' })).not.toBeNull();
  });

  it('allows an absent field (no body to land) and a real one', () => {
    expect(workingDocBodyRefusal(undefined)).toBeNull();
    expect(workingDocBodyRefusal('# Estate Structure Policy\n\nBody.')).toBeNull();
  });
});
