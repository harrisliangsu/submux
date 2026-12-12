# Features

Detailed reference for everything `submux` provides. For a high-level overview, see [README.md](../README.md).

---

## 1. Orthogonal Trigger Mode × Routing Strategy

`submux` separates **when** a host may delegate from **how** a target `(backend, model, reasoningEffort, permission)` is selected:

- **Trigger Mode (`triggerMode`)**
  - `explicit`: Host agents delegate only when the user explicitly requests an external subagent / `submux`.
  - `auto`: Host agents may autonomously delegate well-scoped subtasks (parallel read-only audits, multi-file implementations, test verification). Trivial 1–2 known-file reads stay on the host agent.
- **Routing Mode (`routing.mode`)**
  - `smart` (**Smart Routing**): Dynamically classifies the task into a scenario (`coding | review | research | testing`) and complexity (`low | medium | high | extreme`), filters the 3-layer Candidate Pool, scores combinations quantitatively, and enforces least-privilege scenario permissions (`review`/`research` → `read-only`, `coding` → `workspace-write`, `testing` → `workspace-exec`).
  - `rules` (**Routing Table**): Matches enabled static rules (`coding`, `review`, `research`, `testing`, or custom user rules). When no rule matches, `routing.unmatchedPolicy` applies:
    - `smart`: Fall back to Smart Routing dynamically.
    - `default`: Use `defaults` (`backend`, `model`, `reasoningEffort`), editable directly inline in the Console.
    - `reject`: Return an explicit error so the host handles the task directly.
- **Host / Subagent Collaboration Role (`routing.hostRole`)**
  - `host-plan-sub-exec`: Host designs and decomposes; subagents execute lighter (reduces target reasoning effort by `1.0` rank on coding/research/testing and `0.85` on review).
  - `sub-full`: Host dispatches end-to-end tasks; subagent handles both reasoning and execution.
  - `collaborative`: Balanced co-development (`-0.15` to `-0.35` effort reduction).

---

## 2. 3-Layer Candidate Pool Governance

Implemented identically for both `submuxd` and the React Console in [src/shared/candidate-pool.ts](../src/shared/candidate-pool.ts):

1. **Agent Layer (`routing.disabledBackends`)**: Toggle any ready Agent CLI on or off for Smart Routing directly in the **Agents** tab without affecting static routing rules.
2. **Model Layer (Provider Top-N + Manual Pin/Exclude)**:
   - Probed models are grouped by vendor (`openai`, `anthropic`, `google`, `xai`, `moonshot`, `zhipu`, `qwen`, `deepseek`, `minimax`, `other`) with generation extraction.
   - Default `topModelsPerProvider = 4` (configurable `Top 1..6` or `All` in **Settings** and **Routing**, with 1-click **Reset to Defaults** across Settings, Routing, Agents, and individual customized models) keeps both current and previous-generation leaders (e.g. `gpt-6.2-*` and `gpt-6.1-*`) while automatically filtering older generations and unranked inferred models whenever benchmark-verified models exist.
   - Every model row in **Agents** exposes a 1-click toggle to pin (`enabledForAuto: true`) or exclude (`disabledForAuto: true`) independently of Top-N.
3. **Reasoning Effort Layer (`pruneInferiorEfforts` + Clickable Pills)**:
   - Uses synced benchmark per-effort score, dollar cost, and wall-time measurements to automatically prune:
     - **Pareto-dominated efforts** (higher effort yields lower score for higher cost/time).
     - **Severe diminishing-ROI efforts** (`< 0.85` pt average quality gain for `≥ 1.55×` cost or wall-time jump; automatically unlocked in the `flagship` tier).
     - **Extreme tiers** (`minimal` and `ultra`), high efforts on lightweight families (`flash-lite` / `mini` / `nano` / `haiku` capped at `medium`), and unverified `max` on non-deep families.
   - Clicking any effort pill on a model row writes explicit `modelOverrides[slug].enabledEfforts` while guaranteeing at least one active effort remains enabled.

---

## 3. 5-Tier Quantitative Cost-Performance Engine

Implemented in [src/shared/routing-score.ts](../src/shared/routing-score.ts). Each candidate `(backend, model, effort)` is scored using:

| Tier | Weights (Cap / Fit / Speed / Cost) | Ref Budget (`Budget_ref`) | Effort Shift | Capability Floors `Q_floor` (Low / Med / High / Max) |
|---|---|---:|---:|---|
| **`economy`** (Cost Saver) | `28% / 20% / 18% / 34%` | `≤ $2` | `-0.75` | `70 / 78 / 85 / 89` |
| **`fast`** (Fast) | `30% / 20% / 36% / 14%` | `≤ $5` | `-0.60` | `70 / 79 / 85 / 89` |
| **`balanced`** (Balanced) | `44% / 24% / 16% / 16%` | `≤ $8` | `0.00` | `72 / 80 / 86 / 90` |
| **`quality`** (Quality) | `58% / 24% / 10% / 8%` | `≤ $16` | `+0.35` | `75 / 82 / 88 / 91` |
| **`flagship`** (Flagship) | `72% / 22% / 4% / 2%` | Unlimited | `+0.75` | `78 / 84 / 90 / 92` |

Additional quantitative terms:
- **Complexity-coupled weight modulation**: Shifts capability weight `-6%` on `low` complexity (favoring speed/cost) and `+6%` / `+12%` on `high` / `extreme` complexity (favoring capability) while keeping `sum(weights) = 1.0`.
- **Complexity capability floor penalty**: Penalizes candidates below `Q_floor` and applies an extra penalty to lightweight model families on `high`/`extreme` tasks.
- **Nearest-effort relative curve anchoring**: When a synced benchmark publishes only a subset of efforts (for example `xhigh` and `max`), unmeasured efforts are anchored to the nearest measured effort via relative deltas instead of double-counting boosts.
- **First-party native CLI affinity**: Grants a small `+0.018` tie-break bonus when a model runs on its first-party CLI (`agy` for Google, `codex` for OpenAI, `kimi` for Moonshot, `grok` for xAI).
- **Empirical calibration** applies timeout and cache adjustments from the first execution. Success rate and feedback tags (`too_slow`, `overthinking`, `low_quality`, `wrong_model`) affect scores once `empiricalMinSamples` is reached.

Telemetry counts every recorded run once in `totalRuns`, including cancellations, dispatch rejections and crashes while queued. The overall `successRate` is completed runs divided by that total. `unstartedRuns` counts runs that never entered `running`. Their records and feedback remain visible in recent history, but `byModelEffort`, routing calibration and historical feedback replay exclude them.

Executions that fail, time out or are cancelled after starting still count, even at zero recorded milliseconds. Older ledgers lack `executionStarted`. The reader recognizes queued cancellations and pre-start crash records from their timing and status without rewriting history. Ambiguous legacy records stay in the sample.

---

## 4. Multi-Source Leaderboards, Route Simulator & Replay Eval

- **Benchmark Presets**:
  - `artificial-analysis` (**Artificial Analysis Coding Agents** — real per-`(agent, model, effort)` scores, wall time, and dollar cost)
  - `lmarena` (**LMArena Coding Arena** — Elo ratings)
  - `swe-bench` (**SWE-bench Verified** — resolved rates)
  - `livecodebench` (**LiveCodeBench**)
  - Custom public JSON or CSV URL (SSRF-checked: blocks private/loopback redirects)
- **Dual Leaderboard View**: Switch between **Installed** (with `Active Pool` vs `All Probed` filter chips and per-Agent filter) and **Full Board**, both paginated at 10 rows per page.
- **Route Simulator**: Dry-run any prompt from the Console or `submux preview "<prompt>"` without executing a CLI or firing external hooks.
- **Replay Eval**: Dry-runs 16 golden benchmark scenarios plus historical negative/positive feedback from `~/.submux/telemetry.ndjson`, reporting Before → After scenario match rate, overthinking waste, under-provisioning rate, relative latency, and relative cost multiplier.

### Compare task outcomes offline

From a source checkout with dependencies installed, run [`node scripts/compare-outcomes.mjs results.json`](../scripts/compare-outcomes.mjs) or pass `-` to read JSON from stdin. The script reads only the supplied observations and prints a JSON report. It does not run agents, read the telemetry ledger, fetch benchmarks or estimate charges.

Use one unique `taskId` per original task. Run the same task from the same starting state with the host alone (`direct`), the host's own orchestration (`native`) and `submux`. Fix the acceptance check and stopping rule in advance. This example uses synthetic observations.

```json
[
  {
    "taskId": "a",
    "direct": {"accepted": true, "reworked": false, "elapsedMs": 1200, "totalTokens": 100},
    "native": {"accepted": true, "triggered": true, "reworked": false, "elapsedMs": 1100, "totalTokens": 120},
    "submux": {"accepted": true, "triggered": false, "reworked": false, "elapsedMs": 1250, "totalTokens": 110}
  },
  {
    "taskId": "b",
    "direct": {"accepted": true, "reworked": true, "elapsedMs": 2500, "totalTokens": 300},
    "native": {"accepted": true, "triggered": true, "reworked": false, "elapsedMs": 1600, "totalTokens": 180},
    "submux": {"accepted": false, "triggered": true, "reworked": true, "elapsedMs": 2300, "totalTokens": 240}
  }
]
```

- Keep every assigned task, even when delegation never triggers (`triggered: false`). Record final acceptance independently. Set `reworked` if the result needed correction. Fold retries and corrections into the same task.
- Measure `elapsedMs` from task receipt through final verification or failure, including planning, queueing, waiting, integration and rework. Count overlapping work once. `meanElapsedMs` covers all tasks. `pairedAcceptedMeanElapsedMs` compares the same subset accepted and timed in all three groups (`pairedAcceptedTasks`).
- Sum host and worker usage once across **all** attempts, including failed tasks. Use the same accounting convention throughout and leave incomplete totals unknown. `tokensPerAccepted` divides the group's total tokens by its number of accepted tasks. In the example, `submux` accepted one of two tasks and used `(110 + 240) / 1 = 350` tokens per acceptance. Only supply `chargedUsd` for measured charges. The same denominator applies to `chargedUsdPerAccepted`.
- Leave missing measurements or groups absent or `null`. Boolean counts show `yes`, `no` and `unknown`. Missing inputs or a zero denominator yield `null` for the affected metric. Unknown acceptance makes the group's acceptance rate and consumption per acceptance unknown.

---

## 5. Concurrency Pool, Workspace Locks & Process Safety

- **Single shared `submuxd`**: Auto-spawned on demand via `ensureDaemonRunning()`, forward-compatible upward hot-swap (`isDaemonVersionCompatible`), and automatic idle exit (`idleExitMs`).
- **Workspace write serialization**: Normalizes `cwd` using `realpathSync` + nearest `.git` root; detects parent/child path overlaps; executes conflicting write roots in strict FIFO order without head-of-line blocking unrelated workspaces or `read-only` tasks.
- **Per-session turn ordering**: Never overlaps two runs on the same `sessionId` and never lets a later queued read turn leapfrog an earlier blocked write turn on the same session.
- **Clean cancellation & crash recovery**: Cancelling a `queued` run guarantees `0` execution starts; cancelling a `running` run sends `SIGTERM` → `cancelGraceMs` → `SIGKILL` to the process group; leftover active runs after a crash are marked `stale` and never auto-replayed.

---

## 6. Observability & Dual-Mode Console

- **Read-only transcript UI**: Queue details show the delegated prompt, collapsible execution step counters, routing decision provenance, timing/token/cache pills (retaining partial `usage` even on timeouts), formatted Markdown result, and 1-click quality feedback.
- **MCP App + Localhost Web UI**: Identical React application compiled via `vite-plugin-singlefile` to `dist/ui/app.html` (`~870 KB`, zero external network assets, strict `default-src 'none'` CSP compliant, bilingual `English` / `简体中文`).
