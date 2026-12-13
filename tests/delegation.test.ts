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
  it("applies fresh matched observations without storing them or widening the declared scope", async () => {
    const writePaths = ["a.ts", "b.ts"];
    for (const name of [...writePaths, "extra.ts"]) fs.writeFileSync(path.join(cwd, name), "export {};");
    const comparison = { groups: [[0], [1]], pairs: ["a","b"].map(id => ({
      id, direct: { accepted: true, wallMs: 300 }, delegated: { accepted: true, wallMs: 150 }
    })) };
    snapshot.config.routing.strategy = "fast";
    const task = { prompt: "Implement a toggle", permission: "workspace-write" as const, independentPaths: true, writePaths };
    const before = await recommendDelegation(snapshot, cwd, task);
    expect(before.reason).toBe("small_scope");
    expect(await recommendDelegation(snapshot, cwd, { ...task, comparison }))
      .toMatchObject({ split: { groups: comparison.groups }, comparison: { prefer: "delegated" } });
    expect(await recommendDelegation(snapshot, cwd, task)).toEqual(before);
    for (const more of [{ independentPaths: false }, { targetPaths: ["extra.ts"] },
      { writePaths: ["a.ts", "missing.ts"] }, { writePaths: ["a.ts", "auth.ts"] },
      { keepTogether: [[0,1]] }, { explicit: true }, { assignment: "single" as const }]) {
      expect(await recommendDelegation(snapshot, cwd, { ...task, comparison, ...more }))
        .toEqual(await recommendDelegation(snapshot, cwd, { ...task, ...more }));
    }
    snapshot.config.defaults.permissionCeiling = "read-only";
    expect(await recommendDelegation(snapshot, cwd, { ...task, comparison })).toEqual(before);
    expect(snapshot.runs).toEqual([]);
  });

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

  it("compares the whole handoff with local work only on comparable host estimates", async () => {
    const task = { prompt: "Update the function", taskComplexity: "medium" as const };
    const decide = (coordinationMs: number, fields = {}) => recommendDelegation(snapshot, cwd, {
      ...task, estimates: { directMs: 100, workerMs: 60, coordinationMs }, ...fields
    });
    expect(await decide(55)).toMatchObject({
      action: "direct", reason: "handoff_cost", estimate: { delegatedMs: 115, savingMs: -15 }
    });
    expect(await decide(40)).toMatchObject({ reason: "handoff_cost", estimate: { savingMs: 0 } });
    expect(await decide(30)).toMatchObject({ action: "single", estimate: { delegatedMs: 90, savingMs: 10 } });
    expect(await recommendDelegation(snapshot, cwd, task)).not.toHaveProperty("estimate");
    expect(await decide(50, { assignment: "single" })).toMatchObject({ action: "single" });
    expect(await decide(50, { explicit: true })).toMatchObject({ action: "single" });
    expect(await decide(50, { independentReview: true })).toMatchObject({ action: "single", permission: "read-only" });
    expect(await decide(0, { assignment: "host" })).toEqual({ action: "direct", reason: "host_only" });
    snapshot.config.triggerMode = "explicit";
    expect(await decide(0)).toEqual({ action: "direct", reason: "explicit_required" });
    snapshot.config.enabled = false;
    expect(await decide(0, { explicit: true })).toEqual({ action: "direct", reason: "disabled" });
  });

  it("keeps host boundaries through implementation and testing without guessing independence", async () => {
    const writePaths = ["a.ts", "b.ts", "a.test.ts", "b.test.ts"];
    const task = { prompt: "Investigate the behavior, implement changes and run tests", writePaths };
    for (const name of writePaths) fs.writeFileSync(path.join(cwd, name), "export {};\n");
    const ask = (extras = {}) => recommendDelegation(snapshot, cwd, { ...task, ...extras });
    expect(await ask()).toMatchObject({ split: { decision: "clarify" } });
    expect(await ask({ independentPaths: true })).toMatchObject({
      reason: "host_planning", split: { decision: "consider", groups: [[0, 2], [1, 3]] }
    });
    expect(await ask({ independentPaths: true, permission: "workspace-exec" })).toMatchObject({
      split: { decision: "keep", reason: "permission_scope" }
    });
    expect(await ask({ independentPaths: true, assignment: "single" })).toMatchObject({ action: "single" });
    expect(snapshot.runs).toEqual([]);
  });

  it("uses the small outcome shortcut only on complete low-risk scopes", async () => {
    const writePaths = ["a.ts", "a.test.ts", "b.ts", "b.test.ts"];
    const task = { prompt: "Update the exports", writePaths, independentPaths: true };
    const ask = (changes = {}) => recommendDelegation(snapshot, cwd, { ...task, ...changes });
    for (const name of writePaths) fs.writeFileSync(path.join(cwd, name), "x\n".repeat(50));
    expect(await ask()).toMatchObject({ reason: "small_outcomes", lines: 200 });
    for (const override of [{ taskComplexity: "high" }, { explicit: true }, { independentReview: true },
      { targetPaths: ["extra"] }, { writePaths: [...writePaths, "new.ts"] }]) {
      expect((await ask(override)).reason).not.toBe("small_outcomes");
    }
    fs.appendFileSync(path.join(cwd, "a.ts"), "y\n");
    expect((await ask()).reason).not.toBe("small_outcomes");
    fs.writeFileSync(path.join(cwd, "a.ts"), "x".repeat(42000));
    expect((await ask()).reason).not.toBe("small_outcomes");
    fs.rmSync(path.join(cwd, "a.ts"));
    expect((await ask()).reason).not.toBe("small_outcomes");
  });

  it("merges related paths transitively and preserves original indices without echoing names", async () => {
    const targetPaths = ["a.ts", "./a.ts", "b.ts", "c.ts", "d.ts"];
    const task = { prompt, permission: "read-only" as const, independentPaths: true, explicit: true, targetPaths };
    const ask = (keepTogether: number[][]) => recommendDelegation(snapshot, cwd, { ...task, keepTogether });
    const advice = await ask([[1, 2], [2, 3]]);
    expect(advice).toMatchObject({ split: { field: "targetPaths", groups: [[0, 1, 2, 3], [4]] } });
    expect(JSON.stringify(advice)).not.toContain("b.ts");
    expect(await ask([[0, 5]])).toMatchObject({ split: { decision: "clarify", reason: "unknown_path_index" } });
    expect(await recommendDelegation(snapshot, cwd, { ...task, keepTogether: [[0, 1]], independentPaths: false }))
      .toMatchObject({ split: { reason: "independence_unknown" } });
    const sensitive = await recommendDelegation(snapshot, cwd, {
      ...task, targetPaths: ["auth.ts", "b.ts", "c.ts"], keepTogether: [[0, 1]]
    });
    expect(sensitive).toMatchObject({ split: { decision: "clarify" } });
    expect(JSON.stringify(sensitive)).not.toContain("auth.ts");
  });

  it("uses matching test directories only when they disambiguate one owner", async () => {
    const ask = (writePaths: string[], keepTogether?: number[][]) => recommendDelegation(snapshot, cwd, {
      prompt: "Change the implementations", writePaths, independentPaths: true, explicit: true, keepTogether
    });
    const files = ["src/a/index.ts", "src/b/index.ts", "tests/b/index.test.ts", "src/a/__tests__/index.spec.ts"];
    expect(await ask(files)).toMatchObject({ split: { groups: [[0, 3], [1, 2]] } });
    expect(await ask(["index.ts", "lib/index.ts", "index.test.ts"])).toMatchObject({
      split: { decision: "clarify", reason: "ambiguous_test_owner" }
    });
    expect(await ask(["src/a.ts", "src/b.ts", "tests", "tests/a.test.ts"])).toMatchObject({
      split: { groups: [[0, 2, 3], [1]] }
    });
    expect(await ask(["src/a.ts", "src/b.ts", "tests", "tests/a.test.ts", "tests/b.test.ts"]))
      .toMatchObject({ split: { decision: "keep", reason: "coupled_scope" } });
    const ambiguous = ["src/a/index.ts", "src/a/index.js", "src/b/other.ts", "tests/a/index.test.ts"];
    expect(await ask(ambiguous)).toMatchObject({ split: { decision: "clarify" } });
    expect(await ask(ambiguous, [[0, 3]])).toMatchObject({ split: { groups: [[0, 3], [1], [2]] } });
    expect(await ask(["impl", "impl/a.ts", "b.ts", "c.ts"], [[1, 2]])).toMatchObject({
      split: { groups: [[0, 1, 2], [3]] }
    });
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
