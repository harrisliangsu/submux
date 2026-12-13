# Can the host find useful help and still finish on time?

Run `submux bench cues` after installation, or `npx -y submux@0.25.0 bench cues`. Add `--json` for per-issue results. Recomputing the [A](../benchmarks/results/cues-a-v0.25.0.json) and [B](../benchmarks/results/cues-b-v0.25.0.json) panels works offline. These files contain structured observations and patch fingerprints. They omit prompts, model responses, paths, patches and credentials.

## Results on December 14, 2026

The independent host delivered all four assignments. A 900-second limit allowed the trial to observe completed work. Four of the eleven accepted answers took over 300 seconds. The sample cannot tell us how the same host would have behaved with a different time limit.

| Matched comparison | Delivered | Elapsed seconds, sum | Host tool events | Weighted usage on pairs with two deliveries |
|---|---:|---:|---:|---:|
| Independent, first → repeat | 2/2 → 2/2 | 265.1 → 499.6 | 52 → 54 | 311.640 → 356.829 |
| Discovery, previous → shorter rule | 2/2 → 2/2 | 632.6 → 631.5 | 54 → 48 | 396.413 → 385.833 |
| Clock, off → on | 1/2 → 2/2 | 571.2 → 445.5 | 22 → 35 | 163.017 → 216.512 (Django only) |

The [usage measure](../benchmarks/lib/isolated-sandbox.mjs) counts 1 unit per thousand uncached input tokens, 0.1 per thousand cached input tokens and 6 per thousand output tokens, including workers. It measures weighted use, not a bill. Eleven runs had complete usage. Elapsed totals and tool counts include the silent exit.

- **Discovery.** The rule shrank from 2,031 to 1,067 UTF-8 bytes. All four automatic hosts connected. None queried status or submitted work. These localized issues show that the host could work alone. They give no evidence that discovery improved. The matched delivery change was 0 percentage points, with an exploratory 95% interval of −88.8 to +88.8.
- **Clock.** Both enabled hosts received the deadline at the plugin. The server prepared seven time-bearing receipts across two tasks. Three workers started and finished across the four explicit runs. On Django the two hosts made 22 tool calls each. Time fell from 555.1 to 280.1 seconds, while weighted use rose 32.8%. The pytest host with the clock off exited without activity after 16.1 seconds, before asking the server for help. This single exit accounts for the full observed 50-point difference. Its exploratory 95% interval is −88.2 to +99.4 points. Treating that exit as unknown bounds the observed change between 0 and 50 points.
- **Interpretation.** The independent pytest time alone moved from 102.0 to 314.7 seconds. These observations do not establish an improvement in speed, workload, cost or delivery. There were zero timeouts and no unfinished workers, so the trial cannot estimate how often reminders prevent abandoned work.

## Design

The [earlier study](delegation-study.md) had 29 timeouts in 36 attempts at 300 seconds. This follow-up allows 900 seconds for each attempt. It uses **two new issues** and six attempts per issue. Repeated attempts and repeated grading still give just two independent tasks. Task difficulty changed, so the previous study cannot measure the effect of raising the limit.

| Assignment | Baseline | Candidate | What stays the same |
|---|---|---|---|
| Independent | First run | Second run | No plugin or worker. This estimates repeat variation. |
| Discovery | [Previous rule](../benchmarks/fixtures/antigravity-v0.24.0.md) | [Shorter rule](../plugins/antigravity/rules/AGENTS.md) with examples | Same issue prompt as the independent host, no deadline hint |
| Clock | No deadline hint | [Host budget](reference.md#optional-host-deadline) on existing receipts | Same explicit delegation request and previous rule |

Django runs independent, discovery, clock in that order. Pytest runs them in reverse. In panel A, Django receives baseline conditions and pytest receives candidate conditions. Panel B flips these assignments. Each panel uses fresh homes and checkouts. The same build runs both conditions. Each plugin arm starts with the same model catalog, grants and routing settings. No automatic retries. The host still decides what to delegate. These contrasts cannot estimate an interaction between the two changes.

The primary outcome requires an **answer with text**, successful host exit within budget and an official Docker pass. This tightens the earlier host-exit criterion. The JSON field `hostSuccessAndPass` retains that measure. Empty answers, timeouts and exits without activity count as failures, even if a saved patch passes. An otherwise eligible answer with an unknown grade remains unknown. We keep every assignment, including those with no MCP calls. Each interval uses the [paired method](delegation-study.md#how-to-read-the-report) from the original study.

`statusRequests`, `submitted`, `clockConfigured` and `clockReceipts` count assignments with the corresponding server event. `clockReceiptCount` counts receipts. A prepared receipt only establishes that the server included the hint. Whether the model read or acted on it is unknown. A completed worker alone does not prove it contributed to the final patch.

## Sample and reproduction

We selected previously unused single-file issues from [SWE-bench Verified](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified). We checked reference patches with the [official harness](https://www.swebench.com/SWE-bench/guides/evaluation/) before launching any models. The initial Requests candidate depended on external HTTP service availability and timed out after 600 seconds in preflight. We substituted an offline Django case of the same reference edit size. Both selected reference patches passed. We used the smallest SHA-256 of ~submux-clock-20261214:<instance_id>~ among unused issues with single-file reference patches within each project. The runner pins [IDs, base commits and crossover assignments](../benchmarks/lib/repository-study.mjs). The host sees only the issue and source snapshot.

| Repository | Issue | Base commit |
|---|---|---|
| Django | `django__django-16569` | `278881e37619278789942513916acafaa88d26f3` |
| pytest | `pytest-dev__pytest-5809` | `8aba863a634f40560e25055d179220f0eefabe9a` |

For new model runs, follow the [environment and account setup](delegation-study.md#run-fresh-trials) with **submux 0.25.0**. Inspect the dry runs first. The live commands consume model quota and can execute generated code on the host. Use a disposable account or VM. The macOS option exposes that account's Keychains directory to temporary homes. Omit it elsewhere. The experiment uses the official [headless CLI](https://antigravity.google/docs/cli/headless/), [plugin rules](https://antigravity.google/docs/build-plugins/) and [MCP server environment](https://antigravity.google/docs/mcp/).

```sh
submux bench run swebench --study cues-a --allow-submux-tools --dry-run
submux bench run swebench --study cues-b --allow-submux-tools --dry-run
```

Keep the initial Codex model catalog, CLI versions, container images and options stable across both panels. Use the same private output paths when resuming a saved checkpoint. The comparison checks the build, environment, dataset, starting catalog fingerprint, initial Git trees, Docker image IDs and execution order.

```sh
umask 077
mkdir -p private
submux bench run swebench --study cues-a --allow-submux-tools --macos-keychain --out private/a.json
submux bench run swebench --study cues-b --allow-submux-tools --macos-keychain --out private/b.json
submux bench cues private/a.json private/b.json --json
```

Keep each report beside its three prediction files. Run `submux bench grade --out private/a.json` and repeat for B for a fresh Docker evaluation of saved patches. Only nonempty patches run in Docker. Use `submux bench export private/a.json --out a-public.json` and repeat for B to share the structured observations after review. Offline arithmetic is reproducible. Fresh sampling can vary with model behavior and provider availability.
