/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Notifications as an optional capability between extensions.
 *
 * One extension may PROVIDE notifications; others USE them when it is installed and do without when it is not. Neither imports the other: the provider registers here, a user asks
 * here and gets null when no provider is installed. The same holds the other way round for scheduled sends: the
 * extension that produced a scheduled notification registers how to dispatch it, by its source name, and the
 * provider's dispatcher asks here.
 *
 * The core knows no notification schema: the shapes below are what crosses between extensions, typed loosely on
 * purpose (each side keeps its own precise types).
 */

export interface CreatedNotification {
  notificationId: string;
  emailDeliveryId: string | null;
}

export interface NotificationProvider {
  /** Write a notification for one recipient; `db` may be a transaction client. */
  createNotification(input: Record<string, unknown>, db?: unknown): Promise<CreatedNotification>;
  /** Try to deliver one pending e-mail now; failures stay on the row for the retry pass. */
  attemptEmailDelivery(emailDeliveryId: string): Promise<unknown>;
  /** Record the outcome of one scheduled send; `extraWrites` joins the same transaction (its `tx` is the provider's
   *  transaction client). */
  recordScheduledDispatch(task: never, result: { status: string; output?: string }, extraWrites?: (tx: any) => Promise<void>): Promise<unknown>;
  /** The scheduled-task kind and owner a producer stamps on the sends it schedules. */
  taskKind: string;
  taskOwner: string;
}

let provider: NotificationProvider | null = null;

export function registerNotificationProvider(p: NotificationProvider): void {
  if (provider && provider !== p) throw new Error('two extensions register a notification provider');
  provider = p;
}

/** The installed provider, or null when no extension provides notifications. */
export function notificationProvider(): NotificationProvider | null {
  return provider;
}

export interface ScheduledDispatcher {
  /** The module that must be enabled for the tenant before a send is dispatched (absent: no module gate). */
  moduleCode?: string;
  /** Human-readable module name for the skip reason. */
  moduleName?: string;
  dispatch(task: never): Promise<unknown>;
}

const dispatchers = new Map<string, ScheduledDispatcher>();

/** Register how sends scheduled with `payload.source === source` are dispatched. */
export function registerScheduledDispatcher(source: string, d: ScheduledDispatcher): void {
  if (dispatchers.has(source) && dispatchers.get(source) !== d) throw new Error(`two extensions dispatch scheduled source "${source}"`);
  dispatchers.set(source, d);
}

/** The dispatcher for a source, or undefined when the extension that produced it is not installed. */
export function scheduledDispatcher(source: string): ScheduledDispatcher | undefined {
  return dispatchers.get(source);
}

/** Tests only: forget every registration. */
export function resetNotificationCapabilityForTest(): void {
  provider = null;
  dispatchers.clear();
}
