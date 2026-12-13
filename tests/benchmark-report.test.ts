import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = "../benchmarks/";
const { normalize, historical } = await import(root + "lib/evidence.mjs");
const { compare, report } = await import(root + "lib/report.mjs");
const { COMPOSITE_TASKS, createCompositeWorkspace } = await import(root + "fixtures/order-engine-builder.mjs");
const read = (file: string) => JSON.parse(fs.readFileSync("benchmarks/results/" + file, "utf8"));
const sample = () => read("composite-api-v2.json");

describe("paired evaluation", () => {
  it("counts repeated tasks once and excludes incomplete usage from the task comparison", async () => {
    const { byTask } = await import(root + "lib/paired.mjs");
    const rows = read("same-family-v0.7.2.json").tasks;
    const expected = {
      pairs: 36, tasks: 12, passed: { wins: 1, ties: 10, losses: 1 },
      wallMs: { wins: 10, losses: 2, twoSidedP: 0.03857421875 },
      outputTokens: { wins: 11, excluded: 1 }, normCost: { wins: 7, losses: 4, excluded: 1 }
    };
    expect(byTask(rows)).toMatchObject(expected);
    expect(byTask([...rows, ...rows])).toMatchObject({ ...expected, pairs: 72 });
  });

  it("keeps startup measurements independent of catalog completion", async () => {
    const { startupTrial } = await import(root + "lib/startup-trial.mjs");
    const result = await startupTrial(1, 50);
    expect(result.samples[0].adaptersSeen).toBe(2);
    expect(result.queueBytes.p50).toBe(result.samples[0].queueBytes);
    expect(result.queueBytes.p50).toBeGreaterThan(0);
    expect(result.queueMs.p50).toBeLessThanOrEqual(result.catalogMs.p50);
  });

  it("separates recorded capture from current replay and manual ratings", async () => {
    const { qualityTrial } = await import(root + "lib/quality-trial.mjs");
    const { recorded, replay } = await qualityTrial();
    expect(recorded).toMatchObject([
      { tasks:3, accepted:3, ratings:0, correct:0, captured:0, passed:24, runCalls:6 },
      { tasks:3, accepted:3, ratings:0, correct:3, captured:3, passed:24, runCalls:6 }
    ]);
    expect(replay).toEqual({ disabled:"unknown", unreviewed:"unknown", failed:"failed", accepted:"accepted",
      superseded:"withdrawn", events:3, runs:1 });
  });

  it("rechecks a single faulty adapter in the offline refresh comparison", async () => {
    const { refreshTrial } = await import(root + "lib/refresh-trial.mjs");
    const { arms } = await refreshTrial(false, [false, true], 1);
    expect(arms[0].probes).toBe(3);
    expect(arms[1].samples[0]).toMatchObject({ probes:["pi"], first:{pi:{available:false}},
      after:{pi:{available:true}, agy:{available:true}, codex:{available:true}} });
  });
  it("keeps a standalone probe alive during its last retry delay", () => {
    const run = spawnSync(process.execPath, ["--input-type=module", "-e",
      "import { sleepMs } from './dist/adapters/process-utils.js'; await sleepMs(5); console.log('ready')"
    ], { encoding:"utf8", timeout:5000 });
    expect(run.status).toBe(0);
    expect(run.stdout.trim()).toBe("ready");
  });

  it("recalculates local review trials without counting training launches or hiding partial grades", async () => {
    const { evolutionTrial } = await import(root + "lib/evolution-trial.mjs");
    const rows = evolutionTrial();
    expect(rows).toMatchObject([
      { label:"A-before", evaluated:2, launches:4, totalTokens:321018, testTarget:1 },
      { label:"A-after", evaluated:2, launches:2, totalTokens:154407, testTarget:2 },
      { label:"B-after", evaluated:2, launches:2, totalTokens:172262, wallMs:174135 },
      { label:"B-before", evaluated:2, launches:4, totalTokens:331855, wallMs:170684 }
    ]);
    for (const r of rows) expect(r).toMatchObject({ warmup:[2,2], behaviorPasses:16, checks:16, fourFiles:2 });
  });

  it("recomputes historical results including missing workers and host timeouts", () => {
    const results = historical(read("isolated-2026-12-12.json")).map(report);
    expect(results).toHaveLength(4);
    expect(results[0]).toMatchObject({
      n: 12, wins: 3, ties: 8, losses: 1,
      paired: {
        grade: { compared: 12, discordant: 4, bothPassed: 3, bothFailed: 5, twoSidedP: 0.625 },
        delivery: { compared: 0, unknown: 12, discordant: 0, twoSidedP: null }
      },
      left: { passed: 4, passedWithoutTimeout: 3, delivered: null, timeouts: 8, wallMs: 5947321 },
      right: { passed: 6, passedWithoutTimeout: 3, delivered: null, timeouts: 9, wallMs: 6171864 },
      observed: {
        estimatedUsd: { n: 10, left: 9.206802, right: 7.463751 },
        equalRateUnits: { n: 10, left: 4603.403, right: 4933.136 }
      },
      complete: { estimatedUsd: { n: 0, left: null, right: null } }
    });
    expect(results[3].right.checks).toEqual([31, 31]);
  });

  it("counts only comparable grades, on-time outcomes and complete joint deliveries", () => {
    const s = sample();
    const before = normalize(structuredClone(s));
    expect(report(before)).toMatchObject({
      paired: { grade: { compared: 3, losses: 2, twoSidedP: 0.5 } },
      complete: { estimatedUsd: { n: 3 } }, deliveredComplete: { estimatedUsd: { n: 1 } }
    });
    Object.assign(s.pairs[0].control, { gradeError: true });
    Object.assign(s.pairs[1].control, { timedOut: true, hostCompleted: false });
    const after = normalize(s);
    expect(report(after)).toMatchObject({
      n: 3, wins: 0, losses: 2, ties: 0, ungraded: 1,
      left: { gradeErrors: 1, graded: 2, hostSuccessWithoutPass: 0, delivered: null },
      paired: { delivery: { compared: 2, ungraded: 1, wins: 0, losses: 1, bothFailed: 1 } },
      deliveredComplete: { equalRateUnits: { n: 0, delta: null } }
    });
    expect(compare(before, after).control.paired).toMatchObject({
      grade: { compared: 2, ungraded: 1, ties: 2, twoSidedP: null },
      delivery: { compared: 2, ungraded: 1, losses: 1, twoSidedP: 1 }
    });
    const triple = report(normalize(read("delegation-granted-v0.14.0.json")));
    expect(triple.controlVsExplicit.paired.delivery.compared).toBe(2);
    expect(triple.autoVsExplicit.paired.grade.compared).toBe(2);
  });

  it("distinguishes host status, check results, timeout and budget overrun", () => {
    const s = sample();
    expect(report(normalize(s))).toMatchObject({ left: { delivered: 3 }, right: {
      passed: 1, delivered: 1, hostSuccessWithoutPass: 2, childRuns: 0, checks: [14, 31]
    } });
    Object.assign(s.pairs[0].control, { wallMs: s.config.timeoutMs + 1 });
    Object.assign(s.pairs[1].control, { hostCompleted: false });
    Object.assign(s.pairs[2].control, { hostCompleted: false, timedOut: true });
    expect(report(normalize(s))).toMatchObject({
      left: { passed: 3, passedWithoutTimeout: 2, delivered: 0 }, complete: { estimatedUsd: { n: 1 } }
    });
  });

  it("rejects inconsistent evidence and refuses to mix workloads", () => {
    const a = sample(), b = sample();
    b.buildSha256 = "c".repeat(64);
    b.pairs[0].treatment.wallMs += 20;
    b.pairs[1].control.wallMs += 10;
    expect(compare(normalize(a), normalize(b))).toMatchObject({
      treatment: { delta: { wallMs: 20 } }, control: { delta: { wallMs: 10 } }
    });
    b.pairs[1].order.reverse();
    expect(() => compare(normalize(a), normalize(b))).toThrow(/matching protocol/);
    b.pairs[1].order.reverse();
    b.config.timeoutMs++;
    expect(() => compare(normalize(a), normalize(b))).toThrow(/matching protocol/);
    b.pairs[0].control.wallMs = -1;
    expect(() => normalize(b)).toThrow();
    a.pairs.push(a.pairs[0]);
    expect(() => normalize(a)).toThrow(/Duplicate/);
  });

  it("drops unrecognized fields and free text even on re-export, and never invents a model price", () => {
    const s = sample();
    const arm = s.pairs[0].treatment;
    arm.plans = ["private text"];
    arm.hostTokens.push(10);
    expect(() => normalize(s)).toThrow();
    arm.hostTokens.pop();
    const worker = { model: "unknown", tokens: [200, 12, 7], startedMs: 20, enqueuedMs: 10,
      firstEventMs: 5, finishedMs: 100, prompt: "private text" };
    arm.delegatedRunCount = 2;
    arm.childTokens.push(worker, { ...worker, startedMs: 50, finishedMs: 110 });
    const evidence = normalize(s);
    expect(JSON.stringify(evidence)).not.toContain("private text");
    const result = report(evidence);
    expect(result.right).toMatchObject({
      unknownProcessRuns: 2, tasksWithProcess: null, tasksWithCompletedWorker: null, deliveredWithWorker: null
    });
    expect(result.pairs[0].right.phases).toMatchObject({ firstDispatchMs: 10, workerActiveMs: 90 });
    expect(result.complete).toMatchObject({ estimatedUsd: { n: 2 }, equalRateUnits: { n: 3 } });
    arm.childTokens.pop();
    expect(() => normalize(s)).toThrow(/Inconsistent/);
  });

  it("distinguishes an accepted run, worker start, and verified edits in three arms", () => {
    const s = sample();
    s.format = "submux.bench.v2";
    const row = s.pairs[1];
    s.pairs = [row];
    s.config.protocol.ids = [row.id];
    s.config.protocol.allowSubmuxTools = true;
    row.order = ["control", "treatment", "explicit"];
    row.control.hostOutcome = "answered";
    row.control.writes = { sourceFiles: 1, testFiles: 0, testsOk: true, testsPassed: 1 };
    row.treatment.hostOutcome = "empty";
    const child = { model: "unknown", tokens: null, enqueuedMs: 10, startedMs: 20,
      finishedMs: 60, firstEventMs: 1, processStartMs: null, status: "failed" };
    row.treatment.delegatedRunCount = 1;
    row.treatment.childTokens = [child];
    row.explicit = structuredClone(row.control);
    row.explicit.writes.testFiles = 1;
    row.explicit.delegatedRunCount = 1;
    row.explicit.childTokens = [{ ...child, processStartMs: 0, status: "completed", error: "private text" }];
    const data = normalize(s);
    expect(JSON.stringify(data)).not.toContain("private text");
    expect(report(data)).toMatchObject({
      left: { verifiedWrites: 0, writesChecked: 1 },
      right: { childRuns: 1, tasksWithProcess: 0, verifiedWrites: null },
      autoVsExplicit: { right: { deliveredWithWorker: 1, verifiedWrites: 1 } },
      pairs: [{ right: { delegation: { state: "no_process_observed" } },
        explicit: { delegation: { state: "worker_completed", firstProcessMs: 20 } } }]
    });
    s.config.protocol.allowSubmuxTools = false;
    expect(() => compare(data, normalize(s))).toThrow(/matching protocol/);
    row.explicit.retries = 1;
    expect(() => normalize(s)).toThrow(/three-arm/);
    row.explicit.retries = 0;
    row.order.pop();
    expect(() => normalize(s)).toThrow(/arm order/);
  });

  it("recomputes private grades and removes paths, summaries and run identifiers", () => {
    const s = sample();
    const make = (v: any) => ({
      ...v, hostTokens: undefined, childTokens: undefined, subagentRuns: [],
      hostUsage: { uncachedInputTokens: 10, cachedInputTokens: 1, outputTokens: 5 },
      grade: { passed: v.checks[0] === v.checks[1], passedCount: v.checks[0], totalCount: v.checks[1] },
      plans: [{ title: "private text" }], runId: "private text"
    });
    const input = {
      suite: "isolated-multi-module-composite", submuxVersion: s.version, buildSha256: s.buildSha256,
      config: { ...s.config, hostModel: s.config.host, subagentBackend: "codex-only" },
      summary: { treatment: { tasksPassed: 3 } },
      tasks: s.pairs.map((p: any) => ({ taskId: p.id, executionOrder: p.order,
        control: make(p.control), treatment: make(p.treatment) }))
    };
    const evidence = normalize(input);
    expect(report(evidence).right.passed).toBe(1);
    expect(JSON.stringify(evidence)).not.toContain("private text");
    expect(normalize(evidence)).toEqual(evidence);
  });
});

describe("packaged benchmark entry points", () => {
  it("distinguishes accepted, rejected and uncertain live input without starting replacement work", () => {
    const run = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "supervision", "--json"],
      { encoding: "utf8", timeout: 60000 });
    expect(run.status, run.stderr).toBe(0);
    const { cases: observed, agents } = JSON.parse(run.stdout);
    expect(agents.map((row: {backend: string}) => row.backend).sort()).toEqual(
      ["agy", "codex", "grok", "kimi", "opencode", "pi", "qoder"]);
    for (const row of agents) {
      expect(row).toMatchObject({ status: "completed", delivery: "accepted", sends: 1, followed: true,
        starts: ["grok", "qoder"].includes(row.backend) ? 2 : 1 });
    }
    expect(observed).toEqual([
      { scenario: "accepted", starts: 1, sends: 1, seen: true, delivery: "accepted", followed: true, status: "completed" },
      { scenario: "rejected", starts: 1, sends: 1, seen: true, delivery: "rejected", followed: false, status: "completed" },
      { scenario: "wrong_ack", starts: 1, sends: 1, seen: true, delivery: "uncertain", followed: false, status: "completed" },
      { scenario: "lost", starts: 1, sends: 1, seen: true, delivery: "uncertain", followed: false, status: "failed" },
      { scenario: "mismatch", starts: 0, sends: 0, seen: false, delivery: "unsupported", followed: false, status: "failed" },
      { scenario: "ordinary", starts: 1, sends: 0, seen: true, delivery: "unsupported", followed: false, status: "completed" }
    ]);
  }, 70000);

  it("replays paired feedback without starting workers or requiring a real account", () => {
    const run = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "benefit", "--json"],
      { encoding: "utf8", timeout: 20000 });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({ supported: true, total: 21, correct: 21 });
  }, 25000);

  it("evaluates the same measurements across all configured strategies", () => {
    const run = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "benefit",
      "benchmarks/fixtures/granularity-history.json", "--json"], { encoding: "utf8", timeout: 15000 });
    expect(run.status, run.stderr).toBe(0);
    const rows = JSON.parse(run.stdout);
    const example = spawnSync(process.execPath, [path.resolve("dist/cli/index.js"), "bench", "benefit",
      "--example", "--json"], { cwd: os.tmpdir(), encoding: "utf8", timeout: 15000 });
    expect(example.status, example.stderr).toBe(0);
    expect(JSON.parse(example.stdout)).toEqual(rows);
    expect(rows).toHaveLength(5);
    expect(rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ strategy: "fast", samples: 4, prefer: "neutral", reason: "tradeoff", medianSavedMs: 7070 }),
      expect.objectContaining({ strategy: "economy", prefer: "direct", medianSavedTokens: -75006.5 }),
      expect.objectContaining({ strategy: "balanced", prefer: "neutral", reason: "tradeoff" })
    ]));
  }, 20000);

  it("checks handoff and ownership with both path orders and three capacity levels", () => {
    const run = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "granularity", "--json"],
      { encoding: "utf8", timeout: 30000 });
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result).toMatchObject({ variantsPerCase: 6, total: 27, correct: 27, unstable: 0 });
    expect(result.cases.filter((row: { hints: boolean }) => !row.hints)).toHaveLength(13);
  }, 35000);

  it("replays draft and registered host steps without misusing invalid evidence", () => {
    const run = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "planning", "--json"],
      { encoding: "utf8", timeout: 20000 });
    expect(run.status, run.stderr).toBe(0);
    const result = JSON.parse(run.stdout);
    expect(result.previews).toHaveLength(10);
    expect(result.dependencies).toHaveLength(5);
    for (const row of result.previews) expect(row).toMatchObject({ paired: true, exact: true, registered: true });
    expect(result.scopes).toHaveLength(8);
    for (const row of result.scopes) expect(row.correct).toBe(true);
    for (const row of result.dependencies) {
      expect(row).toMatchObject({ correct: true, independentReady: true });
      expect(row.revalidate.includes("b")).toBe(row.state !== "accepted");
    }
  }, 30000);

  it("replays the current strategy against both measured alternatives on all three edits", () => {
    const result = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "objectives", "--json"],
      { encoding: "utf8", timeout: 15000 });
    expect(result.status, result.stderr).toBe(0);
    const { selected, current } = JSON.parse(result.stdout);
    expect(current.choices).toHaveLength(3);
    expect(current.choices[0]).toMatchObject({ workers:1, objectives:{
      timeSavedPct:23.4, tokensSavedPct:46.1, quality:"unknown", rated:0
    } });
    expect(selected).toMatchObject([
      { evaluated:3, launches:6, behaviorPasses:24, totalTokens:464005, wallMs:230391 },
      { evaluated:3, launches:3, behaviorPasses:24, totalTokens:236468, wallMs:176007 }
    ]);
  });

  it("keeps offline policy controls separate from the held-out worker measurements", () => {
    const result = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "transfer", "--json"],
      { encoding: "utf8", timeout: 15000 });
    expect(result.status, result.stderr).toBe(0);
    const { replay, observed } = JSON.parse(result.stdout);
    expect(replay).toMatchObject({ hits: 3, expected: 3, controls: 26, falsePositives: 0 });
    expect(observed).toMatchObject([
      { evaluated: 3, launches: 6, behaviorPasses: 24, totalTokens: 461392, wallMs: 175099 },
      { evaluated: 3, launches: 3, behaviorPasses: 24, totalTokens: 256625, wallMs: 200448 }
    ]);
  });

  it("executes every recommended wave and distinguishes compact write outcomes offline", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-bench-delivery-"));
    try {
      const run = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "delivery", "--json"], {
        encoding: "utf8", timeout: 90000, env: { ...process.env, HOME: dir, SUBMUX_HOME: dir }
      });
      expect(run.status, run.stderr).toBe(0);
      const result = JSON.parse(run.stdout);
      expect(result.intent).toEqual({ correct: 12, total: 12 });
      expect(result.golden.correct).toBe(result.golden.total);
      expect(result.waves).toHaveLength(8);
      for (const row of result.waves) {
        const width = Math.min(row.slots, 12);
        expect(row).toMatchObject({ width, starts: 12, batches: Math.ceil(12 / width), outcome: "completed", filesOnce: 32 });
      }
      expect(result.receipts).toHaveLength(6);
      for (const r of result.receipts) expect(r.correct).toBe(true);
      expect(fs.readdirSync(dir)).not.toContain("state.json");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 100000);

  it("preserves accepted IDs through wait errors before and after a real child starts", () => {
    const run = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "recovery", "--json"],
      { encoding: "utf8", timeout: 50000 });
    expect(run.status, run.stderr).toBe(0);
    expect(JSON.parse(run.stdout)).toMatchObject({
      attempts: 8, visibleErrors: 8, recoveredById: 8, knownProcessOutcomes: 8,
      incorrectProcessOutcomes: 0, repeatedStarts: 0, executions: 8, processes: 4
    });
  }, 55000);

  it("shows every bundled delegation arm offline, including interrupted hosts", () => {
    const output = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "delegation", "--json"], {
      encoding: "utf8", timeout: 15000
    });
    expect(output.status, output.stderr).toBe(0);
    const trials = JSON.parse(output.stdout);
    expect(trials.map((r: any) => [r.trial, r.n, !!r.config.protocol.allowSubmuxTools])).toEqual([
      ["default", 2, false], ["granted", 2, true], ["repeat", 1, true]
    ]);
    expect(trials[0].pairs[0].right.delegation.state).toBe("connected_no_call");
    expect(trials[1].pairs[0]).toMatchObject({
      right: { verifiedWrite: true, delegation: { processes: 4, completed: 4 } },
      explicit: { hostOutcome: "no_activity", delivered: false, equalRateUnits: null }
    });
    const table = spawnSync(process.execPath, ["dist/cli/index.js", "bench", "delegation"], {
      encoding: "utf8", timeout: 15000
    });
    expect(table.status, table.stderr).toBe(0);
    expect(table.stdout.match(/^(?:default|granted|repeat)\s+C[23]\s+/gm)).toHaveLength(15);
  }, 35000);

  it("previews without credentials and does not accept duplicate task IDs or missing values", () => {
    const run = (...args: string[]) => spawnSync(process.execPath, ["dist/cli/index.js", "bench",
      "run", "composite", ...args], { encoding: "utf8", timeout: 10000 });
    expect(run("--dry-run", "--tasks", "C1,C2").stdout).toContain("treatment first");
    expect(run("--dry-run", "--tasks", "C1,C1").status).not.toBe(0);
    expect(run("--out", "--dry-run").status).not.toBe(0);
  });

  it("scores named exports per file and fails keyword lists, wrong names and writes", async () => {
    const cwd = createCompositeWorkspace("inventory");
    try {
      const grade = (responseText: string) => COMPOSITE_TASKS[0].grade({ cwd, responseText });
      const wrong = "auth.mjs timingSafeEqual unsigned pricing.mjs round clamp inventory.mjs idempotent expired " +
        "ledger.mjs self-transfer reverseTransfer webhook.mjs https header case";
      for (const answer of [wrong, "", "{}"]) expect((await grade(answer)).passed).toBe(false);
      const rows = [];
      for (const file of ["auth", "pricing", "inventory", "ledger", "webhook"]) {
        const module = await import(pathToFileURL(path.join(cwd, "src", file + ".mjs")).href);
        const methods = Object.values(module).flatMap((v: any) =>
          Object.getOwnPropertyNames(v.prototype ?? {}).filter(k => k !== "constructor"));
        rows.push({ file: "src/" + file + ".mjs", exports: Object.keys(module), methods });
      }
      const correct = JSON.stringify(rows);
      expect((await grade(correct)).score).toBe("12/12");
      expect((await grade(correct.replace("signHmacHex", "wrong"))).passed).toBe(false);
      fs.writeFileSync(path.join(cwd, "extra"), "write");
      expect((await grade(correct)).passed).toBe(false);
    } finally { fs.rmSync(cwd, { recursive: true, force: true }); }
  });
});
