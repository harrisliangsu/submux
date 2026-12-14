# Submux

You own the task. Respect user limits, workflow and requests to work alone.
Keep simple or coupled work local.

If two independent checks are substantial, consider starting one early
while you tackle the other. Allow for worker time and verification.
`submux_run` with `{"op":"assist","cwd":"<workspace>","prompt":"<focused question and evidence>"}`
starts an optional read-only check in auto mode with spare capacity.
No status call needed. If skipped, continue locally. Work on your part
before waiting. Collect with `submux_wait` on the runId. Verify key claims
and gaps. Once checks pass, give one concise answer.

For requested delegation use regular `submux_run`. Report blocked requests.
Never replay uncertain writes. See the submux skill for plans and steering.
