/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
// subturn-actx.mjs: the per-call acting context for every in-process vault tool.
// Kept apart from server.mjs so the analytics-read tools share it and a hermetic
// guard can drive it without booting the brain.
//
// `getActx` returns the TURN's acting context, { humanToken?, actingAgent? },
// spread into every vault call so the app session's tenant and the @-direct persona reach the
// sidecar's wall per-call instead of being frozen at process scope.
// A delegated sub-turn's vault call acts as ITS OWN agent at the sidecar, never the turn's main agent. The
// broker recorded which subagent made the call against its tool_use_id; the harness that runs the turn hands
// the same id to the tool handler as `extra.toolUseId` (each harness adapter reads it from wherever its own
// transport carries it). Main-thread calls find no entry and keep the turn's context.
import { takeSubTurnActor } from './broker.mjs';

export const actxFor = (getActx, extra) => {
  const base = typeof getActx === 'function' ? getActx() : {};
  const id = extra?.toolUseId;
  // Without the id the caller cannot be told from the main agent, so it is refused, never defaulted.
  if (!id) throw new Error('vault call without a toolUseId: sub-turn identity cannot be checked; refusing to act as the main agent');
  const who = takeSubTurnActor(id);
  // An id the broker never saw is refused, never defaulted to the main agent.
  if (!who) throw new Error(`vault call ${id} was not seen by the broker; refusing to act as the main agent`);
  return who === 'main' ? base : { ...base, actingAgent: who };
};
