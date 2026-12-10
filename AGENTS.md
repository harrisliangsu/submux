# AGENTS.md — `submux` Engineering & Collaboration Rules

This repository builds **`submux`**, a cross-host MCP Subagent Router & Concurrency Control Plane.
The authoritative technical design lives in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Follow it closely.

---

## 1. Development Rhythm ("小步快跑" / Small, Verified Vertical Slices)

- Work milestone by milestone (**M1 → M2 → M3 → M4**) in small, logically cohesive commits (each commit leaves the repo building and all tests green).
- Prefer vertical slices with real unit/integration tests over speculative abstractions.
- Run targeted + full checks (`npm test`, `npm run typecheck`, `npm run build`, `npm pack --dry-run`) before committing. Never bypass checks with `--no-verify`.
- **Build, package, and publish after every verified change**: After implementation and verification pass, always rebuild `dist/` + `dist/ui/app.html`, verify the package tarball (`npm pack --dry-run`), refresh any locally linked host plugin/daemon (`submux init --target <host> --local`, restart `submuxd` if schema/daemon changed, refresh MCP server), commit and push to `origin/main`, and update the release artifact/tag when cutting a release.
- Keep changes tightly scoped to **v0.1**:
  - **In scope**: Node.js (≥ 22) + TypeScript (ESM), single local Daemon (`submuxd`), `CodexCliAdapter` behind an extensible `BackendAdapter` interface, Thin MCP Server (5 model tools + app-only tools + MCP App `ui://submux/app.html`), Dual-Mode UI (MCP App + Localhost Web UI), idempotent `submux init`.
  - **Out of scope for v0.1** (do not bloat): Claude Code CLI adapter (v0.2), Direct-API adapter (v0.2), Git Worktree auto-branching (v0.3), Electron/Tauri desktop shell, CDP DOM injection, IM bots, multi-level nested subagent DAGs.

---

## 2. Hard Architecture & Security Invariants (Never Violate)

### Concurrency & Queue Scheduler (`src/daemon/scheduler.ts`, `src/daemon/workspace-lock.ts`)
1. **Stable `(sessionId, runId)` on enqueue**: Allocate once when accepted into the queue; never let progress events overwrite `runId`.
2. **Single slot acquisition per new turn**: `submux_wait`, status reads, and log reads never acquire slots. Resuming a finished session at `maxConcurrent = 1` must never self-deadlock.
3. **First-class `queued` state everywhere**: Disk store, `submux_wait`, UI, and `clear_finished` must treat `queued` and `running` as active. A `queued` follow-up on an existing session must preserve prior turn history and **never** leak the previous turn's `completed` result when queried by the new `runId`.
4. **Head-of-line-free workspace write serialization**:
   - Normalize `cwd` via `realpathSync` + nearest `.git` root and handle parent/child directory overlap (`/repo` conflicts with `/repo/packages/a`).
   - `read-only` runs never acquire write locks and run freely up to `maxConcurrent`.
   - When scanning the queue, dispatch the earliest runnable task while preserving FIFO order among conflicting write roots. Acquire concurrency slot and write lock atomically (waiting for a write lock must not hold a concurrency slot).
5. **Strict cancellation & timeout separation**:
   - Execution `timeoutMs` and `idleTimeoutMs` start when transitioning `queued → running`, **not** at enqueue time.
   - MCP `notifications/cancelled` aborts only the caller's wait; background runs keep running.
   - `submux_cancel` / UI Stop cancels a `queued` run atomically with dequeue (guaranteed **0 execution starts**, final state `cancelled`), and terminates a `running` run via `SIGTERM` → grace period → `SIGKILL` process group.
   - On daemon restart after crash, mark leftover `queued`/`running` records as `stale`; **never** auto-replay write runs.

### Policy & Security (`src/daemon/policy.ts`, `src/daemon/lifecycle.ts`, `src/adapters/*`)
6. **Single routing abstraction (`Profile`) & no silent fallback**: Never silently switch models/backends when a configured backend or model is unavailable; return an explicit structured error code (`BACKEND_UNAVAILABLE`, `INVALID_MODEL`, `PROFILE_DISABLED`).
7. **Permission hard ceiling**: Effective permission is always clamped by `profile.permission`, `defaults.permissionCeiling`, and `adapter.supportedPermissions`. Omitting `permission` on launch defaults to `workspace-write` even if `permissionCeiling` is `full-access`.
8. **Zero shell injection & zero plaintext secrets**:
   - Always spawn subprocesses with `shell: false`.
   - Never persist API keys or tokens in `~/.submux/config.json` or repo files.
   - Bind `submuxd` strictly to `127.0.0.1` with random Bearer token in `~/.submux/daemon.lock` (`0600`).
   - Daemon exits cleanly after idle timeout (`idleExitMs`) with no active/queued runs or active UI/MCP sessions.

### Official MCP App & Dual-Mode UI (`src/mcp/server.ts`, `ui/`)
9. **Strict SEP-1865 / Antigravity MCP App compliance**:
   - Serve `ui://submux/app.html` with MIME `text/html;profile=mcp-app` as a single self-contained HTML bundle (`vite-plugin-singlefile`, well under 10 MiB, compatible with `default-src 'none'` CSP without requiring external `resourceDomains` or `connectDomains`).
   - Expose `submux_open_ui` with `_meta["com.google.antigravity/ui"].entrypoints: [{ type: "aux_pane", title: "Submux" }, { type: "global", title: "Submux" }]`, accepting empty `{}` arguments.
   - Keep all UI-only mutation/detail/web-launch tools (`app_get_snapshot`, `app_get_run_detail`, `app_save_config`, `app_probe_backends`, `app_cancel_run`, `app_clear_finished`, `app_open_web_ui`) in `visibility: ["app"]` so they are hidden from LLMs; persist edits eagerly via `app.callServerTool()` (never rely on `localStorage` or `ui/resource-teardown`).
   - Keep `CallToolResult` payloads well below 1 MiB; fetch large streaming logs and diffs on demand via `app_get_run_detail`.
   - Inherit host theme via `@modelcontextprotocol/ext-apps/react` (`useHostStyles` / `--color-*` + `--font-sans`) with clean fallbacks for browser Localhost Web UI mode.

### Host Integration (`src/cli/init.ts`)
10. **Idempotent, non-destructive `init`**: Installing into Antigravity (`~/.gemini/config/plugins/submux/`), Codex, Claude Code, or Cursor must merge cleanly and **never overwrite** unrelated user MCP entries or settings.

---

## 3. Milestone Execution Plan

| Milestone | Scope | Required Tests / Verification |
|---|---|---|
| **M1** | Project scaffold (`package.json`, TS ESM, Vitest/node:test), Zod config schema, `workspace-lock.ts`, `scheduler.ts`, `store.ts`, `daemon/server.ts` + `lifecycle.ts` | Unit + integration tests proving all 5 Scheduler invariants (incl. `maxConcurrent=1` resume, queued-cancel 0 starts, parent/child write mutex + reader bypass, crash `stale` recovery, idle shutdown) |
| **M2** | `BackendAdapter` interface, `CodexCliAdapter` (binary & catalog probe, `exec --json`, `resume`, NDJSON parser, abort), Thin MCP server (`submux_*` + `app_*` + `ui://`) | Adapter mock tests + MCP protocol tests (model tool visibility vs app-only hidden, `until: "any" \| "all"`, wait timeout vs execution timeout, cancellation separation) + real local Codex CLI smoke test when available |
| **M3** | Single-file React/Vite UI (`ui/`), dual-mode `TransportAdapter` (`McpAppTransport` + `HttpDaemonTransport`), 3 views (`QueueView`, `ProfilesView`, `SettingsView`), host theme variables | UI build produces single self-contained `dist/ui/app.html`; browser verification against live daemon + local Antigravity MCP App sidebar/aux-pane verification |
| **M4** | `submux init` for Antigravity plugin + Codex/Claude/Cursor, `plugin/skills/submux/SKILL.md`, GitHub Actions CI (`ubuntu-latest`, `macos-latest`, `windows-latest`), polish `README.md` | Idempotent `init` tests across all targets, fresh install smoke test, green cross-platform CI |

---

## 4. Commit & PR Conventions

- Use Conventional Commits (`feat(...)`, `fix(...)`, `test(...)`, `docs(...)`, `chore(...)`).
- Write clear commit messages explaining **why** as well as what.
- Never commit personal paths, machine-specific credentials, or unrelated scratch files.
