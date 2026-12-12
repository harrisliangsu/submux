import { isActiveRunStatus, type RunRecord } from "../shared/types.js";

type Evidence = Pick<RunRecord, "status" | "permission" | "writePaths" | "scopeAudit" | "resultText">;

// Derive advice from the original record before paging or dropping metadata.
// A Git observation covers the monitored window. It cannot establish authorship,
// the absence of commits, or whether the requested behavior is correct.
export function runNextAction(run: Evidence) {
  if (isActiveRunStatus(run.status)) return "wait";
  if (run.status !== "completed") return "inspect_failure";

  const audit = run.scopeAudit;
  if (audit?.unclaimedDirtyPaths.length) return "inspect_scope";
  if (audit?.auditStatus === "verified" && audit.declaredWritePaths.length) {
    return audit.modifiedPaths.length ? "verify_changes" : "inspect_missing_changes";
  }
  if (run.permission !== "read-only" || run.writePaths?.length) return "check_workspace";
  return run.resultText?.trim() ? "verify_result" : "inspect_empty_result";
}
