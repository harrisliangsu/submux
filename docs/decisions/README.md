# Architecture Decision Records (ADRs)

Why key architectural boundaries exist, what failed before, and historical measurements taken at the time of each decision. **Decisions are historical records, not freshly re-verified benchmarks.** Current behaviour lives in the topic docs under [docs/](../README.md); link here for rationale instead of duplicating history into current specs.

| Decision | Current Topic Doc |
|---|---|
| [single-local-daemon.md](single-local-daemon.md) — Why all hosts share one loopback `submuxd` instead of per-host child pools | [../ARCHITECTURE.md](../ARCHITECTURE.md), [../host-setup.md](../host-setup.md) |
| [orthogonal-trigger-and-routing.md](orthogonal-trigger-and-routing.md) — Why `triggerMode` and `routing.mode` were decoupled in `v0.5.0` | [../features.md](../features.md) |
| [candidate-pool-and-pareto-pruning.md](candidate-pool-and-pareto-pruning.md) — Why `v0.6.0` replaced unfiltered multi-Agent routing with 3-layer Provider Top-N + Pareto effort pruning | [../features.md](../features.md), [../supported-agents.md](../supported-agents.md) |
| [single-file-mcp-app.md](single-file-mcp-app.md) — Why the Console compiles into one self-contained HTML bundle (`dist/ui/app.html`) | [../development.md](../development.md), [../reference.md](../reference.md) |

When the *reason* behind a decision changes, update the decision record. When only current counts, defaults, or field names change, update the topic doc.
