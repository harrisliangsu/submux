# CLI, MCP & Config Reference

Authoritative reference for `submux` CLI commands, MCP tools, configuration schema, and local daemon API.

---

## CLI Commands

| Command | Description |
|---|---|
| `submux --version \| -v` | Print `submux v<version>` and exit `0` |
| `submux init --target <antigravity\|codex\|kimi\|grok\|opencode\|all> [--global\|--local\|--npx] [--no-skill] [--dry-run] [--home <dir>]` | Connect a host. The npm global CLI registers absolute Node and package paths by default. Other installs use npx unless you choose a mode. `agy` aliases `antigravity`. |
| `submux update [--target <host\|all>] [--dry-run] [--home <dir>]` | Refresh managed registrations and unchanged templates from the current package. Run `npm install -g submux@latest` first to upgrade the package. See [host setup](host-setup.md). |
| `submux mcp [--data-dir <dir>]` | Start the thin stdio MCP server proxy (auto-spawns or reuses `submuxd`) |
| `submux daemon [--data-dir <dir>] [--port <port>] [--idle-exit-ms <ms>]` | Run the local loopback control-plane daemon (`127.0.0.1` + `0600` Bearer lockfile) |
| `submux ui [--data-dir <dir>] [--no-open]` | Ensure `submuxd` is running and open the Localhost Web Console |
| `submux status [--data-dir <dir>]` | Print live daemon health JSON (`running`, `pid`, `port`, `version`, active counts) |
| `submux doctor [--hosts-only] [--data-dir <dir>] [--home <dir>]` | Print full diagnostics: Node version, UI bundle, daemon health, all 7 backend probes, and 5 host installations. `--hosts-only` inspects registrations and template drift without probing the daemon or backends. |
| `submux sync-benchmarks [--preset artificial-analysis\|lmarena\|swe-bench\|livecodebench] [--url <url>] [--file <path>] [--data-dir <dir>]` | Sync public benchmark capability priors into `~/.submux/capabilities.json` |
| `submux preview "<prompt>" [--permission <level>] [--data-dir <dir>]` | Dry-run Smart Routing classification and candidate scoring without spawning any CLI |
| `submux bench [report [FILE]] [--json]` | Recompute bundled [paired evaluations](../benchmarks/README.md) or a saved report offline. JSON output is an array. |
| `submux bench compare BEFORE AFTER [--json]` | Compare builds under matching conditions, including control drift |
| `submux bench export FILE --out PUBLIC.json` | Project a completed run onto the fixed public schema |
| `submux bench study [FILE [FILE]] [--json]` | Recompute [repository trials](delegation-study.md) from bundled or local three-arm SWE-bench observations. Two files produce separate summaries and a combined result only under matching settings. |
| `submux bench cues [A B] [--json]` | Compare [the paired trials](delegation-cues.md) offline from the package or two reports. Run `bench run swebench --study cues-a` and `--study cues-b` for six new host runs each. Each host has 900 seconds by default. |
| `submux bench discovery [RUN [CHECKS]] [--json]` | [Compare two installed builds](delegation-discovery.md) with autonomous decisions on identical tasks. Omit both files to replay the published observations offline. |
| `submux bench discovery --receipts [--baseline DIR] [--json]` | Measure launch, collection and combined reply bytes with a simulated read-only adapter in this installation or a trusted 0.27.0 package. No account or model required. |
| `submux bench run swebench --study discovery --baseline DIR` | Run both automatic arms with the published 0.26.0 package in a trusted installation directory as the earlier build. Preview with `--dry-run`. |
| `submux bench parallel [DIR or FILE [REPAIRS [REPEAT]]] [--json]` | [Replay waiting and finish times](parallel-finish.md). With no arguments use the bundled investigations and both repair rounds. |
| `submux bench parallel DIR --out FILE` | Export a completed read-only study without answer text or paths. |
| `submux bench run parallel --baseline DIR --out NEW_DIR` | Twelve investigations with a host alone and two builds. Use `--dry-run` to preview or `--resume` for unfinished assignments. |
| `submux bench handoff [DIR or FILE [CONTROLS]] [--json]` | [Replay eight investigations and separate verification controls](evidence-handoff.md). Use `DIR [CONTROLS] --out FILE` to export a new file without answers. |
| `submux bench handoff [--pilot or --interim] [--json]` | Replay the earlier attempts separately, including their regressions. |
| `submux bench handoff --receipts [--baseline DIR] [--json]` | Measure in-memory MCP waits against scripted claims and local files without any model calls. |
| `submux bench run handoff [--controls] --baseline DIR --out NEW_DIR` | Compare against a trusted 0.28.0 installation. Use a separate directory with `--controls` for the twelve scripted-claim trials. Add `--dry-run` to preview each sequence. |
| `submux bench run swebench --study finish --baseline DIR` | Four host runs for the Sphinx repair and small control. Both live comparisons need a trusted installation of 0.27.0. |
| `submux bench modules [RUN [CHECKS]] [--json]` | Compare [cross-module and small tasks](module-study.md) offline. Defaults to the bundled run and calibration. A new `bench run swebench --study modules` assigns 18 host runs with 900 seconds each by default. |
| `submux bench modules --preflight --out FILE` | Run the official Docker checks on untouched source, complete fixes and each side of a split fix. Uses `SWEBENCH_PYTHON` or `python3`. No model calls. Use a new output path. |
| `submux bench delegation [--json]` | Audit real host calls, workers, delivered changes and elapsed times in the bundled three-arm trials offline |
| `submux bench recovery [--json]` | Reproduce eight inline wait failures and measure advice size offline |
| `submux bench granularity [--json]` | Replay handoff decisions and ownership across path orders and available capacity offline |
| `submux bench benefit [FILE\|--example] [--json]` | Replay paired scenarios or compare all five strategies on your [measured pairs](#use-paired-observations) or a bundled example offline |
| `submux bench objectives [--json]` | Replay balanced advice and recompute [paired time, token and test results](../benchmarks/README.md#multiple-objectives-and-agent-discovery) |
| `submux bench quality [--json]` | Regrade [recorded host decisions](../benchmarks/README.md#host-decisions-and-incremental-refresh) and test local collection offline |
| `submux bench refresh [--live] [--json]` | Compare warm full and incremental checks. Only `--live` probes installed CLIs and may contact providers. |
| `submux bench catalog [--live] [--json]` | Measure discovery, forced Codex refresh and reread. Only `--live` invokes installed CLIs and may contact providers. |
| `submux bench startup [--json]` | Measure cold queue and catalog availability over MCP with delayed local adapters |
| `submux bench transfer [--json]` | Replay cross-task policy cases and recompute [held-out worker results](../benchmarks/README.md#cross-task-advice-and-console-startup) |
| `submux bench history [--json]` | Time cold start, warm reads, status HTTP, appends and shutdown using a disposable daemon |
| `submux bench evolution [--json]` | Recalculate the real-worker trials with the [published method](../benchmarks/README.md#local-review-and-history) |
| `submux bench planning [--json]` | Replay technical grouping suggestions, host plans and invalidated evidence offline |
| `submux bench supervision [--json]` | Exercise progress checks and live steering with scripted peers for all seven adapters |
| `submux bench delivery [--json]` | Check intent, suggested waves, duplicate submissions and receipt evidence offline with Git and a scripted worker |
| `submux bench probes [--json]` | Measure cold smart dispatch using local simulated adapters |
| `submux bench run composite` or `submux bench run swebench` | Run live agents in temporary homes. Use `--dry-run` for selection only. SWE-bench `--study` selects six calibration issues and `--study holdout` selects six additional projects. Both presets use three arms and the same initial local model catalog for each plugin launch within a run. Both suites accept `--with-explicit` for a third arm and `--allow-submux-tools` for [session-only approval](host-setup.md#noninteractive-antigravity-trials). |
| `submux bench grade --out FILE [--dry-run]` | Validate saved predictions or regrade them with the official Docker harness |
| `submux replay [--strategy economy\|fast\|balanced\|quality\|flagship] [--no-empirical] [--data-dir <dir>]` | Run quantitative Before → After routing replay across 16 golden cases and local feedback |

---

## MCP Tools & Resources

### Model-Visible Tools (5)

| Tool | Purpose |
|---|---|
| `submux_status` | Read `enabled`, `triggerMode`, `routing` (mode, unmatchedPolicy, strategy, hostRole, topModelsPerProvider, pruneInferiorEfforts, disabledBackends, preferredDecisionSkill), enabled rules, probed models, concurrency pool, active runs, and empirical telemetry summary |
| `submux_run` | Request an [optional parallel check](#optional-parallel-check), submit a wave with `runs`, enqueue a new run, resume an existing `sessionId` or [steer an active run](#monitor-and-guide-long-work). It supports `profile`, `requestId`, `batchId`, `async`, `waitMs`, `timeoutMs`, `permission`, caller overrides (`model`, `reasoningEffort`), and host-delegated classification hints (`taskScenario`, `taskComplexity`, `decisionConfidence`, `decisionSource`, `decisionReason`) |
| `submux_wait` | Monitor progress with `watch`, wait for `runIds`, `planId` or `batchId`, or page through one result with `resultOffset` (`until: "all" \| "any"`, `waitMs`: `0` or `50..150000`); never acquires concurrency slots and never kills runs on caller cancellation |
| `submux_cancel` | Atomically cancel a `queued` run (0 execution starts) or terminate a `running` run via process-group `SIGTERM` → grace → `SIGKILL` |
| `submux_open_ui` | Open the SEP-1865 MCP App (`ui://submux/app.html`) in `aux_pane` or `global` sidebar view (accepts `{}`) |

### Optional parallel check

If you have a separate question someone can verify while you make progress, weigh coordination and review time against the value of that evidence. Keep simple or inseparable work local. Respect the user's assignment and any request to work alone. An explicit request for delegation uses a regular run and should surface any blocker.

```json
{"op":"assist","cwd":"<workspace>","prompt":"Trace which serializer handles empty input. Return paths and line numbers."}
```

Send this to `submux_run`. No plan, prior `submux_status` or follow-up explanation is required. The daemon starts a fresh read-only run asynchronously. Optional fields are `requestId`, `profile`, `targetPaths` and `timeoutMs`. The only allowed values for `permission` and `async` are `"read-only"` and `true`. Regular routing and permission checks still apply.

- On acceptance, keep `run.runId`. Continue the main task, then call `submux_wait` on that ID and verify the evidence. A matching `requestId` can recover a retained receipt. Reusing that ID for a regular submission conflicts.
- A check receives a short reminder to focus on the question, cite evidence and flag gaps. The original prompt, routing and request identity remain in the local record. The reminder leaves the requested format and detail to the caller.
- For these checks, `submux_wait` returns IDs, state, effective permission and model, action, result pages, timing, usage, activity, errors and scope evidence when present. It omits the echoed prompt, paths from the request, internal IDs and routing detail. A worker's own text can contain paths and remains untrusted. Follow `nextResultOffset` for long results. Ordinary runs and older records retain the full wait shape. Active `watch` responses and oversized payloads still use their existing compact forms.
- On `skipped: true`, no work started. `reason` is `explicit_required` or `capacity`. Continue locally. There is no automatic retry or fallback to a regular launch. The same request over `POST /api/runs` returns HTTP 409 with `ASSIST_SKIPPED` and `details.reason`. The MCP tool converts this specific response to a short skip receipt.
- A disabled service, invalid request or unavailable backend still returns an error. A lost reply leaves acceptance uncertain. Follow the [retry guidance](#delegation-retries-and-follow-ups). Use regular runs for sessions, plans, writes, inline waits and steerable work.

#### Optional source checks

This experiment is **off by default**. Turn on **Settings → Subtask steering and progress → Check source quotes in read-only assists** to try it. Only new assists request quotes. Turning it off also stops future comparisons on prior results. The normal handoff makes no file reads for quote checking. The [measured cost](evidence-handoff.md) is why we kept this optional.

A worker can put a short, non-sensitive quote on a line of its own, for example `src/limit.ts:18 | return count >= 8;`. After a single completed read-only assist, the MCP `submux_wait` result may include the following field alongside the unchanged `resultText` and `nextAction: "verify_result"`.

```json
{"sourceCheck":{"matched":["src/limit.ts:18"],"mismatched":[],"note":"Text only, trimmed at pickup. Verify key inferences, gaps and conflicts."}}
```

Only listed references were compared. A match means the line had the same text after trimming outer whitespace when collected. A different or missing line in a readable file is a mismatch. A match cannot establish logic, branch reachability, indentation, freshness after collection or that a test passed. Check decisive claims, follow independent review requirements and widen the investigation where warranted.

Comparison is best effort. It covers up to four unambiguous quotes from small UTF-8 source files below the run directory. It skips unsupported paths and unavailable files. It does not run on partial pages, mixed waits, failed runs or ordinary tasks. A fresh wait can give a different result after an edit. No check adds file contents to the answer or persists a verification verdict. See [scope and limits](evidence-handoff.md).

### Optional host deadline

A host can attach `_meta["io.github.harrisliangsu/hostDeadlineMs"]` to a single `tools/call` request. Pass an integer Unix timestamp in milliseconds. For a dedicated one-job stdio process, the launcher can set `SUBMUX_HOST_DEADLINE_MS` in that process's environment instead. Use 13 decimal digits. Omit both to disable. A request value takes precedence, including an invalid value, which suppresses the hint for that request. Leave the process variable unset on shared or persistent clients.

When supplied, `submux_status`, `submux_run` and `submux_wait` add `hostBudget` to their receipts. For example, `{"remainingMs":42000,"note":"Includes verification and reply."}` means 42 seconds remained when the server prepared its response. This field uses the host's wall clock and excludes subsequent transport delay. It stays at zero after expiry. It never changes `waitMs`, worker timeouts, permissions or cancellation. Only the host decides how to use it. No model input or extra request is needed.

### Delegation, retries and follow-ups

- `submux_status({ brief: true, cwd, task })` gives the same recommendation, trigger mode and permission ceiling with focused routing information, capacity and scoped active IDs. Rules mode includes enabled profiles. A supplied `planId` adds its checkpoint. Omit `brief` to inspect full activity and guidance. An explicit `includeModels: true` always requests full status.
- A single submission accepted before an inline wait fails returns `isError: true`, `phase: "wait"`, a bounded error and the original `run.runId` and `run.sessionId`. Use `submux_wait` with that run ID. The receipt describes acceptance and can predate completion. Cancelling a wait leaves the worker alone.
- A finalized run's `timing.processStartMs` measures the delay from scheduler start to first adapter child PID registration. Zero is valid. Null means finalization saw no registration. An absent field supplies no evidence. A preparatory event can precede registration, and a registered process can still fail.

- Use `submux_status({ includeModels: false })` to get policy and `delegationGuide` without the full catalog. On a configured daemon, these reads, task advice and plan checkpoints skip backend discovery by default. A fresh install can still probe to initialize profiles. Set `includeModels: true` to request the catalog with the same snapshot. If `upgradeDeferred` is true, the connected daemon is older. Let its work finish and close older clients so it can exit. The new proxy avoids keeping it alive and checks again on subsequent requests.
- Describe the **current subtask** in `task: { prompt, permission?, targetPaths?, writePaths?, independentPaths?, keepTogether?, estimates?, independentReview?, explicit?, assignment?, taskScenario?, taskComplexity? }` with `cwd`. Set `explicit: true` only for a user request. Use `assignment: "host"` to keep it local or `"single"` for one cohesive assignment. Trigger policy still applies. An explicit single assignment with multiple pending worker steps produces `reconcile_scope` before dispatch.
- Without a plan, `recommendation.action` is `direct` or `single`. For `direct` with `reason: "host_planning"`, resolve the boundary in the host and honor explicit delegation. The optional `split` explains whether to keep the work together, clarify the boundary or consider separate checks. See [technical grouping](#workspace-advice-and-parallel-dispatch).
- Preview the host's own `plan` using the same declaration as `submux_run`. The read-only `checkpoint` contains `preview: true`, ordered `stepIds` and the next suggested batch. This creates no record or reservation. Send the declaration once on the first run or with `op: "sync_plan"`. An existing plan in scope takes precedence over a draft with the same ID. An explicit `planId` looks up saved work only. A draft or live checkpoint replaces independent task recommendations. Catalogs default off for all advice. Pass `task.explicit` on each check in explicit mode.
- Inspect `submux_status({ planId })` for a `checkpoint` even after failure. Its suggested action covers the earliest unfinished wave. Inspect `verify` or `recover` via original run IDs, check output, then accept steps or revise dependencies through `planPatch`. `dispatch` lists candidate steps. `handoff` references accepted dependencies, with no automatic copying of output. Summaries are bounded to 32 entries per category. Queued or active work stays in `waiting`. `not_found` means the plan is absent. Never replay a write solely because a record is missing.
- Assign a unique `requestId` (1–128 characters after trimming) to each logical single-run submission. Repeating the same parsed work with the same ID returns the original run with `deduplicated: true`, including after a daemon restart. You may change `async` and `waitMs`. A changed task with the same ID returns HTTP 409. The daemon stores hashes with the run. Clearing the run also clears its protection. For individual submissions a `batchId` only groups runs for waiting.
- For a new turn use a new request ID and the existing `sessionId`. Reuse of the native thread requires the same backend, normalized workspace and observed installation (executable path and reported provider list). Account changes invisible to the CLI probe cannot be detected. A changed installation while queued requires a fresh submission.

### Workspace advice and parallel dispatch

With `cwd`, status limits run, lock and plan details to that normalized workspace. A plan outside that scope yields `checkpoint.action: "not_found"`. Load totals remain global. Omitting `cwd` keeps the global view. This filter is a context aid, not access control.

For an explicitly read-only task, the host can keep a set of named files together when all are measured, at most 1,200 lines and 40 KiB total. The advice excludes sensitive or complex work, write scopes, requests for independent review, and explicit delegation. The normal small-work rule still applies. These recommendations do not constrain dispatch.

The host owns user intent, workflow stages, verification and the decision to delegate. Host TODOs can inform the current step. Submux does not import them. Use `source`, `externalRef`, `stage` and stable `stepId` values to connect related work. Use `horizon: "rolling"` while later steps depend on new information.

With `independentPaths: true` and `cwd`, the host identifies separable scopes for one subtask. If useful, `recommendation.split.groups` contains zero-based indices into `split.field` (`writePaths` for edits or `targetPaths` for reads). For example, `["a.ts","b.ts","a.test.ts","b.test.ts"]` can yield `[[0,2],[1,3]]`. Normalized aliases and parent/child paths stay together. A test stem such as `a.test`, `a.spec`, `a_test` or `test_a` can join a single matching source. If multiple stems match, a unique directory match after removing conventional source and test roots can identify the module. A check at the root gives no such evidence. Ambiguous matches ask for clarification of ownership. The host checks actual dependencies and independent acceptance criteria. For migration from 0.14, replace consumption of generated `recommendation.plan` with your own declaration. Filenames alone cannot establish semantic independence.

Checkpoints preserve host boundaries. The first 12 ready worker steps are candidates. With a known working directory and up to 64 declared paths in that window, `overlap.conflicts` identifies shared writes or input/write intersections. The suggested batch defers conflicting candidates while allowing unrelated ones. Larger declarations report `checked: false` if a write comparison was needed. Missing scopes remain unknown. Free slots affect only `dispatch`. The daemon applies the actual locks at launch.

Review `checkpoint.revalidate` even when other steps are ready. Only an accepted step whose ancestors are all accepted can supply evidence. If A is superseded and accepted B depends on A, C depending on B waits. Use `planPatch` to point B at the replacement and set B to `completed` for review. Accept B only after checking the evidence. Use a fresh ID when replacing an assumption. Editing the meaning under the same accepted ID cannot be detected. These checks advise the host. They do not mutate stored statuses or automatically retry work.

Use `submux_run` with `runs` for 1–12 independent assignments. Each item carries its own prompt and may override shared defaults such as `cwd`, `permission`, model or paths. Put `stepId` and `sessionId` on individual items. Attach an optional plan or patch once. The first accepted item applies it. Jobs enter the regular scheduler in order and share one wait of up to 120 seconds by default. Set `waitMs` to fit the host budget, or use `async: true` or `waitMs: 0` for immediate receipts. The single-run default remains non-blocking.

```json
{
  "cwd": ".",
  "permission": "read-only",
  "requestId": "review-42-wave-1",
  "waitMs": 15000,
  "runs": [
    { "prompt": "Check queue fairness", "targetPaths": ["src/daemon/scheduler.ts"] },
    { "prompt": "Check lock scope", "targetPaths": ["src/daemon/workspace-lock.ts"] }
  ]
}
```

- Supply a unique wave `requestId` before sending. The MCP server derives a stable key per item position. If omitted, the wave uses `batchId` as its key, generating one when neither ID was given. A generated key cannot protect a retry if the response was lost. Use a fresh request ID for a different wave.
- Submission can succeed partially. Errors include `phase`, `batchId`, acknowledged `runs` and, during enqueue, zero-based `failedIndex`. The failed request may itself have reached the daemon. Retry the **same ordered wave** with the same key while the records remain available. Recovered receipts appear in `deduplicatedRunIds`. Never automatically repeat writes after clearing history. A wait failure only affects observation.
- A large response may return `truncated: true` with compact receipts. Use `submux_wait` with one original ID in `runIds` and `resultOffset: 0`. Append `resultText` and pass back `nextResultOffset` when present. Offsets use UTF-16 code units. Wait completion covers dispatched runs only. Consult the plan checkpoint for verification and undispatched work.

### Compare delegation and local work

With [local review](features.md#local-delegation-review) enabled, `local_history` or `cross_task_history` can include `recommendation.evolution.objectives`. The optional `timeSavedPct` and `tokensSavedPct` describe past savings relative to two-worker totals. A negative saving means an increase. The chart shows the corresponding change with the opposite sign. `rated` counts positive user ratings among `workers`. Optional `accepted` counts host acceptances on unrated workers. Combined coverage sets `quality` to `unknown`, `partial` or `positive`. The signal `paired` comes from measured comparisons. `minSavingPct` appears for cross-task matches only if the smallest per-scope reduction rounds down to at least 1% in time (fast) or tokens (other strategies). The original `split.groups` remain available for a different choice.

Advice never starts a worker, changes the schedule or rewrites a host plan. Keep a focused task local if passing context and checking the answer would cost more than the work. Delegate an independent review when requested, even if it takes longer. For distinct outputs, compare the work that could overlap with the cost of assigning and verifying it.

The host can mark files that must share an owner. For example, this task keeps the codec and its caller under one check, with the viewer assessed separately.

```json
{
  "prompt": "Implement the changes and run tests",
  "permission": "workspace-write",
  "writePaths": ["codec.ts", "view.ts", "caller.ts", "view.test.ts"],
  "independentPaths": true,
  "keepTogether": [[0, 2]]
}
```

Pass this `task` with `cwd` to `submux_status`. The optional `keepTogether` lists use the same zero-based indices as `split.groups`. Links combine transitively with aliases and overlapping paths. The example can yield `[[0,2],[1,3]]`. A missing index calls for clarification. The host's declaration of separable outcomes can take precedence over wording that combines implementation and testing. Only the host can confirm independence. Without `independentPaths`, the preview never infers independent owners from filenames.

The existing two-file shortcut still applies. A fully measured low- or medium-complexity edit with at most two coherent outcomes can also receive `small_outcomes` across more files. The entire scope must fit 200 lines and 40 KiB, with no extra inputs, ambiguous ownership, sensitive paths, composite flag or diff signal. These are advice criteria, with no effect on launch permissions.

If you already have comparable timings, optionally supply `task.estimates` for the whole option. Use elapsed milliseconds from the same starting point and count each cost once. Omit this field if the numbers are unknown.

| Input | Meaning |
| --- | --- |
| `directMs` | Total time for the host to finish and verify the task locally |
| `workerMs` | Time on the critical path of the proposed worker assignments, counting overlapping work once |
| `coordinationMs` | Additional time for context, queues, integration and verification outside that path |

With `{"directMs":60000,"workerMs":45000,"coordinationMs":20000}`, `recommendation.estimate` reports `delegatedMs: 65000` and `savingMs: -5000`. A nonpositive saving favors local work (`handoff_cost`). A positive saving bypasses small-work shortcuts and still requires an appropriate scope. These estimates come from the caller. They never override trigger policy, a user assignment, a second opinion or a host plan.

### Use paired observations

When you already have matched trials, pass an optional `task.comparison` to `submux_status` alongside `independentPaths: true` and the paths. For example, for two independent paths in the same order in all trials, the comparison can look like this.

```json
{
  "groups": [[0], [1]],
  "pairs": [
    { "id": "a", "direct": { "wallMs": 9000, "totalTokens": 900, "accepted": true },
      "delegated": { "wallMs": 7000, "totalTokens": 1500, "accepted": true } },
    { "id": "b", "direct": { "wallMs": 8000, "totalTokens": 950, "accepted": true },
      "delegated": { "wallMs": 6000, "totalTokens": 1400, "accepted": true } }
  ]
}
```

Use 1–50 distinct pairs. Both sides must use comparable tasks, models, permissions, acceptance checks and measurement boundaries. Include failures. Prefer elapsed time through verification, counting simultaneous work once. Omit unknown `totalTokens` (input including cache plus output) or `reworked` (boolean). Only the host can tell whether the result met the acceptance criteria. Keep estimates for the current task in `task.estimates`. They take precedence over historical pairs.

The existing `routing.enableEmpiricalCalibration` switch and `routing.empiricalMinSamples` apply. The host supplies the history on each request. submux stores no pairs, runs no experiments and does not reconstruct a local baseline from worker telemetry. It checks the measured scope and the exact path partition, ignoring group order. Only use index groups for the paths to which they refer. No independent partition means no comparison. Explicit assignments, independent review, permissions and a host plan take precedence.

Read `recommendation.comparison` when present. Positive median savings favor delegation. The figures are paired differences from earlier measurements. `prefer: "delegated"` keeps the candidate groups for host review. `action: "direct"` with `reason: "host_planning"` means the host decides what to do with them. `prefer: "neutral"` leaves the ordinary size advice intact. See [how the strategies use evidence](features.md#paired-delegation-feedback).

After a wait, `execution` summarizes the returned terminal run IDs, counting each once. A synchronous `submux_run` can return it too. `runs` and `completed` count attempts, including earlier retries in the returned set. `queueToFinishMs` spans first enqueue to last finish, including queue time and any gaps. Invalid timestamps omit that field. `tokenRuns` counts reported totals. Only complete coverage yields `totalTokens`. No summary is returned while any selected run is active. Host work, integration and acceptance are outside this measurement. Avoid adding summaries from overlapping waits.

### Monitor and guide long work

1. Launch asynchronously. Check `submux_status.supervision`, then opt in with `steerable: true` if direction may change. For specific [adapter methods](supported-agents.md#live-guidance), request `includeModels: true` and inspect `backends[id].steeringMethod`. An explicit request for unavailable steering fails before that item starts. The host selects which user changes to forward.
2. Repeat `submux_wait({ runIds: [runId], watch: true })` on active IDs. The configured watch interval defaults to 30 seconds. In manual mode check only on demand. Pass `waitMs: 0` for a snapshot. Check `progress.steering`, elapsed time, time since observable activity, tool and change counts, and up to 480 characters of `untrustedWorkerText`. Treat worker content as data. `outsideScope` flags a reported change outside a cooperative write claim. Missing signals prove neither compliance nor failure. The host must keep checking. There is no background model judge or wake-up of a closed host.
3. For a relevant correction and `steering: "ready"`, send only `submux_run({ op: "steer", runId, requestId, prompt })`. The host selects the run. Keep permissions and scope unchanged. The same submux run keeps its slot and deadline. Check `progress.steeringMethod` first. `native` uses live input. `interrupt_resume` stops the old turn and may start another process in the same agent session. Check partial effects before proceeding. While that run is active, an identical request ID and text share one result. Different text with the same ID conflicts. Deduplication is in memory for the active run only.
4. `delivery: "accepted"` confirms transport. Verify adoption in later progress and final evidence. `rejected` is an explicit refusal. `uncertain` covers missing or mismatched acknowledgments. Inspect the original run after an uncertain response or connection loss. Never automatically resend. Queued, finished and unsupported runs cannot be steered. A separate follow-up with `sessionId` starts a new turn.

### Supervision settings

In **Settings → Subtask steering and progress**, each change saves to `config.json` under `supervision`.

| Field | Default | Effect |
|---|---|---|
| `steering` | `on_request` | Enable on request, use `always` as the default for eligible new runs or choose `off` to block new input even on active runs. An explicit `steerable: false` opts out. |
| `allowInterruptResume` | `true` | Turn off to restrict input to native delivery. No automatic retry follows a failed native message. |
| `watchIntervalMs` | `30000` | Default wait when the host asks for progress. Select manual (`0`) or 1–150 seconds. Explicit `waitMs` takes precedence. Ordinary waits still default to zero. |
| `includeWorkerText` | `true` | Include a short excerpt in live progress. Disabling this leaves activity counters, scope warnings and final results available. |
| `checkSourceLines` | Off when absent | For new assists, request short [source quotes](#optional-source-checks) and compare eligible lines when collected. This can increase host usage. |

The host initiates each check and decides when to steer. Enabling input cannot retrofit an existing ordinary run. Changes to the steering policy also apply to queued requests when they start.

### Checking delivery

Check each `run.nextAction` in `submux_run` and `submux_wait`, including `runs[]` and compact receipts. With `until: "any"`, a satisfied wait can still include active runs. Advice is derived before paging. It never accepts a step, starts work or changes the recorded status.

| nextAction | What to check |
|---|---|
| `wait` | Keep the original ID. The run is queued or running. |
| `inspect_failure` | Check the terminal error, cancellation, timeout or stale run and any partial edits. |
| `inspect_scope` | The audit saw a changed path outside the wave's claims. Inspect the shared workspace before attributing it. |
| `inspect_missing_changes` | A verified audit found no changes in the declared scope. Check the intended outcome, diff and commits. |
| `verify_changes` | Verify the observed scoped changes and run the required checks. |
| `check_workspace` | Write access or declared writes lack conclusive scope evidence. Inspect the workspace directly. |
| `inspect_empty_result` | Read-only work returned no substantive answer. Check the original request and logs. |
| `verify_result` | Check the returned answer against the task. |

The Git audit is bounded. Even a clean audit can cover an empty change set. Missing observations never justify automatically repeating a write.

### App-Only Tools (`visibility: ["app"]`, hidden from LLMs)

`app_get_snapshot`, `app_get_run_detail`, `app_save_config`, `app_probe_backends`, `app_cancel_run`, `app_clear_finished`, `app_open_web_ui`, `app_submit_feedback`, `app_get_telemetry`, `app_reset_telemetry`, `app_get_capabilities`, `app_sync_benchmarks`, `app_preview_routing`, `app_replay_routing`.

Use `app_probe_backends({ force: true, backend: "codex" })` to refresh one backend. Omit `backend` for the whole catalog. Merge the returned entries by ID. Optional `probeMs` measures registry discovery time. A cache hit retains the previous measurement.

`app_probe_backends({ incremental: true })` and `POST /api/backends/probe` with the same body return the cached `backends` and a list of `pending` IDs. Use console snapshots for later results. Explicit `backend` or `force: true` takes priority. The interval applies to console discovery only.

For a completed run, `app_get_telemetry` may include `planVerdict` with `status` (`accepted`, `failed` or `withdrawn`), `submittedAt` and plan `revision`. It comes from a committed plan update. An absent decision is unknown. Manual feedback and execution status remain separate.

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
| `routing.enableEmpiricalCalibration` | `true` | Existing empirical model scoring and host-supplied comparisons |
| `evolution.enabled` | `false` | Opt in to [local delegation review](features.md#local-delegation-review). Independent of model scoring. |
| `ui.catalogRefreshSeconds` | `60` | Console freshness per backend, 60–3600 seconds. Manual refresh can retry an unavailable entry earlier. |
| `evolution.planFeedback` | On within enabled learning | Set to `false` to stop recording and using host plan decisions. Existing ratings are preserved. |
| `evolution.crossTask` | On within enabled learning | Set to `false` to restrict suggestions to the same paths. Turning off `evolution.enabled` stops both. |
| `evolution.intervalSeconds` | `86400` | Check for changed history every 10–604800 seconds while the daemon is alive. Keep any configured value across upgrades. |
| `evolution.minBatches` | `2` | Minimum 2–20 matching batches for exact scopes or distinct paired comparisons for cross-task advice |
| `routing.benchmarkPreset` | `"artificial-analysis"` | Active leaderboard preset |
| `routing.decisionProvider` | `{ mode: "rules" }` | Classifier mode: `"rules" \| "skill" \| "http" \| "command"` |
| `routing.modelOverrides` | `{}` | Per-model overrides (`enabledForAuto`, `disabledForAuto`, `enabledEfforts`, custom scores; secret keys forbidden) |
| `concurrency.maxConcurrent` | `2` | Global max concurrent subagent executions |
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
- `GET /api/snapshot?view=console&panel=queue` corresponds to `app_get_snapshot({ cached: true, panel: "queue" })`. All panel responses omit `resultText` and `diffSummary` from run summaries. Fetch a run's details when it expands. Omit `panel` for the original cached response. Without `cached`, the app tool waits for the full snapshot.
- `queue` and `performance` skip the catalog. `settings` reads cached backends. `agents` adds capabilities. `profiles` also discovers local decision tools. Catalog responses can include `catalogRefresh` (`initializing`, `refreshing` or `failed`) and outstanding backend IDs in `catalogPending`. A preference save with the current revision during first discovery preserves initial seeding unless the user changes a target, profile or backend limit.
- `GET /api/snapshot?view=status` — MCP status view with queued and running work, plans, configuration, concurrency and telemetry. It returns an empty `sessions` list and omits UI capabilities and local decision tools. Append `&includeModels=true` for backend catalogs. Older daemons may return a full snapshot.
- `GET /api/events` — Server-Sent Events stream (`ready`, `queue_updated`, `run_started`, `run_event`, `run_finished`, `config_updated`, `backends_updated`)
- `GET /api/config` · `PUT /api/config` — Read or save validated `SubmuxConfig`. Send the returned `ETag` as `If-Match` to avoid overwriting other edits. Snapshots include the same digest as `configRevision` for `app_save_config`. A stale revision returns HTTP 412 with `CONFIG_CONFLICT`. Reload and reapply your edit. Older clients that omit the precondition can still write unconditionally.
- `POST /api/backends/probe` — Probe all or a single Agent CLI adapter
- `POST /api/runs` · `POST /api/runs/wait` · `GET /api/runs/:runId` · `POST /api/runs/:runId/steer` (JSON body with `requestId` and `prompt`) · `POST /api/runs/:runId/cancel` · `POST /api/runs/:runId/feedback` · `POST /api/runs/clear-finished`
- `GET /api/telemetry` returns the summary, recent merged events and local storage health. `?view=performance&limit=100` returns at most 100 compact run outcomes and health. In the embedded console use app-only `app_get_telemetry({performance:true,limit:100})` or open `submux_open_ui({view:"performance"})`.
- `POST /api/telemetry/reset` drains pending writes and clears the journal, SQLite index and review state. Clearing finished queue entries leaves these intact.
- `GET /api/capabilities` · `POST /api/capabilities/sync`
- `POST /api/routing/preview` · `POST /api/routing/replay`
- `POST /api/shutdown` — Close an idle daemon. Returns HTTP 409 while requests or queued/running tasks are pending. Check `guardedShutdown` in authenticated health before requesting an upgrade.
