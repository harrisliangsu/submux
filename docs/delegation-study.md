# Does offering delegation improve delivery?

Run the following with Node.js 22 or later. Once installed, the study command needs no network, model account, Python, Docker or running daemon.

```sh
npx -y submux@0.24.0 bench study
npx -y submux@0.24.0 bench study --json
```

The [calibration](../benchmarks/results/study-pilot-v0.24.0.json) and [holdout](../benchmarks/results/study-holdout-v0.24.0.json) files contain recorded observations. The command computes results from individual issues. The public files omit prompts, replies, plans, paths, accounts and patch contents. They support independent arithmetic checks. Regrading requires private predictions. Fresh generations may differ.

The follow-up [two-issue pilot](delegation-cues.md) isolates automatic guidance and host time receipts with a longer budget. Its observations are separate from these cohorts.

## Findings

**Automatic delegation showed no on-time advantage in either cohort.** The automatic arm started no workers. In the holdout, all six plugin sessions initialized MCP and none queried status or submitted a job. The comparison measures availability. It cannot tell us how well workers would have done on those issues.

Results recorded 13–14 December 2026, UTC+8. Each row covers six assignments. Wall time is the sum of host attempts in seconds. Worker columns count tasks with at least one matching receipt. Usage counts complete records.

| Cohort | Arm | On time | Patch passed | Timeout | No activity | Accepted / completed worker | Wall s | Host tools | Usage |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Calibration | Control | 0 | 1 | 6 | 0 | 0 / 0 | 1,800.2 | 171 | 0 |
| Calibration | Auto | 0 | 1 | 3 | 3 | 0 / 0 | 946.8 | 144 | 0 |
| Calibration | Explicit | 1 | 3 | 4 | 1 | 4 / 2 | 1,487.2 | 114 | 1 |
| Holdout | Control | 0 | 0 | 5 | 0 | 0 / 0 | 1,536.4 | 154 | 1 |
| Holdout | Auto | 0 | 1 | 6 | 0 | 0 / 0 | 1,800.3 | 182 | 0 |
| Holdout | Explicit | 0 | 5 | 5 | 1 | 5 / 2 | 1,513.8 | 130 | 0 |

- **Main comparison.** In each cohort, auto and control both failed to deliver all six tasks on time. The difference is 0 percentage points with an exploratory interval of −51.83 to +51.83 points. There are no discordant pairs for a p-value. Omitting any one repository leaves the observed difference at zero. Treating the three inactive calibration auto launches as unknown changes its possible difference to 0 through +50 points.
- **Explicit requests.** Only the explicit pytest run delivered on time, in 270.4 seconds. In the holdout, five explicit patches passed, all after host timeouts. For patches alone versus control, there were five wins, one joint failure and no losses (exploratory exact p = 0.0625). These are diagnostics. The evidence does not establish a delivery improvement.
- **Budget.** Across 36 attempts, 29 timed out, five ended without activity, one returned an empty response and one returned an answer. Just two had complete usage. There were no jointly delivered pairs for conditional cost comparisons. Early exits explain much of the lower calibration wall time in auto. Holdout auto took 263.9 seconds longer than control and recorded 28 more host tool events. Neither cost savings nor a reduction in host effort is established.
- **What to investigate.** In the explicit Flask attempt the second, read-only worker finished at 294.2 seconds. In Astropy a read-only worker started at 285.6 seconds and was still running at the deadline. These are cases to test with a larger, fixed budget and optional timing information. They do not identify the cause of a timeout.

All 12 reference patches passed in separate positive controls. The 36 recorded outcomes were checked twice with the same saved predictions. Empty submissions are classified directly by the harness. Rechecks measure scoring consistency only. The two cohorts used the same submux build, with different catalog handling as explained below.

## Test design

One [SWE-bench Verified](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified) test issue per repository. Each issue gets three serial attempts with fresh settings, daemon state and working trees. The primary contrast is A minus C. Every assignment counts, including non-use. The JSON field `patchOnly` repeats the paired analysis without the host deadline for diagnostic purposes. E is a diagnostic and cannot replace A in the primary contrast.

| Arm | What the host sees |
|---|---|
| C · control | Issue and repair instructions in a clean host without submux |
| A · auto | Identical prompt, with submux available. The host can keep all work or choose what to delegate |
| E · explicit | Same as A plus one user request to delegate. The host still chooses the split, steps and verification |

The [prompt and order](../benchmarks/lib/repository-study.mjs) specify no required worker count, model choice or reporting steps. Both plugin arms use the same session-only grants for status, run and wait. The comparison measures the total effect of offering the plugin under these grants. Selecting only cases that started a worker would select on a decision made after assignment.

The two cohorts were fixed before seeing calibration grades, with calibration run first. Each cohort uses all six permutations once. Every arm occurs twice in each position. Each ordered transition occurs twice. Time-varying provider conditions can still matter. No task substitutions, retries for zero activity or early stopping for apparent benefit. If a provider persistently refuses service, stop new requests and disclose missing coverage.

- **Calibration** uses cached issues, with an account recovery case excluded, taking the lowest SHA-256 of `20261213:<instance_id>` per repository in that pool. Five issues overlap the [previous archive](../benchmarks/results/isolated-2026-12-12.json). Use the exact IDs below to avoid dependence on a local cache.
- **Holdout** uses the six other repositories. For each one, take the lowest SHA-256 of the UTF-8 bytes of `submux-holdout-20261213:<instance_id>` over the test split. The separation is relative to this evaluation history. Training data overlap is unknown. Five of these six reference patches change at most 25 lines in one file. The study has little coverage of large parallel jobs.

| Cohort | Instance | Order | Dataset base commit |
|---|---|---|---|
| Calibration | `django__django-16256` | `CAE` | `76e37513e22f4d9a01c7f15eee36fe44388e6670` |
| Calibration | `psf__requests-1142` | `EAC` | `22623bd8c265b78b161542663ee980738441c307` |
| Calibration | `pylint-dev__pylint-6528` | `AEC` | `273a8b25620467c1e5686aa8d2a1dbb8c02c78d0` |
| Calibration | `pytest-dev__pytest-5262` | `CEA` | `58e6a09db49f34886ff13f3b7520dd0bcd7063cd` |
| Calibration | `sphinx-doc__sphinx-10673` | `ECA` | `f35d2a6cc726f97d0e859ca7a0e1729f7da8a6c8` |
| Calibration | `sympy__sympy-13615` | `ACE` | `50d8a102f0735da8e165a0369bbb994c7d0592a6` |
| Holdout | `astropy__astropy-14096` | `CAE` | `1a4462d72eb03f30dc83a879b1dd57aac8b2c18b` |
| Holdout | `matplotlib__matplotlib-26342` | `EAC` | `2aee6ccd7c7e1f8d282c1e7579f4ee546b838542` |
| Holdout | `mwaskom__seaborn-3187` | `AEC` | `22cdfb0c93f8ec78492d87edb810f10cb7f57a31` |
| Holdout | `pallets__flask-5014` | `CEA` | `7ee9ceb71e868944a46e1ff00b506772a53a4f1d` |
| Holdout | `pydata__xarray-4356` | `ECA` | `e05fddea852d08fc0845f954b79deb9e9f9ff883` |
| Holdout | `scikit-learn__scikit-learn-14894` | `ACE` | `fdbaa58acbead5a254f2e6d597dc1ab3b947f4c6` |

The [runner](../benchmarks/run-isolated-swebench.mjs) extracts Docker's `/testbed`, removes repository history and records the resulting Git tree and image ID. It verifies the same starting tree on every arm. Gold changes and tests stay out of the repair prompt. Image contents may differ from an upstream checkout. Compare the fingerprints before attributing a difference to a build. The dataset fingerprint covers selected problem records and reference change counts, not the full grading environment.

## How to read the report

- **Delivery** requires a successful host result and exit within 300 seconds plus an accepted patch in the [official Docker evaluation](https://www.swebench.com/SWE-bench/guides/evaluation/). A passing patch after a timeout counts only under patch passes. Empty patches are failures. A host failure cannot meet the deadline. Otherwise a missing or infrastructure grade leaves delivery unknown. Unresolved patches, including ambiguous failures, keep their official outcome.
- **Paired gain** in percentage points is 100 × (wins − losses) / assigned issues when identifiable. Wins and losses refer to the second arm. Both successes and both failures are separate. For unknowns the report varies each unknown from failure to success while retaining known outcomes. It withholds point estimates, tests and intervals when the paired result is incomplete.
- **Uncertainty** uses a two-sided [exact McNemar test](https://www.statsmodels.org/stable/generated/statsmodels.stats.contingency_tables.mcnemar.html) on discordant pairs. With no discordance the p-value is unavailable. The conservative 95% interval subtracts opposite endpoints of two 97.5% [exact binomial intervals](https://www.itl.nist.gov/div898/handbook/prc/section2/prc241.htm) for wins and losses among all assigned pairs, using [Bonferroni coverage](https://www.itl.nist.gov/div898/handbook/prc/section4/prc473.htm). These exploratory calculations assume independent, comparable issue draws. Repository selection, provider drift and common model failures limit generalization. The interval describes one contrast at a time. A wide interval crossing zero does not establish equivalence.
- **Sensitivity** includes the equally weighted repository mean and the range after omitting each repository. With multiple issues from one repository the report suppresses issue-level inference. Repeating the same ID in a cohort or across files is invalid. The combined summary is supplementary and requires matching recorded settings and build apart from selected inputs.
- **Early exits** remain failures. After observing exits without host activity we added an exploratory bound that varies launch errors and no-activity outcomes from failures to successes. This checks how much those observations could affect the comparison. The CLI stream alone cannot identify their cause.
- **Timing and effort** include early exits and timeouts. Host wall time includes tool waits and excludes testbed preparation, pre-launch cooldown and Docker grading. Compare elapsed time across all attempts per delivered solution, plus time on jointly delivered pairs. A quick failure can lower raw total time. P95 uses nearest rank and equals the maximum below 20 observations. Host turns and tool events are proxies for work. Worker probes, queuing, union of active worker intervals and host tail have separate sample counts. Concurrent intervals must not be added to host wall time.
- **Usage** counts host and children. Missing data never becomes zero cost. Observed sums may include partial usage. Total cost and cost per delivery require complete coverage. Matched costs list how many pairs remain, including a separate comparison conditional on both delivering. The [fixed weights](../benchmarks/lib/isolated-sandbox.mjs) are analysis units. Actual subscription charges are unknown.
- **Mechanism** separates MCP initialization, submission, daemon acceptance, observed registration of a process, completed worker and delivery. Unfinished workers can lack a process timestamp. Absent events cannot identify the cause. A successful patch in a worker's presence cannot establish that worker's individual contribution. Reported host denials come from a final result when available, so a zero count on a timeout is inconclusive.
- **Planning** uses the first cohort's discordance and sensitivity scenarios. An illustrative absolute gain of 10 points, 5% two-sided significance level and 80% power give 78, 207 and 408 independent pairs at 10%, 25% and 50% discordance. The [calculation](../benchmarks/lib/study-statistics.mjs) averages exact rejection probabilities over a binomial discordant count. Discordance below the target gain is incompatible with that scenario. Repeated runs on one task cannot supply independent pairs. These estimates do not trigger extra runs.

## Run fresh trials

The measured environment used Node.js 22.24.0, Python 3.12, `swebench==5.0.2`, dataset revision `78f471bf655a3137b2e8a75af1501690ec009ec3`, macOS arm64, `agy` 1.5.30, `gemini-4-neon-high` and Codex CLI 0.177.4. The plugin uses Codex workers only, smart balanced routing, role `sub-full`, four slots, workspace execution ceiling and empirical calibration off. This experiment makes no change to ordinary routing.

The calibration driver copied the current local Codex model catalog into each fresh plugin home. Both cohorts recorded the same starting catalog fingerprint, but a separate check during calibration found a different intermediate fingerprint. Which entries differed at each launch is unknown. For the holdout we changed the driver to read the initial catalog once and supply those bytes to every plugin arm. We checked that the dry run selected the same issues in the same order with identical limits. The public protocol records `catalogPinned` and the harness fingerprint. The CLI or provider can still update models during a run. Shipped three-arm runs use the corrected driver on both cohorts. The recorded cohorts remain separate. New experiments can use two fresh output paths under matched conditions.

Install the CLIs, sign in using supported methods and check available models. The runner uses Antigravity's documented [headless CLI](https://antigravity.google/docs/cli/headless/) and [permission settings](https://antigravity.google/docs/permissions/?tab=cli). Use a dedicated disposable account or VM. Models may run generated commands **on the host** and use real quota. Temporary homes separate settings and link existing Codex authentication. On macOS the optional `--macos-keychain` makes that account's Keychains directory available in each temporary home. The recorded run used it. Omit it on other platforms. See [live setup](../benchmarks/README.md#reproduce-with-live-clis).

```sh
npm install -g submux@0.24.0
python3.12 -m venv .venv
.venv/bin/python -m pip install swebench==5.0.2
export SWEBENCH_PYTHON="$PWD/.venv/bin/python"
submux bench run swebench --study --allow-submux-tools --dry-run
submux bench run swebench --study holdout --allow-submux-tools --dry-run
```

Review the selected issues, orders and limits. Each command below can launch 18 real host attempts, plus any worker calls the host chooses. Docker needs space for the selected images. Store raw output in a private directory outside public source control. These examples match the macOS setup.

```sh
umask 077
mkdir -p private
submux bench run swebench --study --allow-submux-tools --macos-keychain --out private/pilot.json
submux bench run swebench --study holdout --allow-submux-tools --macos-keychain --out private/holdout.json
submux bench study private/pilot.json private/holdout.json --json
```

Resume an interrupted run with identical arguments and environment. Only saved arms can be skipped. Keep the completed JSON and its three adjacent prediction JSONL files together. `grade --dry-run` validates stored patch sizes and digests without a model or container. `grade` launches Docker only for nonempty patches, under a fresh report directory. A pending checkpoint can be graded for **completed** issues only. Partial grades do not count as a completed cohort.

```sh
submux bench grade --dry-run --out private/pilot.json
submux bench grade --out private/pilot.json
submux bench report private/pilot.json.regrade.json
submux bench export private/pilot.json --out pilot-public.json
submux bench study pilot-public.json
```

Repeat for the holdout file. Inspect exported fields before sharing. To compare two builds on identical tasks, run `submux bench compare BEFORE AFTER --json` for each cohort. Check changes in the control as well. Never count regrading as another independent generation.
