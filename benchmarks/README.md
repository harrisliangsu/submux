# Submux benchmarks

## Antigravity with and without Codex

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

The [fixture](fixtures/order-engine-builder.mjs) covers a five-file read, independent edits and a cross-module repair. All stages scored 31/31 checks on each side, including a timed-out intermediate run that left working files. The read-only checks use text matching. The implementation tasks inspect the workspace and run local checks. These are separate from SWE-bench.

| Stage | Host time | With submux | Workers | Host timeouts with submux |
|---|---:|---:|---:|---:|
| Baseline | 460.6 s | 603.9 s | 4 | 0 |
| Intermediate tuning | 456.2 s | 775.5 s | 5 | 1 |
| Final experimental snapshot | 480.8 s | 664.6 s | 5 | 0 |

In the last stage the estimated cost fell 24.9% against the paired control while elapsed time rose 38.2%. The two arms finished the five-file read in 131.0 s and 79.7 s. The two implementation tasks both took longer with delegation. The experiment changed multiple variables together. It cannot isolate the benefits of a particular routing weight, effort level or dispatch mechanism.

### Run locally

Use a disposable environment with Node 22+, Git and trusted CLI installations. Live runs execute model-generated code on the host, consume model quota and require signed-in `agy` and `codex` CLIs. A temporary HOME isolates settings and plugins. It does not isolate filesystem permissions. The treatment links the existing Codex login file and uses a separate config and data directory. The harness verifies the enabled plugin list before each run. The CLI must support the selected model. Use `--host-model` to override it.

SWE-bench also needs Docker, sufficient space for the evaluation images and a Python environment with the official harness and dataset access. Set `SWEBENCH_PYTHON` to its interpreter or pass `--python`. The first command after the build selects cases without running agents.

```sh
npm ci
npm run build
node benchmarks/run-isolated-swebench.mjs --dry-run --seed 20261212 --count 12
node benchmarks/run-isolated-swebench.mjs --out benchmarks/results/local/swebench.json
node benchmarks/run-isolated-composite.mjs --out benchmarks/results/local/composite.json
```

The runner saves a checkpoint after each pair. Resume an interrupted generation with the same arguments and build. An unfinished pair may run again. Use a distinct output path for each new experiment. Preserve the result JSON and both adjacent JSONL prediction files together. They contain generated source and should remain private.

To check saved pairs without running a model, use the following commands. The first validates local files only. The second starts Docker grading and writes a separate `.regrade.json`. If only a checkpoint exists, grading covers just the saved pairs. The public measurements intentionally exclude model patches and cannot be submitted for regrading.

```sh
node benchmarks/run-isolated-swebench.mjs --grade-only --dry-run --out benchmarks/results/local/swebench.json
node benchmarks/run-isolated-swebench.mjs --grade-only --out benchmarks/results/local/swebench.json
```

## Earlier same-family and multi-CLI benchmarks


This directory contains an independent, open-source, deterministically graded benchmark suite comparing:
- **Control (`always-xhigh`)**: Direct `Codex CLI` pinned to flagship `gpt-6.2-sol @ xhigh` across all 12 tasks.
- **Treatment (`submux-smart`)**: `submux v0.7.2` Smart Routing (`strategy: "balanced"`, `hostRole: "sub-full"`, Top-4 per provider + Pareto effort pruning, `enableEmpiricalCalibration: false`) choosing model and reasoning effort automatically from the **exact same Codex CLI & OpenAI Codex model family**.
- **Multi-CLI Mixed Pool (`run-multi-cli.mjs`)**: Enables all ready Phase 1 Agent CLIs (`agy`, `codex`, `kimi`, `opencode`, `pi`, `qoder`) under Smart Routing against the exact same 12 tasks and graders.

Raw per-task & per-replicate JSON artifacts:
- `3×` Same-Family Replicated (`36` paired tasks / `72` live Codex runs): [results/same-family-v0.7.2.json](results/same-family-v0.7.2.json)
- `N = 12` Multi-CLI Mixed Pool (`qoder` / `codex` / `agy`): [results/multi-cli-v0.7.2.json](results/multi-cli-v0.7.2.json)
- Historical `v0.7.1` single-run baseline: [results/same-family-v0.7.1.json](results/same-family-v0.7.1.json)

---

## Methodology & Anti-Bias Safeguards

1. **Independent Fixture (Zero Self-Repo Bias)**: All 12 tasks run against fresh Git-initialized copies of [fixtures/mini-ledger](fixtures/mini-ledger) (rate limiter, webhook verifier, HTTP retry policy, LRU TTL cache, duration parser, RFC-4180 CSV exporter, billing cycle math, async keyed mutex, cursor paginator, transfer ledger, and sandboxed file store).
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

## Latest `3×` Replicated Same-Family Results (`v0.7.2`, `codex-cli 0.177.1`, 2026-12-11)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../docs/images/benchmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../docs/images/benchmark-light.svg" />
    <img src="../docs/images/benchmark-light.svg" width="840" alt="submux v0.7.2 3x replicated same-family benchmark (N=36 paired, 72 live runs): equal 34/36 pass rate, -18.1% wall time (p=0.029), -29.2% output tokens, -8.3% normalized cost" />
  </picture>
</p>

*(Charts generated programmatically and strictly to scale from [`results/same-family-v0.7.2.json`](results/same-family-v0.7.2.json) via [`scripts/generate-benchmark-svg.mjs`](../scripts/generate-benchmark-svg.mjs).)*

### Overall Summary (`3×` Replicates · `36` Paired Tasks / `72` Live Codex Runs)

| Metric | Control (`gpt-6.2-sol @ xhigh` pinned) | Treatment (`submux v0.7.2` Smart Balanced) | Delta & Significance |
|---|---:|---:|---|
| **Pass Rate (Quality Guardrail)** | `34/36 (94.4%)` | **`34/36 (94.4%)`** | **`0.0pp`** *(exact tie in all 3 replicates)* |
| **Total Wall-Clock Time** | `2,265.7s` *(755.2 ± 204.6s/run)* | **`1,854.9s`** *(618.3 ± 149.3s/run)* | **`-18.1%` (`1.22×` faster)** · `25/36` faster (**$p = 0.029$**) |
| **Median Task Time** | `54.0s` | **`49.6s`** | **`-8.1%`** *(faster in 3/3 replicates)* |
| **Total Input Tokens** | `7,284,526` *(89.2% cached)* | **`6,830,801`** *(86.5% cached)* | **`-6.2%`** |
| **Total Output Tokens** | `116,992` | **`82,776`** | **`-29.2%`** · `34/36` lower (**$p < 10^{-6}$**) |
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
| **Total Wall Time vs Control** | `+13.2%` (`0.88×`) | **`-18.1%` (`1.22×`, $p = 0.029$)** | **-31.3pp swing** |
| **Prompt Cache Hit Rate** | `83.5%` | **`86.5%`** | **+3.0pp** |
| **`T1` Mean Wall Time (`testing/medium`)** | `81.0 ± 16.6s` (`gpt-6.1-terra`) | **`51.3 ± 8.5s`** (`gpt-6.2-sol @ med`) | **`-36.7%` faster** |

---

## Multi-CLI Mixed Pool Live Verification (`v0.7.2`, `N = 12`)

With all **6 authenticated Phase 1 CLIs** (`agy`, `codex`, `kimi`, `opencode`, `pi`, `qoder`) enabled simultaneously under Smart Routing (`balanced`, Top-4 + Pareto, `empiricalCalibration = false`) — raw artifact: [results/multi-cli-v0.7.2.json](results/multi-cli-v0.7.2.json):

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
