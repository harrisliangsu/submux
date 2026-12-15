# Changelog

What each release changed, written for users deciding whether to upgrade.

This file is the **English** release-notes source. The Chinese counterpart lives in [CHANGELOG.zh-CN.md](CHANGELOG.zh-CN.md); both are assembled into GitHub Release notes (Chinese first) by [scripts/release-notes.mjs](scripts/release-notes.mjs). Add an entry to both files **before** tagging a release.

## 0.29.0

- **Try local citation checks in Settings.** This experiment is off by default. Host usage increased in our two-task comparison. When enabled, workers can include short source quotes. The existing `submux_wait` reply can flag lines that differ in the current checkout. The host keeps the original evidence and checks what it means. No extra tool call or review form is required.
- **Inspect repeated reads and missed errors.** `submux bench handoff` replays eight Sphinx and Django investigations and twelve separate checks of fixed claims. The two earlier experiments are also available. It separates requests for the same lines from visits to the same file and includes accurate quotes paired with misleading conclusions.

## 0.28.0

- **Coordinate independent checks.** The host can start an `assist` early when it has substantial work to do in parallel. The worker gets a short request for focused evidence. The host decides whether to delegate, what to verify and when to finish.
- **Collect results with less repetition.** `submux_wait` keeps the evidence, pages, errors, next action and usage for optional checks while omitting the original prompt and routing details. In a fixed short-output test, median launch plus collection size fell from 2,312 to 784 bytes. Ordinary runs keep their existing format.
- **Trace waiting and delivery.** `submux bench parallel` replays twelve investigations offline and reports worker time, waits and time after pickup. Two separate rounds of repairs distinguish passing patches from timely delivery. Total investigation time fell 10.9%, with a 1.5% slowdown on Sphinx. Each build delivered one of four repair attempts.

## 0.27.0

- **Request a parallel check in one call.** When independent evidence is worth collecting, the host can send `op: "assist"`, `cwd` and `prompt` to `submux_run`. A short receipt lets the host keep working and verify the result later with `submux_wait`. No extra tool, mandatory preview or per-turn decision is required.
- **Respect existing limits.** Optional checks are read-only. They skip in explicit mode, with queued work or without spare capacity. The host can work alone. Regular requests, routing defaults and write permissions are unchanged.
- **Compare two releases on the same issues.** `submux bench discovery` replays twelve assignments offline, including tasks without workers. Use `--receipts` to measure the size of launch replies locally with a simulated worker. Smaller replies alone cannot establish better delivery.

## 0.26.0

- **Compare delegation on different kinds of work.** Run `submux bench modules` offline to see when the host requested help, what the workers finished and whether the host delivered on time. The study pairs a cross-module issue with a small fix in each of Django, Sphinx and SymPy.
- **Verify the task design.** Use `submux bench modules --preflight --out checks.json` to run official Docker tests on the original sources, full fixes and partial fixes without calling a model. The report separates independently testable changes from work requiring integration.
- **Repeat the trial.** Preview all 18 host assignments with `submux bench run swebench --study modules --dry-run`. The three arms share a time budget and preserve non-use, timeouts and missing grades. This release leaves host prompts and routing defaults outside the benchmark unchanged.

## 0.25.0

- **Keep delegation optional.** The shorter Antigravity rule gives examples of useful independent checks. The host still chooses what to do and when to ask for help.
- **See time left on a job.** Hosts with a known deadline can include it on a request or in a dedicated MCP process. Existing status, launch and wait receipts show remaining time. Expiry leaves worker and wait policies unchanged.
- **Recheck the evidence.** Run `submux bench cues` offline to examine guidance and deadline reminders separately. The two-issue pilot includes repeated controls, timeouts, unused tools and incomplete usage.

## 0.24.0

- **Check end-to-end delivery.** Run `submux bench study` offline to compare the host alone, automatic delegation and an explicit request across 12 repositories. See timeouts, non-use, completed workers, usage coverage and uncertainty.
- **Reproduce the trials.** SWE-bench supports three arms, a fixed calibration set, per-arm checkpoints and independent Docker regrading. Public exports omit prompts and patches. Normal host behavior and routing defaults are unchanged.

## 0.23.0

- **Open the queue while Agents loads.** Browse tasks and save preferences during initial discovery. Open Agents to see progress for each CLI. Completed results stay visible during refresh.
- **Load output when you expand a task.** Queue requests skip local skill discovery and full output. The original full snapshot and run detail APIs remain available.
- **Compare delivered work separately.** `submux bench report` separates graded artifacts from on-time deliveries, excludes grading errors from wins and shows usage coverage. The architecture review explains the limits of the published experiments.

## 0.22.0

- **Reuse host decisions.** When self-evolution is on, a plan update can supply acceptance or rejection for a completed worker. Performance separates host decisions, withdrawals and unknowns from user ratings. Disable this source independently in Settings. Your host keeps control of the plan.
- **Refresh only what needs checking.** Agents can show the previous catalog while missing, expired or unavailable entries update in the background. Adjust the interval or force a check of one entry or the whole list.
- **Verify both changes offline.** Run `submux bench quality` for six recorded coding runs and a collector replay. Run `submux bench refresh` to compare the two refresh actions with simulated agents.

## 0.21.0

- **Weigh time, tokens and feedback together.** Optional local reviews compare one worker with two. The Performance view shows both changes and rating coverage. Your host keeps both groups and decides what to run.
- **Refresh a single agent.** See probe progress and timings in Agents. Kimi, Pi and Qoder now overlap independent checks. A standalone CLI can finish a pending retry.
- **Reproduce the results.** Run `submux bench objectives` and `submux bench catalog`. On three paired edits, the new choices used 49.04% fewer worker tokens and took 23.61% less time in total. Both passed 24/24 checks. One edit slowed down, and full live discovery did not improve.

## 0.20.0

- **Open the queue sooner.** The MCP App and web console show work while agent discovery runs. A slow response can now finish without the next poll discarding it.
- **Reuse evidence across tasks.** After you enable learning, paired results on separate scopes in one project can inform a new assignment. The preview names the measured saving and keeps both candidate groups. The host decides. Turn cross-task advice off separately in Settings.
- **Review daily by default.** Choose an interval between 10 seconds and 7 days. Existing values survive upgrades. Restarts respect the previous review time. Learning remains off by default.
- **Check the trade-off.** Run `submux bench startup` and `submux bench transfer`. On three held-out edits the driver used 44.38% fewer total tokens and took 14.48% longer. Both builds passed all 24 external checks.

## 0.19.0

- **See where time goes.** Select a run in Performance to inspect admission, backend probes, routing, queueing, execution, process registration, first event and token counts. The view works with learning off.
- **Choose whether submux learns.** Self-evolution defaults to off. Enable it in Settings to review recurring work locally. Advice can suggest one worker when two regularly queue or use heavy inputs. The host decides. No extra model calls.
- **Keep history local.** The daemon batches journal writes, indexes them in SQLite in the background when available, and serves status from memory. Clear Records removes both stores and learned advice.
- **Reproduce the checks.** Run `submux bench history` for local timings and `submux bench evolution` to recalculate the real-worker trials.

## 0.18.0

- **Compare real outcomes before delegating.** Supply matched local and delegated results with `task.comparison`. Advice considers acceptance, rework, time and token volume using the existing calibration settings. The host retains control.
- **See what workers used.** Terminal waits summarize distinct runs, elapsed time including queueing and token coverage. The host still checks delivery.
- **Replay the tradeoffs.** Try `submux bench benefit` offline or pass a paired JSON file to compare all five strategies.

## 0.17.0

- **Choose when delegation pays off.** Compare known local and worker times including handoff and verification. Small edits that share acceptance checks can stay together. All estimates are optional and the host makes the decision.
- **Keep related files together.** Tell `submux_status` which paths share an owner with `task.keepTogether`. Separate implementations can include their tests, even for repeated filenames in distinct modules.
- **Replay the decisions.** Run `submux bench granularity` offline. On the 13 cases both versions can express, the expected recommendation rose from 9 to 13 matches. Another 14 cases exercise optional hints.

## 0.16.0

- **Redirect work across all seven agents.** Use the same steering request for native input or an interruption followed by a continuation in the original session. The receipt tells you how the change was sent. Check the final answer to verify adoption.
- **Control long tasks in Settings.** Choose when to enable steering, whether to allow interruption, how long to wait for progress and whether to include output excerpts. Ordinary tasks remain unchanged by default.
- **Reproduce the protocol checks.** Run `submux bench supervision` offline. The same scripted correction reached the final output on seven adapters, up from one in 0.15.0.

## 0.15.0

- **Keep related changes together.** The host owns the plan. `submux_status` previews host steps and can suggest technical groupings for one subtask. Migrate from generated `recommendation.plan` to your own `plan`. Available slots affect batch size only.
- **Recheck affected evidence.** Checkpoints identify accepted results with invalid dependencies and flag overlapping scopes. Replay the cases with `submux bench planning`.
- **Guide a live Codex turn.** Launch with `steerable: true`, check progress with `submux_wait` and `watch: true`, then direct a correction to the original run with `op: "steer"`. Ordinary runs keep their current transport. Try `submux bench supervision` offline.

## 0.14.0

- **Recover an accepted job after a wait error.** A failed inline wait now includes the original run and session IDs. Run `submux bench recovery` to reproduce the test. In eight offline failure cases all eight receipts retained their IDs, up from zero, with no duplicate starts.
- **Ask for focused guidance.** `submux_status` accepts `brief: true`. Three fixed examples returned the same recommendations in 51% fewer bytes. Run timing now distinguishes process registration from preparation.
- **Check whether delegation happened.** Review real trials offline with `submux bench delegation`. `submux bench run composite --with-explicit` compares a standalone host, optional delegation and explicit requests. It tracks MCP calls, worker processes, edits and tests. `--allow-submux-tools` grants three named tools for isolated plugin sessions only. Default permissions stay unchanged.

## 0.13.0

- **Dispatch the suggested plan in one call.** Hosts with more than 12 free slots now get at most 12 assignments per wave. Grouping preserves every independent path. Checkpoints keep later steps available.
- **Check what a worker delivered.** Each MCP receipt preserves `nextAction`, including compact responses. Hosts can spot missing changes, unclaimed files and incomplete evidence before accepting work. Updated guidance keeps the host responsible for verification.
- **Reproduce delivery checks offline.** Run `submux bench delivery` with Git and a scripted worker. Eight capacity settings completed compared with four previously. In two separate live tasks the host completed one on time with the candidate. No child runs were observed.

## 0.12.0

- **Recompute results offline.** `submux bench` calculates passes, on-time delivery, time and usage coverage from bundled observations. In the new three-pair sample the host passed three tasks alone and one with the plugin enabled. No child runs were observed.
- **Repeat and compare runs.** Use `bench run` for composite tasks and SWE-bench Verified, or `bench grade` to regrade saved patches. Export observations without generated code or free text. Compare matched runs with per-task results and control drift.
- **Skip disabled agents during smart routing.** Configured daemons narrow startup discovery, previews and automatic dispatch. Manual rules and full diagnostics remain available. Run `submux bench probes` to measure dispatch with simulated slow adapters.

## 0.11.0

- **Dispatch a wave in one call.** Submit independent assignments with `submux_run({ runs, requestId })`. Wait once, recover acknowledged runs after partial failure and reuse the same ordered request while records are retained.
- **Read long answers reliably.** Large responses preserve run receipts. Continue through `submux_wait` with the returned result offset. Supplying a working directory limits status details to that workspace while retaining global capacity.
- **Use live advice from Antigravity.** The optional plugin rule points to current policy. Bounded read-only inspections can stay in the host. The repository includes paired evaluation scripts and a separate grading path for saved patches.

## 0.10.1

- **Faster delegation checks.** Once profiles are initialized, task advice, plan checkpoints and status requests with `includeModels: false` skip backend discovery and finished run history. A request for models reuses the catalog from the same snapshot. The console retains full history.

## 0.10.0

- **Plan before dispatching.** Pass a task to `submux_status` for local advice on direct work, one assignment or a draft plan. For existing plans, request the next step, verification or recovery by ID. No work starts during a preview. The optional Skill now reads the live policy.
- **Route by intent and comparable history.** Distinguish reviews and investigations from edits and test execution. After enough comparable runs, factor in completion, feedback, time and token usage. An isolated timeout no longer penalizes unrelated tasks.
- **Measure classification separately.** Replay shows scenario, difficulty, joint accuracy and effort/permission fit on the same 16 prompts. Inspect individual errors. Incomplete comparisons omit resource estimates and effort waste rates.

## 0.9.0

- **Install once and connect individual hosts.** A global `submux init` now records absolute Node and package paths. Opt out of bundled guidance with `--no-skill`. Inspect registrations with `submux doctor --hosts-only`. After upgrading through npm, preview `submux update --dry-run` to refresh managed files while preserving custom commands, source links and local edits.
- **Retry a submission safely.** An optional `requestId` on a single run returns the existing run for the same work, even after a restart. Protection lasts until its run record is cleared. Native session reuse checks workspace, backend and the observed CLI installation.
- **Protect active work.** Upgrades defer for pending work or older daemons without guarded shutdown. Close older clients after work drains. Dispatch rechecks permissions and disabled routes. Console edits reject stale settings and keep changed rule or model drafts available to copy.
- **Use supported model controls.** OpenCode passes discovered variants using the installed CLI syntax. Kimi exposes `default`. If a saved choice is unsupported, select a listed effort before retrying.
- **Measure executed work.** Runs that never started remain in queue totals and no longer influence model calibration. The repository includes a paired comparison script for direct, native and submux task outcomes.

## 0.8.1

- **Transactional Plan Sync, Batch Cancellation & Step Lifecycle Hardening.** Fixed subtle race and edge conditions across [`src/daemon/scheduler.ts`](src/daemon/scheduler.ts), [`src/daemon/server.ts`](src/daemon/server.ts), [`src/daemon/store.ts`](src/daemon/store.ts), and [`src/shared/schema.ts`](src/shared/schema.ts):
  - Synchronously dequeue all obsolete `queued` plan runs (with `pump()` deferred) before terminating obsolete `running` runs during replanning (`skipStepIds`, `supersedeStepIds`, `updateSteps`, `appendSteps`, or re-declaration), preventing a freed concurrency slot from briefly starting a doomed queued step.
  - Validate session existence, single-plan ID consistency, duplicate `stepId` declarations, step count ceilings, and non-obsolete (`skipped` / `superseded` / concurrently cleared) step states **before** committing piggybacked `plan` / `planPatch` mutations, and execute `beginSyncPlanSync` + `enqueue` atomically in the same synchronous tick.
  - Preserved `latestRunId` and step outcomes when recording user feedback on older historical attempts, backfilled completed run statuses on late plan declarations, detected step-order and `writePaths` re-declarations, recomputed `complete`-horizon `completed + cancelled` aggregate plan status on reload, and widened persisted record path/step schemas so deep (>260-char) or whitespace-only paths and >64-step rolling plans never fail `state.json` startup validation.
- **Filesystem Case/Unicode/Symlink Lock Equivalence & Subdirectory `writePaths` Consistency.** Hardened [`src/daemon/workspace-lock.ts`](src/daemon/workspace-lock.ts) and [`src/adapters/types.ts`](src/adapters/types.ts):
  - Added per-directory inode probing for case-insensitive mounts (default macOS APFS and Windows), macOS APFS NFC/NFD Unicode equivalence normalization, and up-to-16-hop symlink resolution on not-yet-created target files so concurrent writers cannot acquire two locks on the same physical file via case, Unicode, or symlink aliases.
  - Formatted `[SUBMUX SHARED WORKTREE WRITE-SET BOUNDARY]` paths relative to `cwd` when running from a repository subdirectory, tracked `writePathsNormalized` vs one-off run `writePaths` overrides so subdirectory retries lock the exact same target, and honored `writePaths: []` re-declarations to revert back to `repo-exclusive` locking.
- **Untrusted Git Metadata Isolation & Truthful Write-Set Hash Auditing.** Hardened [`src/daemon/write-set-ledger.ts`](src/daemon/write-set-ledger.ts) and [`src/daemon/repo-facts.ts`](src/daemon/repo-facts.ts):
  - Disabled `core.fsmonitor`, external diff/textconv helpers (`--no-ext-diff --no-textconv`), and submodule recursion (`--ignore-submodules=all`), pre-validated local `.git/config` against untrusted `[filter]` / `[include]` / `worktree` directives, and switched file fingerprinting to ancestor-checked `O_NOFOLLOW` descriptor reads (`fstat.mode & 0o777` + SHA-256) against canonical `realWorkspaceKey`.
  - Audited git rename origin paths as well as destinations, added explicit `auditStatus: "verified" | "unverified"` so non-Git or truncated snapshots never falsely report verified clean audits, and fixed `collectRepoFacts` with `targetPaths: ["."]` and >120-char module paths.
- **Guaranteed `< 512 KiB` MCP Snapshot Compaction & `QueueView` Detail Isolation.** Upgraded [`src/mcp/server.ts`](src/mcp/server.ts) and [`ui/src/views/QueueView.tsx`](ui/src/views/QueueView.tsx):
  - Added multi-tier active-step prioritization (`running` > `queued`/`failed` > `planned` > recent history) and compact active-run headroom packing so `compactSnapshotForMcp` stays strictly below `512 KiB` while retaining `420+` simultaneous active runs and active `Host Direct` steps past step `#64`.
  - Rendered `planId` runs without a bound `stepId` in an explicit inspectable/stoppable `Unassigned Plan Runs` lane, decoupled standalone `Inspect` detail fetching from selected Plan steps, and prevented compacted snapshot fields from overwriting full `app_get_run_detail` `writePaths` / `routingDecision` payloads.

## 0.8.0

- **Declarative Rolling-Wave Task Plans & Dynamic Replanning (`Plan → Wave → Step → Run Attempt`, 0 extra MCP tools).** Added persistent [`PlanRecord` / `PlanStepRecord`](src/shared/schema.ts) state in [`src/daemon/store.ts`](src/daemon/store.ts) and [`src/daemon/scheduler.ts`](src/daemon/scheduler.ts) while keeping model-visible MCP tools strictly at **5**:
  - Piggyback `plan` + `stepId` directly on the first `submux_run` of a multi-step task for zero extra MCP round-trips, or use `submux_run({ op: "sync_plan", ... })` (`POST /api/plans/sync`) to sync `executor: "host"` direct steps and `accepted` verification states, interoperating cleanly with upper-layer multi-stage spec/plan workflows as well as raw Host Agents.
  - Supports `horizon: "rolling" | "complete"` for progressive discovery without placeholder steps, incremental `planPatch` (`appendSteps`, `updateSteps`, `skipStepIds`, `supersedeStepIds`, `setHorizon`), immutable `revisions` history, `submux_wait({ planId })`, and **atomic cancellation of obsolete queued/running runs** when steps are skipped or superseded mid-flight.
  - Exposed structured `delegationGuide` (`<= 2` files / `<= 200` lines direct threshold + 3 standard decomposition archetypes) and `activePlans` in `submux_status`, updated [`plugins/shared/skills/submux/SKILL.md`](plugins/shared/skills/submux/SKILL.md), and preserved active plan progress summaries across `clearFinished()` and `512 KiB` MCP snapshot compaction.
- **White-Box Queue Console (`QueueView`) with Wave Swimlanes & 3-Question Step Inspector.** Upgraded [`ui/src/views/QueueView.tsx`](ui/src/views/QueueView.tsx) to aggregate top-level `Plan` cards, parallel `Batch` groups, and standalone `Run` cards before pagination:
  - Container-query-responsive wave swimlanes displaying `Host Direct` and `Submux` steps side by side, rolling-horizon tail indicator, native `<details>` disclosures for `Rev N` dynamic evolution timelines and skipped/superseded steps, and multi-attempt step switchers.
  - Inline **3-Question White-Box Step Inspector**: (1) **Queue Wait Attribution** (`waitReason` directly from `RunScheduler.pump()` — `write_lock_active`, `write_lock_starvation_guard`, `backend_limit`, `global_slot_full`, `session_fifo` — with clickable `↗` blocker jump links), (2) **Decomposition & Scope Isolation** (lock mode, enforcement badge, declared `writePaths`, and post-run hash audit verdict), and (3) **Routing Decision & Repo Facts** above the live read-only subagent chat transcript.
- **Repo-Fact Complexity Preflight & Cross-Vendor Review Diversity.** Added [`src/daemon/repo-facts.ts`](src/daemon/repo-facts.ts) (`collectRepoFacts`) to measure target file/line counts, high-sensitivity path hits (`auth/security/lock/scheduler/schema/migration`), and noise-filtered git diff stats (automatically falling back from clean working tree to `@{upstream}...HEAD` / `HEAD~1..HEAD` while excluding lockfiles and build artifacts). Added `preferDifferentVendorFrom` on `review` tasks (`+0.025` diversity bonus within a narrow `<= 0.04` score band when `meetsCapabilityFloor` holds) and prevented dry-run `previewAutoRoute` from scanning `submuxd`'s own `process.cwd()` unless `cwd` is explicitly passed.
- **Graded Write-Set Locking (`writePaths`) & Active Write-Set Hash Ledger.** Upgraded [`src/daemon/workspace-lock.ts`](src/daemon/workspace-lock.ts) and added [`src/daemon/write-set-ledger.ts`](src/daemon/write-set-ledger.ts): `workspace-write` tasks with disjoint `writePaths` now execute **concurrently inside the same git checkout** (`lockMode: "shared-cooperative"`, with `--disallowed-tools Bash` on `qoder`, bash-free toolsets on `pi`, boundary prompt headers on all adapters, and post-lease SHA-256 dirty-file drift auditing), while `workspace-exec` / `full-access` runs always acquire whole-repo locks (`repo-exclusive` / `worktree-isolated`) to prevent build and `.git/index.lock` collisions.

## 0.7.4

- **Equal-height Model Leaderboard table with expandable effort drawer.** Redesigned both the Installed Models and Full Public Leaderboard tables in [`ui/src/views/ProfilesView.tsx`](ui/src/views/ProfilesView.tsx) and [`ui/src/styles.css`](ui/src/styles.css) so every row renders at a strict uniform height (`62px` desktop) with balanced column proportions (`Model`, dedicated `Peak Effort`, `Score` with inline mini bar, wider `Source`, and right-aligned `Local` stats), subtle `#1` left-accent highlight, and an on-demand `+N` expandable drawer to inspect all measured reasoning efforts without inflating row heights.
- **Stable evaluation-score ordering in Agents model catalogs.** Updated [`ui/src/views/AgentsView.tsx`](ui/src/views/AgentsView.tsx) to sort each Agent's model catalog deterministically by natural vendor Top-N tier (invariant to manual toggles) and benchmark evaluation score descending instead of dynamic `eligible` state — toggling models ON/OFF now updates switches and status badges cleanly in place with zero row jumping, alongside balanced column widths and no-wrap local telemetry lines.

## 0.7.3

- **Manual model toggles never backfill Top-N.** Fixed [`src/shared/candidate-pool.ts`](src/shared/candidate-pool.ts) so per-vendor Top-N ranking and generation ceilings remain invariant to manual model disable overrides: turning off Top-N models now shrinks the active pool strictly to the user's selection instead of auto-enabling older or lower-ranked models (`4/12 → 3/12 → 1/12 → 0/12`), and the `fallback_only_available` safety net no longer overrides explicit manual disables. Also fixed [`src/daemon/capability-catalog.ts`](src/daemon/capability-catalog.ts) so pure on/off or effort toggles preserve the model's true capability source badge (e.g. `Live Board` / `Curated`) instead of relabeling it `Custom Score`.
- **Reliable `agy` & `qoder` (and multi-CLI) health probes.** Hardened [`src/adapters/agy-cli.ts`](src/adapters/agy-cli.ts), [`src/adapters/qoder-cli.ts`](src/adapters/qoder-cli.ts), [`src/adapters/process-utils.ts`](src/adapters/process-utils.ts), [`src/adapters/types.ts`](src/adapters/types.ts), and sibling adapters (`grok`, `kimi`, `opencode`, `pi`):
  - Raised remote model-list probe timeouts (`20s` for `agy models` and `qoder --list-models`) and added automatic 1-retry recovery on transient timeouts, network errors, empty output, or 1-shot OAuth refresh races.
  - Stopped misclassifying model-list timeouts, non-auth RPC failures, or empty stdout as `unauthenticated` (and fixed `formatProbeFailure` so model-list timeouts accurately report `model list check` instead of `version check`).
  - Cached transient errors with a short `5s` TTL instead of `60s`, preserved last-known-good `ready` probes across transient background TTL refresh errors (while still returning live errors on forced probes and truthfully clearing state on genuine logout), deduplicated concurrent forced probes, and added parallel `agy --version` capture.

## 0.7.2

- **Dynamic first-run config seeding (zero Codex lock-in).** Added [`src/daemon/config-seed.ts`](src/daemon/config-seed.ts): when `~/.submux/config.json` does not exist yet on a fresh install, `DaemonServer` automatically seeds `defaults`, `concurrency.backendLimits`, and all 4 built-in routing rules (`coding`, `review`, `research`, `testing`) from the best ready local Phase 1 CLI, its probed models, supported reasoning efforts, and supported permissions — while strictly preserving existing user configs untouched.
- **Modular `plugins/` & `src/hosts/` architecture + cross-host UI launch.** Replaced the flat Antigravity-only `plugin/` directory and monolithic installer with symmetric [`src/hosts/`](src/hosts/) (`types.ts`, `registry.ts`, `fs-utils.ts`, and 5 dedicated host modules) and top-level [`plugins/`](plugins/) manifests for **Antigravity**, **Codex**, **OpenCode**, **Kimi Code**, and **Grok Build** (plus `plugins/shared/`). Enhanced `submux_open_ui` with an optional `openBrowser` flag so terminal/CLI hosts can open the authenticated localhost Web Console in one call without ever exposing the daemon token to the model, while MCP Apps GUI hosts (Antigravity IDE, Codex Desktop App, OpenCode Desktop/Web) render the embedded panel natively.
- **Queue Console pagination, search & compact 2-line prompt clamping.** Updated [`ui/src/views/QueueView.tsx`](ui/src/views/QueueView.tsx) with 5-runs-per-page pagination, an inline prompt/model/workspace search input, clickable 2-line prompt/error previews (opening full chat details on click), and mobile-aligned header actions.
- **Empirical effort-curve calibration & expired Pi OAuth detection.** Calibrated `EFFORT_CURVE_DELTAS` and cost/time multipliers in [`src/shared/routing-score.ts`](src/shared/routing-score.ts) against real multi-effort benchmark curves with pessimism for distant single-effort extrapolations (fixing a bug where `max`-only older models outscored directly measured current-gen models). Removed `--no-refresh` from `PiCliAdapter`'s `pi auth check --json` probe so revoked/expired OAuth providers are excluded before routing.
- **Live 6-CLI `resume`/`cancel` verification & `3×` replicated benchmarks.** Verified live 2-turn `resume` and mid-flight `cancel` (0 orphan PIDs) across all 6 authenticated Phase 1 CLIs (`agy`, `codex`, `kimi`, `opencode`, `pi`, `qoder`) plus full `grok --help` flag audit. Upgraded the open-source benchmark suite to `3×` independent interleaved replicates (`36` paired tasks / `72` live Codex runs: equal `34/36` pass rate, `-18.1%` wall time with $p = 0.029$, `-29.2%` output tokens with $p < 10^{-6}$, `-8.3%` normalized cost, `0/36` Treatment timeouts) plus a live `N = 12` Multi-CLI Mixed Pool evaluation (`11/12` across `qoder`, `codex`, and `agy`), with refreshed dual-theme Light/Dark SVG charts.

## 0.7.1

- **Fixed Agents model table header overlap & translucent scroll bleed.** Converted `.smx-model-table` from a shrinking flex column to block flow, added `z-index: 4` and opaque multi-layer surface fill to the sticky `.smx-model-table-head` (preventing disabled `opacity < 1` rows and translucent host theme variables from bleeding over column headers), and added `flex-shrink: 0` across all scrollable list rows.
- **Router cost/time anchoring & capability floor calibration.** Anchored `estimateBenchmarkCostUsd()` and `estimateBenchmarkWallSec()` to the nearest measured `effortScores` entry so unmeasured effort costs scale strictly monotonically (fixing a bug where `xhigh` could estimate higher than a measured `max` effort); calibrated `targetEffortRankFor()` and tier `capabilityFloors` so `balanced` routes extreme reviews to flagship `xhigh` rather than chasing runaway `max` token burn on older generations, and expanded English single-file lookup signals in `classifyPromptByRules()`.
- **Clean legacy config migration.** `RoutingConfigSchema` now strips removed pre-Phase-1 backend IDs (`claude`, `omp`, `gemini`, `qwen`) and deduplicates `disabledBackends` on parse so upgraded configs never show phantom custom counts.
- **Open-source reproducible `N = 12` same-family benchmark suite.** Added [`benchmarks/run-same-family.mjs`](benchmarks/run-same-family.mjs), the independent `mini-ledger` fixture, and audited raw results (`benchmarks/results/same-family-v0.7.1.json`): interleaved 24-run Codex A/B comparison achieved identical `91.7% (11/12)` pass rate with `-25.4%` total wall time (`-27.7%` median, faster on 11/12 tasks), `-38.3%` output tokens, and `-25.1%` same-family token cost.

## 0.7.0

- **Focused Phase 1 host & sub-agent matrix (100% live-verified).** Narrowed and hardened the official support scope to **5 Host Agents** (`Antigravity / agy CLI`, `Codex / Codex CLI`, `Kimi Code / Kimi Code CLI`, `Grok Build`, and `OpenCode`) with idempotent `submux init --target <host|all>` support, and **7 Sub-Agent CLIs** (`agy`, `codex`, `kimi`, `grok`, `opencode`, `pi`, and `qoder`). Removed unverified adapters (`claude`, `omp`, `gemini`, `qwen`) and hosts (`claude`, `cursor`).
- **New `agy` (Antigravity CLI) & `grok` (Grok Build) adapters.** Added first-class `AgyCliAdapter` (automatically aggregating `*-low/medium/high/xhigh` effort variants into canonical models with streaming NDJSON, session resume, and token usage) and `GrokCliAdapter` (truthful authentication probe + `--output-format streaming-json` execution), plus `xAI / Grok` vendor classification and curated capability seeds.
- **Adjustable Candidate Pool defaults & 1-click Reset.** Raised default `topModelsPerProvider` from `2` to **`4`** so both flagship and previous-generation models (such as `gpt-6.2-*` and `gpt-6.1-*`) stay enabled out of the box; added a dedicated **Candidate Pool & Default Filters** panel in **Settings** (`Top 1..6` or `All`, Pareto Effort Pruning toggle, and 1-click **Reset to Defaults**), plus matching Reset buttons in **Routing**, **Agents**, and inline on individual customized model rows.
- **Console polish.** Aligned `Candidate Pool` and `Active Pool` canonical model counts in `ProfilesView` and fixed singular/plural wording (`1 file`, `1 tool`, `1 thought`) in the read-only transcript header.

## 0.6.0

- **3-layer Candidate Pool governance (Agent × Provider Top-N × Effort Pareto Pruning).** Toggle Smart Routing per Agent (`routing.disabledBackends`), pin or exclude individual models (`enabledForAuto` / `disabledForAuto`), and click individual reasoning effort pills (`enabledEfforts`) directly in the **Agents** tab.
- **Benchmark-grounded Top-N & Pareto effort defaults.** Models are grouped by vendor and capped to **Top-2 per provider** (`topModelsPerProvider = 2`) by default, filtering superseded generations and unranked alpha models; **Pareto Effort Pruning** (`pruneInferiorEfforts = true`) automatically trims Pareto-dominated, diminishing-ROI, and extreme `minimal` / `ultra` efforts using synced benchmark cost, latency, and score data.
- **5-tier quantitative Cost-Performance engine.** Expanded routing strategies to **Cost Saver** (`economy`), **Fast** (`fast`), **Balanced** (`balanced`), **Quality** (`quality`), and **Flagship** (`flagship`) with transparent weight formulas, benchmark reference dollar budgets, per-complexity capability floors (`Q_floor`), complexity-coupled dynamic weight shifts, nearest-effort curve anchoring, first-party CLI affinity, and immediate 1st-run timeout/cache calibration.
- **Relative cost tracking in Replay Eval.** `submux replay` and the Console **Replay Eval** card now display Before → After relative cost multipliers alongside match rate, overthinking waste, and relative latency.
- **Runtime & adapter reliability fixes.** Fixed `ensureAllBackendsProbed()` TTL refresh, preserved partial streaming `usage` tokens on timed-out runs, enforced strict per-session turn FIFO across mixed write/read queues, surfaced terminal streaming errors even when partial output preceded exit `0`, and prevented empty `{}` `.credentials.json` files from overriding an explicit Claude `loggedIn: false` probe.

## 0.5.0

- **Orthogonal Trigger Mode × Routing Strategy.** Decoupled **when** the host delegates (`triggerMode`: `explicit` | `auto`) from **how** submux routes (`routing.mode`: `rules` | `smart`), allowing `explicit + smart` and `auto + rules` combinations cleanly without overlap.
- **Explicit unmatched rule handling.** Added `routing.unmatchedPolicy` (`smart` | `default` | `reject`) with an inline Default Fallback target editor (`backend` / `model` / `reasoningEffort`) in Routing Table mode, and hid static rules completely when Smart Routing is active.
- **Console information architecture polish.** Unified terminology across tabs (`Routing` / `路由策略`), relocated `Host / Subagent Role` into the shared Trigger & Collaboration panel, removed duplicate benchmark selectors from the Agents tab, and added 10-per-page pagination across model rankings and Agent catalogs.

## 0.4.1

- **Paginated rankings & Agent model catalogs.** Replaced expand-only "+N" overflows with clean 10-items-per-page pagination and page controls across both Model Rankings and Agents views.
- **Inline Replay Eval case breakdown.** Moved the Replay Eval report directly beneath the action bar with expandable 16-case Before → After routing diffs.
- **On-demand multi-host integration selector.** Replaced the static host wall in Settings with a focused 8-host picker showing the exact setup command and MCP snippet for the selected host.

## 0.4.0

- **9 built-in Agent CLI backends with 3-tier auth readiness.** Added adapters and real credential probes (`ready` / `unauthenticated` / `not_installed` / `error`) for **Codex CLI**, **Claude Code**, **Pi**, **OMP**, **OpenCode** (counting built-in free models as ready), **Gemini CLI**, **Kimi Code**, **Qwen Code**, and **Qoder CLI**, with strict read-only capability honesty.
- **Forward-compatible daemon version checks.** Upgraded `isDaemonVersionCompatible()` to semver `>=` comparison so older in-memory MCP proxies never kill or downgrade a newer `submuxd` daemon.
- **Enhanced decision source feedback & clean rankings.** Highlighted active vs pending save states on classifier selection and removed redundant right-side effort columns from the leaderboard table.

## 0.3.2

- **Multi-source benchmark leaderboards.** Added on-demand syncing and switching across **Artificial Analysis Coding Agents** (per-effort scores, wall time, and cost), **LMArena Coding**, **SWE-bench Verified**, **LiveCodeBench**, and custom JSON/CSV URLs, with **Installed** vs **Full Leaderboard** scope toggles.
- **Host / Subagent collaboration roles & dry-run Route Simulator.** Added `host-plan-sub-exec`, `sub-full`, and `collaborative` modes plus live dry-run prompt testing (`submux preview` and the Console Route Simulator).
- **Generic local Agent skill discovery.** Replaced hardcoded classifier skill names with zero-hardcoding discovery across installed local skills, delegating invocation to the host Agent per each skill's own `SKILL.md`.

## 0.3.1

- **Read-only chat transcript UI.** Rebuilt the run detail view in the Queue tab to display delegated prompts, collapsible execution steps (thinking / tools / file changes), and formatted assistant replies with optional raw event inspection.
- **Stable classifier draft form.** Fixed 2.5s MCP App snapshot polling from resetting unsaved decision-provider edits and surfaced transparent model rankings in Smart Routing.

## 0.3.0

- **Smart `auto` routing engine & capability catalog.** Added pluggable task classification (bilingual deterministic rules, external HTTP generic/System One endpoints, local stdio command hook with `shell: false`), curated & syncable capability priors, Bayesian empirical self-calibration from `telemetry.ndjson`, per-model score tuning in the Agents tab, and quantitative `submux replay` evaluation.

## 0.2.0

- **End-to-end decision observability & local telemetry.** Added anonymized append-only telemetry (`~/.submux/telemetry.ndjson`), routing decision provenance (source, caller overrides, permission clamping, candidate comparison), timing & activity breakdowns, 1-click quality feedback, and per-`(model, reasoningEffort)` local metrics in the Agents tab.

## 0.1.1

- **Security & stability hardening.** Resolved 5 audit findings covering relative Codex binary paths, malformed URL handling before auth, live config re-checks after async probes, structured 512 KiB MCP snapshot compaction preserving active runs, and Windows cross-drive path assertions.

## 0.1.0

- **Initial release.** Shipped the local `submuxd` loopback daemon (`127.0.0.1` + `0600` Bearer lockfile + idle auto-exit), FIFO concurrency scheduler with head-of-line-free workspace write locks, `CodexCliAdapter`, thin MCP server with SEP-1865 MCP App (`ui://submux/app.html`) + `submux ui` browser console (English / 简体中文), `submux init` for Antigravity / Codex / Claude Code / Cursor, `submux doctor`, and cross-platform CI (macOS / Linux / Windows).
