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

## 2. Task Decomposition, Rolling-Wave Plans & Upper-Workflow Interop

`submuxd` never silently splits a prompt in the background; **you (the host Agent) or an active upper-layer workflow own task decomposition** and project it into `submux` for white-box visualization and fine-grained scheduling:

- **Quantitative Direct-Work Threshold (Do NOT over-delegate)**:
  - Touching **`<= 2` known files and `<= 200` lines** with clear requirements and no need for a cross-model second opinion? Execute directly in the host Agent to avoid CLI startup overhead (`3–8s`).
- **When an Upper-Layer Workflow Is Active (e.g. a multi-stage spec/plan orchestrator or frozen `plan.md`)**:
  - Do **not** re-split an already frozen task table. Pass its steps directly via `plan` (`source: "<workflow-name>"`) on the first `submux_run`.
  - For parallel intra-repo coding tasks (`permission: "workspace-write"`), pass explicit disjoint `writePaths` (e.g. `writePaths: ["src/daemon/repo-facts.ts"]`) so `submuxd` runs non-overlapping waves concurrently instead of serializing the whole repo.
  - For independent self-review stages, pass `preferDifferentVendorFrom: "<coding-model-or-vendor>"` so Smart Routing prefers a cross-vendor reviewer when capability is within a narrow `<= 0.04` score band.
  - After verifying a completed step's diff/tests in the host Agent, mark it `"accepted"` via `submux_run({ op: "sync_plan", planId, planPatch: { updateSteps: [{ stepId, status: "accepted" }] } })`.
- **Three Standard Host Decomposition Archetypes (Piggyback `plan` + `stepId` on Wave 1 — 0 extra MCP round-trips)**:
  1. **`fanout_readonly`**: Broad codebase exploration or multi-angle review → dispatch `N` parallel `read-only` steps in Wave 1 (`async: true`), then wait via `submux_wait({ planId, waitMs: 60000 })`.
  2. **`scout_then_edit` (Rolling-Wave Discovery)**: Root cause unknown → declare only the known Wave 1 scout steps first with `horizon: "rolling"` (never invent placeholder future steps). Once discovery finishes, piggyback `planPatch` (`trigger: "discovery"`, `appendSteps`, `setHorizon: "complete"`) onto the next `submux_run`.
  3. **`disjoint_writes`**: Multi-module feature → Wave 1 `executor: "host"` freezes shared types/contracts → Wave 2 parallel `executor: "submux"` (`workspace-write`) steps with disjoint `writePaths` → Wave 3 verification/review.
- **Mid-Flight User Steering & Replanning (`planPatch`)**:
  - If the user changes scope or a finding invalidates queued/running steps, send `planPatch` with `skipStepIds` or `supersedeStepIds` (`trigger: "user_steer"` | `"review_fix"`). `submuxd` records a new revision and **atomically cancels obsolete in-flight runs** bound to those steps, freeing slots and write locks immediately.
  - For minor follow-up refinements on the same step, reuse its `sessionId` + `stepId` on `submux_run` instead of superseding.

## 3. Dispatching & Waiting Cleanly

- **Pick the right Profile, Scope & Least Privilege**:
  - Use `review` or `research` (`read-only`) for code reviews, architecture checks, and codebase exploration—read-only runs bypass workspace write locks and run in parallel up to `maxConcurrent`.
  - Use `coding` (`workspace-write`, optionally with `writePaths` and `targetPaths`) or `testing` (`workspace-exec`, always acquires a whole-repo lock so builds/tests never collide).
  - Omit `permission` unless elevated execution is genuinely required (omitting `permission` defaults safely to `workspace-write`, clamped by `profile.permission` and `permissionCeiling`).
- **Wait by `planId`, `batchId`, or `runIds`**:
  - Launch independent wave steps with `async: true`, then wait with `submux_wait({ planId, until: "all", waitMs: 60000 })` (or `batchId` for ad-hoc batches without a `plan`).
- **Respect `waitMs` bounds & non-destructive timeouts**:
  - Pass `waitMs` as `0` (instant poll) or `50..150000` ms (strictly below 180s host MCP timeouts).
  - If `submux_wait` returns `timedOut: true`, the background run is still progressing (`queued` or `running`)—inspect `waitReason` or wait again instead of launching duplicate write runs!
- **Multi-turn continuity**:
  - Pass the previous `sessionId` into `submux_run` to continue an existing subagent conversation without losing context.
- **Explicit cancellation**:
  - Call `submux_cancel(runId)` only when a specific queued or running task should be stopped directly.

## 4. Respect Explicit Errors (Zero Silent Fallback)

Never work around or hide structured errors from `submux`:
- `PROFILE_DISABLED` / `SUBMUX_DISABLED`: Inform the user that the profile or `submux` is disabled and suggest toggling it in `submux_open_ui({})`.
- `BACKEND_UNAVAILABLE` / `INVALID_MODEL`: Report the exact error to the user; do not silently substitute a different model or fake a subagent result.

## 5. Visual Console (Embedded MCP App & Universal Web UI)

- **MCP Apps GUI Hosts (Antigravity IDE, Codex Desktop App, OpenCode Desktop/Web, VS Code)**: Call `submux_open_ui({})` to open the embedded control plane directly inside the host UI via standard SEP-1865 MCP Apps (`ui://submux/app.html`).
- **Terminal / CLI Hosts (`codex` CLI, `kimi` CLI, `grok` TUI, `opencode` TUI, `agy` CLI)**: Call `submux_open_ui({ openBrowser: true })` (or tell the user to run `npx submux ui`) to launch the full localhost Web Console in the system browser without exposing the daemon token to model context.
