# ADR 002: Orthogonal Trigger Mode × Routing Strategy

- **Status**: Accepted (`v0.5.0`)
- **Current doc**: [../features.md](../features.md)

## Context

Through `v0.4.1`, `triggerMode` conflated two independent axes into a single 3-way enum: `explicit | profile | auto`.

That coupling created three real UX and semantic bugs:
1. Users who wanted **explicit-only delegation** (never autonomous) *plus* **Smart Routing** (automatic model/effort selection when they *do* invoke `submux`) had no way to express it.
2. When `auto` mode was selected, static routing rule cards remained visible beneath Smart Routing, confusing users about whether rules or Smart Routing governed execution.
3. In `profile` mode, the behaviour for tasks not matching any rule was implicit rather than configurable.

## Decision

Split delegation control into two strictly orthogonal fields in `SubmuxConfig`:
- `triggerMode: "explicit" | "auto"` — **when** the host may delegate.
- `routing.mode: "rules" | "smart"` — **how** targets are selected, paired with explicit `routing.unmatchedPolicy: "smart" | "default" | "reject"` for Routing Table mode.

Legacy `triggerMode: "profile"` configurations migrate seamlessly on load (`triggerMode: "auto", routing.mode: "rules"`).

## Consequences

- Smart Routing UI hides static rules completely; Routing Table UI surfaces unmatched fallback controls (including an inline Default Target editor).
- Smart Routing enforces scenario-based least-privilege permissions independently of static rule permissions.
