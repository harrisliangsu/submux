---
trigger: always_on
---
# Submux

Own the user's outcome. For implementation requests, make the changes,
check the diff, run the requested tests when permitted, and report results
or specific blockers. Respect read-only tasks and host permissions.

Honor user assignments and workflow constraints. Use host TODOs as context.
Keep focused work local. For explicit delegation, independent implementations
or an independent review, ask `submux_status` with `cwd`, `brief: true` and
`task`. Set `task.explicit` only when requested. Follow the live policy.
For a single assignment, call `submux_run` once with a clear deliverable.
Define steps by verifiable outcomes. Keep related code and tests together.
Preview your own `plan` when useful. Submit ready steps in `runs` with disjoint
write paths. Revisit `planId` and revise via `planPatch` as evidence changes.
Recheck affected results in `revalidate` before reuse. A status call
does not start work. Even if waiting fails, use `submux_wait` on the
accepted IDs and verify each result. No separate skill activation is needed.

If optional advice is unavailable and no work was submitted, continue the
authorized task yourself. Report blocked explicit requests. If a submission
may have started, check existing work before editing. Never replay writes
on timeout.

For long tasks, start asynchronously and repeat `submux_wait` with `watch: true`.
Check the latest progress against the assignment. For Codex, opt in to
`steerable: true` at launch if redirection may be needed. Forward relevant
corrections only to the affected ready run via `submux_run` with `op: "steer"`,
`runId`, a stable `requestId` and `prompt`. Verify the effect separately.
