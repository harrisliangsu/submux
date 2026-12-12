import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CapabilityCatalog } from "../src/daemon/capability-catalog.js";
import { routeAutoTask } from "../src/daemon/auto-router.js";
import * as classifier from "../src/daemon/decision-engine.js";
import { GOLDEN_ROUTING_EVAL_CASES, runRoutingReplay } from "../src/daemon/replay.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import type { BackendProbeResult, ReplayMetricBucket } from "../src/shared/types.js";
import { getUiMessages } from "../ui/src/i18n.js";

const dirs: string[] = [];
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-replay-"));
  dirs.push(dir);
  const probe: BackendProbeResult = {
    backend: "codex",
    available: true,
    supportedPermissions: ["read-only", "workspace-write", "workspace-exec", "full-access"],
    models: ["gpt-6.2-sol", "gpt-6.2-astra", "gpt-6.1-terra", "gpt-6-luna", "codex-auto-review"]
      .map((slug) => ({
        slug,
        supportedReasoningEfforts: ["low", "medium", "high", "xhigh", "max", "ultra"]
          .filter((effort) => slug !== "gpt-6-luna" || effort !== "ultra")
      })),
    probedAt: new Date().toISOString()
  };
  return { config: createDefaultConfig(), catalog: new CapabilityCatalog(dir), probe };
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("routing replay metrics", () => {
  it("reports classification accuracy independently of assignment fit", async () => {
    const { golden } = await runRoutingReplay(fixture());
    const { cases, before, after } = golden;
    const scenario = cases.filter((c) => c.after.classifiedScenario === c.expectedScenario);
    const complexity = cases.filter((c) => c.after.classifiedComplexity === c.expectedComplexity);
    const joint = scenario.filter((c) => complexity.includes(c));
    expect(golden.totalCases).toBe(16);
    expect(cases).toHaveLength(golden.totalCases);
    expect(before.scenarioAccuracy).toBeUndefined();
    expect(before.complexityAccuracy).toBeUndefined();
    expect(before.jointClassificationAccuracy).toBeUndefined();
    expect(before.effortPermissionMatchRate).toBe(before.scenarioMatchRate);
    expect(after.effortPermissionMatchRate).toBe(after.scenarioMatchRate);
    expect(after.scenarioAccuracy).toBe(scenario.length / 16);
    expect(after.complexityAccuracy).toBe(complexity.length / 16);
    expect(after.jointClassificationAccuracy).toBe(joint.length / 16);
    expect(after.estimatedRelativeCost).toBeGreaterThan(0);
    expect(after.estimatedRelativeLatency).toBeGreaterThan(0);
  });

  it("distinguishes wrong labels on suitable assignments from correct labels on unsuitable ones", async () => {
    const input = fixture();
    input.config.defaults.reasoningEffort = "medium";
    input.probe.models = [{ slug: input.config.defaults.model, supportedReasoningEfforts: ["medium"] }];
    const classify = classifier.classifyPromptByRules;
    vi.spyOn(classifier, "classifyPromptByRules").mockImplementation((prompt) => {
      const test = GOLDEN_ROUTING_EVAL_CASES.find((c) => c.prompt === prompt)!;
      return {
        ...classify(prompt),
        scenario: test.id === "res-low-1" ? "review" : test.expectedScenario,
        complexity: test.id === "res-med-1" ? "high" : test.expectedComplexity
      };
    });

    const { golden } = await runRoutingReplay(input);
    const result = (id: string) => golden.cases.find((c) => c.id === id)!.after;
    expect(result("res-low-1")).toMatchObject({ matched: true, classifiedScenario: "review" });
    expect(result("res-med-1")).toMatchObject({ matched: true, classifiedComplexity: "high" });
    expect(result("code-high-1")).toMatchObject({
      matched: false, classifiedScenario: "coding", classifiedComplexity: "high"
    });
    expect(golden.after).toMatchObject({
      scenarioAccuracy: 15 / 16,
      complexityAccuracy: 15 / 16,
      jointClassificationAccuracy: 14 / 16,
      effortPermissionMatchRate: golden.cases.filter((c) => c.after.matched).length / 16
    });
  });

  it("labels the legacy rate as assignment fit in both languages, preferring a new explicit zero", () => {
    const legacy: ReplayMetricBucket = {
      scenarioMatchRate: 0.3125,
      overthinkingWasteRate: 1,
      underProvisionRate: 0,
      estimatedRelativeLatency: 1,
      invalidModelRate: 0
    };
    const current = { ...legacy, effortPermissionMatchRate: 0 };
    expect(getUiMessages("en").profiles.replayMatchRate(legacy, current))
      .toBe("Effort & permission fit 31.25% → 0%");
    expect(getUiMessages("zh-CN").profiles.replayMatchRate(legacy, current))
      .toBe("档位与权限满足率 31.25% → 0%");
  });

  it("keeps a blocked case in the denominator without inventing a successful route", async () => {
    const input = fixture();
    input.probe.supportedPermissions = ["workspace-write"];
    const { golden } = await runRoutingReplay(input);
    const blocked = golden.cases.filter((c) => c.after.errorCode === "PERMISSION_DENIED");
    expect(blocked.length).toBeGreaterThan(0);
    expect(blocked.length).toBeLessThan(golden.totalCases);
    expect(golden.after.unroutableCases).toBe(blocked.length);
    expect(golden.after.effortPermissionMatchRate).toBe(
      golden.cases.filter((c) => c.after.matched).length / golden.totalCases
    );
    expect(blocked.every((c) => !c.after.matched && !c.after.model)).toBe(true);
    expect(golden.after.estimatedRelativeCost).toBeUndefined();
    expect(golden.after.estimatedRelativeLatency).toBeUndefined();
    for (const metrics of [golden.before, golden.after]) {
      expect(metrics.overthinkingWasteRate).toBeUndefined();
      expect(metrics.underProvisionRate).toBeUndefined();
    }
  });

  it("replays the actual read-only ceiling even for a coding task", async () => {
    const input = fixture();
    input.probe.supportedPermissions = ["workspace-write"];
    const { historical } = await runRoutingReplay({
      ...input,
      telemetryRecords: [{
        kind: "run_outcome", schemaVersion: 1, runId: "readonly", sessionId: "session", turnIndex: 1,
        recordedAt: input.probe.probedAt, backend: "codex", model: "sample", reasoningEffort: "low",
        profileId: "coding", permission: "read-only", status: "completed",
        feedback: { rating: "negative", tags: ["too_slow"], submittedAt: input.probe.probedAt }
      }]
    });
    expect(historical).toMatchObject({ totalFeedbackRuns: 1, unroutableCases: 1, negativeRerouted: 0 });
  });

  it("does not reward read-only routes for edits", async () => {
    const input = fixture();
    input.config.defaults.permissionCeiling = "read-only";
    const { golden } = await runRoutingReplay(input);
    expect(golden.cases.filter(c => c.expectedScenario === "coding").every(c => !c.after.matched)).toBe(true);
  });

  it.each([
    ["Write a read-only review of this diff.", "read-only"],
    ["写一份代码审查报告。", "read-only"],
    ["Analyze and fix the bug.", "workspace-write"],
    ["分析并修复崩溃问题", "workspace-write"],
    ["Analyze and fix the bug. Do not modify files.", "read-only"]
  ])("routes compound request with the intended permission: %s", async (prompt, permission) => {
    const input = fixture();
    const resolved = await routeAutoTask({
      config: input.config, catalog: input.catalog, request: { prompt, cwd: "." },
      skipRepoFacts: true, getBackendProbe: () => input.probe
    });
    expect(resolved.permission).toBe(permission);
  });

  it("does not award matches for unavailable backends", async () => {
    const input = fixture();
    input.probe.available = false;
    const { golden, historical } = await runRoutingReplay({
      ...input,
      telemetryRecords: [{
        kind: "run_outcome", schemaVersion: 1, runId: "run", sessionId: "session", turnIndex: 1,
        recordedAt: input.probe.probedAt, backend: "codex", model: "sample", reasoningEffort: "low",
        permission: "read-only", status: "completed",
        feedback: { rating: "positive", tags: ["accurate"], submittedAt: input.probe.probedAt }
      }]
    });
    expect(golden.cases).toHaveLength(16);
    expect(historical).toMatchObject({ totalFeedbackRuns: 1, unroutableCases: 1, positivePreserved: 0 });
    for (const metrics of [golden.before, golden.after]) {
      expect(metrics.unroutableCases).toBe(16);
      expect(metrics.effortPermissionMatchRate).toBe(0);
      expect(metrics.scenarioMatchRate).toBe(0);
    }
  });

  it("preserves classification but does not fabricate assignments without an inventory", async () => {
    const { config, catalog } = fixture();
    const { golden } = await runRoutingReplay({ config, catalog });
    expect(golden.after.unroutableCases).toBe(16);
    expect(golden.after.scenarioAccuracy).toBeDefined();
    expect(golden.cases.every((c) => c.after.errorCode === "BACKEND_UNAVAILABLE")).toBe(true);
  });
});
