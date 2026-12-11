# Supported Agent CLI Backends

`submux` ships **7 built-in Phase 1 Agent CLI adapters** managed by `AdapterRegistry` ([src/adapters/registry.ts](../src/adapters/registry.ts)). Every backend is probed for both executable availability and real provider authentication before it can participate in Smart Routing.

---

## 3-Tier Readiness States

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
| `pi` | **Pi** | `pi` / `SUBMUX_PI_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `pi --list-models` validated against `pi auth check`, `~/.pi/agent/auth.json`, and provider env vars | `pi auth login <provider>` |
| `qoder` | **Qoder CLI** | `qoder` / `SUBMUX_QODER_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `qoder --list-models` succeeds without auth errors | `qoder login` |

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
