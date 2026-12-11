/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
/**
 * Credential readers for the sign-ins that external CLI runtimes store (upstream reads them).
 * NELEUS: neutralised for Claude Code, Codex, Gemini CLI and the MiniMax portal CLI. Their stored sign-ins are
 * consumer accounts, which this distribution does not use: the readers keep their signatures and return null
 * without reading a credential file or the system keychain.
 */
import type { execSync } from "node:child_process";
import type { OAuthProvider } from "./auth-profiles/types.js";

/** No credential cache is kept in this distribution; kept for callers that reset it in tests. */
export function resetCliCredentialCachesForTest(): void {}

/** Credential shape parsed from Claude Code CLI storage. */
export type ClaudeCliCredential =
  | {
      type: "oauth";
      provider: "anthropic";
      access: string;
      refresh: string;
      expires: number;
    }
  | {
      type: "token";
      provider: "anthropic";
      token: string;
      expires: number;
    };

/** Credential shape parsed from Codex CLI storage. */
export type CodexCliCredential = {
  type: "oauth";
  provider: OAuthProvider;
  access: string;
  refresh: string;
  expires: number;
  accountId?: string;
  idToken?: string;
};

/** Credential shape parsed from MiniMax portal CLI storage. */
export type MiniMaxCliCredential = {
  type: "oauth";
  provider: "minimax-portal";
  access: string;
  refresh: string;
  expires: number;
};

/** Credential shape parsed from Gemini CLI storage. */
export type GeminiCliCredential = {
  type: "oauth";
  provider: "google-gemini-cli";
  access: string;
  refresh: string;
  expires: number;
  accountId?: string;
  email?: string;
};

type ExecSyncFn = typeof execSync;

/** Claude Code's stored sign-in is not read in this distribution: always null. */
export function readClaudeCliCredentials(_options?: {
  allowKeychainPrompt?: boolean;
  platform?: NodeJS.Platform;
  homeDir?: string;
  execSync?: ExecSyncFn;
}): ClaudeCliCredential | null {
  return null;
}

/** @deprecated Anthropic provider-owned CLI credential helper; do not use from third-party plugins. */
export function readClaudeCliCredentialsCached(_options?: {
  allowKeychainPrompt?: boolean;
  ttlMs?: number;
  platform?: NodeJS.Platform;
  homeDir?: string;
  execSync?: ExecSyncFn;
}): ClaudeCliCredential | null {
  return null;
}

/** Codex's stored sign-in is not read in this distribution: always null. */
export function readCodexCliCredentials(_options?: {
  codexHome?: string;
  allowKeychainPrompt?: boolean;
  platform?: NodeJS.Platform;
  execSync?: ExecSyncFn;
}): CodexCliCredential | null {
  return null;
}

/** Codex's stored sign-in is not read in this distribution: always null. */
export function readCodexCliCredentialsCached(_options?: {
  codexHome?: string;
  allowKeychainPrompt?: boolean;
  ttlMs?: number;
  platform?: NodeJS.Platform;
  execSync?: ExecSyncFn;
}): CodexCliCredential | null {
  return null;
}

/** The MiniMax portal CLI's stored sign-in is not read in this distribution: always null. */
export function readMiniMaxCliCredentialsCached(_options?: {
  ttlMs?: number;
  homeDir?: string;
}): MiniMaxCliCredential | null {
  return null;
}

/** Gemini CLI's stored sign-in is not read in this distribution: always null. */
export function readGeminiCliCredentialsCached(_options?: {
  ttlMs?: number;
  homeDir?: string;
}): GeminiCliCredential | null {
  return null;
}
