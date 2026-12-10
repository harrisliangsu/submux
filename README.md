# submux

**Cross-host MCP Subagent Router & Concurrency Control Plane**

跨 Coding Agent 的本地子智能体路由与并发控制面（Antigravity 官方 MCP App 原生内嵌 + Localhost Web UI 双模）

> Status: **v0.1 Complete (M1–M4)** — Full specification in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and engineering invariants in [AGENTS.md](AGENTS.md).

---

## Why `submux`?

Modern AI coding workflows combine multiple agents and subscriptions (e.g. planning in **Antigravity / Gemini**, delegating implementation, code review, or codebase research to **Codex CLI** and—in v0.2+—**Claude Code CLI** or Direct-API models).

`submux` provides the shared local control plane that sits seamlessly across every host:
- **Stay in your primary IDE/CLI**: Works across **Antigravity, Codex CLI, Claude Code, and Cursor** via standard MCP + universal `SKILL.md`.
- **Single on-demand local daemon (`submuxd`)**: Unifies global & per-backend concurrency limits, FIFO queuing, head-of-line-free same-workspace write serialization (with `realpath` + `.git` root normalization and parent/child overlap detection), and atomic Stop/Cancel across all windows—then exits automatically after `idleExitMs`.
- **Transparent trigger modes & single-abstraction `Profile` routing**: Switch between `explicit`, `profile` (default), and `auto` modes, bind built-in (`coding`, `review`, `research`, `testing`) or custom profiles to specific models, reasoning efforts, and permission ceilings—with **zero silent fallback**.
- **One self-contained UI, two native surfaces**:
  - **In Antigravity** (and SEP-1865 MCP App hosts): Opens natively in the **left sidebar** (`global`) and **right auxiliary pane** (`aux_pane`) via official MCP Apps (`ui://submux/app.html`, `text/html;profile=mcp-app`, zero external assets, strict `default-src 'none'` CSP safe).
  - **In terminal hosts** (Codex CLI / Claude Code / Cursor): Serves the exact same single-file React console on `127.0.0.1` via `submux ui`.

---

## Quick Start

Requires **Node.js ≥ 22**.

### 1. Install into your host(s) (idempotent & non-destructive)

```bash
# Antigravity native plugin (~/.gemini/config/plugins/submux/)
npx submux init --target antigravity

# Codex CLI (~/.codex/config.toml + ~/.codex/skills/submux/SKILL.md)
npx submux init --target codex

# Claude Code (~/.claude.json + ~/.claude/skills/submux/SKILL.md)
npx submux init --target claude

# Cursor (~/.cursor/mcp.json + ~/.cursor/skills/submux/SKILL.md)
npx submux init --target cursor

# Or configure all 4 hosts at once (add --dry-run to preview)
npx submux init --target all
```

### 2. Inspect environment & open the visual console

```bash
# Check Node, single-file UI bundle, daemon health, Codex CLI probe, and host installs
npx submux doctor

# Open the Localhost Web UI (auto-spawns submuxd on demand)
npx submux ui
```

In Antigravity, open **Submux** directly from the left sidebar or ask the agent to invoke `submux_open_ui({})`.

---

## CLI Reference

| Command | Description |
|---|---|
| `submux init --target <antigravity\|codex\|claude\|cursor\|all> [--local] [--dry-run]` | Idempotently merges MCP config and installs `SKILL.md` without overwriting unrelated user entries (`--local` points to local `dist/cli/index.js` for source development) |
| `submux mcp [--data-dir <dir>]` | Starts the thin stdio MCP server proxy (auto-spawns/reuses `submuxd`) |
| `submux daemon [--data-dir <dir>] [--port <port>] [--idle-exit-ms <ms>]` | Runs the local loopback control plane daemon (`127.0.0.1` + `0600` Bearer token lockfile) |
| `submux ui [--data-dir <dir>] [--no-open]` | Ensures `submuxd` is running and opens the Localhost Web UI |
| `submux status [--data-dir <dir>]` | Prints current `submuxd` health and active concurrency status |
| `submux doctor [--data-dir <dir>]` | Runs full environment, backend probe, UI bundle, and host installation diagnostics |

---

## MCP Tools & Resources

### Model-Visible Tools (5)

| Tool | Purpose |
|---|---|
| `submux_status` | Inspect `enabled`, `triggerMode`, enabled Profiles, probed model catalog, concurrency pool, and active/queued runs |
| `submux_run` | Enqueue a new subagent task or resume an existing `sessionId` (supports `profile`, `batchId`, `async`, `waitMs`, `timeoutMs`) |
| `submux_wait` | Wait for `runIds` or `batchId` with `until: "all" \| "any"` and `waitMs` (`0` or `50..150000ms`); never acquires slots or kills runs on caller cancel |
| `submux_cancel` | Atomically cancel a `queued` run (0 execution starts) or terminate a `running` run (`SIGTERM` → grace → `SIGKILL` process group) |
| `submux_open_ui` | Opens the SEP-1865 MCP App (`ui://submux/app.html`) with `aux_pane` and `global` entrypoints (`{}` empty args supported) |

### App-Only Tools (`visibility: ["app"]`, hidden from LLMs)

`app_get_snapshot`, `app_get_run_detail`, `app_save_config`, `app_probe_backends`, `app_cancel_run`, `app_clear_finished`.

---

## Architecture Overview

```text
Antigravity / Codex CLI / Claude Code / Cursor
        │  Standard MCP (stdio) + SKILL.md
        ▼
  submux mcp (Thin Proxy + MCP App ui://submux/app.html)
        │  Loopback HTTP + Bearer Token (auto-spawn / version hot-swap / idle-exit)
        ▼
  submuxd (Single Local Daemon on 127.0.0.1)
   ├─ Policy Engine      (triggerMode + Profile routing + permission clamping)
   ├─ Queue Scheduler    (global & per-backend concurrency + FIFO + workspace write mutex)
   ├─ Run Store          (atomic JSON + NDJSON event logs + crash stale recovery)
   ├─ Embedded Web UI    (single-file dist/ui/app.html served for browser/terminal users)
   └─ Backend Adapters   (v0.1: CodexCliAdapter · v0.2+: ClaudeCliAdapter & DirectApiAdapter)
```

---

## Development & Verification

```bash
npm ci
npm run typecheck   # Typechecks core, tests, and React/Vite UI
npm run build       # Compiles dist/ and bundles single-file dist/ui/app.html
npm test            # Runs all unit & integration tests (Vitest)
```

---

## Roadmap

- **v0.1 (Done)**: Core Daemon & Scheduler (`M1`), `BackendAdapter` + `CodexCliAdapter` + Thin MCP Server (`M2`), Single-file Dual-Mode React UI (`M3`), Cross-Host `submux init` + `doctor` + Cross-Platform CI (`M4`).
- **v0.2 (Planned)**: `ClaudeCliAdapter`, `DirectApiAdapter` (OpenAI / Anthropic / Gemini / Ollama), project-level `.submux.json` overrides.
- **v0.3 (Planned)**: Optional Git Worktree isolation for parallel same-repo write tasks.

---

## License

[MIT](LICENSE)
