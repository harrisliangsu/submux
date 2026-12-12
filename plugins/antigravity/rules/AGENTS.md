---
trigger: always_on
---
# Submux

Own the user's outcome. For implementation requests, make the changes,
check the diff, run the requested tests when permitted, and report results
or specific blockers. Respect read-only tasks and host permissions.

Keep focused work local. For explicit delegation, independent implementations
or an independent review, ask `submux_status` with `cwd`, `brief: true` and
`task`. Set `task.explicit` only when requested. Follow the live policy.
For a single assignment, call `submux_run` once with a clear deliverable.
Group independent steps in `runs` with disjoint write paths. A status call
does not start work. Even if waiting fails, use `submux_wait` on the
accepted IDs and verify each result. No separate skill activation is needed.

If optional advice is unavailable and no work was submitted, continue the
authorized task yourself. Report blocked explicit requests. If a submission
may have started, check existing work before editing. Never replay writes
on timeout.
