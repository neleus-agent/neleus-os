# mcp-llm — model providers, one OpenAI-compatible surface

The model providers of the brain. Every provider row is an OpenAI-compatible `/v1/chat/completions`
endpoint, so one client drives them all. The connector builds two entries:

- `dist/sovereignty.js`, a library the brain imports: the provider table, the provider scope and the driving
  catalogue and gate (`src/sovereignty.ts`). The brain drives whichever model this installation configured,
  and nothing when nothing is configured. This is how the connector is used in this tree.
- `dist/index.js`, an MCP stdio server with the tools `run`, `list_models` and `list_providers`, for offloading
  a generation. The brain's runtime does not start it: the MCP servers it starts are the vault read, the vault
  write and the delegation connectors. A harness or an extension that registers this server makes the tools
  callable; the broker then allows and audits `mcp__llm__*` calls and raises a `run`'s data class to the floor
  first (`apps/brain/broker.mjs`).

No model is preselected. An installation configures either a model server on this machine (the `local`
row) or a hosted provider it holds a key for. In the desktop app that is Settings > Brain; the key is
stored encrypted by the operating system.

## Provider rows

| slug | provider | based in (shown in Settings) | flag (provider scope) | default model |
|---|---|---|---|---|
| `local` | any OpenAI-compatible server on this machine (Ollama, llama.cpp, vLLM, LM Studio, mlx_lm.server) | This machine | 🖥️ local | none: the governed list (`NELEUS_LOCAL_MANIFEST`) names the models |
| `mistral` | Mistral La Plateforme | EU | 🇪🇺 | `mistral-large-latest` |
| `ovhcloud` | OVHcloud AI Endpoints | EU | 🇪🇺 | `Meta-Llama-3_3-70B-Instruct` |
| `litellm-eu` | LiteLLM (EU tier, self-hosted): a LiteLLM gateway the installation runs | EU | 🇪🇺 | none: named by the installation |
| `nvidia` | NVIDIA NIM | US | 🇺🇸 | `nvidia/llama-3.3-nemotron-super-49b-v1` |
| `groq` | Groq | US | 🇺🇸 | `llama-3.3-70b-versatile` |
| `cerebras` | Cerebras | US | 🇺🇸 | `gemma-4-31b` |
| `openrouter` | OpenRouter (any model; `OPENROUTER_FREE_ONLY=1` limits it to `:free` models) | US | 🇺🇸 | `meta-llama/llama-3.3-70b-instruct:free` |
| `gemini` | Google Gemini | US | 🇺🇸 | `gemini-2.5-flash` |
| `moonshot` | Moonshot AI (Kimi) | CN | 🇨🇳 | `kimi-k3` |
| `litellm-all` | LiteLLM (all tier, self-hosted): a LiteLLM gateway the installation runs | Not stated | 🇺🇸 | none: named by the installation |
| `custom` | any other OpenAI-compatible endpoint the installation names | Not stated | treated as non-EU | none: named by the installation |

"Based in" is where the operator of the row is based, as Settings > Brain shows it next to each provider. It is
"Not stated" for a gateway or endpoint the installation names, because this table cannot know where it runs.
The flag is what the provider scope uses: under the EU-only scope, a row flagged anything other than EU or
local is not reached.

A row is configured when it holds a key (`<SLUG>_API_KEY`) and names a base URL. Base URL and default model
are overridable per row with `<SLUG>_BASE_URL` / `<SLUG>_DEFAULT_MODEL`; `<SLUG>_MODELS` (comma-separated)
adds further models to the driving catalogue. A local server accepts any key value, so `LOCAL_API_KEY` is
the switch that turns the `local` row on. See `.env.example`.

The default model ids above are what each provider listed when the row was written. Providers rename and
retire models without notice, so check a row's live list once it is keyed (the provider's `/models`, which the
`list_models` tool returns where the server is registered), and set `<SLUG>_DEFAULT_MODEL` when an id has gone.

## Where requests go

The model that drives the agents receives the prompts and the records an agent reads, whichever row the
installation chose. Per-row policy **data**, enforced before a request leaves:

- **scope**: every row is available by default. An installation that wants EU providers only sets
  `LLM_PROVIDER_SCOPE=eu` (Settings > Brain: "Use EU providers only"); then only EU and local rows are reached.
  Any value other than blank or `all` keeps the EU-only scope, so a misspelt restriction never widens.
- **destination**: the resolved base URL's host must be on the row's allow-list (`<SLUG>_ALLOWED_HOSTS`
  adds hosts). The `local` row is pinned to loopback, whatever its URL says.
- **local weights**: a local model must be on the governed list, for the text role, ACTIVE or PLANNED.
- **data class** (the offload tool `run` only, not the driving model): content a `run` call declares
  confidential or restricted, or that carries a vault record id (matched with the shared id pattern,
  `packages/shared/vault-id.mjs`), is sent only to EU or local rows. By default the brain raises every `run`
  to at least confidential, so non-EU rows refuse it; an installation that wants public or internal content
  to reach a non-EU row lowers that floor (`NELEUS_LLM_DATA_CLASS_FLOOR=internal` in the brain's environment).
- **redirects** (the tools `run` and `list_models` only, not the driving model): a provider that answers with
  a redirect is refused; the request never follows it to another host.

## Build

```
npm install && npm run build && npm run lint
```

The brain imports `dist/sovereignty.js` when it starts, so restart the brain after a change here. Setup builds
the connector and starts `dist/index.js` once to check that it lists its tools.
