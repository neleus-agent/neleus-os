/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 * Written for Neleus; not part of upstream OpenClaw.
 */
/**
 * NELEUS — fail-closed boot invariant: a boot without the deny wall must not start.
 *
 * The Neleus default-deny policy is a before_tool_call hook, installed from core by
 * neleus-boot-register.ts. This module asserts that the hook is registered on the live
 * global hook runner. If it is absent, the runtime refuses to run: it throws
 * (library-safe) or exits non-zero (process entrypoint).
 *
 * Wiring: plugins/loader.ts activatePluginRegistry() calls
 * assertBeforeToolCallHookInstalled() as the next statement after
 * initializeGlobalHookRunner(...), so every activation, the gateway's startup load
 * included, is checked before the first tool call is accepted.
 */
import { getGlobalHookRunner } from "./plugins/hook-runner-global.js";

export class NeleusFailClosedBootError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NeleusFailClosedBootError";
  }
}

const GUARD_MESSAGE =
  "NELEUS fail-closed boot guard: no before_tool_call hook is registered on the " +
  "global hook runner, so the NELEUS deny policy is not in force. Refusing to start.";

/** True iff the live global hook runner actually carries a before_tool_call hook. */
export function isBeforeToolCallHookInstalled(): boolean {
  return getGlobalHookRunner()?.hasHooks("before_tool_call") === true;
}

/**
 * Library-safe guard: throws NeleusFailClosedBootError when the deny hook is
 * absent. Returns void when present (boot may proceed).
 */
export function assertBeforeToolCallHookInstalled(): void {
  if (!isBeforeToolCallHookInstalled()) {
    throw new NeleusFailClosedBootError(GUARD_MESSAGE);
  }
}

/**
 * Process-entrypoint guard: logs and exits non-zero when the deny hook is absent,
 * instead of throwing. Injectable exit/log for testability. Returns void (and lets
 * boot continue) when the hook is present.
 */
export function enforceBeforeToolCallHookOrExit(
  deps: {
    exit?: (code: number) => never;
    error?: (message: string) => void;
  } = {},
): void {
  const exit = deps.exit ?? ((code: number) => process.exit(code));
  const error = deps.error ?? ((message: string) => console.error(message));
  if (!isBeforeToolCallHookInstalled()) {
    error(GUARD_MESSAGE);
    exit(1);
  }
}
