import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { routeAutoTask } from "../src/daemon/auto-router.js";
import { CapabilityCatalog } from "../src/daemon/capability-catalog.js";
import { TelemetryLedger } from "../src/daemon/telemetry.js";
import { buildEmpiricalIndex, scoreCandidateCombination } from "../src/shared/routing-score.js";
import { createDefaultConfig, ModelCapabilityEntrySchema } from "../src/shared/schema.js";
import type { AutoRoutingStrategy, RunFeedback, RunRecord, TaskComplexity, TaskScenario } from "../src/shared/types.js";

const at = "2026-01-01T00:00:00.000Z";
const negative: RunFeedback = { rating: "negative", tags: ["too_slow", "overthinking"], submittedAt: at };

function runs(
  count: number,
  model: string,
  overrides: Partial<RunRecord> = {},
  scenario: TaskScenario = "coding",
  complexity: TaskComplexity = "medium"
): RunRecord[] {
  return Array.from({ length: count }, () => ({
    runId: "assigned-on-record",
    sessionId: "test",
    turnIndex: 1,
    status: "completed",
    prompt: "example",
    cwd: ".",
    workspaceKey: ".",
    backend: "codex",
    model,
    reasoningEffort: "high",
    permission: "workspace-write",
    enqueuedAt: at,
    startedAt: at,
    finishedAt: at,
    routingDecision: {
      triggerMode: "auto",
      source: "auto_rules",
      scenario,
      complexity,
      decisionMs: 0,
      callerOverrodeModel: false,
      callerOverrodeEffort: false,
      permissionClampedTo: "workspace-write",
      reason: "test",
      candidates: []
    },
    eventCount: 0,
    ...overrides
  }));
}

function replay(rows: RunRecord[], minSamples = 2) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-calibration-"));
  const ledger = new TelemetryLedger(dir);
  try {
    rows.forEach((row, i) => ledger.recordRunOutcome({ ...row, runId: "run-" + i }));
    const index = buildEmpiricalIndex(ledger.getSummary(), ledger.listRecent(200, { executedOnly: true }), {
      scenario: "coding", complexity: "medium", minSamples
    });
    return (model: string, strategy: AutoRoutingStrategy = "balanced", enabled = true) =>
      scoreCandidateCombination({
        backend: "codex",
        capability: ModelCapabilityEntrySchema.parse({
          model, family: "test", source: "inferred", sourceLabel: "fixture",
          scores: { coding: 90, review: 90, testing: 90, research: 90, speed: 85, costEfficiency: 85 }
        }),
        scenario: "coding", complexity: "medium", strategy, effort: "high",
        enableEmpiricalCalibration: enabled, empiricalMinSamples: minSamples,
        empiricalLookup: index.get("codex\0" + model + "\0high")
      });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

describe("task-specific routing calibration", () => {
  it("keeps other scenarios and complexities out of both the score and sample threshold", () => {
    const bad = { feedback: negative };
    const score = replay([
      ...runs(4, "a", bad, "review"), ...runs(4, "b", bad, "coding", "extreme"),
      ...runs(4, "c", bad), ...runs(4, "d", { ...bad, startedAt: undefined })
    ]);
    expect(["a", "b", "c", "d"].map(id => score(id).sampleRuns)).toEqual([0, 0, 4, 0]);
    expect(score("a").empiricalDelta).toBe(0);
    expect(score("b").empiricalDelta).toBe(0);
    expect(score("c").empiricalDelta).toBeLessThan(0);
    expect(score("d").empiricalDelta).toBe(0);
  });

  it("honors the configured sample minimum for timeouts and cache observations", () => {
    const rows = [
      ...runs(1, "timeout", { status: "timed_out" }),
      ...runs(1, "cached", { usage: { inputTokens: 400, cachedInputTokens: 400 } })
    ];
    const cold = replay(rows);
    expect([cold("timeout").empiricalDelta, cold("cached").empiricalDelta]).toEqual([0, 0]);
    const active = replay(rows, 1);
    expect(active("timeout").empiricalDelta).toBeLessThan(0);
    expect(active("cached").empiricalDelta).toBeGreaterThan(0);
  });

  it("does not let one tagged complaint outweigh dozens of completed executions", () => {
    const score = replay([
      ...runs(99, "a"), ...runs(1, "a", { feedback: negative }),
      ...runs(100, "b", { feedback: negative })
    ]);
    expect(score("a").empiricalDelta).toBeGreaterThanOrEqual(0);
    expect(score("b").empiricalDelta).toBeLessThan(-0.05);
  });

  it("uses successful run time and token volume for the selected strategy, excluding queue time", () => {
    const score = replay([
      ...runs(8, "a", { timing: { runningMs: 1000, queuedMs: 90000 }, usage: { totalTokens: 4000 } }),
      ...runs(8, "b", { timing: { runningMs: 4000 }, usage: { totalTokens: 1000 } })
    ]);
    expect(score("a", "fast").score).toBeGreaterThan(score("b", "fast").score);
    expect(score("a", "economy").score).toBeLessThan(score("b", "economy").score);
    expect(score("a", "fast").estCostUsd).toBe(score("b", "fast").estCostUsd);
  });

  it("does not turn missing measurements, quick failures or isolated outliers into an advantage", () => {
    const good = { timing: { runningMs: 5000 }, usage: { totalTokens: 3000 } };
    const tiny = { timing: { runningMs: 1 }, usage: { totalTokens: 1 } };
    const score = replay([
      ...runs(8, "reliable", good),
      ...runs(7, "outlier", good), ...runs(1, "outlier", tiny),
      ...runs(7, "missing"), ...runs(1, "missing", tiny),
      ...runs(8, "partial", { usage: { inputTokens: 5 } }),
      ...runs(8, "empty", { usage: { totalTokens: 0 } }),
      ...runs(5, "flaky", { ...tiny, status: "failed" }), ...runs(3, "flaky", tiny)
    ]);
    expect(score("flaky").score).toBeLessThan(score("reliable").score);
    expect(score("outlier").score).toEqual(score("reliable").score);
    expect(score("missing").score).toEqual(score("reliable").score);
    expect(score("partial").score).toEqual(score("reliable").score);
    expect(score("empty").score).toEqual(score("reliable").score);
  });

  it("uses a legacy profile for feedback without comparing costs across unknown difficulty", () => {
    const legacy = { profileId: "coding", routingDecision: undefined };
    const score = replay([
      ...runs(4, "a", { ...legacy, timing: { runningMs: 1 }, usage: { totalTokens: 1 } }),
      ...runs(4, "b", { timing: { runningMs: 5000 }, usage: { inputTokens: 5000, outputTokens: 200 } }),
      ...runs(4, "c", { ...legacy, feedback: negative }),
      ...runs(4, "d", { ...legacy, profileId: "review" })
    ]);
    expect(score("a").empiricalDelta).toBe(score("b").empiricalDelta);
    expect(score("c").empiricalDelta).toBeLessThan(0);
    expect(score("d").empiricalDelta).toBe(0);
  });

  it("returns the unchanged prior and diagnostics when calibration is disabled", () => {
    const score = replay(runs(10, "a", { feedback: negative }));
    expect(score("a", "balanced", false)).toEqual(replay([])("a", "balanced", false));
  });

  it("merges revised feedback and filters queue outcomes before taking a limited window", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-history-"));
    try {
      const ledger = new TelemetryLedger(dir);
      const run = runs(1, "a")[0]!;
      ledger.recordRunOutcome(run);
      ledger.recordFeedback(run, negative);
      ledger.recordFeedback(run, { rating: "positive", tags: ["accurate"], submittedAt: at });
      ledger.recordRunOutcome({
        ...run, runId: "queue", status: "cancelled", startedAt: undefined,
        finishedAt: "2026-01-02T00:00:00.000Z"
      });
      expect(ledger.listRecent(1)[0]?.runId).toBe("queue");
      expect(ledger.listRecent(1, { executedOnly: true })).toMatchObject([
        { runId: run.runId, feedback: { rating: "positive" } }
      ]);
      expect(ledger.getSummary()).toMatchObject({
        totalRuns: 2, unstartedRuns: 1, byModelEffort: [
          { totalRuns: 1, positiveFeedback: 1, negativeFeedback: 0, tooSlowCount: 0 }
        ]
      });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("honors strategy, the calibration switch and model controls in smart routing", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "routing-choice-"));
    try {
      const ledger = new TelemetryLedger(dir);
      const rows = [
        ...runs(8, "a", { timing: { runningMs: 1000 }, usage: { totalTokens: 4000 } }),
        ...runs(8, "b", { timing: { runningMs: 4000 }, usage: { totalTokens: 1000 } }),
        ...runs(8, "a", { feedback: negative }, "review")
      ];
      rows.forEach((row, i) => ledger.recordRunOutcome({ ...row, runId: "run-" + i }));
      const config = createDefaultConfig();
      const prior = { coding: 90, speed: 85, costEfficiency: 85 };
      config.routing.modelOverrides = { a: prior, b: prior };
      const route = () => routeAutoTask({
        config, catalog: new CapabilityCatalog(dir), skipRepoFacts: true,
        request: { prompt: "example", cwd: dir, taskScenario: "coding", taskComplexity: "medium" },
        getBackendProbe: () => ({
          backend: "codex", available: true, supportedPermissions: ["workspace-write"],
          models: ["a", "b"].map(slug => ({ slug, supportedReasoningEfforts: ["high"] })),
          probedAt: at
        }),
        telemetrySummary: ledger.getSummary(), telemetryRecords: ledger.listRecent(200, { executedOnly: true })
      });
      config.routing.strategy = "fast";
      expect((await route()).model).toBe("a");
      config.routing.strategy = "economy";
      expect((await route()).model).toBe("b");
      config.routing.enableEmpiricalCalibration = false;
      expect((await route()).model).toBe("a");
      config.routing.enableEmpiricalCalibration = true;
      config.routing.modelOverrides.b = { ...prior, disabledForAuto: true };
      expect((await route()).model).toBe("a");
      config.routing.modelOverrides.b = { ...prior, coding: 50 };
      expect((await route()).model).toBe("a");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
