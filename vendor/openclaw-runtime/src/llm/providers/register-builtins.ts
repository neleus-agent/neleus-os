/**
 * Upstream OpenClaw code: Copyright (c) 2026 OpenClaw Foundation, MIT (vendor/openclaw-runtime/LICENSE).
 * Modifications and additions: Copyright (c) 2026 Omnitrex, LicenseRef-PolyForm-Internal-Use-1.0.0
 * (PolyForm Internal Use License 1.0.0; LICENSE.md at the repository root). See NOTICE.
 * SPDX-License-Identifier: MIT AND LicenseRef-PolyForm-Internal-Use-1.0.0
 */
// Built-in provider registration installs the bundled provider factories.
import { registerApiProvider, unregisterApiProviders } from "../api-registry.js";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
  SimpleStreamOptions,
  StreamFunction,
  StreamOptions,
} from "../types.js";
import { AssistantMessageEventStream } from "../utils/event-stream.js";
import type { AzureOpenAIResponsesOptions } from "./azure-openai-responses.js";
import type { GoogleVertexOptions } from "./google-vertex.js";
import type { GoogleOptions } from "./google.js";
import type { MistralOptions } from "./mistral.js";
import type { OpenAICompletionsOptions } from "./openai-completions.js";
import type { OpenAIResponsesOptions } from "./openai-responses.js";

// Lazy built-in provider registration keeps the main LLM stream facade cheap to import.
interface LazyProviderModule<
  TApi extends Api,
  TOptions extends StreamOptions,
  TSimpleOptions extends SimpleStreamOptions,
> {
  stream: (
    model: Model<TApi>,
    context: Context,
    options?: TOptions,
  ) => AsyncIterable<AssistantMessageEvent>;
  streamSimple: (
    model: Model<TApi>,
    context: Context,
    options?: TSimpleOptions,
  ) => AsyncIterable<AssistantMessageEvent>;
}

interface AzureOpenAIResponsesProviderModule {
  streamAzureOpenAIResponses: StreamFunction<"azure-openai-responses", AzureOpenAIResponsesOptions>;
  streamSimpleAzureOpenAIResponses: StreamFunction<"azure-openai-responses", SimpleStreamOptions>;
}

interface GoogleProviderModule {
  streamGoogle: StreamFunction<"google-generative-ai", GoogleOptions>;
  streamSimpleGoogle: StreamFunction<"google-generative-ai", SimpleStreamOptions>;
}

interface GoogleVertexProviderModule {
  streamGoogleVertex: StreamFunction<"google-vertex", GoogleVertexOptions>;
  streamSimpleGoogleVertex: StreamFunction<"google-vertex", SimpleStreamOptions>;
}

interface MistralProviderModule {
  streamMistral: StreamFunction<"mistral-conversations", MistralOptions>;
  streamSimpleMistral: StreamFunction<"mistral-conversations", SimpleStreamOptions>;
}

interface OpenAICompletionsProviderModule {
  streamOpenAICompletions: StreamFunction<"openai-completions", OpenAICompletionsOptions>;
  streamSimpleOpenAICompletions: StreamFunction<"openai-completions", SimpleStreamOptions>;
}

interface OpenAIResponsesProviderModule {
  streamOpenAIResponses: StreamFunction<"openai-responses", OpenAIResponsesOptions>;
  streamSimpleOpenAIResponses: StreamFunction<"openai-responses", SimpleStreamOptions>;
}

/** Source id used for built-in API provider registrations. */
export const BUILT_IN_API_PROVIDER_SOURCE_ID = "core:built-in";

/**
 * NELEUS: this runtime has no SDK-backed Anthropic provider lane: no `./anthropic.ts`, no lazy registration
 * and no `@anthropic-ai/sdk` dependency. The MIT
 * wire codec in `src/agents/anthropic-transport-stream.ts` stays in core and does not import the SDK.
 *
 * NELEUS: the ChatGPT-subscription provider lane is stripped the same way: this runtime registers no provider
 * for the ChatGPT Codex API and makes no call to a ChatGPT subscription backend. OpenAI is reached through the
 * `openai-responses` / `openai-completions` providers with an API key the installation configures.
 */
/** Options for {@link registerBuiltInApiProviders}. */
export interface RegisterBuiltInApiProvidersOptions {}

let azureOpenAIResponsesProviderModulePromise:
  | Promise<
      LazyProviderModule<"azure-openai-responses", AzureOpenAIResponsesOptions, SimpleStreamOptions>
    >
  | undefined;
let googleProviderModulePromise:
  | Promise<LazyProviderModule<"google-generative-ai", GoogleOptions, SimpleStreamOptions>>
  | undefined;
let googleVertexProviderModulePromise:
  | Promise<LazyProviderModule<"google-vertex", GoogleVertexOptions, SimpleStreamOptions>>
  | undefined;
let mistralProviderModulePromise:
  | Promise<LazyProviderModule<"mistral-conversations", MistralOptions, SimpleStreamOptions>>
  | undefined;
let openAICompletionsProviderModulePromise:
  | Promise<LazyProviderModule<"openai-completions", OpenAICompletionsOptions, SimpleStreamOptions>>
  | undefined;
let openAIResponsesProviderModulePromise:
  | Promise<LazyProviderModule<"openai-responses", OpenAIResponsesOptions, SimpleStreamOptions>>
  | undefined;

function forwardStream(
  target: AssistantMessageEventStream,
  source: AsyncIterable<AssistantMessageEvent>,
): void {
  void (async () => {
    for await (const event of source) {
      target.push(event);
    }
    target.end();
  })();
}

function createLazyLoadErrorMessage<TApi extends Api>(
  model: Model<TApi>,
  error: unknown,
): AssistantMessage {
  return {
    role: "assistant",
    content: [],
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "error",
    errorMessage: error instanceof Error ? error.message : String(error),
    timestamp: Date.now(),
  };
}

// Provider modules load on first use, but callers still receive a stream synchronously.
function createLazyStream<
  TApi extends Api,
  TOptions extends StreamOptions,
  TSimpleOptions extends SimpleStreamOptions,
>(
  loadModule: () => Promise<LazyProviderModule<TApi, TOptions, TSimpleOptions>>,
): StreamFunction<TApi, TOptions> {
  return (model, context, options) => {
    const outer = new AssistantMessageEventStream();

    loadModule()
      .then((module) => {
        const inner = module.stream(model, context, options);
        forwardStream(outer, inner);
      })
      .catch((error: unknown) => {
        // Surface lazy-load failures as normal assistant error messages for stream consumers.
        const message = createLazyLoadErrorMessage(model, error);
        outer.push({ type: "error", reason: "error", error: message });
        outer.end(message);
      });

    return outer;
  };
}

function createLazySimpleStream<
  TApi extends Api,
  TOptions extends StreamOptions,
  TSimpleOptions extends SimpleStreamOptions,
>(
  loadModule: () => Promise<LazyProviderModule<TApi, TOptions, TSimpleOptions>>,
): StreamFunction<TApi, TSimpleOptions> {
  return (model, context, options) => {
    const outer = new AssistantMessageEventStream();

    loadModule()
      .then((module) => {
        const inner = module.streamSimple(model, context, options);
        forwardStream(outer, inner);
      })
      .catch((error: unknown) => {
        const message = createLazyLoadErrorMessage(model, error);
        outer.push({ type: "error", reason: "error", error: message });
        outer.end(message);
      });

    return outer;
  };
}

function loadAzureOpenAIResponsesProviderModule(): Promise<
  LazyProviderModule<"azure-openai-responses", AzureOpenAIResponsesOptions, SimpleStreamOptions>
> {
  azureOpenAIResponsesProviderModulePromise ||= import("./azure-openai-responses.js").then(
    (module) => {
      const provider = module as AzureOpenAIResponsesProviderModule;
      return {
        stream: provider.streamAzureOpenAIResponses,
        streamSimple: provider.streamSimpleAzureOpenAIResponses,
      };
    },
  );
  return azureOpenAIResponsesProviderModulePromise;
}

function loadGoogleProviderModule(): Promise<
  LazyProviderModule<"google-generative-ai", GoogleOptions, SimpleStreamOptions>
> {
  googleProviderModulePromise ||= import("./google.js").then((module) => {
    const provider = module as GoogleProviderModule;
    return {
      stream: provider.streamGoogle,
      streamSimple: provider.streamSimpleGoogle,
    };
  });
  return googleProviderModulePromise;
}

function loadGoogleVertexProviderModule(): Promise<
  LazyProviderModule<"google-vertex", GoogleVertexOptions, SimpleStreamOptions>
> {
  googleVertexProviderModulePromise ||= import("./google-vertex.js").then((module) => {
    const provider = module as GoogleVertexProviderModule;
    return {
      stream: provider.streamGoogleVertex,
      streamSimple: provider.streamSimpleGoogleVertex,
    };
  });
  return googleVertexProviderModulePromise;
}

function loadMistralProviderModule(): Promise<
  LazyProviderModule<"mistral-conversations", MistralOptions, SimpleStreamOptions>
> {
  mistralProviderModulePromise ||= import("./mistral.js").then((module) => {
    const provider = module as MistralProviderModule;
    return {
      stream: provider.streamMistral,
      streamSimple: provider.streamSimpleMistral,
    };
  });
  return mistralProviderModulePromise;
}

function loadOpenAICompletionsProviderModule(): Promise<
  LazyProviderModule<"openai-completions", OpenAICompletionsOptions, SimpleStreamOptions>
> {
  openAICompletionsProviderModulePromise ||= import("./openai-completions.js").then((module) => {
    const provider = module as OpenAICompletionsProviderModule;
    return {
      stream: provider.streamOpenAICompletions,
      streamSimple: provider.streamSimpleOpenAICompletions,
    };
  });
  return openAICompletionsProviderModulePromise;
}

function loadOpenAIResponsesProviderModule(): Promise<
  LazyProviderModule<"openai-responses", OpenAIResponsesOptions, SimpleStreamOptions>
> {
  openAIResponsesProviderModulePromise ||= import("./openai-responses.js").then((module) => {
    const provider = module as OpenAIResponsesProviderModule;
    return {
      stream: provider.streamOpenAIResponses,
      streamSimple: provider.streamSimpleOpenAIResponses,
    };
  });
  return openAIResponsesProviderModulePromise;
}

export const streamAzureOpenAIResponses = createLazyStream(loadAzureOpenAIResponsesProviderModule);
export const streamSimpleAzureOpenAIResponses = createLazySimpleStream(
  loadAzureOpenAIResponsesProviderModule,
);
export const streamGoogle = createLazyStream(loadGoogleProviderModule);
export const streamSimpleGoogle = createLazySimpleStream(loadGoogleProviderModule);
export const streamGoogleVertex = createLazyStream(loadGoogleVertexProviderModule);
export const streamSimpleGoogleVertex = createLazySimpleStream(loadGoogleVertexProviderModule);
export const streamMistral = createLazyStream(loadMistralProviderModule);
export const streamSimpleMistral = createLazySimpleStream(loadMistralProviderModule);
export const streamOpenAICompletions = createLazyStream(loadOpenAICompletionsProviderModule);
export const streamSimpleOpenAICompletions = createLazySimpleStream(
  loadOpenAICompletionsProviderModule,
);
export const streamOpenAIResponses = createLazyStream(loadOpenAIResponsesProviderModule);
export const streamSimpleOpenAIResponses = createLazySimpleStream(
  loadOpenAIResponsesProviderModule,
);

/** Registers all built-in API providers into the shared runtime registry. */
export function registerBuiltInApiProviders(_options?: RegisterBuiltInApiProvidersOptions): void {
  registerApiProvider(
    {
      api: "openai-completions",
      stream: streamOpenAICompletions,
      streamSimple: streamSimpleOpenAICompletions,
    },
    BUILT_IN_API_PROVIDER_SOURCE_ID,
  );

  registerApiProvider(
    {
      api: "mistral-conversations",
      stream: streamMistral,
      streamSimple: streamSimpleMistral,
    },
    BUILT_IN_API_PROVIDER_SOURCE_ID,
  );

  registerApiProvider(
    {
      api: "openai-responses",
      stream: streamOpenAIResponses,
      streamSimple: streamSimpleOpenAIResponses,
    },
    BUILT_IN_API_PROVIDER_SOURCE_ID,
  );

  registerApiProvider(
    {
      api: "azure-openai-responses",
      stream: streamAzureOpenAIResponses,
      streamSimple: streamSimpleAzureOpenAIResponses,
    },
    BUILT_IN_API_PROVIDER_SOURCE_ID,
  );

  registerApiProvider(
    {
      api: "google-generative-ai",
      stream: streamGoogle,
      streamSimple: streamSimpleGoogle,
    },
    BUILT_IN_API_PROVIDER_SOURCE_ID,
  );

  registerApiProvider(
    {
      api: "google-vertex",
      stream: streamGoogleVertex,
      streamSimple: streamSimpleGoogleVertex,
    },
    BUILT_IN_API_PROVIDER_SOURCE_ID,
  );
}

/** Restores the built-in provider registry state for tests. */
export function resetApiProviders(): void {
  unregisterApiProviders(BUILT_IN_API_PROVIDER_SOURCE_ID);
  registerBuiltInApiProviders();
}
