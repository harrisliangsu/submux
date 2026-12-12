import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { CapabilityCatalog } from "../src/daemon/capability-catalog.js";
import { runRoutingReplay } from "../src/daemon/replay.js";
import { RunScheduler } from "../src/daemon/scheduler.js";
import { RunStore } from "../src/daemon/store.js";
import { TelemetryLedger } from "../src/daemon/telemetry.js";
import { buildEmpiricalIndex, computeEmpiricalDelta } from "../src/shared/routing-score.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import type { RunRecord } from "../src/shared/types.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "submux-telemetry-test-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeRunRecord(overrides: Partial<RunRecord> = {}): RunRecord {
  const now = new Date().toISOString();
  return {
    runId: "run_1",
    sessionId: "sess_1",
    turnIndex: 1,
    status: "completed",
    prompt: "TOP_SECRET_PROMPT_sk-live-999999",
    cwd: "/tmp/workspace",
    workspaceKey: "/tmp/workspace",
    profileId: "coding",
    backend: "codex",
    model: "gpt-6.2-sol",
    reasoningEffort: "high",
    permission: "workspace-write",
    enqueuedAt: now,
    startedAt: now,
    finishedAt: now,
    resultText: "TOP_SECRET_RESULT_OUTPUT",
    diffSummary: "update: secret.env",
    usage: {
      inputTokens: 1000,
      cachedInputTokens: 800,
      outputTokens: 200,
      totalTokens: 1200
    },
    timing: {
      decisionMs: 2,
      queuedMs: 100,
      firstEventMs: 300,
      runningMs: 4000,
      totalMs: 4100
    },
    activity: {
      thinkingEvents: 3,
      toolCalls: 2,
      fileChanges: 1
    },
    routingDecision: {
      triggerMode: "auto",
      routingMode: "rules",
      source: "profile",
      decisionMs: 2,
      scenario: "coding",
      callerOverrodeModel: false,
      callerOverrodeEffort: false,
      permissionClampedTo: "workspace-write",
      reason: "Profile 'coding' (codex/gpt-6.2-sol, effort=high)",
      candidates: [
        {
          profileId: "coding",
          backend: "codex",
          model: "gpt-6.2-sol",
          reasoningEffort: "high",
          selected: true,
          reason: "profile"
        }
      ]
    },
    eventCount: 5,
    ...overrides
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("TelemetryLedger", () => {
  it("persists anonymized NDJSON with 0600 mode without leaking raw prompt, resultText, or diffSummary", () => {
    const dir = makeTempDir();
    const ledger = new TelemetryLedger(dir);
    const run = makeRunRecord();

    ledger.recordRunOutcome(run);

    expect(fs.existsSync(ledger.filePath)).toBe(true);
    if (process.platform !== "win32") {
      const mode = fs.statSync(ledger.filePath).mode & 0o777;
      expect(mode).toBe(0o600);
    }

    const raw = fs.readFileSync(ledger.filePath, "utf8");
    expect(raw).not.toContain("TOP_SECRET_PROMPT");
    expect(raw).not.toContain("sk-live-999999");
    expect(raw).not.toContain("TOP_SECRET_RESULT_OUTPUT");
    expect(raw).not.toContain("secret.env");

    const summary = ledger.getSummary();
    expect(summary.totalRuns).toBe(1);
    expect(summary.completedRuns).toBe(1);
    expect(summary.successRate).toBe(1);
    expect(summary.medianRunningMs).toBe(4000);
    expect(summary.avgCacheHitRate).toBe(0.8);
    expect(summary.byModelEffort).toHaveLength(1);
    expect(summary.byModelEffort[0]?.model).toBe("gpt-6.2-sol");
    expect(summary.byModelEffort[0]?.reasoningEffort).toBe("high");
  });

  it("collapses updated feedback per runId without double-counting runs and survives store.clearFinished()", () => {
    const dir = makeTempDir();
    const store = new RunStore({ dataDir: dir });
    const ledger = new TelemetryLedger(dir);

    const r1 = makeRunRecord({
      runId: "run_a",
      sessionId: "sess_a",
      timing: { runningMs: 2000, queuedMs: 50 },
      usage: { inputTokens: 1000, cachedInputTokens: 500, totalTokens: 1200 }
    });
    const r2 = makeRunRecord({
      runId: "run_b",
      sessionId: "sess_b",
      status: "failed",
      errorCode: "INTERNAL_ERROR",
      timing: { runningMs: 6000, queuedMs: 150 },
      usage: { inputTokens: 1000, cachedInputTokens: 900, totalTokens: 1100 }
    });
    const r3 = makeRunRecord({
      runId: "run_c",
      sessionId: "sess_c",
      model: "gpt-6.2-astra",
      reasoningEffort: "max",
      timing: { runningMs: 10000, queuedMs: 20 },
      usage: { inputTokens: 2000, cachedInputTokens: 1600, totalTokens: 2500 }
    });

    store.createRun(r1);
    store.createRun(r2);
    store.createRun(r3);
    ledger.recordRunOutcome(r1);
    ledger.recordRunOutcome(r2);
    ledger.recordRunOutcome(r3);

    // Submit initial positive feedback on run_a, then revise it to negative -> latest wins.
    ledger.recordFeedback(r1, {
      rating: "positive",
      tags: ["accurate"],
      submittedAt: new Date(Date.now() + 10).toISOString()
    });
    ledger.recordFeedback(r1, {
      rating: "negative",
      tags: ["too_slow"],
      submittedAt: new Date(Date.now() + 20).toISOString()
    });
    ledger.recordFeedback(r3, {
      rating: "positive",
      tags: ["accurate"],
      submittedAt: new Date(Date.now() + 30).toISOString()
    });

    // Clear all finished runs from RunStore -> telemetry ledger MUST remain intact.
    const cleared = store.clearFinished();
    expect(cleared.removedRunIds).toHaveLength(3);
    expect(store.listRuns()).toHaveLength(0);

    const summary = ledger.getSummary();
    expect(summary.totalRuns).toBe(3);
    expect(summary.completedRuns).toBe(2);
    expect(summary.successRate).toBeCloseTo(2 / 3, 3);
    expect(summary.medianRunningMs).toBe(6000);
    expect(summary.positiveFeedback).toBe(1);
    expect(summary.negativeFeedback).toBe(1);

    const solGroup = summary.byModelEffort.find((g) => g.model === "gpt-6.2-sol")!;
    expect(solGroup.totalRuns).toBe(2);
    expect(solGroup.completedRuns).toBe(1);
    expect(solGroup.failedRuns).toBe(1);
    expect(solGroup.medianRunningMs).toBe(4000);
    expect(solGroup.medianQueuedMs).toBe(100);
    expect(solGroup.avgCacheHitRate).toBe(0.7);
    expect(solGroup.positiveFeedback).toBe(0);
    expect(solGroup.negativeFeedback).toBe(1);

    const recent = ledger.listRecent(10);
    expect(recent).toHaveLength(3);
    expect(recent.find((r) => r.runId === "run_a")?.feedback?.tags).toEqual(["too_slow"]);
  });

  it("retains queue outcomes and feedback without changing model calibration or replay", async () => {
    const dir = makeTempDir();
    const ledger = new TelemetryLedger(dir);
    const calibration = () => {
      const index = buildEmpiricalIndex(ledger.getSummary(), ledger.listRecent());
      const [entry] = index.values();
      return computeEmpiricalDelta(entry, 1, "balanced");
    };
    ledger.recordRunOutcome(makeRunRecord());
    const baseline = ledger.getSummary().byModelEffort;
    const delta = calibration();

    const cancelled = makeRunRecord({
      runId: "cancelled",
      status: "cancelled",
      startedAt: undefined,
      timing: { queuedMs: 700, totalMs: 700 },
      usage: undefined,
      activity: undefined
    });
    ledger.recordRunOutcome(cancelled);
    ledger.recordFeedback(cancelled, {
      rating: "negative",
      tags: ["too_slow"],
      submittedAt: new Date().toISOString()
    });
    ledger.recordRunOutcome({
      ...cancelled,
      runId: "interrupted",
      status: "stale",
      timing: undefined
    });

    expect(calibration()).toEqual(delta);
    expect(ledger.getSummary()).toMatchObject({
      totalRuns: 3,
      unstartedRuns: 2,
      completedRuns: 1,
      successRate: 0.3333,
      negativeFeedback: 1,
      byModelEffort: baseline
    });
    expect(ledger.listRecent()).toHaveLength(3);
    expect(ledger.listRecent().find((r) => r.runId === "cancelled")).toMatchObject({
      executionStarted: false,
      feedback: { tags: ["too_slow"] }
    });
    const replay = await runRoutingReplay({
      config: createDefaultConfig(),
      catalog: new CapabilityCatalog(dir),
      telemetrySummary: ledger.getSummary(),
      telemetryRecords: ledger.listRecent()
    });
    expect(replay.historical.negativeRuns).toBe(0);
  });

  it("excludes pre-dispatch failures even if feedback is the only surviving record", () => {
    const dir = makeTempDir();
    const ledger = new TelemetryLedger(dir);
    const config = createDefaultConfig();
    const scheduler = new RunScheduler({
      store: new RunStore({ dataDir: dir }),
      telemetry: ledger,
      config: { ...config, enabled: false },
      executor: async () => ({ resultText: "unexpected execution" })
    });
    const { run } = scheduler.enqueue({
      prompt: "example", cwd: dir, backend: "codex", profileId: "coding",
      model: "sample", reasoningEffort: "high", permission: "read-only"
    });
    config.profiles.find((p) => p.id === "coding")!.enabled = false;
    scheduler.updateConfig(config);
    expect(ledger.listRecent()[0]).toMatchObject({
      status: "failed", errorCode: "PROFILE_DISABLED", executionStarted: false
    });

    ledger.reset();
    scheduler.submitFeedback(run.runId, { rating: "negative", tags: ["wrong_model"] });
    expect(ledger.getSummary()).toMatchObject({
      totalRuns: 1, unstartedRuns: 1, negativeFeedback: 1, byModelEffort: []
    });
  });

  it("keeps historical execution samples, including 0ms runs, while excluding queued cancellations and crashes", () => {
    const ledger = new TelemetryLedger(makeTempDir());
    const records = [
      { status: "cancelled", timing: { queuedMs: 7, totalMs: 7 } },
      { status: "stale", errorCode: "STALE_AFTER_CRASH" },
      { status: "completed" },
      { status: "failed" },
      { status: "timed_out" },
      { status: "cancelled", timing: { queuedMs: 7, runningMs: 0, totalMs: 7 } },
      { status: "stale", errorCode: "STALE_AFTER_CRASH", timing: { queuedMs: 0 } }
    ];
    const lines = records.map((record, i) => JSON.stringify({
      schemaVersion: 1,
      recordedAt: new Date().toISOString(),
      kind: "run_outcome",
      runId: `old_${i}`,
      sessionId: "session",
      turnIndex: i + 1,
      backend: "codex",
      model: "sample",
      reasoningEffort: "high",
      permission: "read-only",
      ...record
    }));
    fs.writeFileSync(ledger.filePath, lines.join("\n") + "\n");
    expect(ledger.getSummary()).toMatchObject({
      totalRuns: 7,
      unstartedRuns: 2,
      byModelEffort: [{
        totalRuns: 5, completedRuns: 1, failedRuns: 2, cancelledRuns: 1, timedOutRuns: 1,
        medianRunningMs: 0, successRate: 0.2
      }]
    });
  });

  it("ignores corrupt NDJSON lines gracefully and resets cleanly", () => {
    const dir = makeTempDir();
    const ledger = new TelemetryLedger(dir);
    ledger.recordRunOutcome(makeRunRecord({ runId: "run_good" }));
    fs.appendFileSync(ledger.filePath, "{corrupt-json-line\n", "utf8");

    expect(ledger.getSummary().totalRuns).toBe(1);

    const reset = ledger.reset();
    expect(reset.clearedEntries).toBe(1);
    expect(fs.existsSync(ledger.filePath)).toBe(false);
    expect(ledger.getSummary().totalRuns).toBe(0);
  });
});
