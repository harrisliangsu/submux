# Waiting for help and finishing a task

Run `submux bench parallel` to replay the [twelve investigations](../benchmarks/results/parallel-v0.28.0.json) and the [separate repair checks](../benchmarks/results/finish-v0.28.0.json). Add `--json` for the individual assignments. Offline replay uses Node.js 22 or later and requires no agent account.

## What we tested

The [previous comparison](delegation-discovery.md) measured tool counts without timestamps for each wait. It cannot attribute the extra 114 seconds to a particular stage. This follow-up uses the same [two questions](../benchmarks/lib/investigations.mjs) and measures the full time from launching the host to exit, including non-use and timeouts.

- Each host can choose its own approach. Neither question asks for a worker. Solo has no plugin. Before uses 0.27.0 and after uses 0.28.0. The [second round](../benchmarks/lib/parallel-cases.mjs) reverses the first. All twelve assignments have a 420-second budget, no deadline hint and no automatic retry.
- The two plugin builds differ in the handoff guidance and collection response. A worker on an optional check gets the original question with a brief request for evidence and gaps. The host considers how much work it can overlap and decides how much verification the answer needs. No new tool or decision report is required.
- We measure time inside a `submux_wait` request on our own MCP connection. The [timing code](../benchmarks/lib/parallel-timing.mjs) intersects the union of wait intervals with the union of worker execution intervals. Concurrent workers count once. Time outside a wait can include other delays. A wait in flight does not prove the host was idle.
- The first successful, completed wait with evidence after the last worker gives a pickup timestamp. This does not establish that every page was read. Later reads count completed file tools referencing one of six public paths cited in a worker result. They may be necessary verification. The time after the last observed tool includes synthesis and host exit. Unmatched calls or missing worker endpoints leave affected phases unknown.
- The primary measure includes every assigned host. Worker timings describe the selected subset that actually used the tool. Repetitions on two questions cannot establish a general speedup. Model responses, load and caching can vary. We do not infer model intent from non-use.
- We count a nonempty answer within budget and check the Git tree and workspace separately. We reviewed each available answer for both traces, source locations and proposed regression checks. Sphinx needs `PyProperty` options and signature prefix, plus the wrapped descriptor in autodoc. Django needs JSON's inheritance from the Python serializer, the two `.only("pk")` paths and the natural-key alternative. The public export omits answer text. Manual review cannot be replayed from it.
- Weighted usage counts host and worker tokens together, at 1 unit per thousand uncached input tokens, 0.1 per thousand cached and 6 per thousand output. Missing usage leaves a total unknown. These weights do not estimate a bill.

## Results

**The two tasks moved in different directions.** Both builds started one read-only worker on each of four assignments. All twelve hosts finished within budget, cited source locations for both reports and left clean checkouts. The answer review found the requested source traces and proposed checks in all twelve. These proposals were not executed in the read-only study. The automatic citation check looks for a numbered path in each part. It cannot check the meaning of a citation.

| Task | Host only, s | 0.27.0, s | 0.28.0, s | Change from 0.27.0 |
|---|---:|---:|---:|---:|
| Sphinx, round 1 | 210.5 | 257.5 | 240.5 | −17.0 s |
| Sphinx, round 2 | 318.6 | 237.3 | 262.0 | +24.7 s |
| Django, round 1 | 361.3 | 256.7 | 173.7 | −83.0 s |
| Django, round 2 | 344.0 | 268.1 | 232.7 | −35.5 s |
| **All assignments** | **1,234.3** | **1,019.7** | **908.9** | **−110.8 s (−10.9%)** |

The difference was 100.0 seconds in the first round and 10.8 seconds in the reversed round. The host alone had gaps of 273.9 and 231.4 seconds between observed Django steps. Its second Sphinx run had a 120.0-second gap too. There is no way to separate thinking, tools and service delays inside those gaps. The first Sphinx run was fastest without the plugin. None of the twelve assignments recorded a denied action.

### Where time went

Each row of the following diagram adds up to elapsed time across four hosts, apart from rounding. The queue took only 21 and 20 milliseconds in total. The two middle columns partition worker time. Adding the entire wait to worker time would double count it.

```text
                         worker active
          to dispatch   outside wait   in wait    after worker    total
0.27.0       116.5 s       223.4 s     365.2 s       314.5 s    1019.7 s
0.28.0       106.3 s       214.0 s     280.3 s       308.3 s     908.9 s
```

- **Django** saved 118.5 seconds over two runs. The worker finished 100.2 seconds sooner in aggregate. Host time before the first wait after dispatch increased from 137.4 to 167.2 seconds. In the first new run the host requested the result 8.6 seconds after the worker finished and received it in 6 milliseconds. Across both runs the wait fell from 182.6 to 60.0 seconds. The host used two more tools overall.
- **Sphinx** took 7.7 seconds longer over two runs. The first wait began just 16 and 23 seconds after dispatch, down from 29 and 37. Waits grew from 182.6 to 220.3 seconds. The host still needed 184.1 seconds after pickup, including 22 reads that referenced files cited by a worker. Starting a worker earlier can leave the lead with little independent work to do. The lead still has to check the answer.
- **Finishing** took 314.5 then 297.7 seconds after pickup across four assignments. There were 42 then 39 subsequent host tool completions. Reads involving worker-cited files rose from 21 to 25. Time from the last observed tool to exit fell from 208.5 to 179.9 seconds. The experiment cannot tell which rechecks were essential or isolate the effect of smaller replies from changes to guidance and model variation.

| Across four hosts | Host only | 0.27.0 | 0.28.0 |
|---|---:|---:|---:|
| Host tools | 65 | 125 | 125 |
| Host turns | 34 | 48 | 45 |
| Host weighted units | 583.966 | 746.209 | 758.303 |
| Host and worker units | 583.966 | 1,164.092 | 1,002.353 |
| Waits | 0 | 6 | 6 |
| Wait reply text bytes | 0 | 37,471 | 18,489 |

Host-only usage rose 1.6% between the plugin builds (+8.0% in round one, −4.0% in round two). Combined usage fell 13.9% versus 0.27.0, but remained 71.6% higher than working alone. The new release adds no required host steps. These runs do not establish that it reduces the lead's workload. Leave a check local when there is little independent work to overlap or when verifying it would require repeating most of the investigation.

### Fixed-output comparison

With one warm-up and twelve samples per route, the same simulated read-only worker returned `ok` via the real daemon and MCP handlers. One compact JSON representation per reply gave these medians. Paths and timing fields can change byte counts slightly. The measurements exclude transport framing and do not estimate the time taken by a real worker.

| Version | Launch | Collection | Combined |
|---|---:|---:|---:|
| 0.27.0 | 226 B | 2,086 B | 2,312 B |
| 0.28.0 | 223 B | 561 B | 784 B |

The regular read-only launch and collection totaled 4,282 B on both builds. Run the following commands with the trusted previous installation below. Neither command uses a model.

```sh
submux bench discovery --receipts --baseline "$previous"
submux bench discovery --receipts
```

## Two repairs under a separate clock

We repeated the [SWE-bench Verified](https://huggingface.co/datasets/SWE-bench/SWE-bench_Verified) Sphinx 9461 repair and the smaller 7889 control. For each, both builds have the same prompt, permission grants and 900-second budget. The old build goes first on 9461 and second on 7889. Delivery requires a nonempty answer, successful timely exit and a passing [official Docker grade](https://github.com/SWE-bench/SWE-bench). Elapsed time after the last successful named editor tool is observational. Shell commands can change files too. We cannot tell when a patch first passed.

The first candidate run on the smaller issue ended with a host error. We then ran a [complete follow-up](../benchmarks/results/finish-repeat-v0.28.0.json) once, keeping the same order and settings. It is a separate diagnostic on the same two issues. We did not replace any failed run.

| Issue | Round | 0.27.0 | 0.28.0 |
|---|---|---|---|
| 9461 | Primary | Timeout, 900.1 s | Timeout, 901.7 s |
| 7889 | Primary | Delivered, 821.1 s | Interrupted, 48.4 s |
| 9461 | Follow-up | Timeout, 900.0 s | Timeout, 900.1 s |
| 7889 | Follow-up | Interrupted, 784.0 s | Delivered, 735.7 s |

All eight hosts initialized MCP. None requested status or submitted work. No failed tool or permission denial was recorded. The two host errors occurred on opposite releases. The saved observations cannot establish their cause. The four runs on 9461 made 63 to 80 tool calls each but left no patch. The last tool events were 9 to 35 seconds before the deadlines. There is no evidence of a wait on a worker or of time spent after a successful edit in those runs.

Independent grading of saved predictions matched every original verdict. Only the two nonempty patches ran tests in Docker. Both passed. The other six predictions were classified as empty. The two successful hosts each used two tools after their last observed editor call, with 25.1 and 27.7 seconds left until exit. Neither build shows a consistent repair advantage. A faster error does not count as a speedup.

## Reproduce

The recorded runs on December 14, 2026 used macOS arm64, Node 22.24.0, `agy` 1.5.30, `gemini-4-neon-high`, Codex CLI 0.177.4 and the same initial model catalog. The repair study used Python 3.12, SWE-bench 5.0.2 and dataset revision `78f471bf655a3137b2e8a75af1501690ec009ec3`. The [source trees](../benchmarks/lib/investigations.mjs) are extracted from public Linux images. The read-only runs use just the source package. Repair runs use the full testbed without repository history.

For a live comparison follow the [prerequisites](../benchmarks/README.md#reproduce-with-live-clis) in a disposable account or VM with Docker. Sign in through the official [Antigravity headless CLI](https://antigravity.google/docs/cli/headless/) and Codex. Use trusted installations. These commands preview the assignments without running a model.

```sh
umask 077
mkdir -p private
npm install -g submux@0.28.0
npm install --prefix "$PWD/private/previous" --ignore-scripts submux@0.27.0
previous="$PWD/private/previous/node_modules/submux"
python3.12 -m venv .venv
.venv/bin/python -m pip install swebench==5.0.2
export SWEBENCH_PYTHON="$PWD/.venv/bin/python"
submux bench run parallel --baseline "$previous" --dry-run
submux bench run swebench --study finish --baseline "$previous" --allow-submux-tools --dry-run
```

The following steps consume model quota and can execute generated commands **on the host**. The temporary homes use the account's Codex authentication. On macOS `--macos-keychain` links the account's Keychains directory. Omit it elsewhere. The read-only study grants the plugin arms status, run and wait through official [session permissions](https://antigravity.google/docs/permissions/?tab=cli). The repair command requests the same three tools. Each host runs separately. Keep the private directory out of Git.

```sh
docker pull --platform linux/amd64 swebench/sweb.eval.x86_64.sphinx-doc_1776_sphinx-9461@sha256:5927ba1f035f87117341343035f83150ab5a57fbdbaf49db13a36b809baaa8c7
docker pull --platform linux/amd64 swebench/sweb.eval.x86_64.django_1776_django-16938@sha256:f4346d8fc89a1359ed5ee8429d408ed645f7f8db97ba347ab8d77bfd59e67a4f
submux bench run parallel --baseline "$previous" --macos-keychain --out private/read
submux bench parallel private/read --out private/observations.json
submux bench run swebench --study finish --baseline "$previous" --allow-submux-tools --macos-keychain --out private/repair.json
submux bench grade --out private/repair.json
submux bench parallel private/observations.json private/repair.json
submux bench parallel private/observations.json private/repair.json.regrade.json

# Optional separate follow-up on the same issues
submux bench run swebench --study finish --baseline "$previous" --allow-submux-tools --macos-keychain --out private/repeat.json
submux bench grade --out private/repeat.json
submux bench parallel private/observations.json private/repair.json private/repeat.json
```

Use `--resume` with the same read-only command after interruption. Completed assignments are retained. To measure both sides of a change during development, `--reference` runs only the first four assignments. After rebuilding, `--resume` pins the candidate and continues. For repairs the runner keeps checkpoint files and saved predictions. Regrading does not call a model or increase the sample size. Use `submux bench export private/repair.json --out private/grades.json` to omit patch text and identifiers.
