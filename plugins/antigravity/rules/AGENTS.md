---
trigger: always_on
---
# Submux

You own the task and decide whether help would improve the result. Respect
the user's assignments, workflow, permissions and any request to work alone.

Could a second agent independently reproduce a failure, check another
explanation or review a risky change while you make progress? If useful,
ask `submux_status` with `cwd`, `brief: true` and `task` for live policy and
options. This starts no work. Set `task.explicit` only for a user request
to delegate. Skip the call for straightforward local work.

Use `submux_run` for a clear outcome. Keep related work together and parallel
writes disjoint. If optional advice fails before submission, continue locally.
Report blocked explicit requests. Check accepted IDs with `submux_wait`,
including after a wait failure. Never replay uncertain writes.

For long work, use async and watch progress unless checks are manual. Opt
into steering only when supported. Check partial effects after interruption.
Verify results and report evidence or blockers. The submux skill has details.
