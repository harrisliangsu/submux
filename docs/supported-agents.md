# Supported Agent CLI Backends

`submux` ships **7 built-in Phase 1 Agent CLI adapters** managed by `AdapterRegistry` ([src/adapters/registry.ts](../src/adapters/registry.ts)). Every backend is probed for both executable availability and real provider authentication before it can participate in Smart Routing.

---

## Discovery and refresh

Open **Agents** to see pending checks and completed results as each CLI responds. Progress counts checked entries, including errors. The ready count only includes available agents. The queue and performance views do not read the catalog. **Refresh changes** retries missing, expired and unavailable entries. Other rows retain their last result and timestamp. Background checks share work already in progress. The console interval defaults to one minute and can be set to an hour in Settings. To see a login or model change immediately, refresh that row or use **Force refresh all**. The displayed duration is the last measured probe. Execution still checks availability independently.

Kimi, Pi and Qoder overlap version and catalog reads. Pi still validates the catalog's providers. Antigravity still uses `agy models`. Slow provider calls and retries can determine the time to finish all entries. Inspect individual timings and errors with [the catalog benchmark](../benchmarks/README.md#multiple-objectives-and-agent-discovery).

## Readiness States

| Status | `available` | Meaning | Smart Routing |
|---|:-:|---|---|
| **`ready`** | `true` | CLI binary is installed, healthy, and has at least one authenticated provider (or built-in free models for OpenCode) | Eligible (unless toggled off in **Agents**) |
| **`unauthenticated`** | `false` | CLI binary is installed, but no signed-in provider or API key was detected; displays the exact login command | Never selected |
| **`not_installed`** | `false` | CLI binary was not found in `PATH`, login shell `PATH`, or env override | Never selected |
| **`error`** | `false` | CLI binary exists but failed its version/health probe | Never selected |

---

## Backend Matrix (7 Built-In Adapters)

| Backend ID | Agent CLI | Binary / Env Override | Supported Permissions | Auth / Provider Detection | Sign-in Hint |
|---|---|---|---|---|---|
| `agy` | **Antigravity CLI** | `agy` / `SUBMUX_AGY_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `agy models` succeeds with available models (automatically aggregates `*-low/medium/high/xhigh` effort variants into canonical models) | `agy login` |
| `codex` | **Codex CLI** | `codex` / `SUBMUX_CODEX_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `~/.codex/auth.json`, `OPENAI_API_KEY`, or `codex login status`; models from `~/.codex/models_cache.json` / `config.toml` | `codex login` |
| `kimi` | **Kimi Code CLI** | `kimi` / `SUBMUX_KIMI_PATH` | `workspace-write`, `workspace-exec`, `full-access` *(no `read-only`)* | `kimi provider list --json` returns configured providers & models | `kimi login` |
| `grok` | **Grok Build** | `grok` / `SUBMUX_GROK_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `grok models` authentication check (detects `You are not authenticated.`), `~/.grok/auth.json`, or `XAI_API_KEY` / `GROK_API_KEY` | `grok login` |
| `opencode` | **OpenCode** | `opencode` / `SUBMUX_OPENCODE_PATH` | `workspace-write`, `workspace-exec`, `full-access` *(no `read-only`)* | `opencode auth list`, env keys, or built-in `opencode/*-free` models (built-in free tier counts as `ready`) | `opencode auth login` |
| `pi` | **Pi** | `pi` / `SUBMUX_PI_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `pi --list-models` validated against live `pi auth check --json` (excludes expired/revoked OAuth grants automatically) | `pi auth login <provider>` |
| `qoder` | **Qoder CLI** | `qoder` / `SUBMUX_QODER_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `qoder --list-models` succeeds without auth errors | `qoder login` |

---

## Live guidance

Each adapter declares its method. The host uses [the same run and wait calls](reference.md#monitor-and-guide-long-work) across all agents. Check for `ready` before sending input. A CLI update may change which protocols are available.

| Agent | Method | Delivery point |
|---|---|---|
| Codex | Native | App Server confirms the expected turn. |
| Antigravity | Native | The official [ACP interface](https://antigravity.google/docs/ide/extensions/acp/) accepts a prompt while the turn is running. The CLI manages sign-in. |
| Pi | Native | [RPC steer](https://github.com/earendil-works/pi/blob/main/packages/coding-agent/docs/rpc-commands.md#steer) queues a correction for the next model call. Wait for `agent_settled`. |
| OpenCode | Native on 2.4.x and later 2.x | A private authenticated loopback service accepts [steering input](https://opencode.ai/docs/build/api) for the observed session with `resume: false`. Earlier CLIs use interrupt and resume. |
| Kimi Code | Interrupt and resume | Wait for the original ACP prompt to return `cancelled` before continuing on the same session. |
| Grok Build | Interrupt and resume | Stop the CLI process group and [resume by ID](https://docs.grok.com/build/features/sessions). |
| Qoder | Interrupt and resume | Wait for message or tool activity before stopping. An initialization ID alone can precede a resumable conversation. Use [the original session](https://docs.qoder.com/cli/cli-reference). |

Antigravity integration runs the unmodified official CLI through supported interfaces. See the [provider FAQ](https://antigravity.google/docs/faq/) for permitted integrations. Keep provider credentials in the official runtime.

## Live Codex turns

The normal Codex adapter uses `codex exec --json`. For a long assignment, the host can request [live guidance](reference.md#monitor-and-guide-long-work) at launch. This starts a dedicated local `codex app-server --listen stdio://` process. The adapter checks the returned thread, working directory, approval policy, sandbox, model and effort before starting work. It grants no interactive requests. There is no fallback to an ordinary run on setup failure.

Each [turn/steer](https://developers.openai.com/codex/app-server/) message targets the active thread and expected turn. Only its matching acknowledgment counts. Cancellation still targets the worker process group. Live turn usage is omitted on resumed threads where totals can include previous turns. Tested locally with Codex CLI 0.177.3.

## OpenCode and Kimi reasoning effort

`reasoningEffort: "default"` keeps the CLI's own settings for the selected model or session. It makes no claim about the amount of reasoning performed. If an older profile specifies an unsupported effort, choose `default` or an effort listed by the current probe. Unsupported choices return `INVALID_REASONING_EFFORT` before the prompt is sent.

- [Kimi Code prompt mode](https://moonshotai.github.io/kimi-code/en/reference/kimi-command) selects the configured alias with `-m`. The adapter advertises only `default`, including for models that support thinking.
- [OpenCode model selectors](https://opencode.ai/docs/models/#variants) use `--model provider/model#variant` when `run --help` advertises this syntax and `models` lists the variant for that model. Plain model IDs offer `default`. A configured `provider/model#high` keeps its listed variant with either `default` or `high`. A conflicting effort is rejected.
- On [OpenCode versions with `--variant`](https://opencode.ai/v1/docs/cli/#run), the adapter also checks `models --verbose` for enabled variants and passes the selected name as a separate flag. Missing or incomplete metadata leaves plain models usable at `default`. The adapter adds `--auto` only when run help lists it.

---

## How local history affects model selection

Smart Routing compares each CLI, model and effort separately. It starts with the latest 200 executed outcomes, retaining one outcome and the latest feedback per run. A cancellation before execution stays visible in history and takes no space in this window.

The router matches the task scenario and difficulty. Older entries with a matching scenario or built-in profile but no recorded difficulty inform reliability and feedback only. Until `routing.empiricalMinSamples` matching executions are available, the capability scores stand unchanged. Setting `routing.enableEmpiricalCalibration` to `false` disables these adjustments.

For each CLI, model and effort with at least 85% completion, the router compares the median execution time and token volume of successful runs at the same difficulty. Each metric needs enough measurements of its own. Queue time is excluded. The `fast` strategy gives execution time more weight and `economy` gives token volume more weight. Token counts do not measure charges or change benchmark dollar estimates.

---

## Live Verification Matrix (`v0.7.2`)

Every authenticated Phase 1 adapter was verified end-to-end against real installed CLIs for **Turn 1 execution**, **2-turn session `resume`** (exact secret-token recall via `backendThreadId`), and **mid-flight `cancel`** (`AbortController` termination + zero lingering child PIDs after `600ms`):

| Backend ID | Turn 1 Run | 2-Turn Live `resume` | Mid-Flight `cancel` (0 Orphans) | Notes |
|---|:-:|:-:|:-:|---|
| `agy` | ✅ Verified | ✅ Verified | ✅ Verified (`~0.8s`) | Live-tested with `gemini-4-neon` |
| `codex` | ✅ Verified | ✅ Verified | ✅ Verified (`~4.4s`) | Live-tested with `gpt-6.2-sol` + 72-run `3×` benchmark |
| `kimi` | ✅ Verified | ✅ Verified | ✅ Verified (`~56ms`) | Live-tested with `DeepSeek/deepseek-flash` & `k3.1-pro` |
| `opencode` | ✅ Verified | ✅ Verified | ✅ Verified (`~40ms`) | Live-tested with `opencode/deepseek-v4.1-flash-free` |
| `pi` | ✅ Verified | ✅ Verified | ✅ Verified (`~12ms`) | Live-tested with `google-ai-ultra/gemini-3.5-flash-lite`; invalid OAuth excluded |
| `qoder` | ✅ Verified | ✅ Verified | ✅ Verified (`~0.7s`) | Live-tested with `Qwen3.8-Flash` & `DeepSeek-Flash` |
| `grok` | 🧪 CLI-flag & probe verified | 🧪 Flag-audited (`--resume`) | 🧪 Shared process-group cancel | Verified against `grok --help` & unauthenticated probe (`grok login`); awaiting signed-in xAI account for live E2E |

---

## Strict Permission Honesty

Some CLIs (currently `kimi` and `opencode`) do not provide a CLI-enforced read-only tool sandbox for headless prompt mode. `submux` **never advertises `read-only`** for those adapters:

- During Smart Routing for `review` or `research` scenarios (which default to `read-only`), adapters that do not support `read-only` are automatically excluded instead of silently running with write tools enabled.
- Explicit routing rules bound to a backend clamp `effectivePermission` to the adapter's supported permissions and return an explicit error if a read-only ceiling cannot be satisfied.

---

## Adding a New Backend Adapter

Want to contribute another local Agent CLI?

1. Implement `BackendAdapter` ([src/adapters/types.ts](../src/adapters/types.ts)) with `probe()`, `run()`, `supportedPermissions`, and `shell: false` spawning via [src/adapters/process-utils.ts](../src/adapters/process-utils.ts).
2. Register the adapter in [src/adapters/registry.ts](../src/adapters/registry.ts) and add its metadata entry to `KNOWN_BACKENDS` in [src/shared/schema.ts](../src/shared/schema.ts).
3. Add parser and unauthenticated-probe unit tests in [tests/multi-adapters.test.ts](../tests/multi-adapters.test.ts), plus live E2E verification evidence in your PR.
4. Update this document in the same pull request.
