# ADR 001: Single Shared Local Daemon (`submuxd`)

- **Status**: Accepted (`v0.1.0`, refined in `v0.4.0` and `v0.9.0`)
- **Current doc**: [../ARCHITECTURE.md](../ARCHITECTURE.md)

## Context

Developers frequently run multiple coding hosts simultaneously (for example, Antigravity in an IDE alongside Codex CLI, Kimi Code, Grok Build, or OpenCode in terminals). Standard stdio MCP servers are spawned **once per host window** and torn down when a window restarts.

If each stdio MCP server managed its own concurrency queue and workspace locks in memory:
- Two windows could exceed global concurrency limits and thrash local CPU/rate limits.
- Two write runs targeting the same Git repository from different windows could silently corrupt files concurrently.
- Opening a browser console (`submux ui`) could not observe runs started from an IDE window.

## Decision

Keep `submux mcp` as a **thin, stateless stdio proxy** and centralize all state, concurrency slots, workspace write locks, telemetry, and HTTP/SSE streaming inside a single on-demand local daemon (`submuxd`) bound strictly to `127.0.0.1` with a `0600` Bearer lockfile (`~/.submux/daemon.lock`).

- `ensureDaemonRunning()` uses an exclusive startup lock (`daemon.starting.lock`) to prevent concurrent duplicate spawns.
- `isDaemonVersionCompatible()` (`v0.4.0+`) compares semver `>=` so an older in-memory MCP process never kills or downgrades a newer running daemon.
- Only the process holding the atomically published daemon lock loads persisted state and marks interrupted runs stale. A failed health check alone cannot establish that the owner has exited.
- A newer launcher requests shutdown only if the owner advertises guarded shutdown. The owner rejects replacement while there are pending requests or active runs, including paused queues. During deferral the proxy skips persistent SSE and rechecks on its next request.
- `IdleShutdownMonitor` exits `submuxd` cleanly after `idleExitMs` once no active/queued runs or SSE/MCP connections remain.

## Trade-offs

- Adds one local loopback hop (`< 2ms`) between `submux mcp` and `submuxd`.
- Requires careful stale-lock and crash-recovery semantics (`queued`/`running` records transition to `stale` on restart and are never auto-replayed).
