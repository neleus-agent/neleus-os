/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
import { Request, Response, NextFunction } from 'express';

/**
 * AI context fields extracted from request headers.
 * MCP servers send these headers on write operations to enable AI audit trails.
 */
export interface AiContext {
  aiGenerated: boolean;
  aiModel?: string;
  aiSessionId?: string;
}

// Extend Express Request to include AI context
declare global {
  namespace Express {
    interface Request {
      aiContext?: AiContext;
    }
  }
}

/**
 * Middleware that extracts AI provenance headers from incoming requests.
 *
 * Headers:
 *   X-AI-Generated: "true" — marks the action as AI-initiated
 *   X-AI-Model: string     — model identifier (e.g. "claude-opus-4-6")
 *   X-AI-Session-Id: string — session/conversation ID for traceability
 *
 * The extracted context is attached to `req.aiContext` for use in services.
 */
export function extractAiContext(
  req: Request,
  _res: Response,
  next: NextFunction
): void {
  // Case-insensitive, and '1' counts: 'TRUE' must not record an agent's write as a human's.
  const aiGenerated = ['true', '1'].includes(String(req.headers['x-ai-generated'] ?? '').trim().toLowerCase());

  if (aiGenerated) {
    req.aiContext = {
      aiGenerated: true,
      aiModel: (req.headers['x-ai-model'] as string) || undefined,
      aiSessionId: (req.headers['x-ai-session-id'] as string) || undefined,
    };
  }

  next();
}

/**
 * The provenance every consumer must read. `req.aiContext` alone is a SELF-DECLARATION:
 * omitting the X-AI-* headers records a machine write as human-direct. Machine-ness is therefore
 * DERIVED server-side from what the server itself observed — the request authenticated with an API key
 * (`req.apiKey`, machine lane by construction) or the two-lock gate stamped an acting agent
 * (`req.actingAgentId`). The headers may only ADD detail (model, session); they can never remove the
 * fact that the caller is a machine. Runs at consume time, not middleware time, because
 * `extractAiContext` is mounted before authentication and cannot see `req.apiKey`.
 */
export function effectiveAiContext(req: Request): AiContext {
  const machine = Boolean((req as Request & { apiKey?: unknown }).apiKey) || Boolean(req.actingAgentId);
  if (!machine) return req.aiContext ?? { aiGenerated: false };
  return {
    aiGenerated: true,
    aiModel: req.aiContext?.aiModel,
    aiSessionId: req.aiContext?.aiSessionId,
  };
}
