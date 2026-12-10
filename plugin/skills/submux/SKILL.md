---
name: submux
description: Delegate coding, review, research, and testing subtasks through the local submux MCP subagent router and concurrency control plane. Use when the user asks to delegate to Codex/subagents, run parallel read-only code review or codebase research, or inspect/manage the submux queue and profiles.
---

# `submux` Subagent Routing & Concurrency Workflow

`submux` routes subtasks to configured local subagent backends (v0.1: Codex CLI) through a single shared local daemon (`submuxd`) with global concurrency limits, FIFO queuing, and same-workspace write serialization.

## 1. Check Policy Before Delegating

Before calling `submux_run`, call `submux_status` (once per session or when unsure about active settings) to read:
- `enabled`: If `false`, do not delegate—handle the task directly.
- `triggerMode`:
  - **`explicit`**: Delegate **only** when the user explicitly asks to invoke an external subagent / Codex / `submux`.
  - **`profile`** *(recommended default)*: Delegate **only** using an enabled Profile listed in `enabledProfiles` (`coding`, `review`, `research`, `testing`, or user-defined custom profiles). Never retry a disabled profile (`PROFILE_DISABLED`).
  - **`auto`** *(Smart Auto Routing)*: Autonomously delegate well-scoped subtasks; omit `profile` (or pass `profile: "auto"`) to let `submuxd` classify scenario & complexity, score probed `(model, reasoningEffort)` pairs via capability priors + local telemetry calibration, and enforce permission ceilings automatically.
- `concurrency`, `routing`, & `enabledProfiles`: Pick the matching Profile in `profile` mode, or omit `profile` in `auto` mode.

## 2. Dispatching & Waiting Cleanly

- **Pick the right Profile & least privilege**:
  - Use `review` or `research` (`read-only`) for code reviews, architecture checks, and codebase exploration—read-only runs bypass workspace write locks and run in parallel up to `maxConcurrent`.
  - Use `coding` (`workspace-write`) or `testing` (`workspace-exec`) for implementation or test verification.
  - Omit `permission` unless elevated execution is genuinely required (omitting `permission` defaults safely to `workspace-write`, clamped by `profile.permission` and `permissionCeiling`).
- **Batch parallel tasks with `batchId`**:
  - Launch independent read-only tasks with `async: true` and a shared `batchId`, then wait with `submux_wait(batchId, until: "any" | "all", waitMs: 30000)`.
- **Respect `waitMs` bounds & non-destructive timeouts**:
  - Pass `waitMs` as `0` (instant poll) or `50..150000` ms (strictly below 180s host MCP timeouts).
  - If `submux_wait` returns `timedOut: true`, the background run is still progressing (`queued` or `running`)—wait again instead of launching duplicate write runs!
- **Multi-turn continuity**:
  - Pass the previous `sessionId` into `submux_run` to continue an existing subagent conversation without losing context.
- **Explicit cancellation**:
  - Call `submux_cancel(runId)` only when a queued or running task should truly be stopped.

## 3. Respect Explicit Errors (Zero Silent Fallback)

Never work around or hide structured errors from `submux`:
- `PROFILE_DISABLED` / `SUBMUX_DISABLED`: Inform the user that the profile or `submux` is disabled and suggest toggling it in `submux_open_ui({})`.
- `BACKEND_UNAVAILABLE` / `INVALID_MODEL`: Report the exact error to the user; do not silently substitute a different model or fake a subagent result.

## 4. Visual Console

- Call `submux_open_ui({})` when the user wants to inspect live queues, streaming logs, file diffs, or adjust Profiles and concurrency settings (or tell terminal-host users to run `submux ui`).
