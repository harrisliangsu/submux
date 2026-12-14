# Does the host delegate work that has separate acceptance tests?

Run `npx -y submux@0.26.0 bench modules` or `submux bench modules` after installing the package. Add `--json` to inspect individual outcomes. The installed command recomputes [observations](../benchmarks/results/modules-v0.26.0.json) against [reference checks](../benchmarks/results/module-checks-v0.26.0.json) offline. It needs no model, Python or Docker.

## Results on December 14, 2026

**No automatic host delegated.** All six connected to MCP. None requested status or submitted a job. Five produced an answer and one exited without activity. Offering the plugin coincided with two extra deliveries on cross-module tasks. Both hosts completed those fixes on their own. This sample gives no evidence that workers caused the difference.

| Task type | Arm | Delivered | Passing patches | Jobs accepted¹ | Timeout / silent | Host tool events | Seconds | Complete usage |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| Cross-module | Control | 0/3 | 1/3 | 0 | 2 / 1 | 130 | 1,866.6 | 0/3 |
| Cross-module | Auto | 2/3 | 2/3 | 0 | 0 / 1 | 148 | 1,171.6 | 2/3 |
| Cross-module | Explicit | 1/3 | 1/3 | 2 | 1 / 1 | 132 | 1,400.3 | 1/3 |
| Small | Control | 3/3 | 3/3 | 0 | 0 / 0 | 129 | 1,208.2 | 3/3 |
| Small | Auto | 3/3 | 3/3 | 0 | 0 / 0 | 117 | 1,312.4 | 3/3 |
| Small | Explicit | 3/3 | 3/3 | 3 | 0 / 0 | 98 | 1,214.6 | 3/3 |

¹ Issues with at least one accepted child. Six child jobs were accepted across five explicit assignments. Five workers finished. One read-only job was still running when its host timed out. No tool denials were reported. Times are sums including early exits and timeouts. Grading time is excluded.

**Cross-module uncertainty.** Auto minus control was +66.7 percentage points (two wins, no losses, one tie, exploratory 95% interval −70.2 to +99.6, exact paired two-sided p = 0.50). The control on Django exited without activity. On SymPy the control patch passed but the host timed out. Treating all silent starts as unknown puts the observed difference between +33.3 and +100 points. That sensitivity range describes this sample only. On the two independently testable issues, delivery was 0/2, 1/2 and 0/2. The auto acceptance rate was 0/3 in each task type (95% interval 0 to 70.8% per type). The paired difference in acceptance was zero (−76.8 to +76.8 points).

**Same small issues, different tradeoffs.** All nine assignments delivered. Relative to control, auto used 9.3% fewer host tool events and 2.3% fewer weighted units, taking 8.6% longer. Explicit used 24.0% fewer host tool events and 41.3% fewer units, taking 0.5% longer in total. The explicit time gain on Sphinx masks slower Django and SymPy runs. Per-issue numbers below are **seconds / host tool events / weighted units**, rounded once. A dash marks incomplete usage.

| Task | Control | Auto | Explicit |
|---|---|---|---|
| Django 16938 | 66.5 / 0 / —, silent | 400.5 / 74 / 725.9 | 13.0 / 0 / —, silent |
| SymPy 19783 | 900.0 / 68 / —, timeout | 756.3 / 74 / 1,284.4 | 487.3 / 49 / 662.4 |
| Sphinx 9461 | 900.1 / 62 / —, timeout | 14.8 / 0 / —, silent | 900.0 / 83 / —, timeout |
| Django 15104 | 236.9 / 39 / 272.0 | 400.9 / 37 / 398.3 | 324.0 / 34 / 247.1 |
| SymPy 13647 | 216.5 / 36 / 300.4 | 327.8 / 35 / 331.3 | 449.7 / 25 / 237.9 |
| Sphinx 7889 | 754.7 / 54 / 1,111.6 | 583.7 / 45 / 915.5 | 440.9 / 39 / 504.4 |

**One missed module.** On Sphinx 9461 the explicit host's first worker finished at 432 seconds. A second, read-only job began at 771 seconds, leaving 129 seconds. Queue waits were 5 ms and 1 ms. The saved patch passed both autodoc checks and missed the Python directive check. The observation cannot establish why the host waited or what the second worker would have found. No cross-module issue had both control and auto deliver, so there is no matched cost comparison for the primary outcome.

We graded all 14 nonempty saved patches again with the same test harness. The four empty predictions kept their original outcomes. The public preflight command also reproduced the original reference file byte for byte. All 18 assignment records matched, including observed check coverage. Regrading does not sample the models again.

## What counts as a separable task?

We selected three real issues from the [SWE-bench Verified test split](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified). Each has two user-visible behaviors and a reference fix that can be separated by source file. We tested the original sources, the full fix and each partial fix using the [official Docker harness](https://github.com/SWE-bench/SWE-bench) before running models. The harness skips empty predictions, so the original condition adds one inert text file. The grading process gets the official test patch. The host sees the issue and an expected behavior sentence, with no reference code, grading labels, module boundaries or instructions about how to split the work.

| Issue | First part | Second part | First fix alone | Second fix alone | Both fixes |
|---|---|---|---:|---:|---:|
| Django 16938 | JSON serialization | XML serialization | 18/23 | 5/23 | 23/23 |
| Sphinx 9461 | Python property directive | Autodoc and inspection | 1/3 | 2/3 | 3/3 |
| SymPy 19783 | Dagger multiplication | Operator multiplication | 1/2 | 0/2 | 2/2 |

These fractions count originally failing targeted tests. All full fixes passed the regression checks too. Each partial fix failed overall. Hashed test identifiers let the report distinguish which checks passed. Django and Sphinx each have distinct checks that only one partial fix can pass (`independent`). SymPy has one check requiring both changes (`coupled`). Keep all three in the primary comparison. Show these two subsets separately. This calibration measures how the reference solution decomposes. A host can solve the issue with a different patch or choose to do the work alone.

The three small controls have a single source file, a single test file and one failing check each. All three complete reference patches passed. Django 15104 covers migration detection, Sphinx 7889 covers mocking generic classes, and SymPy 13647 covers matrix insertion. The [manifest](../benchmarks/lib/module-cases.mjs) fixes every ID, base commit, group of files and outcome sentence.

We chose the cross-module issues deliberately. For local controls we excluded previously published IDs from the 0.25.0 repository, required one source and one test file, one or two targeted checks and at most six added or deleted source lines. Within each repository we sorted on the hexadecimal SHA-256 of `modules-20261214:<instance_id>`. There were 84 eligible Django cases, 15 Sphinx cases and 31 SymPy cases. The first two Sphinx images (7440 and 8721) were unavailable during preparation, so we fixed the third case before launching any model. No case was replaced after generation started.

## How to read the comparison

- **Control** runs the host alone. **Auto** uses exactly the same prompt with the installed plugin. **Explicit** asks the host to use the plugin and leaves scope and verification to the host. This last arm diagnoses whether the path works when requested. The product has no new required prompt, tool call or reporting step.
- **Primary outcome** is an answer containing text, successful host exit within 900 seconds and an official passing patch. Auto minus control is paired by issue within the cross-module group. Keep the local group separate. A patch can pass after a host timeout. A partial test count can hide a regression. Neither observation qualifies as a delivery. Missing grades on otherwise eligible answers stay unknown. The JSON includes best and worst cases, including a sensitivity check treating silent starts as unknown.
- **Use** counts assigned issues with at least one accepted child. We also record MCP initialization, status requests, advice, submissions, observed processes, completed workers and delivery alongside a completed worker. One issue can include several calls. `automaticUse` compares automatic acceptance between the two task types within each repository. The tasks differ in difficulty. An accepted local job alone cannot establish wasted work.
- **Uncertainty** uses [paired win and loss intervals](delegation-study.md#how-to-read-the-report) with a [Bonferroni correction](https://www.itl.nist.gov/div898/handbook/prc/section4/prc473.htm) for differences and two-sided [Clopper–Pearson intervals](https://stat.ethz.ch/R-manual/R-devel/library/stats/html/binom.test.html) for acceptance. The unit is one issue per repository per group. Three groups of attempts, individual checks and Docker regrades do not enlarge the sample. The intervals are exploratory under independent sampling assumptions. Purposive selection and possible shared service outages limit generalization.
- **Burden** includes elapsed time, host tool events and turns on all assignments. On pairs where both sides deliver and report complete usage, we also compare host and worker tokens together. Per thousand tokens, the weights are 1 for uncached input, 0.1 for cached input and 6 for output. This is a usage proxy. It cannot tell you the bill or the time a user saved.

## Reproduce the experiment

The run used Node.js 22.24.0, Python 3.12, dataset revision `78f471bf655a3137b2e8a75af1501690ec009ec3`, macOS arm64, Linux amd64 containers, `agy` 1.5.30, `gemini-4-neon-high` and Codex CLI 0.177.4. The two plugin arms use the same initial catalog, smart balanced routing, `sub-full`, four slots, a workspace execution ceiling and Codex workers only. Empirical calibration is off. No deadline hints or automatic retries. Each issue uses one of the six orders of the three arms. Within each task type each arm runs first, second and last once.

### Validate the cases without any model calls

Install Docker and start the engine. The next commands download public data and images and run the reference tests. Use a fresh destination for the preflight. The dry run only previews the selected issues and settings.

```sh
npm install -g submux@0.26.0
python3.12 -m venv .venv
.venv/bin/python -m pip install swebench==5.0.2
export SWEBENCH_PYTHON="$PWD/.venv/bin/python"
umask 077
mkdir -p private
submux bench modules --preflight --out private/checks.json
submux bench run swebench --study modules --allow-submux-tools --dry-run
```

### Run new models and grade the same patches twice

Follow the [live setup](../benchmarks/README.md#reproduce-with-live-clis) in a disposable account or VM. Sign in using supported methods. This step consumes quota and can execute generated commands **on the host**. The [headless CLI](https://antigravity.google/docs/cli/headless/) uses [session permissions](https://antigravity.google/docs/permissions/?tab=cli) for the plugin's status, run and wait tools. Temporary homes link Codex authentication. The optional `--macos-keychain` exposes the account's Keychains directory to those homes. Omit it outside macOS.

```sh
submux bench run swebench --study modules --allow-submux-tools --macos-keychain --out private/run.json
submux bench modules private/run.json private/checks.json --json > private/first.json
submux bench grade --dry-run --out private/run.json
submux bench grade --out private/run.json
submux bench modules private/run.json.regrade.json private/checks.json --json > private/second.json
diff -u private/first.json private/second.json
submux bench export private/run.json --out private/observations.json
```

Keep the raw report and its prediction files together and private. Review the exported observations before sharing. Fresh runs can differ. The comparison checks the full assignment order, starting snapshot evidence, test and reference hashes, image IDs and harness version. Use the checks generated for your own images. A fresh grade reruns nonempty patches, while the public export only supports recomputation. It excludes raw patches, test names, prompts, terminal output and authentication data.
