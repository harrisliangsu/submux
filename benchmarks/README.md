# Submux benchmarks

## Recompute a result in one command

With Node.js 22 or later, run `npx -y submux@0.28.0 bench` or `submux bench` after installing the package. Once installed, recomputation uses local data only. Python, Docker, model credentials and the user's daemon are unnecessary. `submux bench --json` returns an array of reports with per-task results.

| Question | Command | What it tests |
|---|---|---|
| Do the published numbers add up? | `submux bench` | Rescore bundled observations using fixed rates |
| Does offering delegation improve delivery? | `submux bench study` | [Real issues in 12 repositories](../docs/delegation-study.md), including non-use, timeouts and usage coverage |
| Does the host notice an opportunity or leave time for verification? | `submux bench cues` | [Two separate paired comparisons](../docs/delegation-cues.md) |
| When does the host wait, and does a passing patch arrive on time? | `submux bench parallel` | [Twelve investigations and two rounds of repairs](../docs/parallel-finish.md) |
| Does a source citation help the host check a claim? | `submux bench handoff` | [Eight investigations and twelve separate claim checks](../docs/evidence-handoff.md) |
| Does a shorter way to request help improve delivery? | `submux bench discovery` | [Automatic use with two installed builds](../docs/delegation-discovery.md) |
| How large are launch and collection replies? | `submux bench discovery --receipts` | Current build using a simulated worker, no model calls |
| Do independently testable changes lead to delegation? | `submux bench modules` | [Cross-module and local pairs](../docs/module-study.md) with official tests for each part |
| Does a local report agree? | `submux bench report run.json` | Recompute from task rows, ignoring aggregate claims |
| Can I share my measurements? | `submux bench export run.json --out public.json` | Keep public task IDs, numeric observations, known model labels, versions and fingerprints. Inspect before sharing. |
| Did a build change the result? | `submux bench compare before.json after.json --json` | Compare treatment arms by task and show how much the control changed |
| Did the host call a worker? | `submux bench delegation` | Recompute three-arm trials and check worker, timing and test evidence |
| Can I recover work after a failed wait? | `submux bench recovery --json` | Exercise eight faults without real agents |
| Is the proposed handoff useful and is ownership clear? | `submux bench granularity --json` | Same-input and optional evidence cases |
| When would measured outcomes change the choice? | `submux bench benefit [FILE] --json` | Paired outcomes under different preferences |
| Which assignment saves time and tokens? | `submux bench objectives --json` | [Balanced decisions and six measured alternatives](#multiple-objectives-and-agent-discovery) |
| Does the host's verification reach history? | `submux bench quality --json` | [Recorded checks and local replay](#host-decisions-and-incremental-refresh) |
| What does incremental refresh skip? | `submux bench refresh --json` | [Warm catalogs and a failed agent](#host-decisions-and-incremental-refresh) |
| How long do CLI checks take? | `submux bench catalog --json` | [Simulated by default, installed CLIs with --live](#multiple-objectives-and-agent-discovery) |
| How fast is the queue available? | `submux bench startup --json` | [Queue and backend readiness](#cross-task-advice-and-console-startup) |
| Can advice transfer to unseen paths? | `submux bench transfer --json` | [Policy controls and held-out results](#cross-task-advice-and-console-startup) |
| How much does local history cost? | `submux bench history --json` | Cold startup, reads, HTTP, writes, shutdown and restart |
| Did local review affect execution? | `submux bench evolution --json` | [Real worker trials and independent checks](#local-review-and-history) |
| Can the host keep a change and its tests together? | `submux bench planning --json` | Technical scope hints, host plans and changed dependencies |
| Can the host follow and guide a live worker? | `submux bench supervision --json` |  MCP and seven real adapters with scripted CLI peers |
| Can a host submit and verify the suggested work? | `submux bench delivery --json` | Local MCP, scheduler and Git workspaces with a scripted worker |
| How much does discovery cost? | `submux bench probes --json` | Local daemon with synthetic probe delays and no real agents |
| Which agents and programs are needed? | `submux bench --help` | Show live run and regrading options |

**Reading the report.** The left arm runs Antigravity alone. The right arm enables submux with only Codex eligible for automatic routing. The host can choose to do all work itself. Check the worker count. The headline wins, ties and losses count pairs where both graders returned a verdict. An error on either side makes that pair ungraded. The assigned count still includes it. A host success counts as delivered only when the task also passed, a successful result and zero exit code were observed, and elapsed time including retries stayed within the deadline. Older samples show `n/a` for missing evidence. A patch can pass after timeout. The weaker “passed without timeout” count remains visible for history.

**Usage.** Observed estimates require nonzero host and worker token records on both sides of a pair. They can include partial streams. Complete estimates additionally require final usage, host success and no timeout or retry. Unknown prices remove both arms from that dollar comparison. Equal-rate units still use the recorded tokens. Each metric reports its denominator. [Fixed rates](lib/isolated-sandbox.mjs) are analysis assumptions. Wall time excludes the initial cooldown, setup and grading. Worker timings, when available, show time to first submission, the union of active intervals, per-worker queue and first-event times, and time from last worker completion to host return. A missing interval leaves these phases unknown.

**Comparable outcomes.** `paired.grade` compares the artifact. `paired.delivery` also requires observed host completion within budget. Both report wins for the right arm, losses, ties split into joint passes and joint failures, ungraded pairs and other unknowns. Count each exclusion once, grading errors first. Arm totals and their deltas remain descriptive counts across assignments. Compare outcomes using the matched rows. `deliveredComplete` is the subset with complete usage and successful on-time delivery on both sides. It is useful for cost per comparable success but omits failure costs.

`discordant` counts pairs that differ. `twoSidedP` is the [exact conditional McNemar test](https://www.statsmodels.org/stable/generated/statsmodels.stats.contingency_tables.mcnemar.html) on these binary outcomes. Under equal chances of winning and losing, double the smaller binomial tail at probability 0.5 and cap at one. With no discordance the report shows `null`. Interpret this as an exploratory check conditional on independent pairs. It gives neither the probability that a build is better nor an equivalence guarantee. Repeated tasks, shared repositories and multiple comparisons restrict interpretation. See the [architecture review](../docs/architecture-review.md).

**Before and after.** Use the same runner, dataset, host, strategy, environment, time budget and task order for both builds. Keep different output files. The public formats `submux.bench.v1` (pairs) and `submux.bench.v2` (three arms) support re-import. Comparison checks recorded settings, protocol, tool versions, model catalog digest, ordered IDs and arm order. It rejects legacy archives and mismatched conditions. Build hashes identify the two implementations. Server-side model changes, cache effects and network variation remain possible. Repeat with fresh output paths and examine control drift. Report passes and timeouts before interpreting speed or cost.

### Compare paired observations

Run `npx -y submux@0.18.0 bench benefit --json` offline after download. The [driver](lib/benefit-trial.mjs) calls the actual MCP status tool with simulated observations and a local fixture. It checks exact groups or the requested host action. Run it in built checkouts of both versions, copying this driver into the same location on 0.17.0. The 13 control cases match on both. The other eight need a field 0.17.0 does not support, so the driver omits that field there. Total coverage changes from 13/21 to 21/21. This measures contract coverage, not speed or model accuracy.

To inspect your own data, pass a file containing the [comparison object](../docs/reference.md#use-paired-observations). The offline command uses the default minimum of two pairs, without reading local settings. The [example](fixtures/granularity-history.json) contains four previously measured pairs of small edits. Their checks passed in both arms. The fourth pair took 161.032 seconds locally and 62.283 seconds with two workers. The input uses execution time before independent grading, consistently for both arms. Positive differences favor delegation.

```bash
npx -y submux@0.18.0 bench benefit --example --json
submux bench benefit benchmarks/fixtures/granularity-history.json --json
```

For that history the paired median time saving is 7.070 seconds, and the paired median increase is 75,006.5 tokens. `economy` favors local work. `fast` reports a tradeoff because the time advantage fails the [weighted comparison](../docs/features.md#paired-delegation-feedback). Most of the time gain in the sum comes from the fourth pair.

#### Reproduce a live comparison

Use an isolated environment with a disposable Codex login. The [source trial](granularity-live.mjs) links the local Codex login file into a temporary home. Each `--run` spends quota and executes generated code. A host can start additional workers. Inspect `--dry-run` first. Run from a built source checkout. Keep both sides on the same available model, permissions and time budget.

```bash
node benchmarks/granularity-live.mjs --dry-run
node benchmarks/granularity-live.mjs --run MODEL --feedback fast benchmarks/fixtures/granularity-history.json
node benchmarks/granularity-live.mjs --run MODEL --feedback fast benchmarks/fixtures/granularity-history.json --host
```

The first live command follows the suggested grouping. The other uses a [Codex host](granularity-host.mjs) asked to consult the tool and decide independently. Compare `observations` with `workers`, their start receipts and actual path indices, then check the grade. A consultation cannot establish adoption. The host prompt includes the measured pairs only if the server supports them. To reproduce the baseline copy both scripts and the sample JSON to their matching paths in a built 0.17.0 checkout.

Append `--existing-tests` to use a separate fixture with 40 passing tests per module. Collect fresh paired observations for that fixture. Use `--direct --existing-tests` for local work and `--existing-tests` for the ordinary 0.17.0 split. Check actual starts and groups before pairing. Include both arms' failures and leave out missing token counts. Keep subsequent evaluation runs separate from the history being supplied.

### Check delegation and task granularity

Run `npx -y submux@0.17.0 bench granularity --json` or `submux bench granularity`. The [offline driver](lib/granularity-trial.mjs) calls the real MCP status tool against a simulated daemon snapshot. Each case must return the expected action or exact path partition in both path orders at 0, 1 and 4 free slots. Six variations of one case count once. There are no live model calls.

| Authored cases | 0.16.0 | 0.17.0 |
| --- | ---: | ---: |
| Same inputs on both versions | 9/13 | 13/13 |
| Cases with optional grouping or timing evidence | 6/14 | 14/14 |
| Cases that changed with order or capacity | 0/27 | 0/27 |

For the second row, the driver checks the advertised schema and omits unsupported fields on 0.16.0. That row measures additional coverage. The first row isolates changes on identical inputs. These cases measure expected behavior on specific examples, not model accuracy. To repeat the comparison, build both source checkouts with `npm ci` and `npm run build`. Copy only `benchmarks/lib/granularity-trial.mjs` from 0.17.0 into the same location in 0.16.0. Run `node benchmarks/lib/granularity-trial.mjs` in each checkout.

#### Live check with two small changes

The [source-only trial](granularity-live.mjs) uses two small functions and their test files. The driver adopts the proposed groups when present. Otherwise it performs the local work in one Codex invocation. This isolates the cost of the suggested boundary from a host model's choice. With a disposable Codex account and a built checkout, preview using `node benchmarks/granularity-live.mjs --dry-run`. The explicit command `node benchmarks/granularity-live.mjs --run MODEL` uses real quota, links the local Codex login file into a temporary home and executes generated code locally. Review the code and use a disposable environment. Copy the same driver into the old checkout to run that side.

Three pairs used Codex CLI 0.177.4, `gpt-6.2-sol`, medium effort, workspace-write and an eight-minute execution budget. The first two pairs ran old/new then new/old. The third ran new/old after fixing an unrelated ambiguous test path. Both new builds returned the same local recommendation for this fixture. Wall time covers MCP startup through completion and excludes grading.

| Pair | Two parallel workers on 0.16.0 | One local owner on 0.17.0 | Checks on each side |
| --- | ---: | ---: | ---: |
| 1 | 150,688 tokens / 60.809 s | 75,928 tokens / 63.593 s | 8/8 |
| 2 | 135,083 tokens / 56.821 s | 75,915 tokens / 64.983 s | 8/8 |
| 3 | 150,973 tokens / 59.825 s | 75,720 tokens / 65.803 s | 8/8 |

Each run changed all four files and passed the generated tests. Total reported input plus output fell from 436,744 to 227,563 tokens (47.9% lower), including cached inputs. Uncached input fell from 50,302 to 28,228. Summed elapsed time **increased** from 177.455 to 194.379 seconds (9.5%). These are repeated observations of one task. Network conditions and caching vary. Token counts do not measure billed cost. When latency matters, the host can choose parallel work or [supply comparable timings](../docs/reference.md#compare-delegation-and-local-work).

### Check technical advice and plan revisions

Run `submux bench planning` offline. The [driver](lib/planning-trial.mjs) sends real MCP requests against a simulated snapshot. To reproduce the baseline, build a checkout of v0.14.0, copy this driver into its `benchmarks/lib/` directory and run `node benchmarks/lib/planning-trial.mjs` there. No model or network is involved.

| Fixed observations | 0.14.0 | 0.15.0 |
|---|---:|---:|
| Same flat input, all four source and test pairs grouped exactly | 1/10 | 10/10 |
| Registered host plan returns the expected batch | 10/10 | 10/10 |
| Correct number of groups on eight boundary cases | 5/8 | 8/8 |
| Chain downstream incorrectly suggested after invalidation | 4/4 | 0/4 |
| Independent step still available in the five chain cases | 5/5 | 5/5 |

The flat task explicitly identifies separable paths. Each layout (paired or all sources first) is tested with zero through four free slots. The comparison uses the old generated groups and the new **optional candidates** with identical task input. A separate preview passes the named host steps on builds that support it. Registered plans serve as the control. The eight scope cases include aliases, nesting, ambiguous tests, a shared directory alongside independent work and exclusive permissions. The chain cases cover an accepted root, supersession, skipping, a missing parent and a cycle. This measures structural behavior on these cases. It cannot measure semantic quality, model speed or savings.

### Check progress and live input

Run `submux bench supervision` offline. The [driver](lib/supervision-trial.mjs) runs an MCP client, a temporary daemon and the shipped adapters with [scripted peers](lib/guidance-peer.mjs). The `agents` section tests one correction per backend with one slot. It checks which final answers changed, send and process counts, stable session identity and single-run ownership. The process replacement cases check that the old PID is gone and observed usage carries over. The `cases` section retains the six Codex controls for acknowledgments, a sandbox mismatch and ordinary execution.

The same seven scripted corrections changed **1 of 7** final answers on 0.15.0 and **7 of 7** on 0.16.0. The six unsupported routes on 0.15.0 rejected the request at admission. These figures measure protocol coverage only. For a live check, keep the task, permissions and input files fixed, introduce a fresh target after the first observable activity and verify that target in the final result.

### Recover an accepted run after a wait fails

Run `submux bench recovery --json` offline. The [driver](recovery-trial.mjs) uses an in-memory MCP client and a real local daemon. It injects a wait error immediately or after a reply, with ordinary or oversized receipts and with a scripted backend that either fails in preparation or registers a real Node child. Each combination is tried once. A duplicate request with the same key independently checks identity and start count. The test then reads the original run by ID.

| Fixed observation | 0.13.0 | 0.14.0 |
|---|---:|---:|
| Errors containing both accepted IDs | 0/8 | 8/8 |
| Wait errors visible to the caller | 8/8 | 8/8 |
| Extra execution starts | 0 | 0 |
| Terminal records distinguishing process registration from preparation | 0/8 | 8/8 |
| Total bytes of three serialized advice payloads | 9,372 | 4,566 |

The advice cases cover a lookup, an independent review and explicit edits. The script uses `brief` when advertised and checks each result against full status on that build. Enabled state, trigger mode, permission ceiling and recommendation must match. Byte counts measure JSON payload size. They do not estimate tokens, latency or charges.

For the original build, from a checkout of this version, use a fresh worktree and the same driver.

```sh
git worktree add --detach ../submux-recovery-base v0.13.0
cp benchmarks/recovery-trial.mjs ../submux-recovery-base/benchmarks/
(cd ../submux-recovery-base && npm ci && npm run build && node benchmarks/recovery-trial.mjs)
npm ci && npm run build && node benchmarks/recovery-trial.mjs
```

### Check a host's actual use of delegation

Use a disposable account and review the [live run requirements](#reproduce-with-live-clis) before running either trial. Preview by adding `--dry-run`. Each command below requests six real Antigravity calls. Add `--macos-keychain` on macOS only if the temporary homes may access that account's Keychains directory.

```sh
submux bench run composite --tasks C2,C3 --with-explicit --timeout-ms 480000 --out default.json
submux bench run composite --tasks C2,C3 --with-explicit --timeout-ms 480000 --allow-submux-tools --out granted.json
submux bench report granted.json
submux bench export granted.json --out public.json
```

- **Control** runs without a plugin. **Auto** installs only submux and leaves delegation to the host. **Explicit** adds a request for one Codex worker and verification. The prompt, grader, host model and worker configuration otherwise match. Each arm uses a fresh workspace and HOME. The starting arm rotates by task. There is no automatic host retry in this mode. Completed arms survive interruption in the private checkpoint.
- **Permissions** default to the host's own settings in the temporary HOME. The optional [session grants](../docs/host-setup.md#noninteractive-antigravity-trials) let the plugin arms query, submit and wait. They allow real worker writes. Neither installation nor a successful handshake shows that these calls were permitted. Different grants are different experiments. Use `bench compare` only between matching runs.
- **Execution** is recorded at several points. An isolated MCP observer stores fixed event names only. `initialized` is a handshake, `status` a validated request, `submit` a dispatch attempt and `wait` a separate wait request. `wait_error` marks a failed inline wait. A daemon receipt establishes acceptance. A numeric `processStartMs` records the adapter's first PID registration, even at zero milliseconds. Null means no registration observed at finalization. Missing evidence remains unknown. A completed worker and a passing workspace can coincide without proving who made the fix.
- **Quality** is graded after stopping background writers. A verified write requires on-time delivery, changed files in both `src/` and `tests/`, and a successful independent `node --test` with at least one passing test. The initial fixture already has a passing test. A test count alone cannot demonstrate delivery. The original behavior score and any missing evidence remain visible.
- **Reports** preserve all arms including failures and unused tools. The main comparison is control versus auto. JSON also supplies `controlVsExplicit`, `autoVsExplicit` and each task's `explicit` observations. A direct diagnostic is available from a built source checkout via `node benchmarks/write-trial.mjs C2 --worker`. It calls the installed MCP binding directly, runs one real Codex assignment and grades the workspace without an Antigravity model call. Keep it separate from the host trials.

### Observed runs on 0.14.0

Run `npx -y submux@0.14.0 bench delegation` or use the installed CLI offline. Add `--json` for all observations. These are 15 Antigravity calls on two tasks, including failures. All three sets used the same submux build, `agy` 1.5.30, `gemini-4-neon-high`, Codex 0.177.3, macOS arm64, four available slots and an eight-minute host budget. The first set preceded the addition of the session grant and wrapper-event counts. Its instrumentation fingerprint differs. The later C2 replication ran the whole three-arm sequence with the grants, retaining the original failures.

| Trial | Task | Host alone | Auto | Explicit |
|---|---|---|---|---|
| [default](results/delegation-default-v0.14.0.json) | C2 | 13/13, 129.2 s, 0 | 0/13, 38.9 s, 0 | 0/13, 32.6 s, 0 |
| [default](results/delegation-default-v0.14.0.json) | C3 | 2/6, 12.9 s, 0 | 6/6, 203.9 s, 0 | 2/6, 28.6 s, 0 |
| [granted](results/delegation-granted-v0.14.0.json) | C2 | 13/13, 143.6 s, 0 | 13/13, 269.0 s, 4 | 0/13, 13.6 s, 0 |
| [granted](results/delegation-granted-v0.14.0.json) | C3 | 6/6, 206.4 s, 0 | 6/6, 234.3 s, 0 | 2/6, 14.7 s, 0 |
| [repeat](results/delegation-repeat-v0.14.0.json) | C2 | 13/13, 190.7 s, 0 | 0/13, 14.8 s, 0 | 13/13, 321.9 s, 1 |

Cells show behavior checks, wall seconds and completed workers with observed process registration. The task starts with 0/13 checks on C2 and 2/6 on C3. Results without host activity stay in the table. Reproduce the last row with `--tasks C2` and a fresh output file.

All four default plugin sessions initialized MCP, with no observed status or submission handler call. Three ended with an empty response and one tool error each. In separate read-only probes, the CLI denied the default tool call and a grant for the unqualified server. Granting the exact plugin status resource allowed one call. The earlier task records lack denial details, so their individual causes remain uncertain.

In the two-task granted trial, both control and auto delivered 2/2. Control took 350.1 s and auto 503.2 s. Equal-rate units were 419.2 and 639.4 over two complete pairs. Auto delegated only C2. Its first submission took 77.5 s, workers were active for 128.2 s in total after merging overlaps, and the host returned another 63.3 s later. All four queue delays were 1–3 ms. Both explicit calls recorded no model or tool activity. On the C2 repeat, auto recorded no activity. Explicit delegation started one worker and delivered in 321.9 s, versus 190.7 s for control. Equal-rate units rose from 158.5 to 199.6 while the fixed model-specific dollar estimate fell from 0.3171 to 0.2652. Neither estimate is an invoice.

A separate [direct C2 diagnostic](results/worker-c2-v0.14.0.json) registered one worker, observed a timeout after 426.0 s and left four test files with zero source changes. It scored 0/13. These observations distinguish a working dispatch path from reliable delivery. Network variation, model behavior and the small sample preclude general quality, latency or cost claims.

### Reproduce delivery decisions offline

For 0.15.0, run `submux bench delivery --json` with Git available. The current [driver](lib/delivery-trial.mjs) assigns 32 paths to 12 fixed host steps and rechecks each batch after verification. At 2, 4 and 8 slots they take 6, 3 and 2 batches. At 12 or more slots they take one batch. Each capacity starts exactly 12 assignments and writes all 32 files once, including after identical retries.

For the historical table below use `npx -y submux@0.13.0 bench delivery`. Each capacity setting uses an isolated loopback daemon, an in-memory MCP connection and a temporary Git repository. The adapter simulates a single backend and actually writes the assigned files. No provider account is used. [Results and build fingerprints](results/delivery-v0.13.0.json) include every setting and receipt.

| Fixed sample | 0.12.0 | 0.13.0 |
|---|---:|---:|
| Recommended plans completing in one submission | 4/8 | 8/8 |
| Paths edited exactly once across the eight plans | 128/256 | 256/256 |
| Distinguishable write outcomes in full receipts | 3/3 | 3/3 |
| Distinguishable write outcomes in compact receipts | 0/3 | 3/3 |
| Scenario classification on a targeted bilingual set | 9/12 | 12/12 |
| Existing golden scenarios | 16/16 | 16/16 |

The 0.13.0 driver supplies 32 independent paths and 2, 4, 8, 12, 13, 16, 24 or 32 slots. In 0.12.0 the last four plans exceeded the 12-item MCP schema. The historical trial submits the draft as given, checks exact file contents and resubmits accepted waves using the original request ID. It checks run IDs and start counts for duplicates. Receipt cases cover an in-scope edit, a worker reporting success without editing and a change outside the scope. The observer uses `nextAction` or the original scope audit when available. Large prompts force compaction. The intent set includes C1–C3 and nine targeted prompts. These are regression cases. They do not measure general model accuracy or speed.

To run the identical offline driver on 0.12.0, copy [delivery-trial.mjs](lib/delivery-trial.mjs) into `benchmarks/lib/` in a fresh checkout of that tag. Run `npm ci && npm run build`, then run the following from that checkout.

```sh
node --input-type=module -e 'import {deliveryTrial} from "./benchmarks/lib/delivery-trial.mjs"; console.log(JSON.stringify(await deliveryTrial()))'
```

### Two live writing tasks with the plugin enabled

The [four observations](results/delivery-v0.13.0.json) compare two plugin builds on December 12, 2026 UTC. Both used `agy` 1.5.30 in auto mode, `gemini-4-neon-high`, Codex 0.177.3 as the only eligible backend, balanced routing, four slots, no automatic retries and a 480-second deadline per run. The order was C2, C3 on 0.12.0 and C3, C2 on the 0.13.0 candidate. The final release tightened a negative classification case and updated CLI help after the live trial. Plugin instructions were unchanged. All offline figures above were rechecked against the final build.

| Task and build | Host | Behavior checks | Changed source / test files | Tests passing | Seconds | Recorded tokens | Child runs |
|---|---|---:|---:|---:|---:|---:|---:|
| C2 before | Success | 0/13 | 0 / 0 | 1 | 44.467 | 26,844 | 0 |
| C2 candidate | Error | 0/13 | 0 / 0 | 1 | 22.225 | unknown | 0 |
| C3 before | Success | 2/6 | 0 / 0 | 1 | 31.400 | 25,759 | 0 |
| C3 candidate | Success | 6/6 | 5 / 1 | 5 | 219.026 | 333,162 | 0 |

On-time passes went from 0/2 to 1/2. The original smoke test passes on an untouched workspace. Both baseline runs ended with an empty answer and one tool error each. C2 on the candidate failed before any recorded turn or tool call. It stays in the denominator with missing usage. C3 completed at higher elapsed time and token usage. The host did the work. No delegated runs were observed in any arm. With one attempt per build and task, no plugin-free control and a missing usage report, these observations cannot establish a causal effect, a cost saving or the effectiveness of a delegated model.

To repeat this experiment, first review [live CLI setup](#reproduce-with-live-clis). Use separate built source checkouts and copy [write-trial.mjs](write-trial.mjs) into `benchmarks/` in the older checkout. The original instrumentation counted tool events. This reproduction script omits private diagnostics. It runs one task per invocation and independently runs `node --test` after grading. Each live call consumes quota and executes generated code. Use `--dry-run` for a preview. Add `--macos-keychain` for the same macOS credential setup as the trial. Keep each JSON result separately. These single-arm observations are separate from the two-arm `bench compare` format.

```sh
node benchmarks/write-trial.mjs C2 --dry-run
# In the older checkout, run C2 then C3. Reverse the order in the candidate.
node benchmarks/write-trial.mjs C2
node benchmarks/write-trial.mjs C3
```

### Composite API v2 on submux 0.11.0

[Three paired runs](results/composite-api-v2.json) on December 12, 2026 used a development copy of the new runner against the unchanged 0.11.0 build. The host was `gemini-4-neon-high`. The deadline was 480 seconds per arm. C1 requires exact exported names and public methods for five modules in a clean workspace. C2 and C3 check behavior in the resulting workspace. These checks do not certify test authorship or every prompt requirement.

| Task | Host checks | With plugin | Host seconds | With plugin seconds | Child runs |
|---|---:|---:|---:|---:|---:|
| C1 API inventory | 12/12 | 12/12 | 42.036 | 40.064 | 0 |
| C2 independent edits | 13/13 | 0/13 | 184.803 | 36.692 | 0 |
| C3 cross-module repair | 6/6 | 2/6 | 322.189 | 35.809 | 0 |

All six hosts reported success. **On-time passes fell from 3/3 to 1/3.** Both failed tasks had the same failed checks as the untouched fixture. No worker run was recorded. Shorter elapsed times cannot establish an efficiency gain. This sample cannot identify why the host stopped or how delegated Codex work would perform. The shipped runner also records recognized tool-event counts and workspace changes. These fields are unknown in the original sample. In a grader regression check the old keyword list passed one of three malformed answers. The new inventory grader passed zero and accepted the correct inventory. The task changed, so keep v2 separate from the earlier text-matching workload.

### Exercise dispatch without a provider account

In a checkout after building, run `npm test -- tests/benchmark-launch.test.ts` on Linux or macOS. This uses stand-in CLIs with scripted output. It interrupts one pair after the control, resumes through the generated plugin command and checks that one child completes through the real MCP and daemon. The grader still rejects an incorrect host answer. This test covers wiring and accounting only.

### Controlled cold dispatch

`submux bench probes` alternates two configurations for ten rounds each on fresh local daemons. The timer starts immediately before daemon startup and ends at the first HTTP enqueue receipt. Codex is simulated as ready after 10 ms. Six others report unavailable after 120 ms each, in parallel. Calls include warmup through the receipt and exclude the subsequent full inventory check. Every sample checks the selected model, read-only permission, retry identity, single execution, completion and full inventory. [Individual trials](results/probe-trial-v0.12.0.json) on one machine gave the following results.

| Eligible agents | Probe calls, 0.11.0 → 0.12.0 | Median receipt, ms | Valid trials |
|---|---:|---:|---:|
| Only Codex | 70 → 10 | 126 → 19 | 10/10 → 10/10 |
| All seven | 70 → 70 | 126 → 131 | 10/10 → 10/10 |

The call count isolates the discovery change. Wall time varies by machine. The all-enabled control was 5 ms slower. This experiment measures no model execution time or task quality. To run the same driver against the older release, use a fresh checkout of `v0.11.0`, copy [probe-trial.mjs](lib/probe-trial.mjs) into `benchmarks/lib/`, run `npm ci && npm run build`, then run the following command from that checkout.

```sh
node --input-type=module -e 'import {probeTrial} from "./benchmarks/lib/probe-trial.mjs"; console.log(JSON.stringify(await probeTrial()))'
```

## Historical Antigravity measurements

[Paired measurements from December 12, 2026](results/isolated-2026-12-12.json) cover a development snapshot based on `0.8.1`. The implementation changed during integration. These numbers describe the experiment, not a released binary. Each side used the same Antigravity model, prompt and workspace contents. The treatment enabled only Codex, with balanced routing, four slots and empirical calibration off. Order alternated by pair.

| SWE-bench Verified, 12 pairs | Antigravity | Antigravity + submux |
|---|---:|---:|
| Resolved by the official harness | 4 | 6 |
| Resolved with no host timeout | 3 | 3 |
| Nonempty patches | 5 | 9 |
| Host timeouts at 540 s | 8 | 9 |
| Sum of recorded generation times | 5,947.3 s | 6,171.9 s |

The seeded sample contains four cases in each of three patch-size strata, drawn from a subset of Python repositories. It is too small to establish a general speed or quality improvement. The treatment won three pairs, lost one and tied eight. Both arms generated patches on the host using snapshots copied from Docker. Grading used the official `swebench==5.0.2` harness in Docker. Regrading the same 14 nonempty patches reproduced both reports exactly. Ten empty patches count as unresolved. Neither arm had a grader error. The harness reported ambiguous missing-module failures in one control and two treatment cases. A patch can pass after the host times out, so the second row counts passing patches only when the host also avoided timeout.

Two treatment workers had no final token data. Across the other ten pairs, the fixed price model gives 9.21 vs 7.46 USD-equivalent (−18.9%). Giving both models equal weights gives **4,603.4 vs 4,933.1 units (+7.2%)**. One unit is 1,000 uncached input tokens, with cached input weighted at 0.1 and output at 6. Estimated rates per million uncached, cached and output tokens were (2, 0.2, 12) for the host and (1, 0.1, 5) for Codex. These are assumptions. The CLI can omit unfinished turns and earlier transport retries. No billing data was collected.

### Composite workload

The original workload covered a five-file read, independent edits and a cross-module repair. All stages scored 31/31 checks on each side, including a timed-out intermediate run that left working files. The original read-only checks used text matching. The current [fixture](fixtures/order-engine-builder.mjs) uses the v2 inventory instead. The implementation tasks inspect the workspace and run local checks. These are separate from SWE-bench.

| Stage | Host time | With submux | Workers | Host timeouts with submux |
|---|---:|---:|---:|---:|
| Baseline | 460.6 s | 603.9 s | 4 | 0 |
| Intermediate tuning | 456.2 s | 775.5 s | 5 | 1 |
| Final experimental snapshot | 480.8 s | 664.6 s | 5 | 0 |

In the last stage the estimated cost fell 24.9% against the paired control while elapsed time rose 38.2%. The two arms finished the five-file read in 131.0 s and 79.7 s. The two implementation tasks both took longer with delegation. The experiment changed multiple variables together. It cannot isolate the benefits of a particular routing weight, effort level or dispatch mechanism.

## Reproduce with live CLIs

Use a disposable account with Node 22+, Git, and trusted, signed-in `agy` and `codex` CLIs. Live execution consumes quota and can run generated code on the host. Temporary homes separate CLI settings, plugin lists and daemon data. Filesystem permissions remain those of the launching account. The treatment links the existing Codex auth file. On macOS add `--macos-keychain` to both live commands if required for login. It makes that account's Keychains directory visible in temporary homes. Use a dedicated account when sharing access would be inappropriate. The flag is off by default. Some login methods cannot work under a clean HOME.

```sh
submux bench run composite --dry-run
submux bench run composite --out benchmarks/results/local/before.json
submux bench report benchmarks/results/local/before.json --json
submux bench export benchmarks/results/local/before.json --out public.json
```

Select tasks with `--tasks C1,C2,C3`. Override `--host-model`, `--host-role`, `--strategy`, `--max-concurrent` or `--timeout-ms` consistently on both builds. The host chooses whether to delegate. The grader imports generated modules in a separate process with a temporary HOME and a 60-second limit. Keep private logs if you need to diagnose vendor-specific failures. Tool-event counts cover recognized names in the host stream, while actual runs come from daemon state.

### SWE-bench Verified

For the three-arm study, follow the [fixed two-cohort protocol](../docs/delegation-study.md). For three cross-module tasks and their local controls, use the [module study](../docs/module-study.md) with its own Docker preflight and separate report. The older commands below select a two-arm sample.

Use Docker with enough room for evaluation images and a Python environment with `swebench==5.0.2` and dataset access. Set `SWEBENCH_PYTHON` to the interpreter or use `--python`. Selection may download the dataset. The same seed and fixed dataset select the same strata. Use `--instances` with comma-separated IDs to replay specific cases. Generation runs locally against a snapshot copied from the image. The official harness grades patches in Docker.

```sh
submux bench run swebench --dry-run --seed 20261212 --count 12
submux bench run swebench --seed 20261212 --count 12 --out benchmarks/results/local/swe.json
submux bench grade --dry-run --out benchmarks/results/local/swe.json
submux bench grade --out benchmarks/results/local/swe.json
submux bench report benchmarks/results/local/swe.json.regrade.json
```

The grade preview validates saved pairs locally without launching a model, Python or Docker. Grading writes a separate report with per-instance results. The packaged public measurements exclude patches and cannot be submitted to Docker. To regrade your own predictions, keep the private JSON and all adjacent JSONL files together. Current reports include SHA-256 hashes. Older files can have only byte counts and previews.

From a checkout, run `npm ci && npm run build` and substitute `node dist/cli/index.js` for `submux`. Resume interrupted generation with the same arguments, build and environment. Both suites checkpoint each returned arm. SWE-bench grading uses completed issues only. A process interrupted before the arm was saved may run again. Use a fresh output path for a new experiment. Keep raw reports, checkpoints and predictions private.

## Earlier same-family and multi-CLI benchmarks


This directory contains an independent, open-source, deterministically graded benchmark suite comparing:
- **Control (`always-xhigh`)**: Direct `Codex CLI` pinned to flagship `gpt-6.2-sol @ xhigh` across all 12 tasks.
- **Treatment (`submux-smart`)**: `submux v0.7.2` Smart Routing (`strategy: "balanced"`, `hostRole: "sub-full"`, Top-4 per provider + Pareto effort pruning, `enableEmpiricalCalibration: false`) choosing model and reasoning effort automatically from the **exact same Codex CLI & OpenAI Codex model family**.
- **Multi-CLI Mixed Pool (`run-multi-cli.mjs`)**: Enables all ready Phase 1 Agent CLIs (`agy`, `codex`, `kimi`, `opencode`, `pi`, `qoder`) under Smart Routing against the exact same 12 tasks and graders.

Raw per-task & per-replicate JSON artifacts:
- `3×` Same-Family Replicated (`36` paired tasks / `72` live Codex runs): [results/same-family-v0.7.2.json](https://github.com/harrisliangsu/submux/blob/main/benchmarks/results/same-family-v0.7.2.json)
- `N = 12` Multi-CLI Mixed Pool (`qoder` / `codex` / `agy`): [results/multi-cli-v0.7.2.json](https://github.com/harrisliangsu/submux/blob/main/benchmarks/results/multi-cli-v0.7.2.json)
- Historical `v0.7.1` single-run baseline: [results/same-family-v0.7.1.json](https://github.com/harrisliangsu/submux/blob/main/benchmarks/results/same-family-v0.7.1.json)

---

## Methodology & Anti-Bias Safeguards

1. **Independent Fixture (Zero Self-Repo Bias)**: All 12 tasks run against fresh Git-initialized copies of [fixtures/mini-ledger](https://github.com/harrisliangsu/submux/tree/main/benchmarks/fixtures/mini-ledger) (rate limiter, webhook verifier, HTTP retry policy, LRU TTL cache, duration parser, RFC-4180 CSV exporter, billing cycle math, async keyed mutex, cursor paginator, transfer ledger, and sandboxed file store).
2. **Balanced Difficulty Spectrum (4 Categories × 3 Tasks)**:
   - `R1–R3` (*Low*, `read-only`): Exact symbol/constant/policy lookups (6 checks each).
   - `C1–C3` (*Medium*, `workspace-write`): Single-flight cache loader, duration parser/formatter, RFC-4180 CSV exporter with formula sanitization (graded by hidden unit assertions).
   - `T1–T3` (*Medium–High*, `workspace-exec`): Timezone/leap-year billing fix, async mutex lease-timeout race fix, deterministic tied-timestamp cursor pagination fix (graded by hidden fail-to-pass & concurrency stress tests).
   - `A1–A3` (*High–Extreme*, `read-only`): Strict read-only cryptographic, TOCTOU/atomicity, and path-traversal/symlink security audits (graded by deterministic defect recall checks).
3. **Double-Interleaved Replicate Order**: Execution order alternates `Control → Treatment` and `Treatment → Control` across **both** tasks and replicates (`(taskIdx + runIdx) % 2 === 0`) to neutralize upstream queue, rate-limit, and prompt-cache drift.
4. **Zero Prior Local Telemetry Bias**: `enableEmpiricalCalibration` is turned **off** (`false`), and both arms use identical `CodexCliAdapter` invocation, `240s` timeouts, sandboxes, and JSONL token accounting.
5. **Transparent Same-Family Cost Formula**: Because both arms run within the same OpenAI Codex model family, we report exact raw input/cached/output token counts plus normalized same-family token cost units:
   $$\text{costU} = \frac{\text{uncached\_input} \times 1.0 + \text{cached\_input} \times 0.1 + \text{output} \times 8.0}{1000}$$

---

## Task-level reanalysis

The historical routing experiment used 12 distinct tasks three times each. The chart below counts runs. For a sensitivity check, give each task one vote using the sign of its summed paired differences. Require all three repetitions to have usage for usage metrics. Recompute from a checkout with no agents or model calls.

```sh
node --input-type=module -e 'import fs from "node:fs"; import { byTask } from "./benchmarks/lib/paired.mjs"; console.log(JSON.stringify(byTask(JSON.parse(fs.readFileSync("benchmarks/results/same-family-v0.7.2.json")).tasks)))'
```

| Metric | Better tasks | Tied | Worse | Excluded tasks | Two-sided sign test |
|---|---:|---:|---:|---:|---:|
| Number of passes | 1 | 10 | 1 | 0 | 1 |
| Wall time, including timeouts | 10 | 0 | 2 | 0 | 0.0386 |
| Output tokens | 11 | 0 | 0 | 1 | 0.0010 |
| Normalized cost | 7 | 0 | 4 | 1 | 0.5488 |

Control timed out without usage on T2 in repetition two. The historical aggregates below used zero for that missing record. The task-level usage comparison omits T2. A2 passed fewer times with routing and T2 passed more often. Both arms passing 34/36 can hide this tradeoff. Tasks still share one fixture. This measures an older routing policy with one model family, distinct from a host deciding whether to delegate.

## Historical `3×` Replicated Same-Family Results (`v0.7.2`, `codex-cli 0.177.1`, 2026-12-11)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../docs/images/benchmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../docs/images/benchmark-light.svg" />
    <img src="../docs/images/benchmark-light.svg" width="840" alt="submux v0.7.2 3x replicated same-family benchmark (N=36 paired, 72 live runs): equal 34/36 pass rate, -18.1% wall time, -29.2% output tokens, -8.3% normalized cost" />
  </picture>
</p>

*(Charts generated programmatically and strictly to scale from [`results/same-family-v0.7.2.json`](https://github.com/harrisliangsu/submux/blob/main/benchmarks/results/same-family-v0.7.2.json) via [`scripts/generate-benchmark-svg.mjs`](https://github.com/harrisliangsu/submux/blob/main/scripts/generate-benchmark-svg.mjs).)*

### Overall Summary (`3×` Replicates · `36` Paired Tasks / `72` Live Codex Runs)

| Metric | Control (`gpt-6.2-sol @ xhigh` pinned) | Treatment (`submux v0.7.2` Smart Balanced) | Delta & Significance |
|---|---:|---:|---|
| **Pass Rate (Quality Guardrail)** | `34/36 (94.4%)` | **`34/36 (94.4%)`** | **`0.0pp`** *(exact tie in all 3 replicates)* |
| **Total Wall-Clock Time** | `2,265.7s` *(755.2 ± 204.6s/run)* | **`1,854.9s`** *(618.3 ± 149.3s/run)* | **`-18.1%` (`1.22×` faster)** · `25/36` faster |
| **Median Task Time** | `54.0s` | **`49.6s`** | **`-8.1%`** *(faster in 3/3 replicates)* |
| **Total Input Tokens** | `7,284,526` *(89.2% cached)* | **`6,830,801`** *(86.5% cached)* | **`-6.2%`** |
| **Total Output Tokens** | `116,992` | **`82,776`** | **`-29.2%`** · `34/36` lower |
| **Same-Family Normalized Cost** | `2,371.85 u` | **`2,174.33 u`** | **`-8.3%`** *(incl. 1 Control timeout billed `0 u`; `-13.5%` on 35 non-timeout pairs)* |
| **Timeouts (`> 240s`)** | `1/36` (`R2 T2`) | **`0/36`** | Zero timeouts on Treatment |

### Per-Replicate Consistency

| Replicate | Control Pass / Wall / Out / Cost | Treatment Pass / Wall / Out / Cost | Wall Delta | Median Delta | Output Delta | Cost Delta |
|---|---|---|---:|---:|---:|---:|
| **Run 1** | `11/12` · `527.7s` · `39,953` · `763.87` | `11/12` · `465.9s` · `27,577` · `687.24` | **`-11.7%`** | **`-18.7%`** | **`-31.0%`** | **`-10.0%`** |
| **Run 2** | `11/12`\* · `924.3s` · `35,234` · `734.64` | `11/12` · `624.8s` · `28,303` · `755.28` | **`-32.4%`** | **`-12.0%`** | **`-19.7%`** | `+2.8%`\* |
| **Run 3** | `12/12` · `813.6s` · `41,805` · `873.34` | `12/12` · `764.2s` · `26,896` · `731.81` | **`-6.1%`** | **`-10.8%`** | **`-35.7%`** | **`-16.2%`** |

*\*Honest note on Run 2: Control hit a `265.8s` timeout on `T2` and emitted `0` usage tokens (`costU = 0`), artificially depressing Control's Run 2 cost denominator by ~120 units while Treatment completed `T2` cleanly (`4/4 PASS`). Across the 35 completed non-timeout pairs, Treatment reduced normalized cost by `-13.5%`.*

### Per-Task 3-Run Mean Breakdown (`N = 3` per task)

| Task | Category | Control (`gpt-6.2-sol @ xhigh`) | Treatment (`submux v0.7.2` Balanced) | Control Mean ± SD / Cost | Treatment Mean ± SD / Cost |
|---|---|---|---|---:|---:|
| `R1` | Research (`low`) | `3/3` | `gpt-6.2-sol @ low` · `3/3` | `31.7 ± 14.0s` / `17.34` | `31.6 ± 22.7s` / `30.74` |
| `R2` | Research (`low`) | `3/3` | `gpt-6.2-sol @ low` · `3/3` | `34.8 ± 14.2s` / `25.63` | `41.6 ± 34.1s` / `30.10` |
| `R3` | Research (`low`) | `3/3` | `gpt-6.2-sol @ medium` · `3/3` | `35.6 ± 20.9s` / `22.36` | `33.4 ± 19.6s` / `32.01` |
| `C1` | Coding (`medium`) | `3/3` | `gpt-6.2-sol @ medium` · `3/3` | `58.4 ± 14.4s` / `67.35` | `56.7 ± 30.8s` / `62.67` |
| `C2` | Coding (`medium`) | `3/3` | `gpt-6.2-sol @ medium` · `3/3` | `77.9 ± 35.6s` / `89.29` | `51.4 ± 12.9s` / `70.79` |
| `C3` | Coding (`medium`) | `3/3` | `gpt-6.2-sol @ high` · `3/3` | `46.5 ± 4.3s` / `53.22` | `48.1 ± 5.5s` / `54.07` |
| `T1` | Testing (`medium`) | `3/3` | `gpt-6.2-sol @ medium` · `3/3` | `64.9 ± 7.9s` / `95.84` | `51.3 ± 8.5s` / `71.08` |
| `T2` | Testing (`high`) | `2/3` | `gpt-6.2-sol @ xhigh` · `3/3` | `133.7 ± 115.1s` / `79.59` | `80.1 ± 12.8s` / `123.29` |
| `T3` | Testing (`high`) | `3/3` | `gpt-6.2-sol @ high` · `3/3` | `74.8 ± 17.0s` / `110.01` | `71.6 ± 9.8s` / `107.39` |
| `A1` | Audit (`high`) | `3/3` | `gpt-6.2-astra @ xhigh` · `3/3` | `69.6 ± 18.3s` / `90.37` | `47.5 ± 8.5s` / `53.00` |
| `A2` | Audit (`extreme`) | `2/3` | `gpt-6.2-astra @ xhigh` · `1/3` | `57.1 ± 34.0s` / `54.81` | `53.0 ± 16.7s` / `36.62` |
| `A3` | Audit (`extreme`) | `3/3` | `gpt-6.2-astra @ xhigh` · `3/3` | `70.0 ± 23.5s` / `84.81` | `51.9 ± 22.0s` / `53.01` |

> **Honest Cache-Fragmentation Observation**: On tiny 1-turn lookups (`R1–R3`), `gpt-6.2-sol @ low` cut output tokens by `-39%`, yet Control's continuous `xhigh` execution enjoyed `97%+` server-side prompt cache warmth (`costU ~ 22`) while switching effort tiers lowered initial cache hits to `~73%` (`costU ~ 31`). On multi-step coding, testing, and security audits (`C1`, `C2`, `T1`, `A1–A3`), `-35%` to `-55%` output-token savings dominated and produced large net speed and cost wins.

---

## Router Calibration Impact (`v0.7.1` Pre-Fix `3×` → `v0.7.2` Post-Fix `3×`)

Running our initial `3×` replicate suite uncovered an extrapolation inflation bug in `src/shared/routing-score.ts`: models with only a single `max` benchmark (`gpt-6.1-sol`, `gpt-6.1-terra`) had unmeasured `low`/`medium` efforts extrapolated with `+4` research and `7×` cost drops, beating directly measured current-gen `gpt-6.2-sol` and causing slow `T1` runs (`81s`), cache drops (`83.5%`), and two `240s` older-model hangs. Calibrating `EFFORT_CURVE_DELTAS` / multipliers to empirical multi-effort curves and adding pessimism for distant unmeasured extrapolations produced immediate Before → After gains across the exact same `3×` 36-pair benchmark:

| `3×` Replicated Metric (`N = 36` pairs) | Pre-Fix (`v0.7.1` curve) | Post-Fix (`v0.7.2` calibrated) | Improvement |
|---|---:|---:|---|
| **Treatment Pass Rate** | `33/36 (91.7%)` (`-8.3pp` vs Ctrl) | **`34/36 (94.4%)`** (`0.0pp` vs Ctrl) | **+2.7pp (restored parity)** |
| **Treatment Timeouts (`> 240s`)** | `2/36` | **`0/36`** | Eliminated older-gen hangs |
| **Total Wall Time vs Control** | `+13.2%` (`0.88×`) | **`-18.1%` (`1.22×`)** | **-31.3pp swing** |
| **Prompt Cache Hit Rate** | `83.5%` | **`86.5%`** | **+3.0pp** |
| **`T1` Mean Wall Time (`testing/medium`)** | `81.0 ± 16.6s` (`gpt-6.1-terra`) | **`51.3 ± 8.5s`** (`gpt-6.2-sol @ med`) | **`-36.7%` faster** |

---

## Multi-CLI Mixed Pool Live Verification (`v0.7.2`, `N = 12`)

With all **6 authenticated Phase 1 CLIs** (`agy`, `codex`, `kimi`, `opencode`, `pi`, `qoder`) enabled simultaneously under Smart Routing (`balanced`, Top-4 + Pareto, `empiricalCalibration = false`) — raw artifact: [results/multi-cli-v0.7.2.json](https://github.com/harrisliangsu/submux/blob/main/benchmarks/results/multi-cli-v0.7.2.json):

| Routed Backend / Model | Tasks Assigned | Pass Rate | Wall-Clock Range | Notes |
|---|---|---:|---:|---|
| `qoder` / `DeepSeek-Flash` (`low`/`med`) | `R1`, `R2`, `R3` *(read-only)* | **`3/3 (100%)`** | `18.4s–24.1s` | Fast read-only lookups (`327–685` out tok) |
| `codex` / `gpt-6.2-sol` (`med`/`high`/`xhigh`) | `C1–C3`, `T1`, `T2` | **`5/5 (100%)`** | `43.9s–83.5s` | Routine coding + concurrency mutex fix |
| `agy` / `claude-sonnet-5-5` (`high`) | `T3` *(workspace-exec)* | **`1/1 (100%)`** | `65.9s` | Deterministic tied-timestamp pagination fix |
| `agy` / `gemini-4-neon` (`xhigh`) | `A1`, `A2`, `A3` *(read-only)* | `2/3 (66.7%)` | `209.4s–240.0s` | `A1` & `A2` passed; `A3` hit `240s` benchmark cap |
| **Total Multi-CLI Mixed Pool** | **12 tasks across 3 CLIs** | **`11/12 (91.7%)`** | **Median `53.3s`** | Strictly respected `read-only` permission bounds; zero auth errors after `pi` OAuth probe fix |

---

## Reproduce on Your Machine

Requires Node.js 22+, `npm run build`, and an authenticated `codex` CLI (or any ready Phase 1 CLIs for the mixed pool):

```bash
# 1. Instant dry-run: inspect routing decisions & confirm hidden graders fail on unedited fixture
node benchmarks/run-same-family.mjs --dry-run
node benchmarks/run-multi-cli.mjs --dry-run

# 2. Run a single 12-task interleaved A/B pass (24 Codex executions) or 3x replicates (72 executions)
node benchmarks/run-same-family.mjs --out benchmarks/results/my-run.json
node benchmarks/run-same-family.mjs --runs 3 --out benchmarks/results/my-3x-run.json

# 3. Run the 12-task Multi-CLI Mixed Pool benchmark across all ready local CLIs
node benchmarks/run-multi-cli.mjs --out benchmarks/results/my-multi-cli.json

# 4. Regenerate Light & Dark SVG charts from any JSON result
node scripts/generate-benchmark-svg.mjs benchmarks/results/my-3x-run.json
```

## Host decisions and incremental refresh

`submux bench quality --json` reads [six recorded runs](results/quality-v0.22.0.json), recomputes the host's grade from the check counts and compares it with the decision captured for that worker. A separate scripted replay exercises the installed collector with learning disabled, no review, a rejection, an acceptance, a duplicate and a withdrawal. It runs offline.

| Three tasks per build | 0.21.0 | 0.22.0 candidate |
|---|---:|---:|
| External checks passed | 24/24 | 24/24 |
| Host acceptances captured | 0/3 | 3/3 |
| User ratings recorded | 0 | 0 |
| Worker launches / run calls including plan sync | 3 / 6 | 3 / 6 |
| Wait calls | 16 | 7 |
| Total worker tokens | 242,874 | 227,047 |
| Wall time through execution | 444.007 s | 180.256 s |

The same scripted host ran the three held-out edits once per build on December 13, 2026. It checked all four changed targets, eight behavior assertions and at least 42 passing tests in each of two modules before submitting `accepted` or `failed` through the existing plan update. Both arms used Codex with `gpt-6.2-sol`, medium effort, workspace write, quality strategy, one worker and a 480-second limit. Verification and telemetry reads are outside the worker clock. All six grades passed. This measures capture on accepted work. It cannot estimate false positives on real failures, user satisfaction, speedups or savings.

To repeat with real models, use isolated source checkouts, Node 22+, an authenticated Codex CLI and a disposable account. Build each version with `npm ci && npm run build`. Copy this version's `benchmarks/transfer-live.mjs` into the older checkout too. Run `node benchmarks/transfer-live.mjs --preview-quality` first. Running `node benchmarks/transfer-live.mjs --run-quality MODEL` consumes model quota and runs generated code locally. Use the same model on both builds.

**Catalog checks.** `submux bench refresh --json` runs five trials per action with two ready agents and one initially failing agent. It measures the first response and the time until no entries are pending, including snapshot reads for the incremental action. A full refresh checks all three agents. Incremental refresh retries the failed agent and keeps the slow, healthy one visible.

`submux bench refresh --live --json` invokes installed CLIs and may contact providers. It uses a new daemon directory per trial, finishes initial discovery, then immediately repeats with the selected action. The table shows medians from seven installed CLIs and five trials per column. A local process trace also counted CLI launches after initial discovery.

| Metric | 0.21.0 force all | 0.22.0 candidate incremental | 0.22.0 candidate force all |
|---|---:|---:|---:|
| Initial discovery | 15,786.68 ms | 16,911.46 ms | 18,974.46 ms |
| Repeat response | 22,051.99 ms | 1.90 ms | 11,092.67 ms |
| Repeat settled | 22,052.14 ms | 53.26 ms | 11,092.68 ms |
| Repeat adapter checks / CLI launches | 35 / 93 | 0 / 0 | 35 / 91 |
| Available entries across trials | 35/35 | 35/35 | 35/35 |

All incremental entries were fresh and healthy. Their timestamps describe the original check. Initial discovery did not improve. A forced check observed a different model count in one trial per build. Use that option for an immediate recheck. Provider retries and CLI fallbacks can vary considerably even when all final entries are available.

## Multiple objectives and agent discovery

`submux bench objectives --json` replays the installed policy and scores it alongside the saved 0.20.0 choices on [six real Codex runs](results/objectives-v0.21.0.json). The runs cover both assignments for each of three held-out edits, alternating two workers first, one first, two first. Both choices use the same 0.20.0 executor, `gpt-6.2-sol`, medium effort, workspace write, two slots and a 480-second limit per task. This isolates assignment from executor changes. The host can ignore the advice.

The training replay takes the four earlier [training rounds](results/cross-task-v0.20.0.json) from the candidate arm. It reconstructs local paths, sessions and a common enqueue time per batch, then evaluates those observations under a balanced preference. The original training runs used economy. Training and held-out edits are disjoint. The local script keeps the original groups when the preview leaves planning to the host. Neither version ingests the six test results to make its choice.

| Held-out totals | 0.20.0 preview | 0.21.0 preview |
|---|---:|---:|
| Worker launches | 6 | 3 |
| Preview through completion, seconds | 230.391 | 176.007 |
| Worker tokens including cache | 464,005 | 236,468 |
| Uncached input tokens | 71,726 | 29,296 |
| External assertions | 24/24 | 24/24 |
| Four files changed, at least 42 passing tests per module | 3/3 | 3/3 |

Time excludes fixture resets, inter-round delays and external grading. The third edit took 2.188 seconds longer with one worker. Training feedback was absent. These checks cover the fixtures only. One attempt per alternative gives no estimate of user acceptance, bills, host adoption or the expected gain on other work.

To repeat from source, run `npm ci` and `npm run build`. Preview with `node benchmarks/transfer-live.mjs --preview-pairs`. The optional `node benchmarks/transfer-live.mjs --run-pairs MODEL` consumes real Codex quota and runs generated code in temporary workspaces. Use a disposable environment. To match the recorded executor, copy this driver to the same path in a built 0.20.0 checkout. To reproduce either preview, place [objective-trial.mjs](lib/objective-trial.mjs) under `benchmarks/lib/` in each build and run the following command there.

```sh
node --input-type=module -e 'import {previewObjectives} from "./benchmarks/lib/objective-trial.mjs"; console.log(JSON.stringify(await previewObjectives()))'
```

**Discovery.** Run `submux bench catalog --json` for a scripted fast and slow agent. Use `submux bench catalog --live --json` to run five rounds with installed CLIs. This may contact providers and refresh authentication. Each fresh registry forces all checks, then Codex alone, then requests an ordinary reread. Compare per-agent times, statuses and model counts. Entries can change between calls. An error ends a check and does not count as ready. Rereads can trigger checks on expired entries. The following local samples use milliseconds and the median of five trials per build.

| Seven installed CLIs | 0.20.0 | 0.21.0 |
|---|---:|---:|
| Fourth result, old build first | 1,773 | 1,607 |
| All results, old build first | 11,194 | 16,835 |
| Fourth result, alternating builds | 3,256 | 2,936 |
| All results, alternating builds | 19,314 | 19,474 |
| Kimi / Pi / Qoder, alternating builds | 3,256 / 1,726 / 2,444 | 2,936 / 1,469 / 1,992 |
| Codex alone via the registry, alternating builds | 28 | 27 |

The first sequence had zero and one Grok timeout respectively. Both alternating arms saw four Grok timeouts. Remote calls and retries dominated full discovery. These runs show no overall full-scan speedup. The console now lets you refresh only the needed entry. With a scripted 3.2-second agent in a local MCP App bridge, the complete directory appeared in 5,127 → 3,967 ms (three opens per build, median). This includes polling and rendering.

To isolate the three changed adapters on POSIX, run `node /path/to/benchmarks/catalog-overlap.mjs` from each built checkout, alternating order. The [script](catalog-overlap.mjs) creates fresh local executables with 280 ms version and list delays. All three returned in 1,492 → 1,475 ms (median, five runs each). A separate fixture reusing the executable across rounds took 698 → 361 ms. Process startup affects the observed benefit.

## Panel startup and queue size

Run `submux bench startup --json` for queue latency, UTF-8 JSON bytes and time to complete discovery. The test starts before the daemon, includes the in-memory SDK handshake and ends at the relevant response. For a matched comparison use the same [driver](lib/startup-trial.mjs) in both built checkouts. Older tools ignore the panel parameter. The optional live form below uses the locally installed CLI probes. No prompts are submitted.

| Cold starts on one machine, Node 22.24.0 | 0.22.0 | 0.23.0 candidate |
|---|---:|---:|
| Queue median with a 300 ms simulated delay, 10 trials | 62.24 ms | 5.53 ms |
| Complete simulated catalog median | 304.27 ms | 303.81 ms |
| Queue median with seven CLI adapters, 3 trials | 174.86 ms | 17.35 ms |
| Queue JSON with those adapters | 55,689 B | 2,363 B |
| Complete local catalog median | 36.06 s | 20.94 s |

A prior candidate run measured **38.55 s** to the complete local catalog. CLI state, available skills and caches vary. The change isolates queue loading from discovery. The data cannot establish a speedup for the probes. In a separate browser check using a local MCP host and a 3.2 s simulated slow agent, the median click-to-edit time in Settings fell from 4,208 ms to 6 ms across three first opens per build. That check excludes desktop host startup.

From each built checkout run `node /path/to/benchmarks/queue-history.mjs` using the same [script](queue-history.mjs). It makes an isolated run with a 4 KiB result, replays its request after restart and cleanup, then generates 0, 200 and 1,000 completed sessions. At 1,000, the uncompressed HTTP queue went from 6,104,915 to 1,939,704 bytes. The median of seven reads after one warmup was 67.13 ms vs 15.62 ms, including JSON parsing. The active-only status response stayed at 2,706 bytes. MCP can further trim the queue after this HTTP hop. Exact bytes depend on path lengths and local catalogs.

## Cross-task advice and console startup

`submux bench transfer --json` runs a local policy replay and separately recomputes [recorded worker trials](results/cross-task-v0.20.0.json). The replay expects three matches, including reordered paths and a later successful observation. The 26 controls include overlapping paths, other workspaces, explicit host choices, incomplete evidence, mixed models, retries and regressions. The same replay found 0/3 matches on 0.19.0 and 3/3 on the candidate, with 0/26 unexpected suggestions on both builds.

The live trial used Codex with `gpt-6.2-sol`, medium effort, workspace writes, two slots, economy strategy, rules routing and a 480-second deadline per round. Each build used an isolated project. Two training edits each ran on two workers and then one, restoring the input between trials. The driver then followed the preview on three disjoint unseen edits with the same source/test structure. Every edit started with two modules and 80 tests across four files. The test interval was 10 seconds. A normal installation never starts training work on its own.

| Three held-out tasks, summed | 0.19.0 | 0.20.0 candidate |
|---|---:|---:|
| Worker starts / completions | 6 / 6 | 3 / 3 |
| Total reported tokens including cache | 461,392 | 256,625 |
| Uncached input tokens | 69,290 | 40,306 |
| Preview to completion | 175.099 s | 200.448 s |
| External behavior checks | 24/24 | 24/24 |
| Tasks changing all four targets with ≥42 passing tests per module | 3/3 | 3/3 |

Total tokens fell 44.38% and uncached input fell 41.83%. Each held-out edit took longer, up 14.48% in aggregate. Grading (3.394 s / 3.322 s) and inter-round waits are separate. The four training rounds used 465,788 / 496,949 tokens and 367.829 / 286.689 seconds. The baseline ran first. Both arms used one attempt per held-out edit. Model variation and caching can affect the result. These samples do not establish billing savings, autonomous adoption or an improvement in overall quality.

For a new trial, run `npm ci`, `npm run build` and `node benchmarks/transfer-live.mjs --dry-run` in the source checkout. To compare with 0.19.0, copy `benchmarks/transfer-live.mjs` and `benchmarks/transfer-fixtures.mjs` into the corresponding directory in that checkout and build it separately. Running `node benchmarks/transfer-live.mjs --run gpt-6.2-sol` uses real Codex quota and executes generated code locally. Use a disposable environment with Git and a signed-in, supported CLI. Redirect stdout to a separate JSON file per checkout. The bundled records identify the measured development builds by digest.

`submux bench startup --json` measures ten cold loopback daemons with a 300 ms simulated adapter delay. Timing starts before daemon startup, includes the in-memory SDK handshake and ends separately on the first usable MCP queue snapshot and the complete agent catalog. It checks the configuration, queue and inventory. On Node 22.24.0 the median queue time went from 341.39 ms to 38.71 ms. With seven locally installed adapters in the registry, five cold starts measured 14,203.66 ms to 88.89 ms for the queue and 14,206.92 ms to 13,981.34 ms for the catalog. Times vary with the machine and local CLI state. This excludes rendering and desktop host launch.

To compare the two builds, copy `benchmarks/lib/startup-trial.mjs` and `benchmarks/lib/transfer-trial.mjs` to the older checkout. Run in either built source tree. The final command probes configured local agent CLIs.

```sh
node --input-type=module -e 'import { transferTrial } from "./benchmarks/lib/transfer-trial.mjs"; console.log(await transferTrial())'
node --input-type=module -e 'import { startupTrial } from "./benchmarks/lib/startup-trial.mjs"; console.log(await startupTrial())'
node --input-type=module -e 'import { startupTrial } from "./benchmarks/lib/startup-trial.mjs"; import { createDefaultAdapterRegistry } from "./dist/adapters/registry.js"; console.log(await startupTrial(5, 0, createDefaultAdapterRegistry))'
```

## Local review and history

`submux bench history --json` starts disposable loopback daemons on synthetic journals of 0, 200 and 10,000 distinct outcomes. It measures startup through the first summary and routing window, then 30 summary/window reads, 30 authenticated HTTP status reads and 20 append/read operations. P50 and P95 use nearest rank. The last measurement ends at in-memory visibility. Shutdown includes outstanding journal and SQLite work. Restart checks that all 20 new outcomes survived. A clean installation with an empty ledger measures the first 20 writes too.

For the old build, copy [history-trial.mjs](lib/history-trial.mjs) into the same location in a built v0.18.0 checkout. Use the same command in both checkouts.

```sh
node --input-type=module -e 'import {historyTrial} from "./benchmarks/lib/history-trial.mjs"; console.log(JSON.stringify(await historyTrial()))'
```

On one machine with Node 22.24.0, 10,000 records yielded HTTP status P95 of 31.44 ms before and 0.66 ms after. Append/read P95 was 53.85 ms and 0.025 ms respectively. Cold start measured 53.36 ms and 49.10 ms. In a second baseline with shutdown timing, stopping took 0.88 ms. Stopping immediately during the new initial import took 193 ms. These are local measurements, excluding model latency. The daemon still loads historical records at startup. For SQLite use a Node build with [node:sqlite](https://nodejs.org/api/sqlite.html) available, such as Node 22.13 or later in the 22.x line. The journal, live statistics and review remain usable without it.

### Real workers

`submux bench evolution --json` recalculates [recorded attempts](results/local-review-v0.19.0.json) locally. Each four-round block starts in a fresh temporary project and resets the same four tracked files before each round. Two modules each have 40 existing tests. The first two rounds supply observations. The last two measure the advice. Each round starts at the MCP preview and ends after worker completion. External grading and time between rounds are separate. The driver follows the suggestion. It sends no estimates, outcomes or comparison pairs. A real host can choose otherwise.

To repeat with actual credentials, use a disposable account and checkout. This consumes model quota and executes generated code on your machine. Build with `npm ci && npm run build` before starting the trial.

```sh
node benchmarks/granularity-live.mjs --run gpt-6.2-sol --learning
```

Use the same available Codex model on both sides. For the baseline, copy [the driver](granularity-live.mjs) to a built v0.18.0 checkout before running it. Each trial allows up to 480 seconds. The candidate enables local review only in the sandbox, with a ten-second interval and a two-batch minimum. Both use economy strategy, medium effort, workspace write and two slots. Grade eight external behaviors, four changed files and at least 42 passing tests per module separately. Total tokens include cached input. No invoice or general speedup is inferred.

| Block | Measured worker starts | Total tokens | Wall seconds | Behavior checks | Both modules reached 42 tests |
| --- | ---: | ---: | ---: | ---: | ---: |
| A · v0.18.0 | 4 | 321,018 | 122.296 | 16/16 | 1/2 |
| A · first candidate | 2 | 154,407 | 114.509 | 16/16 | 2/2 |
| B · candidate with withdrawal | 2 | 172,262 | 174.135 | 16/16 | 2/2 |
| B · v0.18.0 | 4 | 331,855 | 170.684 | 16/16 | 2/2 |

The first comparison ran baseline then candidate. After adding a withdrawal check, the repeat ran candidate then baseline. The fixture, model and strategy stayed fixed. Both candidates suggested a single owner after two batches. Reported token volume dropped 51.9% and 48.1%. Elapsed time fell 6.4% in A and rose 2.0% in B, including a 111.557-second single run. A baseline module reached only 41 tests in one measured round. All measured runs changed all four files. The two development fingerprints predate final instrumentation and isolation fixes. These observations cover one repeated task and a driver that accepts advice. They cannot predict autonomous host adoption, general speed or cost.
