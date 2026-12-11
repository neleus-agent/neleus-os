# Downstream changes to the vendored runtime

Generated at release from the upstream pin; it lists every file that differs from it.

Upstream: openclaw v2026.6.11 at commit `e085fa1a3ffd32d0ea6917e1e6fb4ecbffbb77d2` (see `vendor/PIN`).
Every file under `vendor/openclaw-runtime/` was compared with the file of the same path at that commit, by its
git blob hash. Upstream code stays under its MIT licence (`vendor/openclaw-runtime/LICENSE`); the modifications
and additions listed here are licensed as `NOTICE` describes.

87 modified, 8 added, 14403 upstream file(s) not shipped.

## Modified upstream files

| File | Why |
|---|---|
| `.env.example` | a note says the example describes upstream, that the brain configures the runtime, and that several providers and channels it names do not ship |
| `CONTRIBUTING.md` | a note at the top routes vulnerability reports to Neleus first, since this modified fork ships inside Neleus and the upstream addresses reach the OpenClaw project |
| `README.md` | the upstream logo is not reproduced in this modified fork, which says it is not endorsed by upstream; a note says the upstream text describes upstream, and that the parts it names ship only where DOWNSTREAM.md does not list them as removed |
| `SECURITY.md` | a note at the top routes vulnerability reports to Neleus first, since this modified fork ships inside Neleus and the upstream addresses reach the OpenClaw project |
| `config/knip.config.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures) |
| `npm-shrinkwrap.json` | the lockfile follows the removed dependencies |
| `package.json` | licence field names the downstream first-party part; private, with no upstream homepage or repository, and the fork is named as not endorsed by upstream; the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures); Web Push is removed (no browser push subscription store or VAPID surface); plugins and channels not bundled downstream are removed from the build and catalogues (acpx, Bedrock Mantle, Anthropic Vertex, Copilot, QQ Bot, WhatsApp); the scripts that run trees or tools the Client does not ship (the mobile and desktop apps, the control UI, extensions, upstream test, QA and live-test harnesses) remain as upstream wrote them; Neleus does not run them |
| `packages/gateway-protocol/src/index.ts` | Web Push is removed (no browser push subscription store or VAPID surface) |
| `packages/gateway-protocol/src/schema/push.ts` | Web Push is removed (no browser push subscription store or VAPID surface) |
| `pnpm-lock.yaml` | the Client's own lockfile for the lean runtime: the full workspace lockfile pruned to the workspace members that ship (no bundled plugin, no control UI) |
| `pnpm-workspace.yaml` | plugins and channels not bundled downstream are removed from the build and catalogues (acpx, Bedrock Mantle, Anthropic Vertex, Copilot, QQ Bot, WhatsApp); the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures) |
| `scripts/generate-kysely-types.mjs` | the files it generates from the modified state schema carry the modification licence header |
| `scripts/generate-plugin-inventory-doc.mjs` | plugins and channels not bundled downstream are removed from the build and catalogues (acpx, Bedrock Mantle, Anthropic Vertex, Copilot, QQ Bot, WhatsApp) |
| `scripts/lib/bundled-plugin-build-entries.mjs` | the build tolerates a tree without the extensions folder (the Client ships no bundled plugins, so setup must not fail on its absence) |
| `scripts/lib/dependency-ownership.json` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures); Web Push is removed (no browser push subscription store or VAPID surface) |
| `scripts/lib/docker-e2e-scenarios.mjs` | the live Claude CLI bind lane is removed with the Anthropic lane; the live lanes that drive the Claude and Gemini subscription CLIs are removed too (the scripts they called do not ship) |
| `scripts/lib/extension-package-boundary.ts` | plugins and channels not bundled downstream are removed from the build and catalogues (acpx, Bedrock Mantle, Anthropic Vertex, Copilot, QQ Bot, WhatsApp) |
| `scripts/lib/official-external-channel-catalog.json` | plugins and channels not bundled downstream are removed from the build and catalogues (acpx, Bedrock Mantle, Anthropic Vertex, Copilot, QQ Bot, WhatsApp) |
| `scripts/lib/official-external-plugin-catalog.json` | plugins and channels not bundled downstream are removed from the build and catalogues (acpx, Bedrock Mantle, Anthropic Vertex, Copilot, QQ Bot, WhatsApp) |
| `scripts/lib/official-external-provider-catalog.json` | plugins and channels not bundled downstream are removed from the build and catalogues (acpx, Bedrock Mantle, Anthropic Vertex, Copilot, QQ Bot, WhatsApp); the Codex app-server plugin and the Qwen portal sign-in lane are not offered (consumer subscription lanes) |
| `scripts/write-cli-startup-metadata.ts` | a tree without the browser and canvas plugins builds: their help text and source hashes are skipped when absent |
| `src/acp/policy.ts` | the ACP agents that run a consumer subscription client (claude, claude-code, codex, gemini, qwen) are refused with an explanation |
| `src/acp/runtime/registry.ts` | the missing-backend error gives no hint to install the acpx runtime plugin (a consumer subscription client) |
| `src/agents/agent-hooks/compaction-safeguard.ts` | the GitHub Copilot subscription lane is removed: compaction summaries carry no Copilot IDE identity headers |
| `src/agents/anthropic-payload-policy.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures) |
| `src/agents/anthropic-transport-stream.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures); no default endpoint; a consumer subscription token (Claude Pro/Max) is refused with an explanation and never sent, and the branch that presented such a token as the vendor's own CLI (beta flags, client headers, system prompt, tool-name remap) is removed, as is the GitHub Copilot branch (a bearer token plus IDE identity headers) |
| `src/agents/auth-profiles/doctor.ts` | the Qwen portal sign-in lane is not offered: a stored portal profile gets a hint to use an API key |
| `src/agents/auth-profiles/usage.ts` | the usage probe of a ChatGPT subscription sign-in is neutralised: a failure takes the ordinary cooldown, no call to the consumer usage endpoint |
| `src/agents/cli-backends.ts` | the consumer subscription CLI backends (Claude Code, Gemini CLI, the Codex CLI and app-server) are named as refused, with the explanation the CLI runner gives; a backend whose command is the claude, gemini, codex or qwen program is refused too, whatever its id |
| `src/agents/cli-credentials.ts` | neutralised for Claude Code, Codex, Gemini CLI and the MiniMax portal CLI: their stored consumer sign-ins (credential file, system keychain) are never read |
| `src/agents/cli-runner/execute.ts` | the Claude Pro/Max subscription lane is removed: the CLI auth diagnostics do not name its token variable |
| `src/agents/cli-runner/prepare.ts` | the consumer subscription CLI backends (Claude Code, Gemini CLI, the Codex CLI and app-server) are refused with an explanation before any CLI run is prepared, whatever the configuration says; so is a backend under any other id whose command is the claude, gemini, codex or qwen program |
| `src/agents/embedded-agent-runner/run.ts` | runtime hardening: the per-sub-agent context meter is wired in |
| `src/agents/harness/selection.ts` | the Codex app-server agent harness (a consumer subscription client) is refused with an explanation, and never selected automatically |
| `src/agents/live-auth-keys.ts` | the Claude Pro/Max subscription lane is removed: live-test key discovery does not read its token variable |
| `src/agents/openai-responses-payload-policy.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures) |
| `src/agents/openai-routing.ts` | a model selection never installs the Codex app-server plugin (a consumer subscription client) |
| `src/agents/openai-transport-stream.ts` | the GitHub Copilot subscription lane is removed: no Copilot IDE identity headers are sent |
| `src/agents/provider-request-config.ts` | the GitHub Copilot subscription lane is removed: no provider gets default Copilot IDE identity headers |
| `src/agents/provider-transport-stream.ts` | the ChatGPT-subscription provider lane is stripped: no registration, managed transport or default base URL on the consumer web backend |
| `src/agents/simple-completion-runtime.ts` | the GitHub Copilot subscription lane is removed: no Copilot token exchange; a github-copilot model is refused as unsupported |
| `src/agents/simple-completion-transport.ts` | the ChatGPT-subscription provider lane is stripped: no registration, managed transport or default base URL on the consumer web backend |
| `src/agents/tools/sessions-spawn-tool.ts` | the unavailable-ACP message gives no hint to enable the acpx plugin (a consumer subscription client) |
| `src/agents/utils/tools-manager.ts` | runtime hardening: helper binaries are never downloaded; the brain pins their hashes |
| `src/auto-reply/reply/commands-acp/diagnostics.ts` | the ACP doctor and install replies give the refused acpx backend its explanation only, with no install, allow or enable hint |
| `src/auto-reply/reply/commands-acp/install-hints.ts` | the acpx backend (a consumer subscription client) gets an explanation instead of an install command |
| `src/auto-reply/reply/directive-handling.auth.ts` | the Claude Pro/Max subscription lane is removed: the auth label does not name its token variable |
| `src/cli/models-cli.ts` | no GitHub Copilot sign-in and no provider-CLI setup-token command (consumer subscription lanes) |
| `src/cli/plugins-cli.runtime.ts` | a configured Codex app-server or ACPX runtime gets an explanation, not an install hint |
| `src/cli/plugins-install-command.ts` | installing the Codex app-server or ACPX runtime plugin (consumer subscription clients) is refused with an explanation |
| `src/commands/auth-token.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures); no Anthropic setup-token |
| `src/commands/codex-runtime-plugin-install.ts` | the Codex app-server runtime plugin (a consumer subscription client) is never installed or repaired; no package spec |
| `src/commands/copilot-runtime-plugin-install.ts` | the proprietary Copilot runtime plugin is no longer bundled; the comment no longer claims a GitHub Copilot provider ships |
| `src/commands/doctor.fast-path-mocks.ts` | the ChatGPT-subscription sign-in lane is removed: the test mock of the removed doctor TLS probe goes with it; so does the mock of the removed Claude CLI doctor check |
| `src/commands/doctor/shared/codex-native-assets.ts` | the doctor note gives no instruction to install the Codex app-server plugin (a consumer subscription client) |
| `src/commands/doctor/shared/configured-runtime-plugin-installs.ts` | no runtime plugin is installed for a configured runtime; the Codex app-server and ACPX runtimes (consumer subscription clients) are refused with an explanation |
| `src/commands/doctor/shared/missing-configured-plugin-install.ts` | the doctor repair never installs a refused runtime plugin (Codex app-server, ACPX) and explains why |
| `src/commands/models/auth.ts` | a pasted Anthropic token logs no note about Claude CLI reuse or vendor permission |
| `src/config/defaults.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures); no Anthropic model aliases are seeded; a consumer subscription token in the environment is not a signal for Anthropic defaults |
| `src/config/sessions/session-accessor.ts` | bug fix: the reply-init revision ignores the skills snapshot cache, so continuation turns are not refused as conflicts |
| `src/crestodian/assistant-backends.ts` | Crestodian offers no local planner that runs a consumer subscription client (Claude Code CLI, Codex app-server) |
| `src/crestodian/assistant-prompts.ts` | Crestodian does not probe for the Codex or Claude Code binaries, which this runtime does not drive |
| `src/crestodian/operations.ts` | Crestodian does not probe for the Codex or Claude Code binaries, and never proposes them as a default model route; setup sets no Anthropic default model and its hint names no subscription client |
| `src/crestodian/overview.ts` | Crestodian does not probe for the Codex or Claude Code binaries, which this runtime does not drive |
| `src/flows/doctor-core-checks.runtime.ts` | the ChatGPT-subscription provider lane is stripped: no registration, managed transport or default base URL on the consumer web backend |
| `src/flows/doctor-core-checks.ts` | the ChatGPT-subscription sign-in lane is removed: openclaw doctor runs no TLS probe of the vendor's sign-in endpoint; the Claude CLI subscription backend is not driven: no Claude CLI readiness check or setup hint |
| `src/flows/doctor-health-contributions.ts` | the ChatGPT-subscription sign-in lane is removed: openclaw doctor runs no TLS probe of the vendor's sign-in endpoint; the Claude CLI subscription backend is not driven: no Claude CLI readiness check or setup hint |
| `src/gateway/methods/core-descriptors.ts` | Web Push is removed (no browser push subscription store or VAPID surface) |
| `src/gateway/server-methods.ts` | Web Push is removed (no browser push subscription store or VAPID surface) |
| `src/gateway/server-methods/push.ts` | Web Push is removed (no browser push subscription store or VAPID surface) |
| `src/infra/provider-usage.fetch.claude.ts` | neutralised: no call to the vendor usage endpoint |
| `src/infra/provider-usage.fetch.codex.ts` | neutralised: no call to the consumer usage endpoint of a ChatGPT subscription sign-in |
| `src/infra/provider-usage.fetch.gemini.ts` | neutralised: no call for the quota of a Gemini CLI / Code Assist subscription sign-in |
| `src/llm/env-api-keys.ts` | the Claude Pro/Max and GitHub Copilot subscription lanes are removed: their token variables are not read from the environment |
| `src/llm/providers/openai-completions.ts` | the GitHub Copilot subscription lane is removed: no Copilot request headers |
| `src/llm/providers/openai-responses.ts` | the GitHub Copilot subscription lane is removed: no Copilot request headers |
| `src/llm/providers/register-builtins.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures); the ChatGPT-subscription provider lane is stripped: no registration, managed transport or default base URL on the consumer web backend |
| `src/llm/utils/oauth/index.ts` | no consumer sign-in lane is built in: the Claude Pro/Max, GitHub Copilot and ChatGPT/Codex subscription OAuth flows are not registered, and their files and the sign-in helper scripts do not ship |
| `src/media-understanding/image.ts` | the GitHub Copilot subscription lane is removed: no Copilot token exchange or IDE identity headers; a github-copilot model is refused as unsupported |
| `src/plugin-sdk/provider-auth.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures); the GitHub Copilot subscription lane is removed: no Copilot token exchange, IDE identity headers or token cache in the plugin SDK |
| `src/plugins/hooks.ts` | before_tool_call verdict validation and failure policy |
| `src/plugins/loader.ts` | runtime hardening: fail-closed boot guard for the deny wall |
| `src/plugins/provider-auth-token.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures) |
| `src/state/openclaw-state-db.generated.d.ts` | Web Push is removed (no browser push subscription store or VAPID surface) |
| `src/state/openclaw-state-schema.generated.ts` | Web Push is removed (no browser push subscription store or VAPID surface) |
| `src/state/openclaw-state-schema.sql` | Web Push is removed (no browser push subscription store or VAPID surface) |
| `tsdown.config.ts` | the Anthropic SDK provider lane is stripped (the runtime ships no Anthropic SDK, and no Anthropic endpoint outside upstream test fixtures); the three telegram build entries apply only when the telegram plugin ships in the tree |

## Added files

| File | Why |
|---|---|
| `.pnpmfile.cjs` | pnpm hook that keeps the dependency tree permissive (drops the unused MPL-2.0 lightningcss) |
| `neleus-acp-bridge.mjs` | the bridge the brain drives the runtime through |
| `src/llm/providers/anthropic-options.ts` | the Anthropic option types the MIT wire codec reads, moved out of the stripped SDK lane |
| `src/neleus-boot-invariant.ts` | runtime hardening: boot invariants |
| `src/neleus-boot-register.ts` | runtime hardening: boot registration |
| `src/neleus-deny-policy.ts` | runtime hardening: the deny policy |
| `src/neleus-openclaw-config-paths.ts` | runtime hardening: configuration paths |
| `src/neleus-subagent-meter.ts` | runtime hardening: sub-agent metering |

## Upstream files that do not ship

A directory is listed when none of its upstream files ships, and a test-file pattern when none of the upstream
test files under that top-level directory ships, each with the number of upstream files it covers.

- `.agents/` (136)
- `.crabbox.yaml`
- `.github/` (115)
- `.vscode/` (2)
- `AGENTS.md`
- `CLAUDE.md`
- `Dockerfile`
- `appcast.xml`
- `apps/` (1073)
- `deploy/` (1)
- `docker-compose.yml`
- `docs/` (768)
- `extensions/` (6734)
- `fly.toml`
- `packages/**/*.test.* and *.spec.*` (114)
- `patches/@agentclientprotocol__claude-agent-acp@0.39.0.patch`
- `qa/` (153)
- `render.yaml`
- `scripts/AGENTS.md`
- `scripts/CLAUDE.md`
- `scripts/anthropic-prompt-probe.ts`
- `scripts/auth-monitor.sh`
- `scripts/ci-hydrate-live-auth.sh`
- `scripts/claude-auth-status.sh`
- `scripts/clawtributors-map.json`
- `scripts/control-ui-i18n.ts`
- `scripts/control-ui-mock-dev.ts`
- `scripts/debug-claude-usage.ts`
- `scripts/dev/realtime-talk-live-smoke.ts`
- `scripts/diffs-shiki-curated.ts`
- `scripts/e2e/` (224)
- `scripts/firecrawl-compare.ts`
- `scripts/generate-prompt-snapshots.ts`
- `scripts/lib/ci-node-test-plan.mjs`
- `scripts/lib/extension-test-plan.mjs`
- `scripts/lib/live-docker-auth.sh`
- `scripts/mcp-code-mode-gateway-e2e.ts`
- `scripts/mobile-reauth.sh`
- `scripts/prepare-codex-ci-auth.ts`
- `scripts/print-cli-backend-live-metadata.ts`
- `scripts/prompt-snapshot-files.ts`
- `scripts/qa-coverage-report.ts`
- `scripts/qa-e2e.ts`
- `scripts/qa-lab-up.ts`
- `scripts/qa-parity-report.ts`
- `scripts/qa/` (2)
- `scripts/repro/` (8)
- `scripts/run-extension-channel-oxlint.mjs`
- `scripts/run-vitest.mjs`
- `scripts/setup-auth-system.sh`
- `scripts/sync-codex-model-prompt-fixture.ts`
- `scripts/systemd/` (2)
- `scripts/termux-auth-widget.sh`
- `scripts/termux-quick-auth.sh`
- `scripts/test-extension-batch.mjs`
- `scripts/test-extension.mjs`
- `scripts/test-group-report.mjs`
- `scripts/test-live-acp-bind-docker.sh`
- `scripts/test-live-acp-spawn-defaults-docker.sh`
- `scripts/test-live-build-docker.sh`
- `scripts/test-live-cli-backend-docker.sh`
- `scripts/test-live-codex-harness-docker.sh`
- `scripts/test-live-gateway-models-docker.sh`
- `scripts/test-live-models-docker.sh`
- `scripts/test-live-subagent-announce-docker.sh`
- `scripts/test-projects-imports.mjs`
- `scripts/test-projects-max.mjs`
- `scripts/test-projects-serial.mjs`
- `scripts/test-projects.mjs`
- `scripts/test-projects.test-support.mjs`
- `scripts/test-unit-fast-audit.mjs`
- `scripts/tool-search-gateway-e2e.ts`
- `scripts/update-clawtributors.ts`
- `skills/` (78)
- `src/**/*.test.* and *.spec.*` (3737)
- `src/acp/control-plane/manager.test-helpers.ts`
- `src/agents/AGENTS.md`
- `src/agents/CLAUDE.md`
- `src/agents/copilot-dynamic-headers.ts`
- `src/agents/embedded-agent-runner/model.provider-runtime.test-support.ts`
- `src/agents/embedded-agent-runner/model.test-harness.ts`
- `src/agents/embedded-agent-runner/run/AGENTS.md`
- `src/agents/embedded-agent-runner/run/CLAUDE.md`
- `src/agents/tools/AGENTS.md`
- `src/agents/tools/CLAUDE.md`
- `src/auto-reply/reply.triggers.group-intro-prompts.cases.ts`
- `src/auto-reply/reply.triggers.trigger-handling.filters-usage-summary-current-model-provider.cases.ts`
- `src/channels/AGENTS.md`
- `src/channels/CLAUDE.md`
- `src/channels/plugins/contracts/test-helpers/AGENTS.md`
- `src/channels/plugins/contracts/test-helpers/CLAUDE.md`
- `src/commands/doctor-claude-cli.ts`
- `src/commands/test-wizard-helpers.ts`
- `src/cron/service.issue-regressions.test-helpers.ts`
- `src/docs/` (7)
- `src/gateway/AGENTS.md`
- `src/gateway/CLAUDE.md`
- `src/gateway/gateway-cli-backend.live-probe-helpers.ts`
- `src/gateway/server-methods/AGENTS.md`
- `src/gateway/server-methods/CLAUDE.md`
- `src/i18n/` (1)
- `src/infra/heartbeat-runner.test-harness.ts`
- `src/infra/heartbeat-runner.test-utils.ts`
- `src/infra/outbound/AGENTS.md`
- `src/infra/outbound/CLAUDE.md`
- `src/infra/push-web.ts`
- `src/llm/providers/anthropic.ts`
- `src/llm/providers/github-copilot-headers.ts`
- `src/llm/providers/openai-chatgpt-responses.ts`
- `src/llm/utils/oauth/anthropic.ts`
- `src/llm/utils/oauth/github-copilot.ts`
- `src/llm/utils/oauth/openai-chatgpt-jwt.ts`
- `src/llm/utils/oauth/openai-chatgpt.ts`
- `src/plugin-sdk/AGENTS.md`
- `src/plugin-sdk/CLAUDE.md`
- `src/plugins/AGENTS.md`
- `src/plugins/CLAUDE.md`
- `src/plugins/provider-openai-chatgpt-oauth-tls.ts`
- `src/scripts/` (9)
- `src/tui/AGENTS.md`
- `src/tui/CLAUDE.md`
- `src/types/web-push.d.ts`
- `test/` (634)
- `ui/` (517)
- `vitest.config.ts`
