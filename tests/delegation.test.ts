import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  createDefaultConfig, PlanDeclarationInputSchema, PlanRecordSchema
} from "../src/shared/schema.js";
import type { DaemonSnapshot, PlanStepInput } from "../src/shared/types.js";
import { delegationGuide, planCheckpoint, recommendDelegation } from "../src/mcp/delegation.js";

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
      expect((await advise(opts)).action).not.toBe("direct");
    }
    fs.appendFileSync(path.join(cwd, "one"), "x".repeat(41000));
    expect((await advise()).action).not.toBe("direct");
    fs.writeFileSync(path.join(cwd, "one"), "x\n".repeat(501));
    expect((await advise()).action).not.toBe("direct");
  });

  it("only splits independent disjoint scopes, bounded by free slots, without dropping paths", async () => {
    const writePaths = ["one.ts", "two.ts", "three.ts"];
    const task = { prompt: "Implement a toggle", writePaths, explicit: true };
    const advise = (options = {}) => recommendDelegation(snapshot, cwd, { ...task, ...options });
    expect(await advise()).toMatchObject({ action: "single" });
    const split = await advise({ independentPaths: true });
    expect(split).toMatchObject({ action: "plan", permission: "workspace-write" });
    const plan = PlanDeclarationInputSchema.parse("plan" in split && split.plan);
    expect(plan.archetype).toBe("disjoint_writes");
    expect(plan.steps.flatMap(s => s.writePaths ?? []).sort()).toEqual([...writePaths].sort());
    expect(plan.steps[2]).toMatchObject({ executor: "host", dependsOnSteps: ["part-1", "part-2"] });
    for (const scopes of [[".", "a"], ["a", "a/b"], ["a", "../outside"], ["a", "./a"]]) {
      expect(await advise({ writePaths: scopes, independentPaths: true })).toMatchObject({ action: "single" });
    }
    expect(await advise({ independentPaths: true, permission: "workspace-exec" })).toMatchObject({ action: "single" });
    snapshot.concurrency.running = 1;
    expect(await advise({ independentPaths: true })).toMatchObject({ action: "single" });
  });

  it("offers a read-only fanout or a rolling scout without creating work", async () => {
    const fanout = await recommendDelegation(snapshot, cwd, {
      prompt, targetPaths: ["a", "b"], independentPaths: true, explicit: true, permission: "read-only"
    });
    expect(fanout).toMatchObject({ action: "plan", permission: "read-only", plan: { archetype: "fanout_readonly" } });
    const scout = await recommendDelegation(snapshot, cwd, { prompt: "Fix a deadlock in the scheduler" });
    expect(scout).toMatchObject({ action: "plan", permission: "read-only", plan: { horizon: "rolling" } });
    expect(PlanDeclarationInputSchema.parse("plan" in scout && scout.plan).steps).toHaveLength(1);
    expect(snapshot.runs).toEqual([]);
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
