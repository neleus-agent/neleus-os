/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Domain events: what the core announces when a record, a link or a user changes.
 *
 * The core emits and forgets. It does not know who listens: an installed extension subscribes with
 * onDomainEvent (outbound delivery, notifications, anything else) and the core carries no code for it.
 * With no subscriber an event is a no-op.
 *
 * A handler must never throw into the write path that emitted the event, so each one runs guarded.
 */
export type DomainEventHandler = (groupId: string, event: string, payload: Record<string, unknown>) => void;

const handlers: DomainEventHandler[] = [];

/** Subscribe to every domain event. Returns the unsubscribe function. */
export function onDomainEvent(handler: DomainEventHandler): () => void {
  handlers.push(handler);
  return () => {
    const i = handlers.indexOf(handler);
    if (i >= 0) handlers.splice(i, 1);
  };
}

/** Announce an event. Fire-and-forget: never awaited, never fails the caller. */
export function dispatchEvent(groupId: string, event: string, payload: Record<string, unknown>): void {
  for (const handler of [...handlers]) {
    try {
      handler(groupId, event, payload);
    } catch (err) {
      console.error(`[domain-events] a subscriber failed on ${event}:`, (err as Error)?.message ?? err);
    }
  }
}
