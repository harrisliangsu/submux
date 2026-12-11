# Reproducible Same-Family Benchmark (`N = 12`)

This directory contains an independent, open-source, deterministically graded benchmark comparing:
- **Control (`always-xhigh`)**: Direct `Codex CLI` pinned to flagship `gpt-6.2-sol @ xhigh` across all 12 tasks.
- **Treatment (`submux-smart`)**: `submux v0.7.1` Smart Routing (`strategy: "balanced"`, `hostRole: "sub-full"`, Codex Top-4 + Pareto pool, `enableEmpiricalCalibration: false`) choosing model and reasoning effort automatically from the **exact same Codex CLI & OpenAI Codex model family**.

Raw per-task JSON results: [results/same-family-v0.7.1.json](results/same-family-v0.7.1.json).

---

## Methodology & Anti-Bias Safeguards

1. **Independent Fixture (Zero Self-Repo Bias)**: All 12 tasks run against fresh Git-initialized copies of [fixtures/mini-ledger](fixtures/mini-ledger) (rate limiter, webhook verifier, HTTP retry policy, LRU TTL cache, duration parser, RFC-4180 CSV exporter, billing cycle math, async keyed mutex, cursor paginator, transfer ledger, and sandboxed file store).
2. **Balanced Difficulty Spectrum (4 Categories × 3 Tasks)**:
   - `R1–R3` (*Low*, `read-only`): Exact symbol/constant/policy lookups (6 checks each).
   - `C1–C3` (*Medium*, `workspace-write`): Single-flight cache loader, duration parser/formatter, RFC-4180 CSV exporter with formula sanitization (graded by hidden unit assertions).
   - `T1–T3` (*Medium–High*, `workspace-exec`): Timezone/leap-year billing fix, async mutex lease-timeout race fix, deterministic tied-timestamp cursor pagination fix (graded by hidden fail-to-pass & concurrency stress tests).
   - `A1–A3` (*High–Extreme*, `read-only`): Strict read-only cryptographic, TOCTOU/atomicity, and path-traversal/symlink security audits (graded by deterministic defect recall checks).
3. **Interleaved Execution Order**: Odd tasks run `Control → Treatment`; even tasks run `Treatment → Control` to neutralize upstream queue/time-of-day drift.
4. **Zero Prior Local Telemetry Bias**: `enableEmpiricalCalibration` is turned **off** (`false`), and both arms use identical `CodexCliAdapter` invocation, timeouts, sandboxes, and JSONL token accounting.
5. **Transparent Same-Family Cost Formula**: Because both arms run within the same OpenAI Codex model family, we report exact raw input/cached/output token counts plus normalized same-family token cost units:
   $$\text{costU} = \frac{\text{uncached\_input} \times 1.0 + \text{cached\_input} \times 0.1 + \text{output} \times 8.0}{1000}$$

---

## Latest Results (`v0.7.1`, `codex-cli 0.177.0`, 2026-12-11)

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="../docs/images/benchmark-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="../docs/images/benchmark-light.svg" />
    <img src="../docs/images/benchmark-light.svg" width="840" alt="submux v0.7.1 same-family N=12 benchmark: equal 11/12 pass rate, -25.4% wall time, -38.3% output tokens, -25.1% same-family cost" />
  </picture>
</p>

*(Chart generated programmatically and strictly to scale from [`results/same-family-v0.7.1.json`](results/same-family-v0.7.1.json) via [`scripts/generate-benchmark-svg.mjs`](../scripts/generate-benchmark-svg.mjs).)*

### Overall Summary

| Metric | Control (`gpt-6.2-sol @ xhigh` pinned) | Treatment (`submux v0.7.1` Smart Balanced) | Delta |
|---|---:|---:|---:|
| **Pass Rate (Quality Guardrail)** | `11/12 (91.7%)` | `11/12 (91.7%)` | `0.0%` *(no regression)* |
| **Total Wall-Clock Time** | `550.2s` | **`410.4s`** | **`-25.4%` (`1.34x` faster)** |
| **Median Task Time** | `46.2s` | **`33.4s`** | **`-27.7%`** *(faster on 11/12 tasks)* |
| **Total Input Tokens** | `2,758,961` *(89.8% cached)* | **`1,863,689`** *(85.0% cached)* | **`-32.4%`** |
| **Total Output Tokens** | `40,095` | **`24,721`** | **`-38.3%`** |
| **Same-Family Normalized Cost** | `848.87` | **`635.75`** | **`-25.1%`** |

### Per-Task Breakdown

| Task | Category | Control (`gpt-6.2-sol @ xhigh`) | Treatment (`submux` Balanced) | Control Time / Cost | Treatment Time / Cost |
|---|---|---|---|---:|---:|
| `R1` | Research (`low`) | `PASS (6/6)` | `gpt-6.1-sol @ low` · `PASS (6/6)` | `22.9s` / `25.87` | `17.0s` / `34.89` |
| `R2` | Research (`low`) | `PASS (6/6)` | `gpt-6.1-sol @ low` · `PASS (6/6)` | `25.6s` / `14.35` | `17.3s` / `24.82` |
| `R3` | Research (`low`) | `PASS (6/6)` | `gpt-6.1-sol @ low` · `PASS (6/6)` | `27.9s` / `33.77` | `20.2s` / `24.86` |
| `C1` | Coding (`medium`) | `PASS (5/5)` | `gpt-6.1-sol @ medium` · `PASS (5/5)` | `54.0s` / `73.03` | `34.7s` / `56.66` |
| `C2` | Coding (`medium`) | `PASS (7/7)` | `gpt-6.1-sol @ medium` · `PASS (7/7)` | `46.7s` / `69.22` | `30.3s` / `48.33` |
| `C3` | Coding (`medium`) | `PASS (5/5)` | `gpt-6.1-sol @ high` · `PASS (5/5)` | `43.9s` / `57.68` | `34.5s` / `55.71` |
| `T1` | Testing (`medium`) | `PASS (8/8)` | `gpt-6.1-terra @ medium` · `PASS (8/8)` | `54.6s` / `81.85` | `63.8s` / `68.30` |
| `T2` | Testing (`high`) | `PASS (4/4)` | `gpt-6.2-sol @ xhigh` · `PASS (4/4)` | `86.5s` / `156.30` | `59.3s` / `109.35` |
| `T3` | Testing (`high`) | `PASS (4/4)` | `gpt-6.1-sol @ high` · `PASS (4/4)` | `51.2s` / `109.39` | `35.9s` / `79.20` |
| `A1` | Audit (`high`) | `PASS (3/3)` | `gpt-6.2-astra @ xhigh` · `PASS (3/3)` | `46.8s` / `81.84` | `33.7s` / `53.02` |
| `A2` | Audit (`extreme`) | `FAIL (0/2)`* | `gpt-6.2-astra @ xhigh` · `FAIL (0/2)`* | `44.4s` / `55.81` | `30.5s` / `37.00` |
| `A3` | Audit (`extreme`) | `PASS (2/2)` | `gpt-6.2-astra @ xhigh` · `PASS (2/2)` | `45.7s` / `89.76` | `33.2s` / `43.61` |

*\*Honest note on `A2`: Both Control and Treatment failed the strict English-only regex identically (`11/12` vs `11/12`). Post-hoc inspection confirmed the model actually found both planted defects (`TOCTOU` + partial debit on `notifyCredit` throw) in Chinese due to local Codex language instructions. We intentionally kept the `v0.7.1` table unedited (zero retroactive goalpost moving) while updating `run-same-family.mjs` to request English output and auto-select the top probed Codex model for future runs by external users.*

### Router Optimization Impact (`v0.7.0` → `v0.7.1`, Same 12 Tasks & Graders)

Running this benchmark on `v0.7.0` exposed two real math bugs in `routing-score.ts`: unanchored single-effort cost extrapolation (`gpt-6.1-sol @ xhigh` estimating higher than `max`) and an overly high `balanced.capabilityFloors.extreme = 90` that disqualified flagship `gpt-6.2-* @ xhigh` in favor of older-gen `gpt-6.1-sol @ max` (which burned `8,820` output tokens on `A2`). Fixing both in `v0.7.1` improved the Treatment arm across every efficiency metric with zero quality regression:

| Treatment Arm Metric | `v0.7.0` (Before) | `v0.7.1` (After) | Change |
|---|---:|---:|---:|
| Pass Rate (Guardrail) | `11/12 (91.7%)` | `11/12 (91.7%)` | `0.0%` |
| Total Wall-Clock Time | `636.3s` | **`410.4s`** | **`-35.5%`** |
| Median Task Time | `38.0s` | **`33.4s`** | **`-12.1%`** |
| Total Output Tokens | `28,156` | **`24,721`** | **`-12.2%`** |
| Normalized Cost Units | `699.73` | **`635.75`** | **`-9.1%`** |
| `A2` Extreme Audit (`max` → `xhigh`) | `51.0s` / `8,820` out / `126.37` costU | **`30.5s` / `1,963` out / `37.00` costU** | **`-40.2%` time / `-70.7%` cost** |

---

## Reproduce on Your Machine

Requires Node.js 22+, `npm run build`, and an authenticated `codex` CLI:

```bash
# 1. Instant 0ms dry-run: inspect routing decisions & confirm hidden graders fail on unedited fixture
node benchmarks/run-same-family.mjs --dry-run

# 2. Run the full 12-task interleaved A/B benchmark (24 Codex executions)
node benchmarks/run-same-family.mjs --out benchmarks/results/my-run.json

# 3. Optional: run a subset of tasks or test another tier (economy / fast / quality / flagship)
node benchmarks/run-same-family.mjs --tasks R1,C1,T2,A1 --strategy economy
```
