# Features

Detailed reference for everything `submux` provides. For a high-level overview, see [README.md](../README.md).

---

## 1. Orthogonal Trigger Mode × Routing Strategy

`submux` separates **when** a host may delegate from **how** a target `(backend, model, reasoningEffort, permission)` is selected:

- **Trigger Mode (`triggerMode`)**
  - `explicit`: Host agents delegate only when the user explicitly requests an external subagent / `submux`.
  - `auto`: Host agents may autonomously delegate well-scoped subtasks (parallel read-only audits, multi-file implementations, test verification). The live `delegationGuide` describes the direct-work threshold. See [task previews and plan checkpoints](reference.md#delegation-retries-and-follow-ups).
  - If an independent question is worth checking in parallel, the host can use [`submux_run` with `op: "assist"`](reference.md#optional-parallel-check). This starts at most one new read-only check and needs no status request. Explicit mode and capacity limits still apply. No prompt monitor, extra model or automatic retry runs in the background.
  - Start the check early when there is enough independent work to overlap. A worker can take longer than a local lookup. While it runs, advance your own part, then verify the material claims and unresolved points before answering. [Compare the intervals](parallel-finish.md) with an unassisted host on the same tasks.
  - With [source checks](evidence-handoff.md) enabled in Settings (off by default), the worker can distinguish source observations from interpretations and cite short lines. The wait reply can flag a line that differs in the current checkout. Verify the reasoning, missing context and any risks even when the text matches.
  - The lead agent owns the workflow. For one subtask, [technical suggestions](reference.md#workspace-advice-and-parallel-dispatch) can identify coupled paths and flag conflicting inputs. The host chooses assignments and verifies the results. Capacity affects the next batch only.
  - [Compare local work with a handoff](reference.md#compare-delegation-and-local-work) when reliable timing estimates are available. Keep files that share an acceptance check under one owner. Small edits spanning several files can still be cheaper to finish locally.
  - [Monitor long work](reference.md#monitor-and-guide-long-work) with periodic progress checks. A host can redirect any opted-in agent, check its [delivery method](supported-agents.md#live-guidance) and verify the result. Choose the steering policy, interruption permission, progress interval and output visibility in Settings.
  - The host verifies the outcome even when a process reports success. [Per-run advice](reference.md#checking-delivery) distinguishes empty results, missing edits, unclaimed files and evidence gaps.
- **Routing Mode (`routing.mode`)**
  - `smart` (**Smart Routing**): Dynamically classifies the task into a scenario (`coding | review | research | testing`) and complexity (`low | medium | high | extreme`), filters the 3-layer Candidate Pool, scores combinations quantitatively, and enforces least-privilege scenario permissions (`review`/`research` → `read-only`, `coding` → `workspace-write`, `testing` → `workspace-exec`).
  - Local classification recognizes whole-task prohibitions such as “do not change any files” and explicit repair instructions after a problem description. A later request to test the fix can accompany a coding task. Preserve an explicit permission limit when dispatching.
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

1. **Agent Layer (`routing.disabledBackends`)**: Toggle any ready Agent CLI on or off for Smart Routing directly in the **Agents** tab without affecting static routing rules. Configured startup, smart preview and dispatch skip disabled adapters. Full diagnostics, first-run discovery and the replay baseline retain the complete inventory.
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
- **Empirical calibration** requires `empiricalMinSamples` comparable starts before adjusting scores. It separates scenarios and difficulty so a slow audit does not penalize a quick lookup. Successful runs inform relative latency and token use. Tokens measure volume, not money.

Telemetry counts every recorded run once in `totalRuns`, including cancellations, dispatch rejections and crashes while queued. The overall `successRate` is completed runs divided by that total. `unstartedRuns` counts runs that never entered `running`. Their records and feedback remain visible in recent history, but `byModelEffort`, routing calibration and historical feedback replay exclude them.

Executions that fail, time out or are cancelled after starting still count, even at zero recorded milliseconds. Older ledgers lack `executionStarted`. The reader recognizes queued cancellations and pre-start crash records from their timing and status without rewriting history. Ambiguous legacy records stay in the sample.

---

### Paired delegation feedback

The host can supply [matched outcomes](reference.md#use-paired-observations) when considering a group of independent tasks. The comparison uses the existing routing preferences. Only measured pairs with distinct IDs and matching path groups can change advice. Turning empirical calibration off skips the comparison. With no comparable observations, ordinary scope advice still works.

1. Compare acceptance first. If one approach passed every check and the other did not, prefer the reliable approach. If both had failures, remain neutral. Never count a fast failure as saved time.
2. If rework was recorded, require coverage on both sides of every pair before preferring the side with fewer repairs. Otherwise report incomplete evidence.
3. With equal observed quality, `fast` considers wall time and `economy` considers reported token volume. For either metric the winner must win a strict majority of pairs and improve the total. `balanced` needs both metrics to agree. `quality` and `flagship` keep equal-quality choices with the host. Unknown token totals cannot establish a volume advantage.
4. With full usage data, `fast` and `economy` also check the tradeoff. For each pair calculate `(direct − delegated) / max(direct, delegated)` separately for time and tokens. Add the two fractions using the tier's speed and cost weights. Only change the advice if the weighted differences favor the same side by both majority and sum. Token volume is a proxy, never a price. With missing usage only `fast` can rely on time alone.

Run `submux bench benefit` to [replay the conditions](../benchmarks/README.md#compare-paired-observations). These comparisons inform a single decision. They do not change model scores, start workers or persist task data.

## 4. Multi-Source Leaderboards, Route Simulator & Replay Eval

- **Benchmark Presets**:
  - `artificial-analysis` (**Artificial Analysis Coding Agents** — real per-`(agent, model, effort)` scores, wall time, and dollar cost)
  - `lmarena` (**LMArena Coding Arena** — Elo ratings)
  - `swe-bench` (**SWE-bench Verified** — resolved rates)
  - `livecodebench` (**LiveCodeBench**)
  - Custom public JSON or CSV URL (SSRF-checked: blocks private/loopback redirects)
- **Dual Leaderboard View**: Switch between **Installed** (with `Active Pool` vs `All Probed` filter chips and per-Agent filter) and **Full Board**, both paginated at 10 rows per page.
- **Route Simulator**: Dry-run any prompt from the Console or `submux preview "<prompt>"` without executing a CLI or firing external hooks.
- **Replay Eval** compares the static default assignment with Smart Routing on [16 fixed prompts](../src/daemon/replay.ts). It uses the built-in rule classifier and supplied backend inventory. It skips repository inspection and external decision providers. No agent executes the tasks.

### Read a routing replay

| Metric | What it measures |
|---|---|
| Effort and permission fit (`effortPermissionMatchRate`) | Share of all 16 cases assigned an effort within the labeled range and the expected access (read-only for investigation and review, write-capable for edits and tests). The deprecated `scenarioMatchRate` remains an alias for this value. |
| Scenario and complexity accuracy (`scenarioAccuracy`, `complexityAccuracy`) | Share of all 16 predictions that match each label exactly. `jointClassificationAccuracy` requires both labels on the same case. Only Smart Routing classifies prompts, so the static baseline omits these fields. |
| Unroutable cases (`unroutableCases`) | Cases without a usable assignment, including unavailable backends and unsupported permissions. These retain their predictions and an `errorCode`, and count as misses for assignment fit. `invalidModelRate` specifically counts invalid model or effort selections over all 16 cases. |
| Excess or insufficient effort | `overthinkingWasteRate` counts assignments of high effort or above among low-complexity prompts. `underProvisionRate` counts assignments below the minimum effort among high and extreme prompts. Both use the expected complexity and require complete assignments on both sides. |
| Estimated latency and cost | Ratios to the static default, using model speed and effort for latency and benchmark or modeled cost for spending. Estimates require a positive baseline and complete assignments on both sides. Actual duration, charges and task acceptance are outside this dry run. |

[Desktop replay](images/routing-replay.png) · [Narrow-screen replay](images/routing-replay-mobile.png)

Expand a case to compare the expected labels with the classifier output and inspect each assignment separately. A wrong classification can still produce a suitable effort and permission. Historical replay uses up to 50 recent feedback records with execution evidence or legacy records of uncertain start status. It preserves the recorded permission ceiling and checks model and effort changes separately from the 16 fixed prompts. Unroutable feedback records count separately from rerouted or preserved assignments.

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

### Paired evaluations

Run `submux bench` to audit bundled measurements offline. [Paired evaluations](../benchmarks/README.md) record what the host and its workers actually delivered. A passing patch can survive a host timeout. A successful host exit can leave a failing workspace. The report counts each case separately and shows paired usage coverage. Add `--with-explicit` to `bench run composite` to compare the host alone, optional delegation and an explicit request on the same tasks. Check the observed stages and independent tests before attributing a pass to a worker. An opt-in [session grant](host-setup.md#noninteractive-antigravity-trials) lets a noninteractive trial call three named MCP tools. `submux bench probes` measures cold dispatch with simulated adapters. The 16-case `submux replay` command above tests routing decisions without executing the tasks.

## 5. Concurrency Pool, Workspace Locks & Process Safety

- **Single shared `submuxd`**: Auto-spawned on demand via `ensureDaemonRunning()`, forward-compatible upward hot-swap (`isDaemonVersionCompatible`), and automatic idle exit (`idleExitMs`).
- **Workspace write serialization**: Normalizes `cwd` using `realpathSync` + nearest `.git` root; detects parent/child path overlaps; executes conflicting write roots in strict FIFO order without head-of-line blocking unrelated workspaces or `read-only` tasks.
- **Per-session turn ordering**: Never overlaps two runs on the same `sessionId` and never lets a later queued read turn leapfrog an earlier blocked write turn on the same session.
- **Clean cancellation & crash recovery**: Cancelling a `queued` run guarantees `0` execution starts; cancelling a `running` run sends `SIGTERM` → `cancelGraceMs` → `SIGKILL` to the process group; leftover active runs after a crash are marked `stale` and never auto-replayed.

---

## 6. Observability & Dual-Mode Console

The queue opens while CLI checks run. Expand a run to load its output and diff. **Agents** shows pending checks, previous results and a progress bar. See [console startup and current limitations](architecture-review.md).

### Performance

Run `submux ui` and open **Performance**. Choose the last 20, 50 or 100 runs, then select a bar. The completion rate includes failed and cancelled attempts. A completed process alone cannot establish acceptance. Each percentile uses the nearest rank among reported values for that stage, including zeros. A dash means unavailable.

![Performance in the web console with illustrative local records](images/performance-console.png)

[Narrow layout](images/performance-mobile.png) · Both screenshots use simulated local records.

Receipt to finish measures daemon admission plus queue-to-finish time. Admission includes backend checks, routing and request processing. The PID and first event are independent offsets from execution start. A batch span measures the earliest enqueue to last finish among visible members, counting overlap once. Older records may show only queue to finish. Host planning, MCP startup and final acceptance sit outside these clocks.

### Local delegation review

In **Settings → Self-evolution**, opt in to recurring reviews, choose the interval and set the minimum batch count. The switch defaults to off. The default interval is one day. Choose a preset from 10 seconds to 7 days or set an exact number of seconds in the config. Existing values are preserved. Performance shows the last review, next check and active advice.

The daemon reviews changes within the latest 200 outcomes over 30 days. It can review immediately on first enable or when overdue. Restarts within the interval restore the prior cutoff, so frequent launches do not turn short sessions into new training cycles. No new host arguments, model calls, scheduled OS jobs or test runs are required.

The daemon looks for the same two groups of declared workspace writes. Each group has an owner and the host has already indicated independence. All observations must use distinct fresh sessions, the same backend, model and effort, and complete without negative feedback or known scope drift. Without a one-worker comparison, a preview can still suggest trying one owner for the **same paths** if every matching batch shows the same signal.

- In economy mode, both workers must each report at least 8,000 input tokens and at least 20 input tokens per output token, with nonzero output. Inputs include cached tokens. This is a signal to try reducing duplicated context, without assuming a price or a particular saving.
- In economy, balanced and fast modes, serial executions can qualify if at least one worker spends at least one second in the queue and waits at least as long as it executes. Quality and flagship skip these preliminary signals.
- Advice applies to a measured, low or medium complexity edit with no extra inputs, at most eight paths, 400 lines and 40 KiB. It only changes a two-group suggestion. Local work, explicit instructions, independent reviews, plans, supplied estimates or comparisons, and existing permissions take priority.
- The host can ignore `reason: "local_history"`. No jobs are started, blocked or merged automatically. Once one-worker follow-ups exist, the measured comparison below takes precedence. Verified pairs can also provide evidence without a preliminary signal. Negative feedback, retries and failed attempts on related paths suppress advice. Later observations cannot prove why the host chose that approach.

**Across tasks in one workspace.** With learning enabled, turn off cross-task suggestions to keep only exact matches. For a new, disjoint two-group coding or testing edit, submux can compare the groups' language extensions and source/test roles within the same workspace, routing mode, strategy and scenario. The journal uses fingerprints. It does not use prompt similarity or infer business intent.

Each distinct training scope needs a two-worker observation and a later single-worker observation covering the same files. The default minimum is two disjoint scopes. Repetition of one scope counts once. Workers must use the same backend, model and effort across the comparisons. Every change must have a clean verified audit covering all its declared targets. A missing measure, failed or retried run, negative rating, low-quality tag or later comparable regression can withdraw the suggestion. Results expire with their evidence.

**Time, cost and quality.** For each scope, measure elapsed time from first enqueue to last finish and sum reported tokens, including cached input. Token volume is a cost proxy for the same model and effort. Billing rates and discounts vary. Compare the lower median of the batches with the worst later single-worker value for each measure. The strategy's speed and cost weights apply to the difference divided by the larger value. A strict majority of scopes and the sum of their scores must favor a single worker.

| Strategy | Additional evidence for a one-worker suggestion |
|---|---|
| Economy | Every scope used fewer tokens |
| Fast | Every scope finished sooner |
| Balanced | Neither combined time nor token volume increased and at least one decreased |
| Quality, flagship | The balanced conditions hold and each worker has a positive user rating or explicit host acceptance |

**Plan decisions.** When learning is enabled, the host can already mark a completed step `accepted` or `failed` in its existing plan update. Submux links that decision to the latest completed worker. Acceptance needs an intact chain of accepted prerequisites. A new attempt, a superseded step or a broken dependency can withdraw the evidence. A rejection can invalidate related advice immediately. Workers outside a plan and steps without a decision stay unknown. Submux never infers success from a process exit, a test log or a worker's own claim.

Performance shows host decisions separately from user ratings. A worker counts once, with negative feedback taking precedence. These measures describe coverage and cannot establish user satisfaction. Turn off **Capture plan decisions** in Settings to stop collecting and using this source while keeping the rest of local review enabled. Existing history stays local until cleared.

A preview with `reason: "cross_task_history"` includes the comparison count and original candidate groups. The host controls grouping, execution and verification. See [the paired trials](../benchmarks/README.md#multiple-objectives-and-agent-discovery).

Disabling learning drops the advice immediately and stops collecting new per-path fingerprints. Re-enabling can use eligible records from earlier enabled periods. **Clear Records** removes historical evidence. Existing empirical routing and explicit comparisons retain their own controls.

- **Read-only transcript UI**: Queue details show the delegated prompt, collapsible execution step counters, routing decision provenance, timing/token/cache pills (retaining partial `usage` even on timeouts), formatted Markdown result, and 1-click quality feedback.
- **MCP App + Localhost Web UI**: Identical React application compiled via `vite-plugin-singlefile` to `dist/ui/app.html` (zero external network assets, strict `default-src 'none'` CSP compliant, bilingual `English` / `简体中文`).
