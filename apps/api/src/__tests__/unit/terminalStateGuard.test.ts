/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * a GENERIC server-side terminal-state guard: an agent-context write may not move ANY node
 * OUT of a human-owned terminal state (CLOSED / RISK_ACCEPTED). This tests the pure decision the node PATCH
 * handler calls (crud.ts), so the REFUSAL is proven directly, not just the happy path.
 */
import { describe, it, expect } from 'vitest';
import { agentFlipLeavesTerminalState, isHumanTerminalStatus, HUMAN_TERMINAL_STATUSES } from '../../services/node/statusConstants';

describe('terminal-state guard', () => {
  describe('isHumanTerminalStatus', () => {
    it('recognises the two human-owned terminal states', () => {
      expect(isHumanTerminalStatus('CLOSED')).toBe(true);
      expect(isHumanTerminalStatus('RISK_ACCEPTED')).toBe(true);
    });
    it('treats every other state (incl. REMEDIATED) as non-terminal', () => {
      for (const s of ['OPEN', 'IN_PROGRESS', 'REMEDIATED', 'PROPOSED', '', 'closed']) {
        expect(isHumanTerminalStatus(s)).toBe(false);
      }
      expect(isHumanTerminalStatus(null)).toBe(false);
      expect(isHumanTerminalStatus(undefined)).toBe(false);
    });
    it('the canonical set is exactly CLOSED + RISK_ACCEPTED + DELETED (the tombstone)', () => {
      expect([...HUMAN_TERMINAL_STATUSES]).toEqual(['CLOSED', 'RISK_ACCEPTED', 'DELETED']);
    });
  });

  describe('agentFlipLeavesTerminalState (the REFUSAL cases)', () => {
    it('REFUSES leaving CLOSED', () => {
      expect(agentFlipLeavesTerminalState({ currentStatus: 'CLOSED', newStatus: 'OPEN' })).toBe(true);
    });
    it('REFUSES leaving RISK_ACCEPTED', () => {
      expect(agentFlipLeavesTerminalState({ currentStatus: 'RISK_ACCEPTED', newStatus: 'IN_PROGRESS' })).toBe(true);
    });
    it('REFUSES leaving the DELETED tombstone (its bytes are gone)', () => {
      expect(agentFlipLeavesTerminalState({ currentStatus: 'DELETED', newStatus: 'ARCHIVED' })).toBe(true);
    });
  });

  describe('agentFlipLeavesTerminalState (the ALLOWED cases — must not over-block)', () => {
    it('allows an idempotent same-status write on a terminal node', () => {
      expect(agentFlipLeavesTerminalState({ currentStatus: 'CLOSED', newStatus: 'CLOSED' })).toBe(false);
    });
    it('allows moving INTO a terminal state', () => {
      expect(agentFlipLeavesTerminalState({ currentStatus: 'IN_PROGRESS', newStatus: 'CLOSED' })).toBe(false);
    });
    it('allows a non-terminal → non-terminal flip (the legitimate grc-write lane)', () => {
      expect(agentFlipLeavesTerminalState({ currentStatus: 'OPEN', newStatus: 'IN_PROGRESS' })).toBe(false);
    });
    it('allows a write that does not touch status (newStatus null/undefined)', () => {
      expect(agentFlipLeavesTerminalState({ currentStatus: 'CLOSED', newStatus: null })).toBe(false);
      expect(agentFlipLeavesTerminalState({ currentStatus: 'CLOSED', newStatus: undefined })).toBe(false);
    });
    it('does nothing when the node is not in a human-terminal state', () => {
      expect(agentFlipLeavesTerminalState({ currentStatus: 'REMEDIATED', newStatus: 'OPEN' })).toBe(false);
      expect(agentFlipLeavesTerminalState({ currentStatus: null, newStatus: 'OPEN' })).toBe(false);
    });
  });
});
