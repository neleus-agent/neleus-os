/**
 * Copyright (c) 2026 Omnitrex
 * SPDX-License-Identifier: LicenseRef-PolyForm-Internal-Use-1.0.0
 * Licensed under the PolyForm Internal Use License 1.0.0; see LICENSE.md
 */
/**
 * Thin HTTP client for any OpenAI-compatible chat API (Mistral, NVIDIA NIM, Cerebras, OpenRouter,
 * OVHcloud — all speak `/v1/chat/completions` with `Authorization: Bearer <key>`). One client, many
 * providers: the caller supplies baseUrl + apiKey + optional extra headers. The fetch surface is
 * injectable so tests can stub the network boundary without spending tokens.
 */

export class LlmError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
    this.name = "LlmError";
  }
}

interface FetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  text(): Promise<string>;
  json(): Promise<unknown>;
}
export type FetchLike = (
  url: string,
  init?: { method?: string; headers?: Record<string, string>; body?: string; signal?: AbortSignal; redirect?: "manual" | "error" | "follow" },
) => Promise<FetchResponse>;

export interface ClientConfig {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  extraHeaders?: Record<string, string>;
}

export interface ChatParams {
  model: string;
  prompt: string;
  system?: string;
  maxTokens?: number;
  temperature?: number;
}

export interface ChatResult {
  model: string;
  text: string;
  finishReason: string | null;
  usage: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | null;
}

async function readError(res: FetchResponse): Promise<string> {
  const raw = await res.text().catch(() => "");
  try {
    const j = JSON.parse(raw);
    const msg = j?.message ?? j?.error?.message ?? j?.detail;
    if (msg) return typeof msg === "string" ? msg : JSON.stringify(msg);
  } catch {
    /* not JSON */
  }
  return raw.slice(0, 500) || res.statusText;
}

/**
 * A redirect is never followed: the host allow-list and the data-class gate judged the configured base URL, and a
 * followed 3xx would re-send the prompt to a host nobody checked. Requests go out with redirect: "manual" and a 3xx
 * answer is refused here.
 */
function refuseRedirect(res: FetchResponse): void {
  if (res.status >= 300 && res.status < 400) {
    throw new LlmError("LLM_REDIRECT_REFUSED", `the provider answered HTTP ${res.status} (a redirect); requests are never followed away from the configured host`);
  }
}

function codeFor(status: number): string {
  if (status === 401 || status === 403) return "LLM_AUTH";
  if (status === 429) return "LLM_RATE_LIMIT";
  if (status === 404) return "LLM_NOT_FOUND";
  if (status === 422 || status === 400) return "LLM_BAD_REQUEST";
  return "LLM_ERROR";
}

export interface OpenAiClient {
  chat(params: ChatParams): Promise<ChatResult>;
  listModels(): Promise<string[]>;
}

export function createClient(config: ClientConfig, fetchImpl: FetchLike = fetch as unknown as FetchLike): OpenAiClient {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${config.apiKey}`,
    "Content-Type": "application/json",
    Accept: "application/json",
    ...(config.extraHeaders ?? {}),
  };

  async function withTimeout<T>(fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), config.timeoutMs);
    try {
      return await fn(ctrl.signal);
    } catch (e) {
      if ((e as Error)?.name === "AbortError") throw new LlmError("LLM_TIMEOUT", `request timed out after ${config.timeoutMs}ms`);
      throw e instanceof LlmError ? e : new LlmError("LLM_ERROR", String((e as Error)?.message ?? e));
    } finally {
      clearTimeout(t);
    }
  }

  return {
    async chat(params: ChatParams): Promise<ChatResult> {
      const messages: Array<{ role: string; content: string }> = [];
      if (params.system) messages.push({ role: "system", content: params.system });
      messages.push({ role: "user", content: params.prompt });
      const body: Record<string, unknown> = { model: params.model, messages };
      if (params.maxTokens != null) body.max_tokens = params.maxTokens;
      if (params.temperature != null) body.temperature = params.temperature;

      return withTimeout(async (signal) => {
        const res = await fetchImpl(`${config.baseUrl}/chat/completions`, { method: "POST", headers, body: JSON.stringify(body), signal, redirect: "manual" });
        refuseRedirect(res);
        if (!res.ok) throw new LlmError(codeFor(res.status), await readError(res));
        const json: any = await res.json();
        // Some OpenAI-compatible gateways (e.g. OpenRouter) return HTTP 200 with a body-level `error`
        // object when the UPSTREAM provider fails (rate/capacity, model down). Surface it clearly instead
        // of a misleading "no message content".
        if (json?.error) {
          const e = json.error;
          const msg = typeof e === "string" ? e : e?.message || JSON.stringify(e);
          throw new LlmError(typeof e?.code === "number" ? codeFor(e.code) : "LLM_UPSTREAM", msg);
        }
        const choice = json?.choices?.[0];
        const text = choice?.message?.content;
        if (typeof text !== "string") throw new LlmError("LLM_ERROR", "response contained no message content");
        return { model: json?.model ?? params.model, text, finishReason: choice?.finish_reason ?? null, usage: json?.usage ?? null };
      });
    },

    async listModels(): Promise<string[]> {
      return withTimeout(async (signal) => {
        const res = await fetchImpl(`${config.baseUrl}/models`, { method: "GET", headers, signal, redirect: "manual" });
        refuseRedirect(res);
        if (!res.ok) throw new LlmError(codeFor(res.status), await readError(res));
        const json: any = await res.json();
        const data = json?.data;
        if (!Array.isArray(data)) return [];
        return data.map((m: any) => String(m?.id)).filter(Boolean).sort();
      });
    },
  };
}
