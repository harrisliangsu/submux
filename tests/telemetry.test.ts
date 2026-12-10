import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { RunStore } from "../src/daemon/store.js";
import { TelemetryLedger } from "../src/daemon/telemetry.js";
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
