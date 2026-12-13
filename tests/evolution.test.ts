import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pathKeys, reviewHistory, shapeKeys } from "../src/daemon/evolution.js";
import { assessObjectives, compareScope } from "../src/daemon/objectives.js";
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
  it("keeps a daily boundary through unrelated edits, a daemon restart and a shorter custom interval", async () => {
    vi.useFakeTimers({ toFake:["Date","setInterval","clearInterval"] });
    vi.setSystemTime(now - 60_000);
    const c = config();
    c.evolution.intervalSeconds = 86400;
    const ledger = new TelemetryLedger(dir, { background:true });
    ledger.configure(c);
    const next = ledger.health().review!.nextAt;
    vi.advanceTimersByTime(60_000);
    for (let i=0; i<4; i++) ledger.recordRunOutcome(sample(i));
    ledger.configure({ ...c, ui:{locale:"en"} });
    expect(ledger.health().review?.nextAt).toBe(next);
    expect(ledger.adjustments()).toEqual([]);
    await ledger.close();
    const restarted = new TelemetryLedger(dir);
    restarted.configure(c);
    expect(restarted.adjustments()).toEqual([]);
    vi.advanceTimersByTime(86_400_000 - 60_001);
    expect(restarted.adjustments()).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(restarted.adjustments()).toHaveLength(1);
    restarted.configure(config());
    expect(Date.parse(restarted.health().review!.nextAt!)-Date.now()).toBe(10000);
    await restarted.clearHistory();
    expect(fs.existsSync(restarted.filePath + ".review")).toBe(false);
    await restarted.close();
  });

  it("learns only from distinct verified pairs with same-worker savings, leaving all candidate groups to the host", async () => {
    vi.useFakeTimers({ toFake:["Date"] });
    vi.setSystemTime(now);
    const c = config();
    const workspace = resolveWorkspaceKey(dir).workspaceKey;
    const policy = { evolution:c.evolution, strategy:c.routing.strategy };
    const names = [["a.ts","b.ts"], ["c.ts","d.ts"]];
    const fixture = observations();
    function row(i:number, paths:string[], batch:boolean): TelemetryRecord {
      return { ...fixture[0]!, runId:"run"+i, sessionId:"session"+i,
        recordedAt:new Date(now - (10-i)*3000).toISOString(),
        batchKey:batch ? "batch"+Math.floor(i/3) : undefined, shapeKeys:shapeKeys(workspace, paths, "coding", c.routing),
        scopeKeys:pathKeys(workspace, paths), scopeResult:"clean", changedScope:true };
    }
    const rows = names.flatMap((paths,i)=>[row(i*3,[paths[0]!],true), row(i*3+1,[paths[1]!],true), row(i*3+2,paths,false)]);
    const analyze = (data:TelemetryRecord[]) => reviewHistory(data,policy,now);
    const result = analyze(rows);
    expect(result.review).toMatchObject({ adjustments:1, comparisons:2, transfers:1 });
    const snap: DaemonSnapshot = { config:c, adjustments:result.adjustments, runs:[], sessions:[],
      concurrency:{running:0,queued:0,maxConcurrent:2,serializeSameWorkspaceWrites:true,activeLocks:[]} };
    const task = { prompt:"Implement", independentPaths:true, taskScenario:"coding" as const,
      taskComplexity:"medium" as const, writePaths:targets, permission:"workspace-write" as const };
    const advice = await recommendDelegation(snap, dir, task);
    expect(advice).toMatchObject({action:"single", reason:"cross_task_history",
      split:{decision:"consider",groups:[[0],[1]]}, evolution:{comparisons:2,minSavingPct:50}});
    expect(JSON.stringify(advice)).not.toMatch(/[a-f0-9]{64}/);
    expect(advice).toMatchObject({ hint: expect.stringContaining("saved time and tokens"),
      evolution: { objectives: { quality:"unknown", rated:0, workers:6, timeSavedPct:68.2, tokensSavedPct:50 } } });
    for (const override of [{explicit:true},{taskComplexity:"high" as const},{estimates:{directMs:5,workerMs:1,coordinationMs:1}},
      {taskScenario:"testing" as const},{independentReview:true},{assignment:"host" as const},{keepTogether:[[0,1]]}]) {
      expect((await recommendDelegation(snap,dir,{...task,...override})).reason).not.toBe("cross_task_history");
    }
    const other = path.join(dir,"other");
    fs.mkdirSync(other);
    for (const file of targets) fs.copyFileSync(path.join(dir,file),path.join(other,file));
    expect((await recommendDelegation(snap,other,task)).reason).toBe("host_planning");
    expect(analyze(rows.slice(0,5)).adjustments).toEqual([]);
    for (const patch of [{sessionId:"session0"},{scopeResult:"drift"},{scopeResult:"unknown"},
      {changedScope:false},{model:"other"},{feedback:{rating:"negative"}},{status:"failed"},{usage:{}},
      {usage:{totalTokens:20200}},{shapeKeys:undefined},{attempt:2}]) {
      expect(analyze([...rows.slice(0,5),{...rows[5],...patch} as TelemetryRecord]).adjustments).toEqual([]);
    }
    const quality = { ...policy, strategy:"quality" as const };
    expect(reviewHistory(rows,quality,now).review).toMatchObject({qualityHolds:1,transfers:0});
    const accepted = rows.map(r => ({...r,planVerdict:{
      status:"accepted" as const, submittedAt:r.recordedAt, revision:1
    }}));
    expect(reviewHistory(accepted,quality,now).review).toMatchObject({transfers:1,
      objectives:[{quality:"positive",rated:0,accepted:6,workers:6}]});
    expect(reviewHistory(accepted,{...quality,evolution:{...c.evolution,planFeedback:false}},now).review)
      .toMatchObject({transfers:0,qualityHolds:1});
    const manual = {rating:"positive" as const,tags:[],submittedAt:accepted[0]!.recordedAt};
    expect(reviewHistory([{...accepted[0]!,feedback:manual},...accepted.slice(1)],quality,now).review)
      .toMatchObject({transfers:1,objectives:[{rated:1,accepted:5,workers:6}]});
    expect(analyze([{...accepted[0]!,feedback:{...manual,rating:"negative"}},...accepted.slice(1)]).adjustments).toEqual([]);
    expect(analyze([{...accepted[0]!,planVerdict:{...accepted[0]!.planVerdict,status:"failed"}},
      ...accepted.slice(1)]).adjustments).toEqual([]);
    const rated = rows.map(r => ({...r, feedback:{rating:"positive" as const, tags:[], submittedAt:r.recordedAt}}));
    expect(reviewHistory(rated,quality,now).review).toMatchObject({transfers:1,
      objectives:[{quality:"positive",rated:6,workers:6}]});
    const low = rated.map((v,i) => i === 5 ? {...v, feedback:{...v.feedback,tags:["low_quality" as const]}} : v);
    expect(analyze(low).adjustments).toHaveLength(0);
    const overlaps = rows.map((v,i) => (i%3 === 2 ? {...v, timing:{totalMs:5000,runningMs:5000}} : v));
    expect(analyze(overlaps).review.comparisons).toBe(0);
    const slower = overlaps.map((v,i) => (i%3 === 2
      ? {...v, recordedAt:new Date(Date.parse(v.recordedAt) + 2500).toISOString()} : v));
    const held = reviewHistory(slower,{...policy,strategy:"balanced"},now);
    expect(held.review).toMatchObject({tradeoffs:1,transfers:0});
    const economy = analyze(slower);
    expect(await recommendDelegation({...snap,adjustments:economy.adjustments},dir,task)).toMatchObject({
      hint:expect.stringContaining("took longer"), evolution:{objectives:{ timeSavedPct:-13.6, tokensSavedPct:50 }}
    });
    const later = row(6,targets,false);
    expect(analyze([...rows,later]).review.transfers).toBe(1);
    expect(analyze([...rows,{...later,usage:{totalTokens:25000}}]).review).toMatchObject({transfers:0,withdrawn:1});
    expect(reviewHistory(rows,{...policy,evolution:{...c.evolution,crossTask:false}},now).adjustments).toEqual([]);
    expect(reviewHistory(rows,policy,now + 30*86400000).adjustments).toEqual([]);
  });
  it("weights time and tokens using the selected strategy without imputing acceptance", () => {
    const costs = (wallMs:number, totalTokens:number, rated = 0) =>
      ({ groups:{ wallMs:1000, totalTokens:10000 }, single:{ wallMs, totalTokens }, rated, workers:3 });
    const lowerVolume = [costs(1300,5000), costs(1200,7000)];
    expect(assessObjectives(lowerVolume,"economy")).toEqual({ evidence: {
      strategy:"economy", timeSavedPct:-25, tokensSavedPct:40, quality:"unknown", rated:0, workers:6
    } });
    for (const strategy of ["fast","balanced"] as const) expect(assessObjectives(lowerVolume,strategy).hold).toBe("tradeoff");
    const faster = [costs(500,12000),costs(600,11000)];
    expect(assessObjectives(faster,"fast").hold).toBeUndefined();
    expect(assessObjectives(faster,"economy").hold).toBe("tradeoff");
    expect(assessObjectives([costs(5000,9900)],"economy").hold).toBe("tradeoff");
    expect(assessObjectives([costs(980,90000)],"fast").hold).toBe("tradeoff");
    expect(assessObjectives([costs(500,8000),costs(600,8500)],"balanced").hold).toBeUndefined();
    for (const strategy of ["quality","flagship"] as const) {
      const partial = assessObjectives([costs(400,5000,2)],strategy);
      expect(partial).toMatchObject({ hold:"quality", evidence:{quality:"partial",rated:2,workers:3} });
      expect(assessObjectives([costs(400,5000,3)],strategy).hold).toBeUndefined();
      expect(assessObjectives([costs(1400,5000,3)],strategy).hold).toBe("tradeoff");
    }
    const rows = observations();
    const single = { ...rows[0]!, batchKey:undefined };
    expect(compareScope([rows.slice(0,2)],[single])?.groups.wallMs).toBe(4400);
    expect(compareScope([rows.slice(0,2)],[{...single,timing:undefined}])).toBeUndefined();
    expect(compareScope([rows.slice(0,2)],[{...single,usage:undefined}])).toBeUndefined();
    expect(compareScope([rows.slice(0,2)],[single,{...single,usage:{totalTokens:60000}}])?.single.totalTokens).toBe(60000);
  });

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
