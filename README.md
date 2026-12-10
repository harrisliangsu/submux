# submux

**Cross-host MCP Subagent Router & Concurrency Control Plane**

跨 Coding Agent 的本地子智能体路由与并发控制面（Antigravity 官方 MCP App 原生内嵌 + Localhost Web UI 双模）

> Status: **v0.1 Active Development** — Architecture & Milestone specs frozen in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Why `submux`?

Modern AI coding workflows increasingly combine multiple agents and subscriptions (e.g. planning in **Antigravity / Gemini**, delegating coding, code review, or codebase research to **Codex CLI**, **Claude Code CLI**, or cost-effective Direct-API models).

Existing tools leave a clear gap:
- **Host-native orchestrators** stay locked inside one vendor's model family and act as a black box.
- **Standalone fleet UIs** (Orca, Vibe Kanban, Conductor) pull you out of your primary IDE into a separate manager app.
- **Plain stdio MCP bridges** have no UI, cannot share concurrency queues across windows/hosts, and lack transparent trigger & routing policies.

`submux` fills that exact middle layer:
- **Stay in your primary IDE/CLI**: Works across **Antigravity, Codex CLI, Claude Code, and Cursor** via standard MCP + universal `SKILL.md`.
- **On-demand single local daemon (`submuxd`)**: Unifies concurrency limits, FIFO queuing, head-of-line-free same-workspace write serialization, and atomic Stop/Cancel across all windows and hosts—and exits cleanly when idle.
- **Transparent trigger modes & single-abstraction `Profile` routing**: Choose `explicit` / `profile` / `auto` modes and bind built-in or custom profiles (Coding, Review, Research, Testing) to specific models, reasoning efforts, and permission ceilings—with **zero silent fallback**.
- **One UI, two native surfaces**:
  - **In Antigravity** (and SEP-1865 MCP App hosts): Opens natively as a full-page **left sidebar entry** (`global`) and **right side pane** (`aux_pane`) via official MCP Apps—zero CDP DOM hacks.
  - **In terminal hosts** (Codex CLI / Claude Code): Serves the exact same single-file React console at `http://127.0.0.1:<port>` via `submux ui`.

---

## Architecture Overview

```text
Antigravity / Codex CLI / Claude Code / Cursor
        │  Standard MCP (stdio) + SKILL.md
        ▼
  submux mcp (Thin Proxy + MCP App ui://submux/app.html)
        │  Loopback HTTP + Bearer Token (auto-spawn / idle-exit)
        ▼
  submuxd (Single Local Daemon)
   ├─ Policy Engine      (triggerMode + Profile routing + permission clamping)
   ├─ Queue Scheduler    (global & per-backend concurrency + FIFO + workspace write mutex)
   ├─ Run Store          (queued / running / history / streaming events / diffs)
   ├─ Embedded Web UI    (same single-file UI served for browser/terminal users)
   └─ Backend Adapters   (v0.1: Codex CLI · v0.2+: Claude Code CLI & Direct-API)
```

Read the full specification in **[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)** and contributor/agent rules in **[AGENTS.md](AGENTS.md)**.

---

## v0.1 Roadmap

- **M1 — Core Daemon & Scheduler**: Config schema (Zod), loopback daemon lifecycle, concurrency pool, FIFO queue, head-of-line-free workspace write mutex, atomic cancellation, unit tests.
- **M2 — Codex CLI Adapter & Thin MCP Server**: Dynamic `codex` binary/model/effort probing, `codex exec --json` / `resume` NDJSON streaming, 5 model tools + 6 app-only tools + `ui://` resource.
- **M3 — Dual-Mode UI (MCP App + Localhost Web UI)**: Single-file Vite/React UI (`Queue & Runs`, `Profiles & Routing`, `Settings & Backends`), host theme variable inheritance.
- **M4 — Cross-Host `init` & Release**: Idempotent `npx submux init --target antigravity|codex|claude|cursor`, Antigravity plugin bundle, bilingual docs, cross-platform CI.

---

## License

[MIT](LICENSE)
