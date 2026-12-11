# CLI, MCP & Config Reference

Authoritative reference for `submux` CLI commands, MCP tools, configuration schema, and local daemon API.

---

## CLI Commands

| Command | Description |
|---|---|
| `submux --version \| -v` | Print `submux v<version>` and exit `0` |
| `submux init --target <antigravity\|codex\|kimi\|grok\|opencode\|all> [--local] [--dry-run] [--home <dir>]` | Idempotently merge MCP configuration and install `SKILL.md` without overwriting unrelated host entries (`--target agy` aliases `antigravity`) |
| `submux mcp [--data-dir <dir>]` | Start the thin stdio MCP server proxy (auto-spawns or reuses `submuxd`) |
| `submux daemon [--data-dir <dir>] [--port <port>] [--idle-exit-ms <ms>]` | Run the local loopback control-plane daemon (`127.0.0.1` + `0600` Bearer lockfile) |
| `submux ui [--data-dir <dir>] [--no-open]` | Ensure `submuxd` is running and open the Localhost Web Console |
| `submux status [--data-dir <dir>]` | Print live daemon health JSON (`running`, `pid`, `port`, `version`, active counts) |
| `submux doctor [--data-dir <dir>] [--home <dir>]` | Print full diagnostics: Node version, UI bundle, daemon health, all 7 backend probes, and 5 host installations |
| `submux sync-benchmarks [--preset artificial-analysis\|lmarena\|swe-bench\|livecodebench] [--url <url>] [--file <path>] [--data-dir <dir>]` | Sync public benchmark capability priors into `~/.submux/capabilities.json` |
| `submux preview "<prompt>" [--permission <level>] [--data-dir <dir>]` | Dry-run Smart Routing classification and candidate scoring without spawning any CLI |
| `submux replay [--strategy economy\|fast\|balanced\|quality\|flagship] [--no-empirical] [--data-dir <dir>]` | Run quantitative Before → After routing replay across 16 golden cases and local feedback |

---

## MCP Tools & Resources

### Model-Visible Tools (5)

| Tool | Purpose |
|---|---|
| `submux_status` | Read `enabled`, `triggerMode`, `routing` (mode, unmatchedPolicy, strategy, hostRole, topModelsPerProvider, pruneInferiorEfforts, disabledBackends, preferredDecisionSkill), enabled rules, probed models, concurrency pool, active runs, and empirical telemetry summary |
| `submux_run` | Enqueue a new run or resume an existing `sessionId`; supports `profile`, `batchId`, `async`, `waitMs`, `timeoutMs`, `permission`, caller overrides (`model`, `reasoningEffort`), and host-delegated classification hints (`taskScenario`, `taskComplexity`, `decisionConfidence`, `decisionSource`, `decisionReason`) |
| `submux_wait` | Wait for `runIds` or `batchId` (`until: "all" \| "any"`, `waitMs`: `0` or `50..150000`); never acquires concurrency slots and never kills runs on caller cancellation |
| `submux_cancel` | Atomically cancel a `queued` run (0 execution starts) or terminate a `running` run via process-group `SIGTERM` → grace → `SIGKILL` |
| `submux_open_ui` | Open the SEP-1865 MCP App (`ui://submux/app.html`) in `aux_pane` or `global` sidebar view (accepts `{}`) |

### App-Only Tools (`visibility: ["app"]`, hidden from LLMs)

`app_get_snapshot`, `app_get_run_detail`, `app_save_config`, `app_probe_backends`, `app_cancel_run`, `app_clear_finished`, `app_open_web_ui`, `app_submit_feedback`, `app_get_telemetry`, `app_reset_telemetry`, `app_get_capabilities`, `app_sync_benchmarks`, `app_preview_routing`, `app_replay_routing`.

### MCP Resource

- URI: `ui://submux/app.html`
- MIME: `text/html;profile=mcp-app`
- Payload: Single self-contained HTML bundle (`dist/ui/app.html`), strict `default-src 'none'` CSP safe.

---

## Configuration (`~/.submux/config.json`)

Validated strictly by `SubmuxConfigSchema` ([src/shared/schema.ts](../src/shared/schema.ts)). Legacy configs migrate cleanly on load.

| Field | Default | Description |
|---|---|---|
| `enabled` | `true` | Global master switch (`false` returns `SUBMUX_DISABLED`) |
| `triggerMode` | `"auto"` | `"explicit"` or `"auto"` |
| `routing.mode` | `"smart"` | `"smart"` (Smart Routing) or `"rules"` (Routing Table) |
| `routing.unmatchedPolicy` | `"smart"` | Fallback when no rule matches in `rules` mode: `"smart" \| "default" \| "reject"` |
| `routing.strategy` | `"balanced"` | `"economy" \| "fast" \| "balanced" \| "quality" \| "flagship"` |
| `routing.hostRole` | `"sub-full"` | `"host-plan-sub-exec" \| "sub-full" \| "collaborative"` |
| `routing.topModelsPerProvider` | `4` | Top-N models kept per vendor in Smart Routing (`0` = all; adjustable in Settings/Routing with 1-click Reset) |
| `routing.pruneInferiorEfforts` | `true` | Enable benchmark-grounded Pareto & diminishing-ROI effort pruning |
| `routing.disabledBackends` | `[]` | Backend IDs excluded from Smart Routing |
| `routing.enableEmpiricalCalibration` | `true` | Enable Bayesian self-calibration from `telemetry.ndjson` |
| `routing.benchmarkPreset` | `"artificial-analysis"` | Active leaderboard preset |
| `routing.decisionProvider` | `{ mode: "rules" }` | Classifier mode: `"rules" \| "skill" \| "http" \| "command"` |
| `routing.modelOverrides` | `{}` | Per-model overrides (`enabledForAuto`, `disabledForAuto`, `enabledEfforts`, custom scores; secret keys forbidden) |
| `concurrency.maxConcurrent` | `4` | Global max concurrent subagent executions |
| `concurrency.serializeSameWorkspaceWrites` | `true` | Serialize writes per normalized `.git` / `realpath` workspace |
| `defaults.permissionCeiling` | `"workspace-write"` | Hard permission ceiling across all runs |
| `defaults.allowCallerOverride` | `false` | Whether callers may override `model` / `reasoningEffort` |
| `daemon.idleExitMs` | `600000` | Auto-exit idle timeout (10 minutes) |
| `ui.locale` | `"auto"` | `"auto" \| "zh-CN" \| "en"` |

---

## Loopback HTTP / SSE API (`127.0.0.1`)

All `/api/*` endpoints require `Authorization: Bearer <token>` from `~/.submux/daemon.lock` (`0600`).

- `GET /health` — Daemon version, PID, uptime, active run/connection counts
- `GET /api/snapshot` — Full UI snapshot (`config`, `backends`, `concurrency`, `sessions`, `runs`, `capabilities`, `telemetry`, `decisionTools`)
- `GET /api/events` — Server-Sent Events stream (`ready`, `queue_updated`, `run_started`, `run_event`, `run_finished`, `config_updated`)
- `GET /api/config` · `PUT /api/config` — Read or save validated `SubmuxConfig`
- `POST /api/backends/probe` — Probe all or a single Agent CLI adapter
- `POST /api/runs` · `POST /api/runs/wait` · `GET /api/runs/:runId` · `POST /api/runs/:runId/cancel` · `POST /api/runs/:runId/feedback` · `POST /api/runs/clear-finished`
- `GET /api/telemetry` · `POST /api/telemetry/reset`
- `GET /api/capabilities` · `POST /api/capabilities/sync`
- `POST /api/routing/preview` · `POST /api/routing/replay`
- `POST /api/daemon/shutdown` — Graceful daemon shutdown
