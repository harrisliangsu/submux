# ADR 003: 3-Layer Candidate Pool Governance & Pareto Effort Pruning

- **Status**: Accepted (`v0.6.0`)
- **Current doc**: [../features.md](../features.md)

## Context (Historical `v0.5.0` Findings)

With 6 ready local CLI agents installed, `v0.5.0` exposed **93 probed models / 397 `(model, effort)` combinations** indiscriminately to Smart Routing, including superseded generations (`gpt-5.6-*`, `glm-4.5/4.6`), unranked alpha models (`opencode/*-free`), lightweight models (`flash-lite`), and extreme reasoning efforts.

In controlled `v0.5.0` live benchmarks (historical measurement on one machine):
- Lightweight `flash-lite (low)` outscored flagship models on `research/high` due to an inflated prior + maximum speed score, producing `0` tool calls and hallucinated line numbers (`0/2` accuracy).
- An uncached third-party CLI wrapper (`omp`) running an `xhigh` model narrowly edged out a native high-cache CLI (`codex`) by `0.0013` points, hitting `0%` prompt cache and timing out on 2 of 3 parallel audit runs at `600s`.
- Real Artificial Analysis leaderboard rows demonstrated strict Pareto dominance at extreme efforts (e.g., a `max` effort costing `5.9×` more and taking `4.1×` longer while scoring *lower* than `high`).

## Decision

1. Introduce a shared 3-layer Candidate Pool filter ([src/shared/candidate-pool.ts](../../src/shared/candidate-pool.ts)) used identically by `submuxd` and the Console UI:
   - Per-Agent Smart Routing switches (`routing.disabledBackends`).
   - Provider-grouped **Top-N** defaults (`topModelsPerProvider = 2`) with generation supersession penalties, unranked-model filtering (with safe fallback when no verified models exist), and manual pin/exclude overrides.
   - **Pareto & diminishing-ROI effort pruning** (`pruneInferiorEfforts = true`) driven by synced benchmark dollar cost, wall-time, and per-effort score data, plus clickable per-effort overrides in the **Agents** tab.
2. Expand routing preference into **5 quantitative Cost-Performance tiers** (`economy`, `fast`, `balanced`, `quality`, `flagship`) with complexity-coupled weights, capability floors `Q_floor`, benchmark reference budgets, nearest-effort curve anchoring, first-party CLI affinity, and immediate 1st-run timeout/cache calibration.

## Consequences

- Candidate noise dropped from `397` raw combos to `87` across 6 Agents (`-78.1%`), or `8` combos when scoped strictly to Codex (`-98.0%`).
- Users retain full manual override power at every layer (Agent, model, individual effort).
