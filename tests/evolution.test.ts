import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pathKeys, reviewHistory } from "../src/daemon/evolution.js";
import { TelemetryLedger } from "../src/daemon/telemetry.js";
import { resolveWorkspaceKey } from "../src/daemon/workspace-lock.js";
import { recommendDelegation } from "../src/mcp/delegation.js";
import { createDefaultConfig } from "../src/shared/schema.js";
import type { DaemonSnapshot, RunRecord, TelemetryRecord } from "../src/shared/types.js";

let dir: string;
const config = () => {
  const v = createDefaultConfig();
  v.evolution = { enabled: true, intervalSeconds: 10, minBatches: 2 };
  v.routing.strategy = "economy";
  return v;
};
const now = Date.parse("2026-03-05T00:00:00Z");
const targets = ["first.ts", "second.ts"];
function sample(i: number): RunRecord {
  const end = now - (10 - i) * 3000;
  const workspaceKey = resolveWorkspaceKey(dir).workspaceKey;
  return {
    runId: "r" + i, sessionId: "s" + i, status: "completed", turnIndex: 1,
    cwd: dir, workspaceKey, permission: "workspace-write", lockMode: "shared-cooperative",
    batchId: "trial" + Math.floor(i/2), writePaths: [targets[i%2]!],
    prompt: "private task", backend: "a", model: "fixture", reasoningEffort: "medium",
    enqueuedAt: new Date(end-1400).toISOString(), startedAt: new Date(end-500).toISOString(),
    finishedAt: new Date(end).toISOString(), eventCount: 1,
    timing: { queuedMs: 900, runningMs: 500, totalMs: 1400 },
    usage: { inputTokens: 10000, outputTokens: 100, totalTokens: 10100 }
  };
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-review-"));
  for (const file of targets) fs.writeFileSync(path.join(dir,file),"x\n".repeat(120));
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(dir, { recursive: true, force: true });
});
function observations() {
  const ledger = new TelemetryLedger(dir);
  ledger.configure(config());
  const rows = [0,1,2,3].map(n => ledger.recordRunOutcome(sample(n)));
  void ledger.close();
  return rows;
}

describe("local review", () => {
  it("reviews on a timer, replays once on restart, respects host intent, and forgets immediately", async () => {
    vi.useFakeTimers({ toFake: ["Date","setInterval","clearInterval"] });
    vi.setSystemTime(now);
    const c = config();
    const ledger = new TelemetryLedger(dir);
    ledger.configure(c);
    const snapshot: DaemonSnapshot = { config:c, runs:[], sessions:[],
      concurrency:{ running:0, queued:0, maxConcurrent:2, serializeSameWorkspaceWrites:true, activeLocks:[] } };
    const task = { prompt:"Implement a toggle", permission:"workspace-write" as const, independentPaths:true,
      writePaths:targets, taskComplexity:"medium" as const };
    const suggest = (more = {}, cwd = dir) =>
      recommendDelegation({ ...snapshot, adjustments: ledger.adjustments() }, cwd, { ...task, ...more });
    const initial = await suggest();
    expect(initial).toMatchObject({ split:{ decision:"consider" } });
    for (let i = 0; i < 4; i++) ledger.recordRunOutcome(sample(i));
    expect(ledger.adjustments()).toEqual([]);
    vi.advanceTimersByTime(10001);
    expect(ledger.health().review).toMatchObject({ samples:4, batches:2, adjustments:1, inputHeavy:1 });
    expect(await suggest()).toMatchObject({ action:"single", reason:"local_history", evolution:{batches:2} });
    expect(await suggest({writePaths:targets.slice().reverse()})).toMatchObject({reason:"local_history"});
    for (const override of [{explicit:true}, {independentReview:true}, {assignment:"host"}, {assignment:"single"},
      {estimates:{directMs:100,workerMs:120,coordinationMs:0}}, {independentPaths:false}, {taskComplexity:"high"},
      {comparison:{groups:[[0],[1]],pairs:[]}}, {keepTogether:[[0,1]]}]) {
      expect((await suggest(override)).reason).not.toBe("local_history");
    }
    const other = path.join(dir,"other");
    fs.mkdirSync(other);
    for (const file of targets) fs.copyFileSync(path.join(dir,file), path.join(other,file));
    expect((await suggest({},other)).reason).not.toBe("local_history");
    ledger.recordRunOutcome({ ...sample(6), status:"failed", workspaceKey:other });
    expect((await suggest()).reason).toBe("local_history");
    expect(fs.readFileSync(ledger.filePath,"utf8")).not.toMatch(/first\.ts|second\.ts|private task|trial0/);
    const restarted = new TelemetryLedger(dir);
    restarted.configure(c);
    expect(restarted.adjustments()).toEqual(ledger.adjustments());
    await restarted.close();
    ledger.configure({...c, evolution:{...c.evolution, enabled:false}});
    expect(await suggest()).toEqual(initial);
    expect(vi.getTimerCount()).toBe(0);
    ledger.configure(c);
    ledger.recordFeedback(sample(0), { rating:"negative", tags:["low_quality"], submittedAt:new Date().toISOString() });
    expect(ledger.adjustments()).toEqual([]);
    vi.advanceTimersByTime(10001);
    expect(await suggest()).toEqual(initial);
    ledger.recordFeedback(sample(0), { rating:"positive", tags:[], submittedAt:new Date().toISOString() });
    vi.advanceTimersByTime(10001);
    expect(ledger.adjustments()).toHaveLength(1);
    await ledger.clearHistory();
    expect(ledger.adjustments()).toEqual([]);
    vi.advanceTimersByTime(10001);
    expect(ledger.health().review?.samples).toBe(0);
    await ledger.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("requires independent, recent and complete evidence, never manufacturing an acceptance signal", () => {
    const rows = observations();
    const check = (data: TelemetryRecord[]) => reviewHistory(data,{evolution:config().evolution,strategy:"economy"},now);
    expect(check(rows).adjustments).toHaveLength(1);
    expect(check(rows.slice(0,3)).adjustments).toEqual([]);
    expect(check([...rows, { ...rows[0]!, runId:"third", scopeKeys:undefined }]).adjustments).toEqual([]);
    for (const change of [{status:"timed_out"}, {status:"cancelled"}, {status:"failed"}, {status:"stale"},
      {executionStarted:false}, {turnIndex:2}, {attempt:2}, {permission:"full-access"}, {model:"different"},
      {scopeResult:"drift"}, {usage:{}}, {sessionId:"s1"}, {recordedAt:"2025-01-01"},
      {feedback:{rating:"negative",tags:[]}}, {kind:"run_feedback"}, {scopeKeys:rows[1]!.scopeKeys}]) {
      expect(check([{...rows[0]!, ...change} as TelemetryRecord,...rows.slice(1)]).adjustments).toEqual([]);
    }
    for (const strategy of ["balanced","fast","quality","flagship"] as const) {
      expect(reviewHistory(rows,{evolution:config().evolution,strategy},now).adjustments).toEqual([]);
    }
  });

  it("withdraws after a comparable single run consumes more, retains on improvement and ignores another scope", () => {
    const rows = observations();
    const single = { ...rows[0]!, runId:"extra", sessionId:"extra", recordedAt:new Date(now).toISOString(),
      scopeKeys:pathKeys(resolveWorkspaceKey(dir).workspaceKey,targets), batchKey:undefined };
    const check = (row: TelemetryRecord) => reviewHistory([...rows,row],{evolution:config().evolution,strategy:"economy"},now);
    expect(check(single).review).toMatchObject({followups:1, reverted:0, adjustments:1});
    const costly = { ...single, usage:{ totalTokens:20200 } };
    expect(check(costly).review).toMatchObject({followups:1, reverted:1, adjustments:0});
    expect(check({...costly,scopeKeys:["other"]}).review).toMatchObject({followups:0, adjustments:1});
  });

  it("detects repeated serialized queues but does not conflate parallel elapsed time and worker sums", () => {
    const rows = observations().map(row => ({...row,timing:{queuedMs:2000,runningMs:500,totalMs:2500}}));
    const policy = { evolution:config().evolution, strategy:"balanced" as const };
    expect(reviewHistory(rows,policy,now).adjustments[0]?.reason).toBe("queue_heavy");
    rows[1]!.recordedAt = rows[0]!.recordedAt;
    expect(reviewHistory(rows,policy,now).adjustments).toEqual([]);
  });
});
