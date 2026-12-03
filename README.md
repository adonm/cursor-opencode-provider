# cursor-opencode-provider

Use [Cursor](https://cursor.com) subscription models from [OpenCode](https://opencode.ai) by speaking Cursor's Connect-RPC agent protocol.

AI SDK `LanguageModelV3` provider plus an OpenCode plugin for auth and model discovery. Runs encode/decode Cursor's protobuf agent protocol over HTTP/2 — not a generic chat-completions API.

> **OpenCode 1.x / 2.x natively**, and unchanged through [OCP](https://github.com/oakimov/opencode-plugin-compat) on Kilo Code, MiMo Code, pi, oh-my-pi, and DeepSeek Harness. See [Coding-agent compatibility](#coding-agent-compatibility).
>
> **Status:** Auth, discovery, streaming, and tools work end-to-end. See [Known limitations](#known-limitations).

## Coding-agent compatibility

One package. Other hosts adapt through [OCP](https://github.com/oakimov/opencode-plugin-compat) — no provider fork.

| Coding agent | How this package runs |
|---|---|
| **OpenCode 1.x** | Native plugin — [setup](docs/opencode-1.md) |
| **OpenCode 2.x** | `cursor-opencode-provider/plugin/opencode2` — [setup](docs/opencode-2.md) |
| **Kilo / MiMo Code** | Unchanged via OCP's OpenCode-clone layer |
| **pi / oh-my-pi** | Unchanged via `@opencode-compat/pi-bridge` |
| **DeepSeek Harness** | Unchanged via `@opencode-compat/dsh-bridge` |

Host guides: [OpenCode clones](https://github.com/oakimov/opencode-plugin-compat/blob/main/docs/hosts/opencode-clones.md) · [Pi family](https://github.com/oakimov/opencode-plugin-compat/blob/main/docs/hosts/pi-family.md) · [DSH](https://github.com/oakimov/opencode-plugin-compat/blob/main/docs/hosts/dsh-family.md).

## Demo

![OpenCode running a Grok model via cursor-opencode-provider](https://raw.githubusercontent.com/oakimov/cursor-opencode-provider/main/assets/opencode-grok.png)

## Features

- Auth via browser OAuth (PKCE) or API key from [cursor.com/settings](https://cursor.com/settings)
- Live model discovery with local cache; OpenCode 2.x refreshes an expired catalog on host activity without reloading the Location
- Streaming Runs with HTTP/2 health checks, held-tool continuations, and checkpoint-based recovery
- Tools from the advertised OpenCode catalog (Task → `task` / `subagent`; OCP translates other host vocabularies)
- Native Cursor compaction (`summarize_action`) for Cursor models; image input only where live probes recorded a positive result
- Reasoning deltas, plan/todo display bridges, and priced Fast / long-context catalog entries

## Requirements

- [Bun](https://bun.sh) (development and tests)
- [OpenCode](https://opencode.ai), or a host via [OCP](https://github.com/oakimov/opencode-plugin-compat)
- An active Cursor account with API access

## Installation

| Host | Guide |
|------|--------|
| **OpenCode 1.x** | [docs/opencode-1.md](docs/opencode-1.md) — classic `plugin`, optional 1.18 `plugin/v2` |
| **OpenCode 2.x** | [docs/opencode-2.md](docs/opencode-2.md) — `plugin/opencode2` only |
| **Other agents** | [Coding-agent compatibility](#coding-agent-compatibility) |

Do not load the 1.x and 2.x entrypoints in the same host.

OpenCode 1.x (`~/.config/opencode/opencode.json`):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugin": ["cursor-opencode-provider"]
}
```

OpenCode 2.x (prefer a dedicated `OPENCODE_CONFIG_DIR`):

```json
{
  "plugins": ["cursor-opencode-provider/plugin/opencode2"]
}
```

```bash
npm install cursor-opencode-provider   # or: bun add cursor-opencode-provider
# pin if desired: cursor-opencode-provider@0.9.0
```

From source: `git clone … && bun install && bun run build`. Local clones, `plugin/v2`, and leftover `providers.cursor` cleanup are in the host guides.

## OpenCode setup

Follow [OpenCode 1.x](docs/opencode-1.md) or [OpenCode 2.x](docs/opencode-2.md) for host config and local wiring.

### Authenticate

| Host | How |
|------|-----|
| **1.x** | `opencode auth login` → **cursor** |
| **2.x** | `/connect` → **Cursor** (`CURSOR_API_KEY` is also picked up) |

Then use **browser login** (PKCE) or paste a legacy (`crsr_…`) or fine-grained (`grok_…`) API key from the [Cursor API Keys page](https://cursor.com/dashboard/api). For a fine-grained key, select the [Sign in to the Cursor CLI and SDK permission](https://docs.grok.com/build/agents-window/security/api-keys#permissions).

After login, models land in `<host-cache>/cursor-models.json`. Conversation snapshots live under `<host-cache>/cursor-conversations/` (gzip protobuf, one file per host session). Retention defaults to 7 days via [`CURSOR_PROVIDER_CACHE_TTL_MS`](#environment-variables) in this fork (24 h upstream). A missing, empty, expired, or old-schema model cache is refreshed during config load when Cursor auth is available; an existing stale cache stays usable if refresh fails. OpenCode 2.x also rechecks the model catalog after expiry on host activity; a failed refresh keeps the last good catalog.

### Paths (host cache)

Resolved in order: `createCursor({ cacheDir })` → structural host path bridge → native OpenCode (`$XDG_CACHE_HOME/opencode` or `~/.cache/opencode`).

| Kind | Default (OpenCode) |
|------|--------------------|
| Model / conversation cache | `~/.cache/opencode/` |
| Project metadata (`agent-tools`, terminals, …) | `~/.cache/opencode/projects/<slug>/` |
| Auth (`auth.json`) | `~/.local/share/opencode/` (`$XDG_DATA_HOME/opencode/` when set) |
| Config | `~/.config/opencode/` |

### Select a model

```bash
opencode run --model cursor/composer-2.5 "Hello from Cursor via OpenCode"
```

#### Variants

Cursor parameters (effort, thinking, fast, context tier, …) appear as OpenCode model variants. The TUI variant dialog / `variant_cycle` (default `ctrl+t`) selects them; the map is sent as `requested_model.parameters`.

Picker keys are the **delta after the model name** (`High`, `No Thinking Low`, `High 500k`), not Cursor's full display string. Fast / dedicated-tier entries also drop a redundant `Fast` or tier token. An empty delta is keyed `Standard` (OpenCode reserves `default` for "no variant"). A pick saved under an old full-name key (for example `grok-4.7#Grok 4.7 High 500k`) no longer matches until re-selected: 1.x uses the entry default meanwhile; 2.x rejects the prompt.

#### 1M / long context and Fast

When Cursor offers a long-context tier, the plugin adds `<id>-1m` (and similar for other marked tiers such as `grok-4.7-500k`) with that window's `limit.context`, only that tier's variants, and the real Cursor id in `options.cursorModelId`. Output limit is `128000` on 1M entries (`32000` on base).

A published Fast rate becomes `<id>-fast` (or `<id>-1m-fast`). Reselect any saved Fast choice under the new entry.

Context limits prefer live `AvailableModels`, then the generated Cursor docs table, then a `200000` fallback. Docs never invent variants Cursor did not advertise.

#### Image input and Max mode

Image input is advertised only for models with a positive probe in [`src/image-input-data.ts`](src/image-input-data.ts). Probe with `bun run generate:images`; check coverage with `bun run generate:images:check`. Attachments go through Cursor's selected-images path; generated images save via `cursor_image_save` under host write permissions. Cursor's copies of a Run's input images are answered on Cursor's own exec channel and dropped, so they are never staged or written to disk.

Max mode follows Cursor's variant markers (including `*-1m` and other max tiers) or `providerOptions.cursor.maxMode`. There is no separate Max Mode chrome in OpenCode.

#### Compaction

On a Cursor model, OpenCode compaction uses Cursor's own `summarize_action` in place (same conversation), not a reminted history dump. Mid-turn compaction ends the held turn first, then summarizes once. OpenCode 2.x answers the `compaction` hook with that summary. Foreign-provider compaction still rebases from host history — see [OpenCode 2.x](docs/opencode-2.md#compaction-with-another-provider).

#### Fast variants with distinct prices

When a model has a published Fast rate, the plugin exposes a separate OpenCode entry `<model-id>-fast`, such as `composer-2.5-fast`, `gpt-5.5-fast`, or `claude-fable-5-2-fast`:

- only the Fast variants in its picker, with `" Fast"` in the catalog name
- the real Cursor model id in `options.cursorModelId`, plus default Fast variant parameters
- its own `cost` row (`composer-2.5-fast` is not nested under `composer-2.5`)

Combinations with long context use `<id>-1m-fast` where Cursor offers them. If you saved a Fast variant under a base model that now has a separate Fast entry, select the new model and pick its effort again.

#### Context limit sources

The provider resolves each catalog context limit in this order:

1. Live `AvailableModels` metadata (variant `context` parameters first, then context-limit fields)
2. Cursor’s published model table, generated from [`docs.md`](https://cursor.com/docs.md) alongside pricing data
3. A conservative `200000` fallback when neither source publishes a limit

The docs fallback only fills static catalog metadata. It does not invent Cursor variants or enable a long-context tier that `AvailableModels` did not advertise.

OpenCode 2.x can summarize with another provider's model. A committed summary
rebases the next Cursor turn onto compacted host history; failed or unused
background summaries keep the warm conversation. The requirement survives
restart. See [foreign compaction](docs/opencode-2.md#compaction-with-another-provider).

#### Model families

Catalog entries derive a models.dev-style `family` from the Cursor model id (`claude-haiku-4-5` → `claude-haiku`, `gpt-5.6-luna` → `gpt-luna`). Version segments and trailing `-1m` / `-fast` suffixes do not split families; Kimi keeps its major generation (`kimi-k2.7-code` → `kimi-k2`). Auto (`default`) has no derived family. A non-empty family supplied in cached model metadata takes precedence; the live `AvailableModels` schema has no family field.

OpenCode uses family metadata to select a small model for session titles (2.x: `gpt-luna`, `gemini-flash-lite`, `gemini-flash`, `claude-haiku`; 1.x: `gemini-flash`, `gpt-nano`, `claude-haiku`). If no eligible family is available, titles fall back to the session model. To override this selection, set the `title` agent's `model` on either major, or `small_model` on 1.x. Compaction summaries use the host's compaction model selection; this metadata does not move them to the small model. OpenCode 2.x's model-listing tool shows one entry per family unless asked for all.

#### Image input

OpenCode 1.x and 2.x advertise image input for models with a positive live
Cursor probe in [`src/image-input-data.ts`](src/image-input-data.ts). Other
models appear as text-only. Model output remains text.

Run `bun run generate:images` to probe newly listed models and
`bun run generate:images:check` to check coverage for your account's catalog.
Retest a recorded model with `bun run generate:images -- --model <id>`.

OpenCode image file parts are decoded from bytes, base64/data URLs, local file URLs, or HTTP(S) URLs and sent through Cursor's `UserMessage.selected_context.selected_images` field. Fresh and rebased Runs normalize the same image formats as held-Run continuations, including AI SDK `image-data` / `image-url` and OpenCode attachment URLs. A Run that resumes a checkpoint skips the history images that exact checkpoint is known to hold (by content hash, recorded when a turn ends on a checkpoint of its own and kept in the restart snapshot); a Run without a checkpoint sends them all. Earlier images that no longer fit the 20 MiB image budget are left out with a note, so a text follow-up still works; this turn's own attachments past the budget fail the request.

On a held-open Run, an image read returns bytes in `ReadSuccess.data` (including GenerateImage reference reads), and MCP tool images return as `McpImageContent` items after the success text (`McpToolResultContentItem` field 2). Detached media is attributed only where OpenCode's result order and markers establish its owner; ambiguous images stay available through history instead of being attached to an unrelated tool. A host instruction update beside a native read uses Cursor's context-injection channel because read text and bytes are mutually exclusive.

One 20 MiB decoded-byte budget covers all image-bearing pending results in a continuation, without Cursor CLI's resize/re-encode step. Unreadable or oversized tool images are reported without blocking other results; cancellation still stops decoding. Other result shapes have no image field, so their images reach Cursor as history on the next fresh Run. Direct PDF, audio, and video attachments are unsupported; tool-result delivery only forwards image media.

#### Saving Cursor images

Generated images save through `cursor_image_save`, with the host's write
permissions. Cursor's copies of a Run's attached images do not: the provider
answers them on Cursor's own exec channel and drops them, so no bytes are
staged and no file is written. Pending images and saves
in progress share a 400 MiB payload-byte budget across the process, with a
50 MiB per-image limit. A new image that does not fit is refused before issuing
a save handle; it never evicts an existing unexpired image. There is no
eight-image count limit. Unclaimed handles expire after 10 minutes. Once a save
claims an image, it retains its bytes and budget throughout
permission approval until completion or failure. Saving or discarding an image
frees capacity for another write.

#### Max mode

Cursor IDE has a separate **Max Mode** toggle that sets `requested_model.max_mode` and selects the default max variant. OpenCode has no equivalent custom toggle, so this provider approximates it:

- Selecting a variant that Cursor's model list marks as max mode sets wire `max_mode` to `true`, as Cursor CLI does. That covers `*-1m` models and other max tiers such as Grok 4.7's 500k variants; a variant without the marker falls back to `context=1m`
- A model Cursor reports as not supporting non-max mode always runs in max mode
- An explicit `providerOptions.cursor.maxMode` hint without a picked variant also turns it on and selects the declared max default, using its non-Fast twin when available. A tier with only Fast variants remains selectable

There is no independent Max Mode chrome in OpenCode beyond choosing the 1M model / long-context variant.

## Programmatic usage

```ts
import { createCursor } from "cursor-opencode-provider"

const cursor = createCursor({
  name: "cursor",
  accessToken: process.env.CURSOR_ACCESS_TOKEN,
  // apiBaseURL, agentBaseURL, cacheDir, telemetryEnabled, retry, continuation
})

const model = cursor.languageModel("composer-2.5")
```

One credential source, first wins: `getAccessToken` (renewable), then `accessToken` (JWT as-is), then `apiKey` (`crsr_…` or `grok_…`, exchanged near expiry). Legacy `baseURL` aliases `agentBaseURL`. Without an explicit agent host, `GetServerConfig` resolves an HTTPS `*.cursor.sh` Run host once per process (in memory only).

Shell results, terminal files, and `agent-tools/` spills are covered in [OpenCode 1.x](docs/opencode-1.md#shell-failures-and-interruption) and [OpenCode 2.x](docs/opencode-2.md#feature-parity-vs-the-classic-plugin). Retry budgets and `CURSOR_ENDLESS_RETRIES` match Cursor CLI's Run loop with the same safety cutoffs (two stream-without-checkpoint resumes; 180 s stall window).

## Environment variables

| Variable | Description |
|----------|-------------|
| `CURSOR_WEBSITE_URL` | Override OAuth login base URL (default `https://cursor.com`) |
| `CURSOR_API_BASE_URL` | Override API base for auth, model discovery, and `GetServerConfig` agent URL resolution (default `https://api2.cursor.sh`) |
| `CURSOR_GET_SERVER_CONFIG_TELEMETRY` | Set to `1` or `true` to opt the `GetServerConfig` lookup into telemetry in OpenCode/plugin usage |
| `HTTPS_PROXY` / `https_proxy` | HTTP CONNECT proxy for HTTPS. Bun `fetch` uses this for unary RPCs; the Run HTTP/2 session also tunnels through it (see `NO_PROXY`). The Run tunnel supports only `http://` proxy URLs (Basic auth via userinfo); `https://` and SOCKS proxy URLs leave the Run on a direct connection. `HTTP_PROXY` is not used for HTTPS |
| `NO_PROXY` / `no_proxy` | Comma/space hosts that bypass the proxy (`*`, exact host, or `.suffix` / `suffix` domain forms; a `host:port` entry bypasses only that port) |
| `CURSOR_ENDLESS_RETRIES` | Set to `1` or `true` to bypass retry count limits; off by default. Safety cutoffs and host retry limits still apply. See [retry limits](#retry-limits). |
| `CURSOR_PROGRESS_CONTINUATION` | Set to `0`, `false`, `off` or `no` (any case, surrounding whitespace ignored) to turn off the [progress-only follow-up Run](#known-limitations). On by default; any other value leaves it on. Read from the OpenCode process (or daemon) environment at each turn end. |
| `CURSOR_PROVIDER_DEBUG` | Set to `1` or `true` to enable wire-level debug logging; `2` or `verbose` adds a line per wire frame and KV message and the full advertised tool list on every request (in `rotate` mode, level 1 lists each distinct tool list once per log file, again at least every 10 minutes, and refers to it by `tools=<hash>`) |
| `CURSOR_PROVIDER_RECOVERY_DEBUG` | Set to `1` or `true` for recovery metadata only (session/call IDs, elapsed time, checkpoints, guard decisions). Uses the same log path and retention policy; leave full debug off to exclude payload traces. |
| `CURSOR_PROVIDER_DEBUG_FILE` | Debug log path (default: `debug-<pid>.log` under `$TMPDIR/cursor-provider-logs-<uid>/`) |
| `CURSOR_PROVIDER_DEBUG_LOG_MODE` | `trim` (default) keeps the recent tail in place; `rotate` keeps numbered archives. Applies to full and recovery-only logs. See [rotation](docs/cache-log-runbook.md#numbered-rotation). |
| `CURSOR_PROVIDER_DEBUG_ROTATE_MAX_BYTES` | Rotation threshold in bytes; default `52428800` (50 MiB). Used only in `rotate` mode. |
| `CURSOR_PROVIDER_DEBUG_ROTATE_BACKUPS` | Number of archives to retain, from `1` to `100`; default `5`. `.1` is newest. Used only in `rotate` mode. |
| `CURSOR_PROVIDER_CACHE_TTL_MS` | Retention for persisted conversation snapshots in milliseconds (default `604800000`, 7 days in this fork; 24 h upstream). Accepts a positive safe integer in decimal digits with optional surrounding whitespace. Other values use the default. Both OpenCode majors read it. Abandoned `.tmp` writer files still expire after the fixed 24 h. |
| `CURSOR_AGENT_TRANSCRIPTS_FOLDER` | Optional folder containing past-chat transcripts, advertised to Cursor on OpenCode 1.x and 2.x. Sent only if it is an existing directory; unset, empty, missing, non-directory, or unstatable paths are omitted. Relative paths resolve against the workspace. The provider does not create the folder or write transcripts. |
| `CURSOR_OPENCODE2_DEV_ENTRY` | **Local OpenCode 2.x only.** Absolute path to a built entry file (usually `dist/index.js`). Publishes the AI SDK package as `aisdk:file://…` for that file ahead of every other choice, including a registry install. A local build is detected without it. Export it **before** `opencode2 service start`, then restart after rebuilds. Unset in production. See [OpenCode 2.x local clone](docs/opencode-2.md#from-a-local-clone). |
| `CURSOR_OPENCODE2_USE_LOCAL_DIST` | **OpenCode 2.x only.** A plugin loaded from a local build outside `node_modules` publishes that build's `dist/index.js` as its AI SDK package. Set to `0` to publish `aisdk:cursor-opencode-provider` instead. `CURSOR_OPENCODE2_DEV_ENTRY` still takes priority. Read when the plugin loads. |
| `CURSOR_OPENCODE2_TODOS` | **OpenCode 2.x only.** Set to `1` or `true` to register plugin-owned `todowrite`/`todoread` (in-memory; no TUI sidebar). Off by default. OpenCode 1.x still uses the host builtin. |
| `XDG_CACHE_HOME` | Base for native OpenCode cache (`$XDG_CACHE_HOME/opencode/`) when no explicit `cacheDir` or structural host path bridge is installed |
| `XDG_DATA_HOME` | When set, OpenCode `auth.json` is read from `$XDG_DATA_HOME/opencode/` instead of `~/.local/share/opencode/` |

Set the same `CURSOR_PROVIDER_CACHE_TTL_MS` in every OpenCode process that shares a cache directory, including the daemon. A process with a shorter window can remove snapshots the others could still restore. A longer window keeps more snapshots eligible for reuse and can increase disk usage. A retained checkpoint can still require a history rebuild if Cursor cannot resume it.

Set `CURSOR_AGENT_TRANSCRIPTS_FOLDER` before starting OpenCode (or its daemon). The folder is checked when a conversation's RequestContext base is first built and stays frozen for that conversation; start a new session after changing the setting.

`createCursor({ agentBaseURL })` overrides the agent Run host. When unset, the provider resolves the host from Cursor's `GetServerConfig` API (`agentUrlConfig.agentnUrl`, region-specific — e.g. `agentn.us.api5.cursor.sh`, `agent-gcpp-uswest.api5.cursor.sh`) once per process and holds it in memory (never written to disk), so a held-open Run stream is never repointed mid-session. Explicit agent overrides and GetServerConfig results are validated as HTTPS `*.cursor.sh` hosts (Cursor's agent hostnames vary and may change); non-`cursor.sh` hosts are rejected. Shared HTTP/2 connections are rotated before they become server-aged, while existing Runs may finish on their original connection. The lookup sends `{ "telem_enabled": false }` by default; set `telemetryEnabled: true` in provider config, or `CURSOR_GET_SERVER_CONFIG_TELEMETRY=1` for OpenCode/plugin usage, to opt in. If the lookup fails or does not return a valid Cursor agent host, the model call fails clearly instead of falling back to `agentn.global.api5.cursor.sh`.

## Development

Docs index: [docs/README.md](docs/README.md). Review harness: [docs/review-harness.md](docs/review-harness.md). Architecture and release gates: [AGENTS.md](AGENTS.md).

```bash
bun install
bun run build
bun run typecheck
bun test
bun run test:node-http2
bun run live-test           # needs CURSOR_API_KEY
bun run generate:pricing && bun run check:pricing
bun run generate:images     # live image probes; :check for coverage
```

Cross-platform harness: `python3 -B scripts/test-harness.py` (`--diagnose` for prerequisites).

**HARD STOP before a version bump or `v*` tag:** in the same session, `generate:pricing` + `check:pricing` (map new display names, commit pricing data), `generate:images` (commit `image-input-data.ts`), finalize [`CHANGELOG.md`](CHANGELOG.md), **then** bump `package.json` / tag. Publish CI regenerates rates as a backstop only.

### Sync this fork

Run `./scripts/sync-upstream.sh` from a clean checkout with `origin` and
`upstream` configured. It merges upstream (and any topic listed in the script)
in a scratch worktree, leaving the current checkout and build alone. If all checks
pass, it prints a fast-forward push for the exact tested commit. It does not
push, rebase published branches, or install the candidate into OpenCode.

This fork's `bun run build` uses `python3` to replace an existing `dist/` in one
operation on Linux or macOS. If the filesystem cannot exchange directories,
the build fails with the previous `dist/` intact.

## Architecture

```
OpenCode
  └── CursorPlugin (auth, model cache)
        └── createCursor() → LanguageModelV3
              ├── session / activity   held Run + exec bridge
              ├── protocol/            protobuf, tools, thinking
              └── transport/           Connect-RPC HTTP/2
```

Module ownership and invariants live in [AGENTS.md](AGENTS.md). Cache / token / billing log reading: [docs/cache-log-runbook.md](docs/cache-log-runbook.md).

## Package exports

| Export | Contents |
|--------|----------|
| `.` | `createCursor`, classic plugin |
| `./plugin` | Classic OpenCode 1.x plugin |
| `./plugin/v2` | OpenCode 1.18 v2 (load beside classic) |
| `./plugin/opencode2` / `./server` | OpenCode 2.x plugin (`server` also re-exports classic for the 1.18 loader) |
| `./errors`, `./models`, `./pricing`, `./auth`, `./image-save` | Subpath APIs |

## Troubleshooting

| Symptom | What to try |
|---------|-------------|
| Disconnects / sleep-wake | `CURSOR_PROVIDER_RECOVERY_DEBUG=1`; search `recovery:` by `hostSessionId` |
| Auth / 401 mid-session | Browser sessions renew via `/oauth/token`; API keys re-exchange near JWT expiry. Sign in again if the session or key was rejected |
| Local 2.x loads npm package | Rebuild, load the worktree plugin (not `node_modules`), unset `CURSOR_OPENCODE2_USE_LOCAL_DIST`, restart; or set `CURSOR_OPENCODE2_DEV_ENTRY` |
| Silent HTTP 200 | Need `turn_ended` / trailers; enable `CURSOR_PROVIDER_DEBUG=1` |
| Wire dumps | `CURSOR_PROVIDER_DEBUG=1` or `2`; optional `CURSOR_PROVIDER_DEBUG_FILE` |

## Security

Trust model and reporting: [SECURITY.md](SECURITY.md). Disclaimer: [DISCLAIMER.md](DISCLAIMER.md).

## Known limitations

- **Native planning calls and handoffs** — follow Cursor's advertised invocation route: call a supplied top-level function directly, or discover and invoke a dynamically listed tool through GetDynamicTools / CallDynamicTool with its namespace, tool name and arguments. This applies to SwitchMode, CreatePlan and GenerateImage too; discovery alone neither invokes a tool nor installs a new top-level function. Routes are per tool and per turn: SwitchMode can be dynamic while the following plan turn supplies CreatePlan directly. Where an approved switch resumes in the host's plan agent after the current turn, that turn ends before any further tool call; the following plan turn records the plan. Debug logs include server-side native discovery errors as well as MCP invocation errors, without replaying either as host execution.
- **Personal use / ToS** — this provider speaks Cursor’s private agent protocol (CLI-shaped client identity). Use only with an account you own; Cursor may change or restrict the API without notice.
- **Accepted checkpoint counts control displayed totals** — AI SDK input + output equal the accepted checkpoint's `used_tokens`. An unexplained conversation-only spike can retain the previous reading with `source: "checkpoint-held-spike", stale: true` and `rawUsedTokens` in context metadata. Duplicate updates in one observation do not confirm it; an independent high reading does. After a known model change or image, the next measured reading is accepted as the new baseline; later spikes still need confirmation. See the [confirmation policy and limits](docs/checkpoint-occupancy.md). Tool steps estimate streamed text, reasoning and tool input at characters / 4, capped to preserve the step's estimated cost. The last step reports Cursor's Run-wide output and reasoning minus that Run's delivered estimates; any remainder too large for occupancy waits for a later turn-end. Estimates can exceed Cursor's counts and cannot be retracted, but their excess never reduces a later Run's output. Finishes with occupancy keep at least one output token for the host display. Per-step tok/s is approximate because Cursor supplies exact output only at Run end. The input/cache split is synthetic for cost reporting; exact aggregate request counters remain under `providerMetadata.cursor.*Raw`. A retained previous checkpoint is marked `source: "checkpoint-previous-turn", stale: true`; without any snapshot standard usage stays zero and context metadata is absent. Compaction replaces occupancy with the smaller checkpoint total.
- **Cost reporting has bounded settlement** — tool steps estimate one model call from occupancy and the previous step's cached prefix. A final `TurnEnded` replaces that Run's estimates with its aggregate counters priced at published catalog rates, then shapes the final step toward the outstanding balance. If the Run closes before those counters arrive, its charges remain unconfirmed estimates (`sessionEstimatedUsd`) and never become credits against later Runs. OpenCode 2.x prices that split; OpenCode 1.x receives the same amount in `providerMetadata.copilot.totalNanoAiu`. Whole-token rounding, a positive minimum price, and the snapshot's maximum price can prevent exact settlement. Reporting output at its output rate can raise that minimum when previous steps have already billed more than the catalog estimate. Negative balances cannot refund earlier charges; positive or negative remainders carry to later priced turn-ends and may persist. Missing occupancy or unpublished rates (Auto) bill zero and cannot settle an earlier remainder. The ledger is shared by package copies in one process, holds at most 1,024 recently written sessions, and resets on process restart. User-configured host rate overrides are not visible to the provider. This is catalog-priced accounting, not a Cursor invoice: aggregate counters do not expose per-call prompt sizes or tier choices, so internal compaction or calls crossing pricing tiers cannot be priced exactly. The tier estimate uses final context minus Run-wide output, capped at aggregate input; this approximation can differ from the final host step's tier after earlier steps have reported output.
- **`request_context` from OpenCode** — each Run sends Cursor `RequestContext` with OpenCode's system prompt (its `AGENTS.md` / `instructions`, skill list, MCP instructions) plus the provider's interaction guidance as one always-apply rule, workspace env, git, layout, host-advertised `task`/`subagent` names, names-only tool overlay, and plugin lines. Cursor does not follow a client-seeded `system` message or an untyped rule, so the always-apply (`global`) rule is the channel that makes `AGENTS.md` effective; the provider does not read instruction or skill files itself. Merged `opencode.json` is still read for MCP server ids, plugin lists, and interaction guidance. Expensive workspace state (environment, repository, git, and layout) is frozen per Cursor conversation and persisted for restart recovery. Tools/MCP names, host subagents, and plugin metadata are rediscovered each Run then epoch-held (equal ids keep frozen bytes; new ids append); unchanged overlays reuse byte-identical encoded context. Concurrent first Runs share one base build. Compaction transfers the stable workspace base to the new conversation and refreshes its capability overlay. Its canonical root is also used by the [injected system guidance](#injected-system-guidance). Cursor-only cloud/sandbox marketplace surfaces are omitted. `env.workspace_paths` / `process_working_directory` stay on the real git workspace; Cursor's metadata root (`project_folder`, MCP `workspace_project_dir`, and managed runtime folders) is advertised under `<host-cache>/projects/<slug>/` (using OpenCode's native cache directory by default) so dumps like `agent-tools/` do not land in the repo. OpenCode remains the permission authority: its coarse allow/ask/deny configuration is not fabricated into Cursor's unrelated allow/block instruction-list messages.
- **Configured MCP tools keep their upstream server id** — OpenCode builtins and plugin/custom tools are advertised under a synthetic `opencode` MCP server. Tools whose flattened name matches an MCP server in merged `opencode.json` configuration (`github_create_pull_request`, …) are grouped under that server's `provider_identifier` in the dynamic catalog (`github`, …). Unknown underscore-containing names stay under `opencode` rather than being guessed incorrectly. Cursor's MCP-state exec probe is answered from the same advertised descriptors before the actual tool request, using the full canonical tool-definition identity required by native `get_mcp_tools` / GetDynamicTools; exec still reconstructs the full OpenCode tool id. That discovery call is Cursor-native (not an OpenCode catalog tool). Oversized catalogs spill through `write_args` into `agent-tools/<uuid>.txt`; `WriteSuccess.path` echoes the requested path so the model receives a real `filePath` instead of an empty spill.
- **Display completions are notifications, not execution requests** — Cursor `tool_call_*` frames use a typed `ToolCall` oneof. The provider decodes them for diagnostics but only mirrors finalized todo/plan state (`update_todos_tool_call` → `todowrite`, `read_todos_tool_call` → `todoread`, `create_plan_tool_call` → `todowrite`); the completed payload already contains the authoritative final list. Interactive, data-returning, and side-effecting completions are never replayed as new tools because their result could not be returned to Cursor. Exec-backed native subagent/Task and Pi read/bash/edit/write/grep/find/ls calls use their typed request/result fields instead. Unknown display variants are logged. Cursor CLI exec request/result pairs are inventoried by field and name in [`src/protocol/exec-variants.ts`](src/protocol/exec-variants.ts). Known-but-unsupported variants are soft-denied on the held Run with a populated typed error/`rejected`/`allowlisted:false` result (or `throw` when the CLI has no typed error shape) so the turn continues; unknown future request fields still fail the Run explicitly rather than receiving a guessed response that could deadlock it.
- **Progress-only fragments can get one continuation** — if a real tool-enabled turn ends with a short progress fragment ("Checking the workspace", "Looking into it now") and no host tool call, the provider opens one follow-up Run with a synthetic user nudge so the model can call a listed tool or finish the answer. Complete answers that merely start with those verbs are not continued. Title/compaction turns (`allowTools=false`) never continue. The follow-up uses the conversation checkpoint. If opening it fails, the original turn still ends successfully. Set `CURSOR_PROGRESS_CONTINUATION=0` (or `false`, `off`, `no`) to end such a turn with the fragment. The opt-out removes only this nudge: early steers Cursor did not take are still sent as a follow-up Run, and tool turns and checkpoints are unchanged.
- **Private Git diff requests use native tools** — Cursor's private `git_diff_request` has no host permission callback. It receives a typed refusal directing the model to the advertised native shell, where OpenCode scans and authorizes the command before execution.
- **Tool availability is per OpenCode agent** — Cursor can request native capabilities such as Task even when a child or restricted OpenCode agent did not advertise the corresponding host tool. The provider prompts Cursor with the exact current catalog and checks every decoded host-tool exec request against it. An unavailable request is answered on Cursor's correlated typed result channel and is never emitted as OpenCode's `invalid` tool.
- **Host web tools use collision-safe aliases** — Cursor sees `custom_websearch` / `custom_webfetch`, and the held Run maps each alias back to an executable OpenCode tool with its schema, permission check, and correlated result intact. OpenCode 2.x ships `websearch` as a direct, permission-gated catalog tool; this plugin supplies it an Exa provider through `ctx.websearch.transform` and aliases the host tool for Cursor. It does not add a second direct fallback because the native tool already owns its permission and execution path. Classic 1.x still registers `custom_websearch` through its permission-aware tool API to avoid OpenCode's reserved `websearch` id filter. Exact host `webfetch` is translated the same way. Cursor's UI-bound native web interactions stay disabled because their approval replies cannot carry OpenCode tool results.
- **MCP resource tools (`list_mcp_resources` / `read_mcp_resource`) also use collision-safe aliases, and Cursor's native resource exec is always answered** — OpenCode's resource tools (advertised only when a connected MCP server declares `capabilities.resources`) share bare names with two of Cursor's own native tool-call variants. Left unaliased, Cursor's client can route a call onto its native exec channel instead of the ordinary MCP tool path, which this provider does not translate — confirmed live: reading a resource was dispatched natively and killed the Run before this fix. The provider now aliases both names to `custom_list_mcp_resources` / `custom_read_mcp_resource` (same mechanism as web search/fetch) so normal calls execute through OpenCode's tools, and separately answers Cursor's native resource-exec fields directly on the protocol floor — an empty list, or a "server not found" error for read — so an unsolicited native request from Cursor can never fail the Run. Downloads (`download_path`) have no OpenCode equivalent and are always refused; binary resource content is subject to the same [50 KB / attachment-type limits](#known-limitations) as other tool results.
- **Background shells are non-interactive** — Cursor's native background-shell spawn and soft-background shell-stream timeouts are bridged through the advertised OS shell (`bash` on 1.x, `shell` on 2.x). Native OpenCode 2.x `background` calls keep the host's own job ownership and completion notices. With bash/zsh, the classic plugin keeps the original permission/UI command and executes the wrapper through `shell.env` (`BASH_ENV` / `ZDOTDIR`); OpenCode's non-interactive sh/dash argv ignores those startup variables, so the plugin uses a short `exec /bin/sh '<wrapper-file>'` command backed by the same private wrapper. Native background-spawn requests also carry a self-contained marker-producing fallback when the classic hooks are absent. Managed spawn/soft-background runners detach with `nohup`, write `terminals/<shell-id>.txt` under the pinned provider project root, and return a separate shell ID and supervisor PID (or typed timeout/exit) to Cursor; without managed storage the POSIX wrappers redirect output under `${TMPDIR:-/tmp}/cursor-opencode-{bg,shell}.*` and return the command's PID. Native polling and canonical metadata reads are answered directly by the provider. Private markers and OpenCode's `<shell_metadata>` envelope are stripped before storage/render, with a short still-running / started / timed-out status line left for the bash bubble. Requests that require `write_shell_stdin` are rejected explicitly because OpenCode does not expose an interactive background-process lifecycle through its AI SDK tool interface. The POSIX wrap path is not implemented for native Windows PowerShell/`cmd`.
- **Cursor-native AskQuestion reaches you through OpenCode's question tool** — when Cursor asks a clarifying question, the provider translates the interaction into the host `question` tool, so the prompt appears in OpenCode with its real options and your answer is mapped back to Cursor's option ids (an answer you type yourself becomes Cursor's freeform text). Questions Cursor marks as non-blocking are acknowledged immediately and answered later, matching Cursor CLI. If the current agent does not offer `question` — most subagents deny it, and compaction turns have no tools — the request is declined with that reason and the model asks in its reply instead.
- **Cursor-native SwitchMode follows each OpenCode generation's planning model** — on OpenCode 1.x, advertised `plan_enter` / `plan_exit` tools remain authoritative and Cursor waits for their approve/reject result. OpenCode 1.x without `plan_enter` (current releases advertise only `plan_exit`, behind `OPENCODE_EXPERIMENTAL_PLAN_MODE`) is switched into its own `plan` primary agent once the owning Run ends, through a synthetic `session.promptAsync` turn for that agent (only for sessions running one of the primary agents read from `app.agents()`); a CreatePlan raised before that switch is deferred to the plan-agent turn. Inside the `plan` agent, CreatePlan writes the plan to the session's plan file (OpenCode's `Session.plan` location, or the structural path bridge's `planFile`) and runs the `plan_exit` review; OpenCode moving the session to its build agent is the approval. Cursor's own mode follows the OpenCode agent on every turn (`UserMessage.mode`, as Cursor CLI sends it): choosing `plan` in the agent picker puts Cursor in plan mode, and leaving it ends Cursor plan mode. OpenCode 2.x replaced those tools with vendor-maintained primary `plan` / `build` agents, so its plugin applies an approved Cursor mode change through `session.switchAgent` after the owning Run is terminal; without a `plan_exit` tool, the plan is approved through CreatePlan's `question` prompt (below), and a Cursor SwitchMode out of the host `plan` agent is pointed there. On both generations, Cursor's read-only Ask mode (`chat`, `ask`, `search`, as Cursor CLI maps them) keeps the current agent and needs no host tool, so it is approved even under the `plan` agent or a session edit deny. Direct host UI agent switches are also observed. Host-agent and system-prompt changes keep the sticky Cursor conversation and frozen baseline; changed instructions arrive chronologically on the next user turn. Title/generation lifecycle prompts remain ephemeral and do not evict the primary cache. Provider-owned Cursor reminders remain the fallback when a host cannot switch agents.
- **Cursor image generation saves through OpenCode's permission where the host API exposes it** — Cursor generates the image on its servers and then writes it like any other file. The provider holds raw bytes and commits them through handle-only `cursor_image_save`. On the classic plugin/OCP surfaces it asks for the same permissions as a normal write (`external_directory`, then `edit`) before saving byte-for-byte. OpenCode 2.x's public plugin `ToolContext` has no permission-request method, so that entrypoint asserts the same `external_directory` and `edit` permissions on the actual target through the plugin's `ctx.permission.assert`, and refuses the save when the host provides no permission API. By default images land in the Cursor project folder under `assets/`, kept out of the git tree as agent artifacts. Cursor's copies of a Run's input images are answered on Cursor's exec channel and never written to disk. GenerateImage `reference_image_paths` use the same held-Run `ReadSuccess.data` path as an ordinary image `read` (no CLI resize; large refs may still hit the 20 MiB decode budget). The classic implementation is adapted from [`jkalasas/opencode-antigravity-image`](https://github.com/jkalasas/opencode-antigravity-image) (MIT) by jkalasas.
- **Returning after another provider answered reseeds foreign history** — a Cursor conversation only contains what Cursor itself produced. When the host's latest assistant turn in a session came from another provider or a local model, the provider starts a fresh Cursor conversation seeded with the full host history, tool results included, rather than resuming the old checkpoint that would hide the other model's work (and has been observed to end Runs with `Cursor API error (code=internal)`). If that history would fill more than 80% of the target model's context, the provider reports a context overflow before opening a Run so the host compacts first. Switching directly between Cursor models keeps the same conversation and checkpoint.
- **Cursor-native CreatePlan writes a host plan file, and executing it always needs the user's approval** — when Cursor raises `create_plan_request_query`, the provider prepares plain markdown and persists it through an advertised host `write` or patch tool where OpenCode itself keeps plans (never Cursor's `<home>/.cursor/plans`), with no Cursor YAML frontmatter: on OpenCode 1.x the session's `Session.plan` file (`<worktree>/.opencode/plans/<created>-<slug>.md` in a git project, else `<data>/plans/`); on OpenCode 2.x its Plan directory (`<home>/.opencode/plan/`). A structural path bridge, when installed, supplies the host's own location instead. When host permission permits saving the plan file, a session-wide edit deny keeps the saved plan visible and ends its turn before queued tools can run; change that rule in the client before approving implementation. A deny on the plan file itself prevents saving. Failed session-permission lookups are retried once, then block CreatePlan and implementing mode switches while ordinary requests remain usable. Host file permission may ask for the save; execution approval uses the first channel the host offers: a host plan-stage tool runs its native review; under the host `plan` agent with `plan_exit`, CreatePlan runs that review and the session moving to the build agent is the approval; otherwise, in plan mode, the plan is shown in the transcript and the advertised `question` tool asks whether to switch to the build agent and start implementing (Yes switches and continues; No or dismissal ends the turn; typed freeform feedback keeps this turn open in plan mode so the model can revise). With none of these the plan is recorded and the user switches to the build agent when they want it implemented. Empty args still get the CLI empty-`plan_uri` success ack. Display `create_plan_tool_call` continues to mirror into `todowrite` separately.
- **Other Cursor-native interaction queries remain headless** — remaining UI/approval *queries* (as distinct from display tool calls and the AskQuestion / SwitchMode / CreatePlan / GenerateImage bridges) still cannot be surfaced through the AI SDK provider interface. The normal system prompt redirects available web capabilities to executable host tools (`custom_websearch`, `custom_webfetch`); native web/PR/MCP/SCM requests are declined so they remain behind host tool permissions. Compaction prompts are unchanged. Unknown future interaction variants fail the turn explicitly instead of hanging the Run stream.
- **Compaction resets Cursor conversation state without resetting stable workspace context** — the classic plugin marks OpenCode's `compaction` agent explicitly. On those turns the provider mints an isolated Cursor `conversation_id`, drops the prior checkpoint + KV blobs, preserves real tool outputs as OpenCode-host observations in the seed history, and refuses execution during the summary itself. A host-empty catalog stays empty (including classic compaction); OpenCode 2.x compaction can carry a nonempty catalog, whose epoch advertisement is retained. The first normal turn then rebases once more onto a fresh conversation seeded with OpenCode's compacted prompt and normal system instructions, so the summary-agent checkpoint cannot suppress later tool calls. Across both id rotations, the stable workspace base and prior encoded-context comparison seed transfer. Each new epoch admits its own system-instructions baseline; tools, skills, agents, plugins, and MCP state are still rediscovered, and the complete context is reused only when its bytes remain identical. Ordinary no-tool / `toolChoice:none` calls do not reset conversation state. Debug logs include system-prompt and encoded RequestContext hashes for cache-prefix verification.
- **Conversation bindings survive provider restarts** — after each successful `TurnEnded`, the OpenCode-session binding, latest checkpoint, checkpoint-reachable KV blob graph, frozen request-context base, last real tool catalog, host agent, stable system-prompt hash, pending post-compaction rebase marker, deferred host notes (and, while a Run is in progress, the notes its own request carried), turn provenance, and early-steer receipts are atomically replaced in that session's private `<host-cache>/cursor-conversations/*.pb.gz` snapshot. The protobuf stores checkpoints, blob ids/data, and request context as bytes without JSON/base64 expansion, then gzip compresses the complete record. A checkpoint alone is insufficient: Cursor requests its referenced hashes through `get_blob` when the next Run starts. Reachability follows Cursor CLI's export traversal (turns, messages, steps, images, summaries, todos, prompts, and nested subagents), pruning superseded blobs; decode failure or a missing referenced hash conservatively retains the complete blob set. The stable OpenCode session id selects the file; Cursor conversation ids may rotate during compaction or a recovery/history rebase and remain inside the snapshot; agent and prompt changes alone do not rotate them. Independent files prevent concurrent OpenCode processes from losing unrelated sessions by replacing a shared aggregate cache. On-demand hydration accepts records updated within `CURSOR_PROVIDER_CACHE_TTL_MS` (7 days by default in this fork); independent maintenance reads only bounded metadata prefixes and preserves concurrently published replacement files. Payload/checksum validation runs on restoration, and filesystem modification times never determine retention. A save that fails invalidates the older snapshot and its quarantined copies in the same write lane, since their checkpoints lack the turns since. This needs no new directory or inode, so a full disk does not prevent invalidation; empty files are collected later, and the next restart starts from host history until a later save lands. If a returning module copy cannot read the latest snapshot, it drops its own older checkpoint before the request falls back to host history. Experimental legacy JSON snapshots are discarded rather than migrated. Debug logs report hydration as `restored`, `missing`, `invalid`, or `expired`, plus the compressed and protobuf snapshot sizes. The restored catalog can retain epoch advertisement, but never grants execution permission: each turn uses its own permitted set, and a host-empty call still advertises `[]`. The recent-session binding index uses a 256-session LRU bound; eviction removes its lookup pointer while retaining checkpoint, blob, and frozen-context state for warm reuse.
- **Oversized / incomplete checkpoint graphs warn but do not remint** — before reusing a checkpoint, the provider measures its reachable KV graph. State above 100 MiB (Cursor CLI export/transfer budget) or an incomplete graph is logged (`action=warm-reuse`) and the sticky conversation is kept, matching CLI soft-reuse. KV, request-context, MCP-state, interaction, and heartbeat writes are ordered per Run and await HTTP/2 drain, so a large blob reply cannot create an unbounded queue later misreported as heartbeat backpressure. Uploads have no fixed drain deadline; stream termination and the read-idle watchdog bound failed connections. Stopping a turn cancels its initial, tool-result, or replacement upload, while the normal abort after a tool step keeps that Run open for its results. Debug logs distinguish checkpoint-envelope bytes, reachable blob bytes, seed size, and encoded Run-request estimate; raw blob bytes are never presented as tokens.
- **Edit rows can appear before the call is complete** — an announced edit opens a host tool row while Cursor streams its arguments. The eventual exec binds that row; if no call arrives, the provider closes it without asking the host to execute incomplete arguments ([early rows](src/early-tool-rows.ts)): with Cursor's own result when Cursor finished the edit itself (such as a string it could not find), as a completed note when another call ran first and this one comes later, and as failed only when the Run ended without it. A refused exec fails the row with the refusal reason, including when another call follows in the same step and when Cursor later reports a different completion. This includes `turn_ended` while other host tool results remain pending. An edit Cursor fails after reading the file shows as a failed row with Cursor's error even when no early row was open. Failure labels use the permitted catalog without reading target files. An edit whose file read must first go through OpenCode's `read` (any existing file) opens no early row: that read is the call's first exec and would close the row as a failed edit. When the call runs as a host tool the row did not predict (a rewrite with unchanged content stays a `write`, and a binary write is staged as the image save tool), the row completes with a note naming that call; OpenCode 2.x does not allow a started row to change its tool name.
- **Large uploads share a connection without the default 10 MB bottleneck** — direct and proxied Run connections use a 256 MB session-memory limit. This prevents queued sibling requests, or one large Node upload on a slow uplink, from triggering the default `NGHTTP2_ENHANCE_YOUR_CALM` refusal. The limit remains finite. Cached connections hold the process alive only while a Run or health-check ping is active, so an idle connection does not prevent a headless process from exiting ([transport](src/transport/connect.ts)).
- **A quiet model or a running tool is still active** — every inbound frame, including heartbeats while a model composes tool arguments, renews Run liveness. Pending host execs receive client heartbeats; while tools run, the provider continues answering Cursor's KV requests and exec aborts. Open permission/question prompts and active descendant tools renew held Runs; a running tool can extend its lease up to four hours from its own start ([Run reader and heartbeats](src/language-model.ts), [leases](src/session.ts), [activity](src/activity.ts)).
- **Requests not yet checkpointed survive failed turns** — the next turn on the same checkpoint carries the missing request, including after a restart. Repeated retries do not stack copies of the same interruption note. A newer checkpoint, host Stop or rebuild from host history clears that carryover ([request tracking](src/lost-request.ts)).
- **Interrupted Runs resume from checkpoints** — a remote EOF, Connect end-stream, or trailer error is never emitted as a successful `stop`. When the failed Run produced an eligible checkpoint, the provider opens a new RPC for the same conversation and sends that state with `ResumeAction`, so completed text and tool work are not replayed. Before any stateful output, an interruption without a checkpoint can still rebase from OpenCode history. Stateful interruptions without a checkpoint are surfaced because replay would be ambiguous; retry exhaustion remains explicit. A transport closure after `turn_ended` is treated as successful completion.
- **Large reads are capped by OpenCode, and the cap is reported** — OpenCode 1.x `read` stops at `MAX_BYTES = 50 * 1024` and appends `(Output capped at 50 KB. Showing lines X-Y. Use offset=N to continue.)`. OpenCode 2.x prints `Read file <path>, lines <start>-<end>` with `N: ` prefixes and, when the page ends before EOF, `[Output truncated. Continue reading with offset: N]` (50 KB or 2,000 lines); it also shortens each individual line after 2,000 characters. The provider strips either envelope before returning content to Cursor so the model cannot echo wrappers into a later write, but it re-states every partial result: a native read appends a `[Partial read: …]` marker after the content, an MCP read gets a separate notice content item, and a Pi read carries structured `PiReadExecSuccess.truncation`. Relative grep, glob, and directory entries are resolved against the workspace root. Shell stdout reaches Cursor verbatim, including whitespace around internal wrapper markers; failed streams retain partial output. Successful timeout-shaped stdout remains text. Checkpointed turns, which do not resend the system prompt, get that same root on the user message. The structured `truncated` flag alone is not enough — verified against live `gpt-5.4-mini` and `grok-4.5` sessions, both of which asserted "highly confident" that partial content was the whole file until the textual marker was added. Deliberately paged reads (explicit `offset`/`limit`) are not marked unless the host also hits the byte cap or character-truncates a line. Whole-file writes and overwriting `Add File` patches that echo the marker are rejected before OpenCode executes them; targeted edits remain possible, including edits to source that quotes the warning text. Cursor's private legacy-edit read is handled separately as described above, so an edit can operate on a workspace file larger than 50 KB without turning the capped preview into a replacement. The cap is hardcoded in OpenCode's read tool — it is not the configurable `tool_output.max_bytes`, which governs `Truncate.Service` and not read's line accumulation — so ordinary model reads still require paging with `offset`.
- **No fallback models** — if Cursor’s `AvailableModels` API is unreachable and there is no local cache, the provider exposes no models.

## Changelog

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
