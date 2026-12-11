/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import path from 'node:path';
import * as Sentry from '@sentry/node';
import { extensionRoot } from '../extensions';

/** A file as its path inside the installation, since an absolute path names the operating system account. Outside it,
 *  the file name alone; for generated code, whose "file" quotes the path of what generated it, a fixed word. */
const reportedFile = (file = '') => {
  if (/^node:[\w/]+$/.test(file)) return file;
  if (!path.isAbsolute(file)) return '<generated>';
  const inside = path.relative(extensionRoot(), file);
  return path.isAbsolute(inside) || inside.startsWith('..') ? path.basename(file) : inside;
};

/**
 * One error as its kind and code positions. `stack` begins with the error text, and the library's parser takes any line
 * of that text with "at" in it for a position, so the text is cut off first, and reading stops at the first line that
 * is not a position. When the stack does not begin with the error's present text, no position is sent.
 */
function reportedError(err: Error): Sentry.Exception {
  const head = err.message ? `: ${err.message}\n    at ` : '\n    at ';
  const stack = String(err.stack ?? '');
  const at = stack.indexOf(head);
  const lines = at < 0 || stack.slice(0, at).includes('\n') ? [] : stack.slice(at + head.length - '    at '.length).split('\n');
  const end = lines.findIndex((line) => !line.startsWith('    at '));
  const positions = lines.slice(0, end < 0 ? undefined : end).join('\n');
  return {
    type: /^[\w$.]{1,80}$/.test(err.name) ? err.name : 'Error',
    stacktrace: {
      frames: Sentry.defaultStackParser(positions).map(({ filename, function: fn, lineno, colno, in_app }) =>
        ({ filename: reportedFile(filename), function: fn, lineno, colno, in_app })),
    },
  };
}

/**
 * What leaves the machine, built from the error and not from the library's event: the kind of the error and of its
 * causes, and their code positions. A field not named here is not sent. The error text stays out too, since a
 * database error quotes the values it was given; the API's own log has it. This never throws: the library would report
 * what it threw, unfiltered.
 */
export function reportedEvent(event: Sentry.ErrorEvent, hint: Sentry.EventHint): Sentry.ErrorEvent {
  const values: Sentry.Exception[] = [];
  try {
    for (let err = hint.originalException; err instanceof Error && values.length < 5; err = err.cause) values.unshift(reportedError(err));
  } catch { /* an error that cannot be read is reported with what was read of it */ }
  return {
    type: undefined,
    event_id: event.event_id,
    timestamp: event.timestamp,
    platform: event.platform,
    level: event.level,
    environment: event.environment,
    release: event.release,
    exception: { values: values.length ? values : [{ type: 'Error' }] },
  };
}

/**
 * Initialize error monitoring (only in production with DSN configured).
 * Compatible with Sentry, GlitchTip, or any Sentry-protocol-compatible service.
 * Set SENTRY_DSN to your monitoring service's DSN to enable.
 *
 * Errors only. The library's default integrations record every request (headers, cookies and body, a password or a
 * key among them), so none of them is loaded, and no trace is sent.
 */
export function initSentry() {
  if (process.env.NODE_ENV === 'production' && process.env.SENTRY_DSN) {
    Sentry.init({
      dsn: process.env.SENTRY_DSN,
      defaultIntegrations: false,
      // An unhandled rejection arrives here too, as Node raises it, and stops the API as it does without reporting.
      integrations: [Sentry.onUncaughtExceptionIntegration()],
      spotlight: false,
      skipOpenTelemetrySetup: true,
      tracesSampleRate: 0,
      beforeSendTransaction: () => null,
      beforeSend: reportedEvent,
    });
    console.log('[Monitor] Error tracking initialized');
  }
}

export { Sentry };
