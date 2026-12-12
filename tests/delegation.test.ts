import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDefaultConfig, PlanRecordSchema
} from "../src/shared/schema.js";
import type { DaemonSnapshot, PlanStepInput } from "../src/shared/types.js";
import { delegationGuide, planCheckpoint, previewPlan, recommendDelegation } from "../src/mcp/delegation.js";

let cwd: string;
let snapshot: DaemonSnapshot;
beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "submux-advice-"));
  snapshot = {
    config: createDefaultConfig(), runs: [], sessions: [],
    concurrency: { running: 0, queued: 0, maxConcurrent: 2, serializeSameWorkspaceWrites: true, activeLocks: [] }
  };
});
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

describe("delegation preview", () => {
  const prompt = "Find the entry point";
  it("respects trigger policy, explicit requests, second opinions and capacity", async () => {
    const decide = (options = {}) => recommendDelegation(snapshot, cwd, { prompt, ...options });
    expect(await decide()).toMatchObject({ action: "direct" });
    expect(await decide({ explicit: true })).toMatchObject({ action: "single" });
    expect(await decide({ independentReview: true })).toMatchObject({ action: "single", permission: "read-only" });
    snapshot.config.triggerMode = "explicit";
    expect(await decide({ independentReview: true })).toMatchObject({ action: "direct", reason: "explicit_required" });
    snapshot.config.enabled = false;
    expect(await decide({ explicit: true })).toMatchObject({ action: "direct", reason: "disabled" });
    snapshot.concurrency.queued = 3;
    expect(delegationGuide(snapshot).availableSlots).toBe(0);
  });

  it("measures the actual scope and excludes unknown, sampled or sensitive targets", async () => {
    const limit = delegationGuide(snapshot).directThreshold.maxLines;
    fs.writeFileSync(path.join(cwd, "item.ts"), "x\n".repeat(limit));
    const decide = (...targetPaths: string[]) => recommendDelegation(snapshot, cwd, {
      prompt: "Implement a toggle", targetPaths
    });
    expect(await decide("item.ts")).toMatchObject({ action: "direct", lines: limit });
    expect(await decide("item.ts", "missing.ts")).toMatchObject({ action: "single" });
    expect(await decide(".")).toMatchObject({ action: "single" });
    fs.appendFileSync(path.join(cwd, "item.ts"), "x");
    expect(await decide("item.ts")).toMatchObject({ action: "single", lines: limit + 1 });
    fs.writeFileSync(path.join(cwd, "auth.ts"), "export {};");
    expect(await decide("auth.ts")).toMatchObject({ action: "single" });
    fs.writeFileSync(path.join(cwd, "bundle.ts"), "x".repeat(300000));
    expect(await decide("bundle.ts")).toMatchObject({ action: "single" });
  });

  it("keeps bounded, known reads together but preserves explicit reviews and larger assignments", async () => {
    const targetPaths = ["one", "two", "three", "four", "five"];
    for (const file of targetPaths) fs.writeFileSync(path.join(cwd, file), "sample\n".repeat(175));
    const advise = (extra = {}) => recommendDelegation(snapshot, cwd, {
      prompt: "Inspect these named files", permission: "read-only", targetPaths, independentPaths: true, ...extra
    });
    expect(await advise()).toMatchObject({ action: "direct", reason: "named_read", lines: 875 });
    for (const opts of [{ explicit: true }, { independentReview: true }, { prompt: "Audit all deadlocks" },
      { permission: "workspace-write", writePaths: targetPaths }]) {
      expect((await advise(opts)).reason).not.toBe("named_read");
    }
    fs.appendFileSync(path.join(cwd, "one"), "x".repeat(41000));
    expect((await advise()).reason).not.toBe("named_read");
    fs.writeFileSync(path.join(cwd, "one"), "x\n".repeat(501));
    expect((await advise()).reason).not.toBe("named_read");
  });

  it("does not derive assignments from file order, complexity or idle slots", async () => {
    const task = { prompt: "Implement a toggle", writePaths: ["one.ts", "two.ts", "three.ts"], explicit: true };
    for (const running of [0, 1, 2]) {
      snapshot.concurrency.running = running;
      expect(await recommendDelegation(snapshot, cwd, task)).toMatchObject({ action: "single" });
      const flat = { ...task, independentPaths: true };
      expect(await recommendDelegation(snapshot, cwd, flat)).toMatchObject({ action: "direct", reason: "host_planning" });
      expect(await recommendDelegation(snapshot, cwd, { ...flat, assignment: "single" })).toMatchObject({ action: "single" });
      expect(await recommendDelegation(snapshot, cwd, { ...flat, assignment: "host" })).toMatchObject({ reason: "host_only" });
    }
    const broad = await recommendDelegation(snapshot, cwd, { prompt: "Fix a deadlock in the scheduler" });
    expect(broad).toMatchObject({ action: "direct", reason: "host_planning" });
    expect(broad).not.toHaveProperty("plan");
    expect(await recommendDelegation(snapshot, cwd, {
      prompt, taskScenario: "testing", taskComplexity: "high", assignment: "single"
    })).toMatchObject({ action: "single", scenario: "testing", complexity: "high" });
    expect(snapshot.runs).toEqual([]);
  });

  it("keeps tests with owners, resolves aliases and declines ambiguous grouping", async () => {
    const suggest = (writePaths: string[]) => recommendDelegation(snapshot, cwd, {
      prompt: "Implement changes", writePaths, explicit: true, independentPaths: true
    });
    expect(await suggest(["x.ts", "y.ts", "tests/x.spec.ts", "y.test.ts"])).toMatchObject({
      split: { decision: "consider", field: "writePaths", groups: [[0, 2], [1, 3]] }
    });
    expect(await suggest(["a", "a/b", "c"])).toMatchObject({ split: { groups: [[0, 1], [2]] } });
    expect(await suggest(["a/x.py", "b/x.py", "test_x.py"])).toMatchObject({ split: { decision: "clarify" } });
    for (const paths of [["x.ts", "x.test.ts"], ["a", "./a"]]) {
      expect(await suggest(paths)).toMatchObject({ split: { decision: "keep" } });
    }
    for (const paths of [["a", "../b"], ["a", "auth.ts"], ["a", "."]]) {
      expect(await suggest(paths)).toMatchObject({ split: { decision: "clarify" } });
    }
  });

  it("reports shared inputs and overlapping writes while preserving unrelated candidates", () => {
    snapshot.concurrency.maxConcurrent = 4;
    const plan = { title: "Check scopes", steps: [
      { stepId: "a", title: "Change", writePaths: ["lib"] },
      { stepId: "b", title: "Change", writePaths: ["lib/x"] },
      { stepId: "c", title: "Inspect", targetPaths: ["lib/y"] },
      { stepId: "d", title: "Independent", writePaths: ["lib2"] }
    ] };
    const draft = previewPlan(snapshot, plan, undefined, cwd);
    expect(draft.dispatch.map(s => s.stepId)).toEqual(["a", "d"]);
    expect(draft.overlap?.conflicts).toEqual([
      { steps: ["a", "b"], reason: "shared_write" }, { steps: ["a", "c"], reason: "shared_input" }
    ]);
    expect(draft.stepIds).toEqual(["a", "b", "c", "d"]);
    expect(JSON.stringify(draft)).not.toContain(cwd);
  });

  it("honors user and policy constraints without rewriting the host draft", () => {
    const plan = { title: "Independent outcomes", steps: ["a", "b"].map(stepId => ({ stepId, title: stepId })) };
    const draft = structuredClone(plan);
    expect(previewPlan(snapshot, plan, { prompt, assignment: "single" })).toMatchObject({ action: "reconcile_scope", dispatch: [] });
    expect(previewPlan(snapshot, plan, { prompt, assignment: "host" })).toMatchObject({ action: "host_only", dispatch: [] });
    snapshot.config.triggerMode = "explicit";
    expect(previewPlan(snapshot, plan)).toMatchObject({ action: "explicit_required", dispatch: [] });
    expect(previewPlan(snapshot, plan, { prompt, explicit: true }).dispatch).toHaveLength(2);
    snapshot.config.enabled = false;
    expect(previewPlan(snapshot, plan, { prompt, explicit: true })).toMatchObject({ action: "disabled", dispatch: [] });
    expect(plan).toEqual(draft);
  });
});

describe("plan checkpoint", () => {
  function inspect(steps: PlanStepInput[], rolling = false) {
    const plan = PlanRecordSchema.parse({
      planId: "current", title: "Change", horizon: rolling ? "rolling" : "complete",
      createdAt: "now", updatedAt: "now", steps: steps.map(s => ({ ...s, updatedAt: "now" }))
    });
    return planCheckpoint(snapshot, plan);
  }
  const first = { stepId: "a", title: "Scout", outcomeSummary: "found entry", wave: 1 };
  const second = { stepId: "b", title: "Edit", wave: 2, dependsOnSteps: ["a"] };
  it("keeps work in order through verification, acceptance, and bounded handoff", () => {
    expect(inspect([{ ...first, status: "completed" }, second])).toMatchObject({
      action: "verify", dispatch: [], verify: [{ stepId: "a" }]
    });
    const accepted = { ...first, status: "accepted" } as const;
    expect(inspect([accepted, second])).toMatchObject({
      action: "dispatch", dispatch: [{ stepId: "b" }], handoff: [{ stepId: "a", status: "accepted" }]
    });
    expect(inspect([accepted, { ...second, executor: "host" }]).action).toBe("host");
    expect(inspect([accepted], true).action).toBe("extend_or_finish");
    expect(inspect([accepted]).action).toBe("done");
    snapshot.concurrency.queued = 2;
    expect(inspect([accepted, second])).toMatchObject({ action: "wait", dispatch: [] });
  });

  it("bounds a caller's larger plan and offers the remaining steps after acceptance", () => {
    snapshot.concurrency.maxConcurrent = 32;
    const steps = Array.from({ length: 20 }, (_, i) => ({ ...first, stepId: "s" + i }));
    const wave = inspect(steps).dispatch.map(s => s.stepId);
    expect(wave).toHaveLength(12);
    const rest = inspect(steps.map(s => wave.includes(s.stepId) ? { ...s, status: "accepted" } : s));
    expect([...wave, ...rest.dispatch.map(s => s.stepId)]).toEqual(steps.map(s => s.stepId));
    snapshot.concurrency.running = 22;
    expect(inspect(steps).dispatch).toHaveLength(10);
  });

  it("excludes invalid ancestors from handoff and keeps unrelated work available", () => {
    const obsolete = { ...first, status: "superseded" } as const;
    const stale = { ...second, status: "accepted" } as const;
    const next = { stepId: "c", title: "Use result", dependsOnSteps: ["b"], wave: 3 };
    const independent = { stepId: "d", title: "Another result", wave: 3 };
    expect(inspect([obsolete, stale, next, independent])).toMatchObject({
      action: "dispatch", dispatch: [{ stepId: "d" }], handoff: [],
      revalidate: [{ stepId: "b", unmet: ["a"] }], blocked: [{ stepId: "c", unmet: ["b"] }]
    });
    expect(inspect([obsolete, stale, { ...next, executor: "host" }])).toMatchObject({
      action: "revalidate", host: [], handoff: []
    });
    expect(inspect([obsolete, stale], true).action).toBe("revalidate");
    expect(inspect([stale, { ...first, status: "accepted", dependsOnSteps: ["b"] }]).revalidate).toHaveLength(2);
  });

  it("walks deep accepted dependencies iteratively and bounds revalidation evidence", () => {
    const chain = Array.from({ length: 4096 }, (_, i): PlanStepInput => ({
      stepId: String(i), title: "Step", status: "accepted", dependsOnSteps: i ? [String(i - 1)] : []
    })).reverse();
    expect(inspect(chain)).toMatchObject({ action: "done", revalidate: [] });
    chain.at(-1)!.status = "skipped";
    const result = inspect(chain);
    expect(result.action).toBe("revalidate");
    expect(result.revalidate).toHaveLength(32);
  });

  it("exposes failures and invalid dependencies without replaying writes", () => {
    for (const status of ["failed", "cancelled"] as const) {
      expect(inspect([{ ...first, status }, second])).toMatchObject({ action: "inspect_failure", dispatch: [] });
    }
    expect(inspect([{ ...first, status: "queued" }, second])).toMatchObject({ action: "wait", dispatch: [] });
    expect(inspect([second])).toMatchObject({ action: "revise_dependencies", blocked: [{ unmet: ["a"] }] });
    snapshot.config.enabled = false;
    expect(inspect([first])).toMatchObject({ action: "disabled", dispatch: [] });
  });
});
