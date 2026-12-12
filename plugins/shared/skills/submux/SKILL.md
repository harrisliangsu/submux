---
name: submux
description: Use submux for requested delegation, independent parallel assignments, second opinions or queue inspection through its local MCP tools.
---

# Delegate through submux

1. Ask `submux_status` with `brief: true`, `cwd` and `task` for live policy and a recommendation. Set `task.explicit` only for user-requested delegation. Advice starts no work. Respect host permissions, `enabled` and `triggerMode`. If optional advice fails before submission, continue locally within scope. Report blocked explicit requests.
2. Reuse the host plan. Submit independent steps together via `submux_run` with `runs`, step IDs, clear goals and acceptance checks. Request read-only for reviews. Declare disjoint write paths for edits. They coordinate scheduling and cannot enforce isolation.
3. Assign a unique `requestId` per submission. Recover a lost receipt with the same ID and identical payload only while its record is retained. On a wait error keep the original run ID. On partial submission inspect accepted IDs and failedIndex. Never replay uncertain writes. Wait on original IDs with `submux_wait`. Only `submux_cancel` stops work. Page long results one run at a time via nextResultOffset.
4. Follow each run's `nextAction` and use `submux_status` with planId for checkpoints. Inspect failures, missing changes and unclaimed paths before proceeding. Verify actual outputs, combined diff and required tests before accepting. Report what changed and any gaps. Keep credentials out of chat.
