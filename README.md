# submux

**Cross-host MCP Subagent Router & Concurrency Control Plane**

跨 Coding Agent 的本地子智能体路由与并发控制面（Antigravity 官方 MCP App 原生内嵌 + Localhost Web UI 双模）

> Status: **v0.6.0 (3-Layer Candidate Pool Governance & 5-Tier Quantitative Cost-Performance Engine)** — Full specification in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) and engineering invariants in [AGENTS.md](AGENTS.md).

---

## Why `submux`?

Modern AI coding workflows combine multiple agents and subscriptions (e.g. planning in **Antigravity / Gemini**, delegating implementation, code review, or codebase research across **Codex CLI**, **Claude Code**, **Pi**, **OMP**, **OpenCode**, **Gemini CLI**, **Kimi Code**, **Qwen Code**, and **Qoder CLI**).

`submux` provides the shared local control plane that sits seamlessly across every host:
- **9 Built-in Agent CLI Execution Backends with 3-Tier Auth Readiness**:
  - Automatically probes binary health **and** real provider authentication (`ready` / `unauthenticated` / `not_installed` / `error`) for **Codex CLI**, **Claude Code**, **Pi**, **OMP**, **OpenCode** (counts free `opencode/*-free` models as ready), **Gemini CLI**, **Kimi Code**, **Qwen Code**, and **Qoder CLI**.
  - Installed CLIs with zero signed-in providers are marked `unauthenticated` (`available: false`) with exact sign-in command hints—never falsely selected by `auto` routing or allowed to crash mid-run.
  - Enforces strict permission honesty: backends without CLI-enforced read-only tool sandboxing (`opencode`, `kimi`) never advertise `read-only` and are automatically skipped for read-only review/research isolation.
- **Stay in your primary IDE/CLI**: Works across **Antigravity, Codex CLI, Claude Code, and Cursor** via standard MCP + universal `SKILL.md`.
- **Single on-demand local daemon (`submuxd`)**: Unifies global & per-backend concurrency limits, FIFO queuing, head-of-line-free same-workspace write serialization (with `realpath` + `.git` root normalization and parent/child overlap detection), and atomic Stop/Cancel across all windows—then exits automatically after `idleExitMs`.
- **Smart `auto` routing, multi-source leaderboards & host/subagent roles**:
  - **Pluggable Task Classification**: Built-in zero-latency bilingual deterministic classifier, generic local Agent skill discovery (zero hardcoded skills—host Agents invoke any installed skill per its own `SKILL.md` and pass judgments into `submux_run`), open-standard external HTTP service (`generic` JSON or `systemone` `state + questions` with env-var token references—zero plaintext secrets), or local CLI command hook (`shell: false`) with automatic transparent fallback.
  - **Multi-Source Live Benchmarks & Dual View**: Switch and sync on demand between **Artificial Analysis Coding Agents** (real per-`(agent, model, effort)` scores across `low`..`max`, timing, and cost), **LMArena Coding Arena**, **SWE-bench Verified**, **LiveCodeBench**, or any custom JSON/CSV URL (`submux sync-benchmarks --preset <id>`). Toggle between **Installed Models** (across all ready Agents, with real per-effort strips when published by the source) and **Full Leaderboard** (complete cross-agent public rankings with multi-Agent installed badges).
  - **Host / Subagent Division of Labor & Route Simulator**: Choose between **Host Plans · Sub Executes** (`host-plan-sub-exec`), **Host Dispatches · Sub Full** (`sub-full`), and **Collaborative** (`collaborative`) to align host workflow and subagent reasoning depth, and dry-run any prompt live via the built-in **Route Simulator** or `submux preview "<prompt>"`.
  - **3-Layer Candidate Pool Governance (Agent × Provider Top-N × Effort Pareto Pruning)**: Selectively toggle which Agents (`disabledBackends`), models (`enabledForAuto` / `disabledForAuto`), and reasoning efforts (`enabledEfforts`) participate in Smart Routing. By default, `submux` groups models by vendor, selects the **Top-2 models per provider** (automatically filtering superseded older generations and unranked alpha models), and prunes Pareto-dominated or diminishing-ROI reasoning efforts using synced benchmark cost/latency/score curves.
  - **5-Tier Quantitative Cost-Performance Engine**: Tune between **Cost Saver** (`economy`), **Fast** (`fast`), **Balanced** (`balanced`), **Quality** (`quality`), and **Flagship** (`flagship`) with transparent weight formulas, benchmark dollar reference budgets, per-complexity capability floors, tier-coupled effort shifts, first-party native CLI affinity, and immediate timeout/cache-efficiency self-calibration.
  - **Closed-Loop Empirical Calibration & Replay**: Continuously calibrates routing scores with Bayesian shrinkage from `~/.submux/telemetry.ndjson` outcomes & user feedback, and proves Before → After match rate, latency, and relative cost changes via `submux replay` or one click in the Console.
- **End-to-end observability & local telemetry ledger (`~/.submux/telemetry.ndjson`)**: Every run records structured routing decision provenance (source, caller overrides, permission clamping, candidate comparison), timing & activity breakdowns (queue wait, first-event latency, duration, tool calls, file changes, cache hit rate), and 1-click quality feedback—persisted anonymously without raw prompts or secrets, surviving `Clear Finished`, and surfaced per `(model, reasoningEffort)` in the **Agents** tab.
- **One self-contained UI, two native surfaces (中文 / English)**:
  - **In Antigravity** (and SEP-1865 MCP App hosts): Opens natively in the **left sidebar** (`global`) and **right auxiliary pane** (`aux_pane`) via official MCP Apps (`ui://submux/app.html`, `text/html;profile=mcp-app`, zero external assets, strict `default-src 'none'` CSP safe), with 4 focused tabs (**Queue**, **Profiles**, **Agents**, **Settings**) and a one-click **Web UI ↗** button.
  - **In terminal / non-MCP-App hosts** (Codex CLI / Claude Code / Cursor / generic MCP clients): Serves the exact same single-file React console on `127.0.0.1` via `submux ui`.

---

## Quick Start

Requires **Node.js ≥ 22**.

### 1. Install from npm (after package release)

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

### 2. Install from Local Source (Development / Pre-npm)

```bash
git clone https://github.com/harrisliangsu/submux.git
cd submux
npm ci
npm run build

# Preview what will be written without modifying any files
node dist/cli/index.js init --target antigravity --local --dry-run

# Write local `node <abs>/dist/cli/index.js mcp` into the target host
node dist/cli/index.js init --target antigravity --local
```

Replace `antigravity` with `codex`, `claude`, `cursor`, or `all` whenever you want to connect additional hosts to your local build.

---

## Host Integration Guide（多宿主接入指南）

Every host connects to the **same local `submuxd` daemon** (`~/.submux/`), sharing one concurrency pool, workspace write lock table, routing profiles, and run history.

> **Important for terminal hosts (Codex CLI / Claude Code / Cursor)**: These hosts do not embed SEP-1865 MCP App iframes natively. Use MCP tools (`submux_status`, `submux_run`, `submux_wait`, `submux_cancel`) in chat and run **`submux ui`** (or `node dist/cli/index.js ui` from source) whenever you want the visual console in your browser.

### Antigravity (Native MCP App + Skill)

- **Automatic (recommended)**:
  ```bash
  npx submux init --target antigravity          # published npm
  # or from local repo:
  node dist/cli/index.js init --target antigravity --local
  ```
- **Files created**: `~/.gemini/config/plugins/submux/` (`plugin.json`, `mcp_config.json`, `assets/logo.svg`, `skills/submux/SKILL.md`).
- **How to use**:
  - Open **Submux** from the left sidebar (`Plugins → Submux`, full-page `global` view) or the right auxiliary pane (`Plugins >` / `+` menu, `aux_pane` view).
  - Click **Web 版 ↗** in the top bar at any time to pop the exact same console out into your browser.
  - Zero restart required (Antigravity auto-discovers `~/.gemini/config/plugins/submux/`).

### Codex CLI

- **Automatic (idempotent, preserves all existing TOML keys & comments)**:
  ```bash
  npx submux init --target codex                # published npm
  # or from local repo:
  node dist/cli/index.js init --target codex --local
  ```
- **Manual config** (`~/.codex/config.toml`):
  ```toml
  [mcp_servers.submux]
  command = "npx"
  args = ["-y", "submux", "mcp"]
  # For local source builds, use:
  # command = "node"
  # args = ["/absolute/path/to/submux/dist/cli/index.js", "mcp"]
  ```
- **Skill**: Copy [`plugin/skills/submux/SKILL.md`](plugin/skills/submux/SKILL.md) to `~/.codex/skills/submux/SKILL.md`.
- **Visual Console**: Run `npx submux ui` (or `node /absolute/path/to/submux/dist/cli/index.js ui`) to open the browser console.

### Claude Code

- **Automatic (idempotent JSON merge, preserves existing `mcpServers`)**:
  ```bash
  npx submux init --target claude               # published npm
  # or from local repo:
  node dist/cli/index.js init --target claude --local
  ```
- **Manual config** (`~/.claude.json`):
  ```json
  {
    "mcpServers": {
      "submux": {
        "type": "stdio",
        "command": "npx",
        "args": ["-y", "submux", "mcp"]
      }
    }
  }
  ```
  *(For local source builds, replace `"command"` / `"args"` with `"node"` and `["/absolute/path/to/submux/dist/cli/index.js", "mcp"]`.)*
- **Skill**: Copy [`plugin/skills/submux/SKILL.md`](plugin/skills/submux/SKILL.md) to `~/.claude/skills/submux/SKILL.md`.
- **Visual Console**: Run `npx submux ui` to manage queues, profiles, agents, and settings in your browser.

### Cursor

- **Automatic (idempotent JSON merge, preserves existing `mcpServers`)**:
  ```bash
  npx submux init --target cursor               # published npm
  # or from local repo:
  node dist/cli/index.js init --target cursor --local
  ```
- **Manual config** (`~/.cursor/mcp.json`):
  ```json
  {
    "mcpServers": {
      "submux": {
        "command": "npx",
        "args": ["-y", "submux", "mcp"]
      }
    }
  }
  ```
- **Skill / Rules**: Copy [`plugin/skills/submux/SKILL.md`](plugin/skills/submux/SKILL.md) to `~/.cursor/skills/submux/SKILL.md`.
- **Visual Console**: Run `npx submux ui` to open the Localhost Web UI.

### Any Other MCP-Compatible Agent / Host

Any coding agent that supports **standard stdio MCP servers** can connect by registering:
- **Command**: `npx` with args `["-y", "submux", "mcp"]` (or `node` with `["<abs>/dist/cli/index.js", "mcp"]`)
- **Optional agent guidance**: Load [`plugin/skills/submux/SKILL.md`](plugin/skills/submux/SKILL.md) as a skill/system rule
- **Web Console**: Run `submux ui` to open `http://127.0.0.1:<port>/#token=<token>` in your browser (the `#token=` fragment is scrubbed from the address bar immediately on load)

---

### Inspect Environment & Open the Visual Console

```bash
# Check Node, single-file UI bundle, daemon health, Codex CLI probe, and host installs
npx submux doctor

# Open the Localhost Web UI (auto-spawns submuxd on demand)
npx submux ui
```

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
| `submux sync-benchmarks [--preset swe-bench] [--url <url>] [--file <path>]` | Syncs public benchmark capability priors into `~/.submux/capabilities.json` |
| `submux replay [--strategy economy\|fast\|balanced\|quality\|flagship] [--no-empirical]` | Runs Before → After quantitative routing replay (match rate, overthinking, latency & cost multipliers) across golden cases and historical feedback |

---

## MCP Tools & Resources

### Model-Visible Tools (5)

| Tool | Purpose |
|---|---|
| `submux_status` | Inspect `enabled`, `triggerMode` (`explicit`/`auto`), `routing` (`rules`/`smart`, `unmatchedPolicy`, `hostRole`), enabled routing rules, probed model catalogs, concurrency pool, active/queued runs, and empirical summary |
| `submux_run` | Enqueue a new subagent task or resume an existing `sessionId` (supports `profile`, `batchId`, `async`, `waitMs`, `timeoutMs`) |
| `submux_wait` | Wait for `runIds` or `batchId` with `until: "all" \| "any"` and `waitMs` (`0` or `50..150000ms`); never acquires slots or kills runs on caller cancel |
| `submux_cancel` | Atomically cancel a `queued` run (0 execution starts) or terminate a `running` run (`SIGTERM` → grace → `SIGKILL` process group) |
| `submux_open_ui` | Opens the SEP-1865 MCP App (`ui://submux/app.html`) with `aux_pane` and `global` entrypoints (`{}` empty args supported) |

### App-Only Tools (`visibility: ["app"]`, hidden from LLMs)

`app_get_snapshot`, `app_get_run_detail`, `app_save_config`, `app_probe_backends`, `app_cancel_run`, `app_clear_finished`, `app_open_web_ui`, `app_submit_feedback`, `app_get_telemetry`, `app_reset_telemetry`, `app_get_capabilities`, `app_sync_benchmarks`, `app_replay_routing`.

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
   ├─ Policy & Router    (Trigger explicit/auto × Routing rules/smart + unmatched fallback + permission clamping)
   ├─ Queue Scheduler    (global & per-backend concurrency + FIFO + workspace write mutex)
   ├─ Run Store          (atomic JSON + NDJSON event logs + crash stale recovery)
   ├─ Telemetry Ledger   (append-only anonymized telemetry.ndjson + feedback & empirical stats)
   ├─ Embedded Web UI    (single-file dist/ui/app.html served for browser/terminal users)
   └─ Agent Adapters     (9 CLIs: Codex, Claude Code, Pi, OMP, OpenCode, Gemini, Kimi, Qwen, Qoder)
```

---

## Development, Packaging & Release

```bash
npm ci
npm run typecheck    # Typechecks core, tests, and React/Vite UI
npm run build        # Compiles dist/ and bundles single-file dist/ui/app.html
npm test             # Runs all unit & integration tests (Vitest)
npm pack --dry-run   # Verifies published npm tarball contents before release
```

After verifying changes locally:
1. Build and pack (`npm run build && npm pack --dry-run`).
2. Sync local plugin templates if modified (`node dist/cli/index.js init --target antigravity --local`) and restart `submuxd` / MCP server when schema or server code changed.
3. Commit and push to `main` (cross-platform CI verifies Ubuntu / macOS / Windows), then publish a GitHub Release (`gh release create vX.Y.Z ...`) or npm package (`npm publish --registry=https://registry.npmjs.org`).

---

## Roadmap

- **v0.1 (Done)**: Core Daemon & Scheduler (`M1`), `BackendAdapter` + `CodexCliAdapter` + Thin MCP Server (`M2`), Single-file Dual-Mode React UI (`M3`), Cross-Host `submux init` + `doctor` + Cross-Platform CI (`M4`), plus `v0.1.1` security & stability hardening.
- **v0.2.0 (Done)**: Observability & Decision Telemetry foundation (`telemetry.ndjson`, routing decision provenance, timing/activity breakdown, 1-click feedback, per-`(model, reasoningEffort)` local empirical stats in `Agents`, and telemetry reset in `Settings`).
- **v0.3.0 (Done)**: Smart `auto` decision routing (pluggable deterministic rules / external HTTP / System One / CLI hook + curated & syncable SWE-bench capability matrix + family/effort-curve fallback + Bayesian telemetry calibration + Before → After replay evaluation & `Agents` capability tuning).
- **v0.4 (Next)**: `ClaudeCliAdapter`, `DirectApiAdapter` (OpenAI / Anthropic / Gemini / Ollama), project-level `.submux.json` overrides, and optional Git Worktree isolation.

---

## License

[MIT](LICENSE)
