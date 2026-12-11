# AGENTS.md — `submux` Engineering & Collaboration Rules

Short entry point for AI coding agents working in **`submux`**. Human contribution workflow, evidence levels, and review checklist live in [CONTRIBUTING.md](CONTRIBUTING.md); the full topic documentation map lives in [docs/README.md](docs/README.md). Change code and its authoritative topic doc in the same patch — do not grow this file with architecture prose.

---

## 1. Commands

```bash
npm run typecheck      # Typecheck core + tests and React UI
npm run build          # Build dist/ and single-file dist/ui/app.html
npm test               # Run all Vitest unit & integration suites
npm run check:docs     # Verify version parity, 6-language README links, changelogs, and local links
npm pack --dry-run     # Verify published tarball contents
```

Never bypass hooks or checks (`--no-verify`). After verified changes, rebuild `dist/` + `dist/ui/app.html`, run the full verification suite, refresh locally linked host plugins (`node dist/cli/index.js init --target antigravity --local`) when relevant, and keep all version stamps aligned (`package.json`, `plugins/*/plugin.json` / `kimi.plugin.json`, `src/shared/schema.ts`, `ui/src/transport/mcp-app.ts`).

---

## 2. Hard Invariants (Never Violate)

### Concurrency & Queue Scheduler (`src/daemon/scheduler.ts`, `src/daemon/workspace-lock.ts`)
1. **Stable `(sessionId, runId)` on enqueue**: Allocate once when accepted into the queue; never let progress events overwrite `runId` or `sessionId`.
2. **Single slot acquisition per new turn**: `submux_wait`, status reads, and log reads never acquire slots. Resuming a finished session at `maxConcurrent = 1` must never self-deadlock.
3. **First-class `queued` state & per-session FIFO**: Disk store, `submux_wait`, UI, and `clear_finished` treat `queued` and `running` as active. A `queued` follow-up must never leak a prior turn's `completed` result, and a later queued read turn on the same `sessionId` must never leapfrog an earlier blocked write turn.
4. **Head-of-line-free workspace write serialization**: Normalize `cwd` via `realpathSync` + nearest `.git` root and detect parent/child overlap. `read-only` runs never acquire write locks. Acquire concurrency slot and write lock atomically (waiting for a write lock never holds a concurrency slot).
5. **Strict cancellation & timeout separation**: `timeoutMs` and `idleTimeoutMs` start on `queued → running` (not enqueue). MCP wait cancellation never kills background runs. Cancelling `queued` guarantees `0` execution starts; cancelling `running` terminates the process group (`SIGTERM` → grace → `SIGKILL`) and preserves observed streaming `usage`. Crash recovery marks leftover active runs `stale` and never auto-replays writes.

### Policy, Routing & Security (`src/daemon/policy.ts`, `src/daemon/auto-router.ts`, `src/shared/candidate-pool.ts`, `src/adapters/*`)
6. **Explicit errors, zero silent downgrade**: Never silently substitute an unconfigured model or backend on error (`BACKEND_UNAVAILABLE`, `INVALID_MODEL`, `PROFILE_DISABLED`, `SUBMUX_DISABLED`). Unauthenticated CLIs (`status: "unauthenticated"`) are `available: false` and never selected.
7. **Permission hard ceiling & honesty**: Effective permission is clamped by requested permission, rule/scenario permission, `defaults.permissionCeiling`, and `adapter.supportedPermissions`. Omitting `permission` on launch defaults safely to `workspace-write`. Backends without CLI-enforced read-only sandboxing (`opencode`, `kimi`) must never advertise `read-only`.
8. **Zero shell injection, zero plaintext secrets, strict loopback**: Spawn all subprocesses with `shell: false`. Reject secret-like keys in `config.json`. Bind `submuxd` strictly to `127.0.0.1` with a `0600` Bearer lockfile and idle auto-exit (`idleExitMs`). Keep public benchmark fetches SSRF-protected (`src/shared/http-fetch.ts`).

### Official MCP App & Dual-Mode UI (`src/mcp/server.ts`, `ui/`)
9. **Strict SEP-1865 MCP App compliance**: Serve `ui://submux/app.html` (`text/html;profile=mcp-app`) as a single self-contained HTML bundle compatible with `default-src 'none'` CSP. Keep all `app_*` mutation/detail tools in `visibility: ["app"]` (hidden from LLMs). Compact MCP snapshot payloads below 512 KiB while preserving valid `DaemonSnapshot` shape and all active runs.

### Host Integration (`src/hosts/`, `plugins/`)
10. **Idempotent, non-destructive `init`**: Merging into Antigravity/`agy`, Codex, Kimi Code, Grok Build, or OpenCode config must never overwrite unrelated user MCP entries or settings.

---

## 3. Read by Task

| Task | Authoritative Doc |
|---|---|
| Feature rules, Candidate Pool, 5-tier scoring, Replay Eval | [docs/features.md](docs/features.md) |
| 7 Agent CLI adapters, auth probes, permissions | [docs/supported-agents.md](docs/supported-agents.md) |
| Multi-host MCP setup & Web UI | [docs/host-setup.md](docs/host-setup.md) |
| CLI commands, MCP tool contracts, config schema, HTTP API | [docs/reference.md](docs/reference.md) |
| Deep daemon/scheduler architecture | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) |
| Local dev, test layout, UI localization (`en` / `zh-CN`) | [docs/development.md](docs/development.md) |
| Versioning, bilingual changelogs, release tagging | [docs/releasing.md](docs/releasing.md) |
| Historical rationale & past benchmark lessons | [docs/decisions/README.md](docs/decisions/README.md) |

---

## 4. Current Facts (Verify in Code When Critical)

- **Version**: `0.7.0` (Node.js ≥ 22, TypeScript ESM, Vitest).
- **Agent CLI backends (9)**: `codex`, `claude`, `pi`, `omp`, `opencode`, `gemini`, `kimi`, `qwen`, `qoder` (`KNOWN_BACKENDS` in `src/shared/schema.ts`).
- **Routing defaults**: `triggerMode = "auto"`, `routing.mode = "smart"`, `unmatchedPolicy = "smart"`, `strategy = "balanced"` (`economy | fast | balanced | quality | flagship`), `topModelsPerProvider = 2`, `pruneInferiorEfforts = true`, `disabledBackends = []`.
- **MCP surface**: 5 model-visible tools (`submux_status`, `submux_run`, `submux_wait`, `submux_cancel`, `submux_open_ui`), 14 app-only tools (`app_*`), 1 MCP App resource (`ui://submux/app.html`).
- **Public repo hygiene**: Zero company-internal names, personal paths, credentials, or internal URLs anywhere in source, tests, screenshots, docs, or commit messages.
