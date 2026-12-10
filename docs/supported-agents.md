# Supported Agent CLI Backends

`submux` includes **9 built-in Agent CLI adapters** managed by `AdapterRegistry` ([src/adapters/registry.ts](../src/adapters/registry.ts)). Every backend is probed for both executable availability and real provider authentication before it can participate in Smart Routing.

---

## 3-Tier Readiness States

| Status | `available` | Meaning | Smart Routing |
|---|:-:|---|---|
| **`ready`** | `true` | CLI binary is installed, healthy, and has at least one authenticated provider (or built-in free models for OpenCode) | Eligible (unless toggled off in **Agents**) |
| **`unauthenticated`** | `false` | CLI binary is installed, but no signed-in provider or API key was detected; displays the exact login command | Never selected |
| **`not_installed`** | `false` | CLI binary was not found in `PATH`, login shell `PATH`, or env override | Never selected |
| **`error`** | `false` | CLI binary exists but failed its version/health probe | Never selected |

---

## Backend Matrix

| Backend ID | Agent CLI | Binary / Env Override | Supported Permissions | Auth / Provider Detection | Sign-in Hint |
|---|---|---|---|---|---|
| `codex` | **Codex CLI** | `codex` / `SUBMUX_CODEX_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `~/.codex/auth.json`, `OPENAI_API_KEY`, or `codex login status`; models from `~/.codex/models_cache.json` / `config.toml` | `codex login` |
| `claude` | **Claude Code** | `claude` / `SUBMUX_CLAUDE_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `claude auth status` (`loggedIn: true`), `ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, Bedrock/Vertex env, or non-empty `~/.claude/.credentials.json` (ignored if `auth status` explicitly reports `loggedIn: false`) | `claude auth login` |
| `pi` | **Pi** | `pi` / `SUBMUX_PI_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | Probed provider models validated against `~/.pi/agent/auth.json` and provider env vars (`pi --list-models`) | `pi /login` |
| `omp` | **OMP (Oh My Pi)** | `omp` / `SUBMUX_OMP_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | Probed models filtered by authenticated providers via `~/.omp/agent/agent.db` / auth store and provider env vars | `omp /login` |
| `opencode` | **OpenCode** | `opencode` / `SUBMUX_OPENCODE_PATH` | `workspace-write`, `workspace-exec`, `full-access` *(no `read-only`)* | `opencode auth list`, env keys, or built-in `opencode/*-free` models (built-in free tier counts as `ready`) | `opencode auth login` |
| `gemini` | **Gemini CLI** | `gemini` / `SUBMUX_GEMINI_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `GEMINI_API_KEY`, `GOOGLE_API_KEY`, Vertex env, or `~/.gemini/oauth_creds.json` / ADC credentials | `gemini` |
| `kimi` | **Kimi Code** | `kimi` / `SUBMUX_KIMI_PATH` | `workspace-write`, `workspace-exec`, `full-access` *(no `read-only`)* | `~/.kimi/config.toml` providers / OAuth credentials or `KIMI_API_KEY` / `MOONSHOT_API_KEY` | `kimi login` |
| `qwen` | **Qwen Code** | `qwen` / `SUBMUX_QWEN_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `DASHSCOPE_API_KEY`, `OPENAI_API_KEY`, or `~/.qwen/oauth_creds.json` / `settings.json` | `qwen` |
| `qoder` | **Qoder CLI** | `qodercli` / `SUBMUX_QODER_PATH` | `read-only`, `workspace-write`, `workspace-exec`, `full-access` | `qodercli status` (`logged in`) or `QODER_PERSONAL_ACCESS_TOKEN` | `qodercli login` |

---

## Strict Permission Honesty

Some CLIs (currently `opencode` and `kimi`) do not provide a CLI-enforced read-only tool sandbox. `submux` **never advertises `read-only`** for those adapters:

- During Smart Routing for `review` or `research` scenarios (which default to `read-only`), adapters that do not support `read-only` are automatically excluded instead of silently running with write tools enabled.
- Explicit routing rules bound to a backend clamp `effectivePermission` to the adapter's supported permissions and return an explicit error if a read-only ceiling cannot be satisfied.

---

## Adding a New Backend Adapter

To integrate another local Agent CLI:

1. Implement `BackendAdapter` ([src/adapters/types.ts](../src/adapters/types.ts)) with `probe()`, `run()`, `supportedPermissions`, and `shell: false` spawning via [src/adapters/process-utils.ts](../src/adapters/process-utils.ts).
2. Register the adapter in [src/adapters/registry.ts](../src/adapters/registry.ts) and add its metadata entry to `KNOWN_BACKENDS` in [src/shared/schema.ts](../src/shared/schema.ts).
3. Add parser and unauthenticated-probe unit tests in [tests/multi-adapters.test.ts](../tests/multi-adapters.test.ts).
4. Update this document in the same pull request.
