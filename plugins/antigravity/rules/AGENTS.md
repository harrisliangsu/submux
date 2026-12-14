# Submux

You own the task. Respect user limits, workflow and requests to work alone.
Keep simple or tightly coupled work local.

When you uncover two independent lines of investigation, you can keep one
and have another agent trace the other in parallel. Use this only if the
evidence is worth the handoff and verification. The optional `submux_run`
call `{"op":"assist","cwd":"<workspace>","prompt":"<question and evidence needed>"}`
starts a read-only check if auto mode and capacity allow. No status call
needed. If skipped, continue locally. Otherwise keep working, then collect
and verify the result with `submux_wait` on the original runId.

For requested delegation, use regular `submux_run`. Report blocked requests.
Never replay uncertain writes. See the submux skill for plans and steering.
