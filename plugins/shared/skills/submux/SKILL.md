---
name: submux
description: Delegate coding, review, research, and testing subtasks through the local submux MCP subagent router and concurrency control plane. Use when the user asks to delegate to Codex/subagents, run parallel read-only code review or codebase research, or inspect/manage the submux queue and profiles.
---

# Delegate through submux

## 1. Check policy

Before calling `submux_run`, call `submux_status` (once per session or when unsure about active settings) to read two orthogonal controls:
- `enabled`: If `false`, do not delegate—handle the task directly.
- **Trigger Mode (`triggerMode`)** — *when to delegate*:
  - **`explicit`**: Delegate **only** when the user explicitly asks to invoke an external subagent / Codex / `submux`.
  - **`auto`**: Autonomously delegate well-scoped subtasks (parallel read-only reviews/research, isolated multi-file implementation, test verification). For trivial 1–2 known-file lookups (`<=200` lines), read them directly in the host Agent instead of spawning an external CLI process.
- **Routing Strategy (`routing.mode`)** — *how submux selects Agent, model, effort & permission*:
  - For smart routing omit `profile`. In rules mode choose an enabled match from `enabledProfiles` and respect `routing.unmatchedPolicy` on a miss.
  - Follow `routing.hostRole` for the split between planning and execution. If a preferred classifier is configured, use its own instructions for scenario and complexity.

## 2. Decide what to delegate

Use the live `delegationGuide` returned by `submux_status`. It takes precedence over the example below. Use `includeModels: false` when you only need policy.

- **Quantitative Direct-Work Threshold (Do NOT over-delegate)**:
  - Touching **`<= 2` known files and `<= 200` lines** with clear requirements and no need for a cross-model second opinion? Execute directly in the host Agent to avoid CLI startup overhead (`3–8s`).
- **When an Upper-Layer Workflow Is Active (e.g. a multi-stage spec/plan orchestrator or frozen `plan.md`)**:
  - Reuse the existing plan and its step IDs. Verify the diff and tests before marking a step accepted.
  - Follow `delegationGuide.requirePlanWhen`, `archetypes` and `dynamicReplanHint` when splitting or revising work. Superseding a step can cancel active work.

## 3. Dispatch and verify

- Ask for read-only access for review or research. Parallel writes need disjoint `writePaths`. The declared paths coordinate scheduling and do not enforce a sandbox.
  - Omit `permission` unless elevated execution is genuinely required (omitting `permission` defaults safely to `workspace-write`, clamped by `profile.permission` and `permissionCeiling`).
- **Wait by `planId`, `batchId`, or `runIds`**:
  - Launch independent wave steps with `async: true`, then wait with `submux_wait({ planId, until: "all", waitMs: 60000 })` (or `batchId` for ad-hoc batches without a `plan`).
- **Respect `waitMs` bounds & non-destructive timeouts**:
  - On timeout, keep waiting for the same IDs. Use `submux_cancel` only to stop work deliberately.
- Use one unique `requestId` per logical submission. Retry lost receipts with the same payload and ID while the run is retained. Use `sessionId` with a new ID for a follow-up.
- Surface routing and permission errors. Never silently change the model or relax permissions.
- Open `submux_open_ui` for inspection. In a terminal use `submux ui`. Keep credentials out of chat.
