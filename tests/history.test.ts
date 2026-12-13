import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { indexHistory } from "../src/daemon/history-worker.js";
import { TelemetryLedger } from "../src/daemon/telemetry.js";
import { batchSpan, distribution, elapsed } from "../src/shared/performance.js";
import { createDefaultConfig, PlanRecordSchema, SubmuxConfigSchema, SyncPlanRequestSchema } from "../src/shared/schema.js";
import { summarizeModelExecutions } from "../src/shared/routing-score.js";
import type { RunRecord } from "../src/shared/types.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-history-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, force: true }); });

function run(n: number): RunRecord {
  const start = new Date(1710000000000 + n * 400).toISOString();
  return {
    cwd: dir, workspaceKey: dir, prompt: "hidden-prompt", resultText: "hidden-output",
    runId: "r" + n, sessionId: "s" + n, batchId: "private-batch", turnIndex: 1, status: "completed",
    enqueuedAt: start, startedAt: start, finishedAt: new Date(Date.parse(start) + 1000).toISOString(),
    backend: "codex", model: "fixture-" + n%3, reasoningEffort: "low", permission: "workspace-write",
    timing: { admissionMs: 40, decisionMs: 20, queuedMs: 100, runningMs: 900, processStartMs: null,
      firstEventMs: n, totalMs: 1000 }, eventCount: 1,
    usage: { inputTokens: 1032, cachedInputTokens: n, totalTokens: 1068 }
  };
}

describe("local performance", () => {
  it("counts nested clocks once, handles partial legacy data and measures overlapping batch spans", () => {
    const ledger = new TelemetryLedger(dir);
    const rows = [ledger.recordRunOutcome(run(0)), ledger.recordRunOutcome(run(1)),
      ledger.recordRunOutcome({ ...run(2), batchId: undefined, timing: { totalMs: 2000 } })];
    expect(distribution(rows, "duration")).toEqual({ samples: 2, p50: 1040, p95: 1040 });
    expect(distribution(rows, "firstEventMs")).toEqual({ samples: 2, p50: 0, p95: 1 });
    expect(elapsed(rows[0]?.timing, "processStartMs")).toBeUndefined();
    expect(distribution(rows, "totalMs")).toEqual({ samples: 3, p50: 1000, p95: 2000 });
    expect(batchSpan(rows, rows[0]!)).toBe(1400);
    expect(batchSpan(rows, rows[2]!)).toBeUndefined();
    expect(batchSpan([{ ...rows[0]!, timing: undefined }, rows[1]!], rows[0]!)).toBeUndefined();
  });

  it("keeps an incremental summary and does not read files on status, routing or feedback", () => {
    const ledger = new TelemetryLedger(dir);
    ledger.getSummary();
    const read = vi.spyOn(ledger, "readAllEntries");
    for (let i = 0; i < 620; i++) {
      const r = run(i);
      ledger.recordRunOutcome(i < 540 ? r : { ...r, status: "cancelled", startedAt: undefined });
    }
    for (const rating of ["negative","positive"] as const) {
      ledger.recordFeedback(run(3), { rating, submittedAt: new Date().toISOString(), tags: ["fast"] });
    }
    const list = ledger.listRecent(500, { executedOnly: true });
    expect(list[0]?.runId).toBe("r539");
    expect(list.at(-1)?.runId).toBe("r40");
    expect(ledger.getSummary()).toMatchObject({ totalRuns: 620, completedRuns: 540,
      unstartedRuns: 80, positiveFeedback: 1, negativeFeedback: 0 });
    expect(read).not.toHaveBeenCalled();
    const replay = new TelemetryLedger(dir);
    expect(replay.getSummary()).toEqual(ledger.getSummary());
    const all = replay.readAllEntries().filter(r => r.kind === "run_outcome");
    all[3]!.feedback = replay.readAllEntries().at(-1)!.feedback;
    expect(ledger.getSummary().byModelEffort).toEqual(
      summarizeModelExecutions(all).groups.map(g => g.stats).sort((a,b) => a.model.localeCompare(b.model))
    );
  });

  it("upgrades legacy settings without enabling learning or storing per-file fingerprints", () => {
    const cfg = createDefaultConfig();
    const config = SubmuxConfigSchema.parse({ ...cfg, evolution: undefined });
    expect(config.evolution).toEqual({ enabled: false, minBatches: 2, intervalSeconds: 86400 });
    for (const intervalSeconds of [10, 60, 455, 86400, 604800]) {
      expect(SubmuxConfigSchema.parse({ ...cfg, evolution: { intervalSeconds } }).evolution.intervalSeconds).toBe(intervalSeconds);
    }
    const ledger = new TelemetryLedger(dir);
    ledger.configure(config);
    ledger.recordRunOutcome({ ...run(1), writePaths: ["private-file"], lockMode: "shared-cooperative" });
    expect(ledger.listRecent()[0]?.scopeKeys).toBeUndefined();
    expect(ledger.health().review).toBeUndefined();
    expect(fs.readFileSync(ledger.filePath, "utf8")).not.toMatch(/private-|hidden-/);
  });
});

describe("journal and asynchronous SQLite import", () => {
  it("replays only committed verdicts and never promotes a stale acceptance on opt-in or retry", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const cfg = createDefaultConfig();
    const ledger = new TelemetryLedger(dir);
    const updatedAt = new Date().toISOString();
    const step = { stepId:"edit", title:"private-step", runIds:["r1"], latestRunId:"r1", updatedAt };
    const plan = PlanRecordSchema.parse({ planId:"private-id", title:"private-title", createdAt:updatedAt, updatedAt,
      steps:[{ ...step, status:"accepted" }] });
    const req = SyncPlanRequestSchema.parse({ planPatch:{updateSteps:[{stepId:"edit",status:"accepted"}]} });
    ledger.recordRunOutcome(run(1));
    ledger.recordPlan(plan, req);
    expect(ledger.listRecent()[0]?.planVerdict).toBeUndefined();
    cfg.evolution.enabled = true;
    ledger.configure(cfg, () => [plan]);
    ledger.recordPlan(plan);
    expect(ledger.listRecent()[0]?.planVerdict).toBeUndefined();
    const summary = ledger.getSummary();
    ledger.recordPlan(plan, req);
    expect(ledger.getSummary()).toBe(summary);
    ledger.recordFeedback(run(1), { rating:"negative", tags:[], submittedAt:updatedAt });
    expect(await indexHistory(ledger.filePath)).toBe(3);
    cfg.evolution.planFeedback = false;
    ledger.configure(cfg);
    const retry = PlanRecordSchema.parse({ ...plan, revision:2, steps:[
      { ...step, status:"running", runIds:["r1","r2"], latestRunId:"r2" }
    ] });
    ledger.recordPlan(retry);
    expect(ledger.listRecent()[0]?.planVerdict?.status).toBe("accepted");
    const replay = new TelemetryLedger(dir);
    cfg.evolution.planFeedback = true;
    replay.configure(cfg, () => [retry]);
    expect(replay.listRecent()[0]).toMatchObject({ planVerdict:{status:"withdrawn",revision:2},
      feedback:{rating:"negative"} });
    replay.recordPlan(retry);
    expect(await indexHistory(ledger.filePath)).toBe(4);
    const db = new DatabaseSync(path.join(dir, "history.sqlite"), { readOnly:true });
    try {
      expect(db.prepare("SELECT run_id, verdict, latest_rating FROM outcomes JOIN plan_verdicts USING(run_id)").all())
        .toEqual([{run_id:"r1",verdict:"withdrawn",latest_rating:"negative"}]);
    } finally { db.close(); }
    expect(fs.readFileSync(ledger.filePath,"utf8")).not.toMatch(/private-|hidden-/);
    await ledger.close();
    await replay.close();
  });

  it("commits checkpoints with rows, resumes after a torn line, and rebuilds a replaced journal", async () => {
    const { DatabaseSync } = await import("node:sqlite");
    const ledger = new TelemetryLedger(dir);
    ledger.recordRunOutcome(run(1));
    ledger.recordFeedback(run(1), { rating: "negative", tags: [], note: "hidden-note", submittedAt: "2026-01-01" });
    const event = fs.readFileSync(ledger.filePath, "utf8");
    fs.appendFileSync(ledger.filePath, event + "{broken}\n" + event.slice(0, 50));
    expect(await indexHistory(ledger.filePath)).toBe(2);
    fs.appendFileSync(ledger.filePath, event.slice(50));
    ledger.recordFeedback(run(1), { rating: "positive", tags: [], submittedAt: "2026-02-02" });
    expect(await indexHistory(ledger.filePath)).toBe(3);
    expect(await indexHistory(ledger.filePath)).toBe(3);
    const sqlite = path.join(dir, "history.sqlite");
    if (process.platform !== "win32") expect(fs.statSync(sqlite).mode & 0o777).toBe(0o600);
    const db = new DatabaseSync(sqlite, { readOnly: true });
    try {
      expect(db.prepare("SELECT run_id, latest_rating, admission_ms FROM outcomes").all())
        .toEqual([{run_id:"r1",latest_rating:"positive",admission_ms:40}]);
      expect(db.prepare("SELECT bytes FROM cursor").get()?.bytes).toBe(fs.statSync(ledger.filePath).size);
    } finally { db.close(); }
    expect(fs.readFileSync(sqlite).toString()).not.toMatch(/hidden-|private-/);
    fs.writeFileSync(ledger.filePath, "");
    ledger.recordRunOutcome(run(2));
    expect(await indexHistory(ledger.filePath)).toBe(1);
  });

  it("drains the built worker before reset and shutdown without resurrecting history", async () => {
    // Production runs compiled ESM workers. Run the same entry point, including on Windows.
    const module = pathToFileURL(path.resolve("dist/daemon/telemetry.js")).href;
    const { TelemetryLedger: Built } = await import(module) as typeof import("../src/daemon/telemetry.js");
    const ledger = new Built(dir, { background: true });
    const append = vi.spyOn(fs, "appendFileSync");
    for (let i = 0; i < 20; i++) ledger.recordRunOutcome(run(i));
    expect(ledger.getSummary().totalRuns).toBe(20);
    expect(append).not.toHaveBeenCalled();
    expect(await ledger.clearHistory()).toEqual({ clearedEntries: 20 });
    expect(ledger.getSummary().totalRuns).toBe(0);
    expect(fs.existsSync(path.join(dir, "history.sqlite"))).toBe(false);
    ledger.recordRunOutcome(run(21));
    await ledger.close();
    expect(ledger.health()).toMatchObject({ index: "ready", indexedEvents: 1, pendingEvents: 0, writeErrors: 0 });
    expect(new TelemetryLedger(dir).listRecent().map(r => r.runId)).toEqual(["r21"]);
  });

  it("preserves status and durable journal on SQLite failure, then catches up on restart", async () => {
    const sqlite = path.join(dir, "history.sqlite");
    const module = pathToFileURL(path.resolve("dist/daemon/telemetry.js")).href;
    const { TelemetryLedger: Built } = await import(module) as typeof import("../src/daemon/telemetry.js");
    const first = new Built(dir, { background: true });
    fs.mkdirSync(sqlite);
    first.recordRunOutcome(run(1));
    await first.close();
    expect(first.health().index).toBe("unavailable");
    expect(first.getSummary().totalRuns).toBe(1);
    fs.rmdirSync(sqlite);
    const second = new Built(dir, { background: true });
    expect(second.getSummary().totalRuns).toBe(1);
    await second.close();
    expect(second.health()).toMatchObject({ index: "ready", indexedEvents: 1 });
  });
});
