---
name: submux
description: Delegate coding, review, research, and testing subtasks through the local submux MCP subagent router and concurrency control plane. Use for explicit delegation, independent module changes, cross-module debugging, parallel reviews and queue inspection.
---

# Delegate through submux

1. Start with `submux_status({ includeModels: false })`. For a task-specific recommendation add `cwd` and `task` with its prompt and known paths. Follow the live `enabled`, `triggerMode`, `routing` and `delegationGuide`. Respect explicit requests and the host's permission limits.
2. Reuse the host plan and step IDs. Use one `submux_run` with `runs` for independent steps in the same wave. Set each stepId, scope and permission. Keep time for verification. Give it a clear goal, relevant evidence and acceptance checks. Request read-only for reviews. Write scopes coordinate scheduling, they do not enforce a sandbox.
3. Assign each submission a unique `requestId`. Only while its record is retained, recover a lost receipt with the same `requestId` and payload. If retention is uncertain, check the outcome before resubmitting writes. Use a new ID for a follow-up on the same `sessionId`. On partial failure inspect accepted IDs and failedIndex. Wait on original IDs with `submux_wait`, even after timeout. Fetch long results one run at a time using nextResultOffset as resultOffset.
4. Inspect progress via `submux_status({ planId, includeModels: false })`. Verify results before accepting them. Surface failures and revise the plan deliberately. Only use `submux_cancel` to stop work. Use `submux_open_ui` for inspection and keep credentials out of chat.
