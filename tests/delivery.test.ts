import { describe, expect, it } from "vitest";
import { runNextAction } from "../src/mcp/delivery.js";
import { RunScopeAuditSchema } from "../src/shared/schema.js";

describe("delivery evidence", () => {
  const write = { permission: "workspace-write" as const, writePaths: ["src"], status: "completed" as const };
  const read = { permission: "read-only", status: "completed" } as const;
  const audit = RunScopeAuditSchema.parse({
    auditStatus: "verified", declaredWritePaths: ["src"], clean: true,
    lockMode: "shared-cooperative", enforcement: "cooperative-prompt", auditedAt: "now"
  });

  it("uses run state ahead of even a plausible answer", () => {
    for (const status of ["queued", "running"] as const) {
      expect(runNextAction({ ...read, status, resultText: "finished" })).toBe("wait");
    }
    for (const status of ["failed", "timed_out", "stale", "cancelled"] as const) {
      expect(runNextAction({ ...read, status, resultText: "done" })).toBe("inspect_failure");
    }
  });

  it("distinguishes an empty observation from missing evidence", () => {
    expect(runNextAction({ ...read, resultText: "  " })).toBe("inspect_empty_result");
    expect(runNextAction({ ...read, resultText: "answer" })).toBe("verify_result");
    expect(runNextAction(write)).toBe("check_workspace");
    expect(runNextAction({ ...write, scopeAudit: { ...audit, auditStatus: "unverified" } })).toBe("check_workspace");
    expect(runNextAction({ ...write, scopeAudit: audit, resultText: "done" })).toBe("inspect_missing_changes");
    const changed = { ...audit, modifiedPaths: ["src/main.ts"] };
    expect(runNextAction({ ...write, scopeAudit: changed })).toBe("verify_changes");
    expect(runNextAction({
      ...write, scopeAudit: { ...changed, clean: false, unclaimedDirtyPaths: ["other.ts"] }
    })).toBe("inspect_scope");
  });
});
