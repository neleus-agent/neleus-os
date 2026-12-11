# Neleus Runtime (vendored)

This directory (`vendor/openclaw-runtime/`) is the **vendored agent runtime** for
Neleus: a modified fork of OpenClaw, adopted so that the agent harness is an MIT-licensed
runtime rather than a proprietary agent SDK. The fork is not endorsed by or affiliated with the
OpenClaw project.
The brain runs it as a child process: on the first agent turn it starts the runtime's gateway
(`apps/brain/runtime-neleus.mjs`). The brain's driver is chosen with `NELEUS_BRAIN_DRIVER` (setup writes `neleus`).

## Provenance / pin

| | |
|---|---|
| **Upstream** | OpenClaw (MIT, vendor-neutral Foundation) |
| **Upstream pin** | `v2026.6.11` @ commit `e085fa1a3ffd32d0ea6917e1e6fb4ecbffbb77d2` |
| **Downstream changes** | [`DOWNSTREAM.md`](DOWNSTREAM.md): every file that differs from the pin (modified or added, each with its reason) and every upstream file that does not ship, generated at release by comparing this tree with the pin |
| **Vendoring method** | `git archive` copy-and-commit (see `PIN`) |

> **Why copy-and-commit, not `git subtree`:** `git subtree add` would make re-pulls
> easier, but the source fork is a **shallow clone** — subtree's fetch is rejected
> ("shallow roots are not allowed to be updated"). The method used instead is
> a clean `git archive` of the committed snapshot. Re-vendoring a future pin =
> re-run the archive from a fresh snapshot of the source fork (see `PIN`).

## What this snapshot contains

- **Permissive licences only.** Non-permissive extensions removed (acpx, whatsapp, qqbot, `extensions/copilot`
  @github/copilot), web-push (MPL) and lightningcss (MPL) dropped. One dependency is dual-licensed with a
  reciprocal arm (jszip, `MIT OR GPL-3.0-or-later`); its MIT arm is elected, as `NOTICE` records.
- **No Anthropic provider.** The Anthropic provider lane is stripped from this fork (there is no
  `extensions/anthropic`); core registers no Anthropic provider.
- **No consumer sign-in lanes.** Upstream's built-in subscription OAuth flows (Claude Pro/Max, GitHub Copilot,
  ChatGPT/Codex) are not registered (`src/llm/utils/oauth/index.ts` builds in none) and do not ship, nor do the
  upstream helper scripts that set up, monitor or renew such a sign-in. The capability is removed, not only the
  sign-in: the Anthropic Messages transport refuses a Claude Pro/Max subscription token with an explanation and
  never sends it, and has no branch that presents a token as the vendor's own command-line client (its beta
  flags, client headers, system prompt and tool names). Core does no GitHub Copilot token exchange, keeps no
  Copilot token cache and sends no Copilot IDE identity or request headers; no Copilot provider ships, and the image and
  simple-completion paths refuse a `github-copilot` model as unsupported. The model layer's environment key
  reader (`src/llm/env-api-keys.ts`) does not read the Claude Pro/Max or Copilot token variables. Those names
  remain in the lists that keep secrets out of workspace `.env` files and out of child processes; one of those
  lists also serves the generic auth lookup, so a Claude Pro/Max token set in the environment can still be
  found there, and the transport then refuses it. This is upstream behaviour kept as it is:
  `src/secrets/provider-env-vars.ts` still names the Claude Pro/Max token variable as a key source for
  `anthropic`. No
  Anthropic provider is registered, so no turn reaches that lookup for it. `openclaw doctor` runs no TLS probe of the ChatGPT
  sign-in endpoint. The CLI backend ids `claude-cli`, `google-gemini-cli`, `codex-cli`, `codex-app-server` and
  `codex` are refused with an explanation before any CLI run is prepared, whatever the configuration says, and
  so is a CLI backend under any other id whose command is the `claude`, `gemini`, `codex` or `qwen` program
  (matched by file name, any extension and case). The `codex` agent harness
  (the Codex app-server) is refused with an explanation when configured and is never selected by default:
  OpenAI models are not routed to it, and selecting an OpenAI model installs no Codex plugin. `openclaw
  doctor` installs no runtime plugin for a configured runtime: a configured Codex app-server or ACPX runtime
  gets an explanation instead, `openclaw plugins` gives no install hint for either, and `openclaw plugins
  install` refuses both with that explanation. No ACP hint offers the acpx backend, and the ACP agents
  `claude`, `claude-code`, `codex`, `gemini` and `qwen` are refused with the same explanation. `openclaw
  models auth` has neither a GitHub Copilot sign-in nor a `setup-token` command. Crestodian neither probes
  for the Claude Code or Codex binaries nor offers them as a planner, sets no default model it cannot run,
  and `openclaw doctor` has no Claude CLI check or setup hint. The provider install catalogue offers neither the
  Codex app-server plugin nor the Qwen portal sign-in lane; no Qwen provider ships, and a stored Qwen portal
  profile only gets a hint to use an API key. The ChatGPT-subscription provider (the
  `openai-chatgpt-responses` API on the vendor's consumer web backend) does not ship, and core neither
  registers that API nor routes it onto a transport; the name survives in upstream types and in type
  comparisons no registered provider reaches. Two inert remnants remain. The OpenAI Responses transport still
  recognises an `openai` model whose base URL is on the vendor's consumer web backend and adapts the request
  to it; no shipped provider points there, and the runtime never obtains the sign-in token that backend needs.
  The plugin SDK still exports upstream's ChatGPT/Codex sign-in token helpers (decoding and naming a token
  the runtime never obtains) and two sign-in facades, for ChatGPT/Codex and for GitHub Copilot, that load
  plugins which do not ship, so they cannot run. The runtime does not read the sign-in Claude Code, Codex,
  Gemini CLI or the MiniMax portal CLI has stored, and calls none of the Claude, ChatGPT or Gemini CLI
  subscription usage or quota endpoints. A model is reached through
  a provider the installation configures (an API key, or a local model server).
- **The `neleus-*` modules** (`src/neleus-*.ts`): the default-deny before-tool wall
  (`neleus-deny-policy.ts`, installed by `neleus-boot-register.ts`), the fail-closed boot invariant
  (`neleus-boot-invariant.ts`), the path canonicalisation that wall uses (`neleus-openclaw-config-paths.ts`)
  and the per-chat context meter (`neleus-subagent-meter.ts`). Each is imported by the runtime itself. In a
  running installation the brain's runtime-gate plugin replaces that core wall: it registers under the same
  id, `neleus-deny-policy`, and the runtime's boot code does not install its own over it. The context gate
  (the hand-back past the context budget) is enforced by the brain's broker, from the meter's readings. The
  runtime's own configuration lives under `.neleus-runtime/`, which the brain's broker refuses to every agent
  file tool.
- **The edits to upstream files**, among them `src/plugins/loader.ts` (the
  `assertBeforeToolCallHookInstalled()` boot invariant) and `src/agents/embedded-agent-runner/run.ts`.
  [`DOWNSTREAM.md`](DOWNSTREAM.md) lists every one, with its reason.

## Branding — brand at the boundary, retain internal identity

There is deliberately no scripted `openclaw → @neleus/runtime` rename. **The reason is
structural:** the `openclaw` identity is load-bearing throughout the pnpm workspace, not a cosmetic
surface —

- the root package `name: "openclaw"` is a **`workspace:*` dependency target** and a `>=2026.6.11`
  peer/engine for the extensions (renaming it breaks workspace resolution);
- `@openclaw/*` is an internal module scope imported across **thousands of files**, and `@openclaw/fs-safe` /
  `@openclaw/proxyline` are **external published npm deps** (not ours to rename);
- the `openclaw` bin key doubles as a `pnpm openclaw …` script alias called by dozens of other
  scripts, plus the `./cli-entry` export.

A deep rename would touch thousands of files, break `workspace:*` resolution, and jeopardise the `neleus-*` modules,
for **zero user-facing gain**, since Neleus consumes this runtime **headless as a child process** and
never surfaces its internal branding. The principle: security and correctness come before
cosmetics, so load-bearing names are kept.

**The name.** OpenClaw is the OpenClaw project's name. Keeping the package name `openclaw` identifies
where the code comes from; it does not claim endorsement. The package is marked private, so it is not
published under that name, and its metadata no longer points at the upstream project.

**In practice:** retain the upstream internal identity; brand Neleus at the boundary — the
`vendor/openclaw-runtime/` directory, this README + `PIN`, and the brain adapter that presents
all output as Neleus. A cosmetic CLI/log-banner rebrand remains available later if a user-visible
surface ever appears, but is deliberately deferred (not worth risking a gated string now).

## Package manager isolation

This tree keeps **pnpm** (its own `pnpm-lock.yaml` / `pnpm-workspace.yaml`), fully isolated. The
NELEUS root stays **npm**. The brain imports the runtime's built `dist`/bin, never its source, so npm
never sees pnpm. The root scripts `runtime:install` and `runtime:build` drive the pnpm install and build in
place, through `tools/setup/runtime.mjs`.

## Install and build

`dist/` is build output and is **not** vendored (gitignored upstream). `npm run setup` installs and builds
the runtime on the first install (`node tools/setup/runtime.mjs ensure`), which takes 10 to 15 minutes, and
skips it on later runs while nothing changed (a stamp in `dist/.neleus-build-stamp` records what the build
was made from). To do it by hand:

```
npm run runtime:install    # pnpm install --frozen-lockfile in vendor/openclaw-runtime
npm run runtime:build      # pnpm run build:docker: the runtime-only build
```

The pnpm version is the one this folder's `package.json` pins (`packageManager`). `tools/setup/runtime.mjs`
runs it through corepack when Node has it, otherwise through `npx pnpm@<version>`; nothing is installed
globally. The runtime's own scripts call `pnpm` by name, so it puts a small forwarding shim on `PATH` for the
build (`.neleus-runtime/pnpm-shim`).

## Reporting a vulnerability

Report a vulnerability in this runtime, or one you can reach through Neleus, to Neleus first, as the root
`SECURITY.md` describes (info@neleus.eu, or its Discord fallback: a private thread in #security-reports).
The upstream `SECURITY.md` and `CONTRIBUTING.md` in this folder carry a note at the top saying that their
addresses reach the OpenClaw project, not Neleus; the docs under `security/` are upstream's, unchanged. We confirm whether Neleus is affected and coordinate with upstream.
