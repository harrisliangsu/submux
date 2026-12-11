---
name: submux
description: Delegate coding, review, research, and testing subtasks through the local submux MCP subagent router and concurrency control plane. Use when the user asks to delegate to Codex/subagents, run parallel read-only code review or codebase research, or inspect/manage the submux queue and profiles.
---

# `submux` Subagent Routing & Concurrency Workflow

`submux` routes subtasks to configured local subagent backends through a single shared local daemon (`submuxd`) with global concurrency limits, FIFO queuing, and same-workspace write serialization.

## 1. Check Policy Before Delegating

Before calling `submux_run`, call `submux_status` (once per session or when unsure about active settings) to read two orthogonal controls:
- `enabled`: If `false`, do not delegate—handle the task directly.
- **Trigger Mode (`triggerMode`)** — *when to delegate*:
  - **`explicit`**: Delegate **only** when the user explicitly asks to invoke an external subagent / Codex / `submux`.
  - **`auto`**: Autonomously delegate well-scoped subtasks (parallel read-only reviews/research, isolated multi-file implementation, test verification). For trivial 1–2 known-file lookups (`<=200` lines), read them directly in the host Agent instead of spawning an external CLI process.
- **Routing Strategy (`routing.mode`)** — *how submux selects Agent, model, effort & permission*:
  - **`smart`** *(Smart Routing)*: Omit `profile` (or pass `profile: "auto"`) to let `submuxd` classify scenario & complexity, filter the active 3-layer Candidate Pool (enabled Agents × Top-N models per provider × Pareto-pruned reasoning efforts), score candidates quantitatively under the configured 5-tier Cost-Performance profile (`economy` / `fast` / `balanced` / `quality` / `flagship`) with complexity capability floors and benchmark reference budgets, and enforce least-privilege permissions automatically. Works under **both** `explicit` and `auto` triggers.
  - **`rules`** *(Routing Table)*: Pick an enabled routing rule from `enabledProfiles` (`coding`, `review`, `research`, `testing`, or user-defined custom rules) matching `whenToUse`. Never retry a disabled rule (`PROFILE_DISABLED`). When no rule matches, `routing.unmatchedPolicy` applies:
    - `smart`: omit `profile` to fall back to Smart Routing dynamically.
    - `default`: omit `profile` to use `defaults` (`backend / model / reasoningEffort`).
    - `reject`: handle the task directly—do not dispatch unmatched tasks.
- **Host / Subagent Division (`routing.hostRole`)**:
  - **`host-plan-sub-exec`**: You (the host Agent) perform architecture analysis, design, and task decomposition first, then hand concrete, well-scoped execution instructions to `submux_run` (Smart Routing shifts target reasoning effort lower to avoid redundant thinking).
  - **`sub-full`**: Act as a lightweight dispatcher/coordinator and delegate end-to-end thinking + execution directly to `submux_run`.
  - **`collaborative`**: Participate actively alongside subagents—handle quick local work or synthesis yourself while delegating parallel/specialized subtasks or second-opinion reviews via `submux_run`.
- **Optional Host-Agent Classifier Skill (`routing.preferredDecisionSkill`)**:
  - When Smart Routing is active (`routing.mode === "smart"` or `routing.unmatchedPolicy === "smart"`) and `routing.preferredDecisionSkill` is present (e.g. `{ name: "<skill>" }`), invoke that installed local skill following its own `SKILL.md` (preserving its own auth, endpoint, and flags) to classify `taskScenario` (`coding|review|research|testing`) and `taskComplexity` (`low|medium|high|extreme`), then pass `taskScenario`, `taskComplexity`, `decisionConfidence`, `decisionSource: "skill:<name>"`, and `decisionReason` into `submux_run`.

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

## 4. Visual Console (Embedded MCP App & Universal Web UI)

- **MCP Apps GUI Hosts (Antigravity IDE, Codex Desktop App, OpenCode Desktop/Web, VS Code)**: Call `submux_open_ui({})` to open the embedded control plane directly inside the host UI via standard SEP-1865 MCP Apps (`ui://submux/app.html`).
- **Terminal / CLI Hosts (`codex` CLI, `kimi` CLI, `grok` TUI, `opencode` TUI, `agy` CLI)**: Call `submux_open_ui({ openBrowser: true })` (or tell the user to run `npx submux ui`) to launch the full localhost Web Console in the system browser without exposing the daemon token to model context.
