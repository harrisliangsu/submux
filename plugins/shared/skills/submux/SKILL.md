---
name: submux
description: Delegate coding, review, research, and testing subtasks through the local submux MCP subagent router and concurrency control plane. Use when the user asks to delegate to Codex/subagents, run parallel read-only code review or codebase research, or inspect/manage the submux queue and profiles.
---

# Delegate through submux

1. Start with `submux_status({ includeModels: false })`. For a task-specific recommendation add `cwd` and `task` with its prompt and known paths. Follow the live `enabled`, `triggerMode`, `routing` and `delegationGuide`. Respect explicit requests and the host's permission limits.
2. Reuse the host plan and step IDs. Use `submux_run` for each independent assignment. Give it a clear goal, relevant evidence and acceptance checks. Request read-only for reviews. Write scopes coordinate scheduling, they do not enforce a sandbox.
3. Assign each submission a unique `requestId`. Only while its record is retained, recover a lost receipt with the same `requestId` and payload. If retention is uncertain, check the outcome before resubmitting writes. Use a new ID for a follow-up on the same `sessionId`. Wait with `submux_wait` on the original IDs, even after a wait timeout.
4. Inspect progress via `submux_status({ planId, includeModels: false })`. Verify results before accepting them. Surface failures and revise the plan deliberately. Only use `submux_cancel` to stop work. Use `submux_open_ui` for inspection and keep credentials out of chat.
