import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

const root = "../benchmarks/lib/";
const { armOrder, arms, holdout, promptFor, repositoryStudy } = await import(root + "repository-study.mjs");
const { normalize, assertComparable } = await import(root + "evidence.mjs");
const { differenceInterval, planPairs } = await import(root + "study-statistics.mjs");
const { studyReport, formatStudy } = await import(root + "study-report.mjs");
const { cueReport, formatCues } = await import(root + "cue-report.mjs");
const { cueCondition, cueIssues } = await import(root + "repository-study.mjs");
const { stages } = await import(root + "mcp-observer.mjs");
const { patchDigest, loadPairs, writePredictions } = await import(root + "saved-pairs.mjs");
const ids = Object.keys(repositoryStudy);

function fixture(tasks = ids) {
  const sha = "0".repeat(64);
  const run = () => ({
    patchBytes: 5, patchSha256: patchDigest("patch"), resolved: true, modelPatch: "patch",
    timedOut: false, hostOutcome: "answered", hostCompleted: true, wallMs: 120,
    agentTurns: 1, hostToolCalls: 2, delegatedRunCount: 0, subagentRuns: [],
    usageIncomplete: false, hostUsage: { uncachedInputTokens: 1000, cachedInputTokens: 0, outputTokens: 0 },
    plans: [{title:"private text"}], prompt: "private text"
  });
  return {
    suite: "isolated-swebench-verified", buildSha256: sha, submuxVersion: "0.24.0",
    config: { withExplicit: true, hostModel: "gemini-4-neon-high", subagentBackend: "codex-only",
      strategy: "balanced", hostRole: "sub-full", maxConcurrent: 4, timeoutMs: 300,
      protocol: { revision: "swebench-triples-v1", ids: tasks, harnessSha256: sha, platform: "linux", arch: "x64",
        node: "22.0.0", agy: "1.5.30", codex: "0.177.4", catalogSha256: sha, macosKeychain: false,
        empiricalCalibration: false, harnessVersion: "5.0.2", datasetSha256: sha } },
    tasks: tasks.map((instanceId, i) => ({ instanceId, tree: sha.slice(0,40), imageId: "sha256:" + sha,
      executionOrder: armOrder(i, true), control: run(), treatment: run(), explicit: run() })),
    summary: Object.fromEntries(arms.map((key: string) => [key, {officialHarnessReport:{
      submitted_ids: tasks.slice(), resolved_ids: tasks.slice(), error_ids: [], infra_failure_ids: []
    }}]))
  };
}

describe("repository study", () => {
  it("recomputes the shipped clock pilot with missing starts, usage and non-use intact", () => {
    const panels = ["a", "b"].map(key => normalize(JSON.parse(
      fs.readFileSync("benchmarks/results/cues-" + key + "-v0.25.0.json", "utf8"))));
    const result = cueReport(...panels);
    expect(result.control.difference).toMatchObject({ both: 2, assigned: 2 });
    for (const condition of ["before", "after"]) {
      expect(result.discovery[condition]).toMatchObject({ initialized: 2, submitted: 0, delivered: 2, clockReceipts: 0 });
    }
    expect(result.clock).toMatchObject({
      before: { delivered: 1, hostOutcomes: { no_activity: 1 }, usage: { equalRateUnits: { total: null } } },
      after: { delivered: 2, clockConfigured: 2, clockReceipts: 2, clockReceiptCount: 7 },
      difference: { startupSensitivity: { boundsPp: [0, 50] }, bothDelivered: {
        equalRateUnits: { n: 1, left: 163.017, right: 216.512 }
      } }
    });
    expect(formatCues(result)).toContain("silent starts as unknown");
  });

  it("crosses one intervention at a time and keeps independent repeats separate", () => {
    const issues = Object.keys(cueIssues);
    const panels = ["a", "b"].map(cuePanel => {
      const sample = fixture(issues);
      Object.assign(sample.config.protocol, { cuePanel, catalogPinned: true });
      for (const [i, id] of issues.entries()) {
        const changed = (cuePanel === "a") === (i === 1);
        expect(cueCondition(cuePanel, id, "control")).toMatchObject({ legacyRule: false, deadline: false });
        expect(cueCondition(cuePanel, id, "treatment")).toMatchObject({ legacyRule: !changed, deadline: false });
        expect(cueCondition(cuePanel, id, "explicit")).toMatchObject({ legacyRule: true, deadline: changed });
        const entry = sample.tasks[i]!;
        const observed = Object.fromEntries(stages.map((s: string) => [s, 0]));
        Object.assign(entry.explicit, { mcpStages: { ...observed, deadline: Number(changed),
          budget: changed && i === 0 ? 2 : 0 } });
        if (!changed) entry.treatment.hostOutcome = "empty";
      }
      return normalize(sample);
    });
    const [a, b] = panels;
    const result = cueReport(a, b);
    expect(result).toMatchObject({
      issues: 2, assignments: 12,
      discovery: { before: { delivered: 0, hostSuccessAndPass: 2 }, difference: { wins: 2, assigned: 2 } },
      clock: { after: { clockConfigured: 2, clockReceipts: 1, clockReceiptCount: 2 } },
      control: { difference: { both: 2 } }
    });
    expect(formatCues(result)).toContain("delivered 0 -> 2");
    expect(() => studyReport([a])).toThrow(/bench cues/);
    expect(() => cueReport(b, a)).toThrow(/matching A and B/);
    expect(() => cueReport(a, a)).toThrow(/matching A and B/);
    expect(() => cueReport(a, { ...b, buildSha256: "1".repeat(64) })).toThrow(/one build/);
    b.config.timeoutMs++;
    expect(() => cueReport(a, b)).toThrow(/matching protocol/);
  });

  it("recomputes the shipped cohorts separately and does not confuse timeouts with delivery", () => {
    const samples = ["pilot", "holdout"].map(label => normalize(
      JSON.parse(fs.readFileSync("benchmarks/results/study-" + label + "-v0.24.0.json","utf8"))));
    const result = studyReport(samples);
    expect(result.combined).toBeNull();
    expect(result.cohorts.map((c: any) => c.config.protocol.ids)).toEqual([ids, Object.keys(holdout)]);
    expect(result.cohorts[1].config.protocol.catalogPinned).toBe(true);
    expect(result.cohorts[1].controlVsExplicit).toMatchObject({
      wins:0, losses:0, both:0, neither:6,
      patchOnly:{wins:5, losses:0, twoSidedP:0.0625}
    });
    expect(new Set(result.cohorts.flatMap((c: any) => c.rows.map((r: any) => r.repo))).size).toBe(12);
    for (const c of result.cohorts) {
      expect(c.primary).toMatchObject({assigned:6, neither:6, unknown:0, twoSidedP:null});
      expect(c.arms.auto).toMatchObject({accepted:0, delivered:0, usage:{estimatedUsd:{perDelivery:null}}});
      expect(c.arms.explicit.workerCount).toBeGreaterThan(0);
    }
    expect(result.cohorts[0].arms.explicit).toMatchObject({passed:3,delivered:1});
  });

  it("balances all six orders and leaves automatic delegation to the host", () => {
    const orders = ids.map((_, i) => armOrder(i, true));
    expect(new Set(orders.map(order => order.join()))).toHaveLength(6);
    for (const k of arms) for (const i of [0, 1, 2]) expect(orders.filter(order => order[i] === k)).toHaveLength(2);
    for (const arm of ["control","treatment"]) expect(promptFor(arm, "issue")).toBe("issue");
    expect(promptFor("explicit", "issue")).toMatch(/delegate.*\n\nissue$/);
    expect(armOrder(1, false)).toEqual(["treatment", "control"]);
  });

  it("retains non-use, late patches and no activity without treating missing usage as free", () => {
    const input = fixture();
    Object.assign(input.tasks[0]!.control, { wallMs:300, timedOut:true, hostOutcome:"timeout", hostCompleted:false });
    Object.assign(input.tasks[1]!.treatment, { wallMs:4, hostOutcome:"no_activity", hostCompleted:false,
      hostUsage:null, resolved:false, patchBytes:0, patchSha256:patchDigest("") });
    input.summary.treatment.officialHarnessReport.resolved_ids.splice(1, 1);
    Object.assign(input.tasks[2]!.explicit, { delegatedRunCount:1, subagentRuns:[{
      model:"unknown", status:"completed", permission:"read-only", timing:{probeMs:5,queuedMs:0,processStartMs:1,firstEventMs:3},
      startedMs:10, finishedMs:90, enqueuedMs:10, usage:{uncachedInputTokens:100,cachedInputTokens:0,outputTokens:1}
    }] });
    const record = normalize(input);
    expect(JSON.stringify(record)).not.toMatch(/private text|modelPatch|prompt/);
    const result = studyReport([normalize(JSON.parse(JSON.stringify(record)))]);
    const data = result.cohorts[0];
    expect(data.primary).toMatchObject({assigned:6,wins:1,losses:1,both:4,neither:0,unknown:0,
      deltaPp:0, omitOneRepoPp:[-20,20], twoSidedP:1, complete:{equalRateUnits:{n:4}},
      startupSensitivity:{affectedPairs:1,boundsPp:[0,16.666667]},
      bothDelivered:{wallMs:{n:4,left:480,right:480},equalRateUnits:{n:4}}});
    expect(data.arms.control).toMatchObject({delivered:5,passed:6,wallMs:900,wallMsPerDelivery:180,
      hostOutcomes:{timeout:1},usage:{equalRateUnits:{observed:6,complete:5,total:null,perDelivery:null}}});
    expect(data.arms.auto).toMatchObject({assigned:6,delivered:5,completed:0,hostOutcomes:{no_activity:1},
      usage:{equalRateUnits:{observed:5,complete:5,total:null,perDelivery:null}}});
    expect(data.arms.explicit).toMatchObject({accepted:1,completed:1,deliveredWithWorker:1,
      workerTiming:{probeMs:{n:1,median:5}}, taskTiming:{workerActiveMs:{n:1,median:80},hostTailMs:{median:30}},
      usage:{estimatedUsd:{total:null}, equalRateUnits:{complete:6}}});
    expect(data.rows[2].repo).toBe("pylint-dev/pylint");
    expect(data.rows[2].explicit.workers[0]).toMatchObject({permission:"read-only", startedMs:10, finishedMs:90});
    expect(formatStudy(result)).toContain("Auto minus control");
  });

  it("verifies the third grader, bounds missing outcomes and keeps a known timeout", () => {
    const input = fixture();
    input.tasks[0]!.explicit.resolved = false;
    expect(() => normalize(input)).toThrow(/grade mismatch/);
    const grade = input.summary.explicit.officialHarnessReport;
    grade.resolved_ids.shift();
    grade.infra_failure_ids.push(ids[0]);
    const score = () => studyReport([normalize(input)]).cohorts[0].controlVsExplicit;
    expect(score()).toMatchObject({unknown:1, deltaPp:null, identificationPp:[-16.666667,0],
      interval95Pp:null, twoSidedP:null});
    Object.assign(input.tasks[0]!.explicit,{hostCompleted:false,timedOut:true,hostOutcome:"timeout"});
    expect(score()).toMatchObject({unknown:0,losses:1,deltaPp:-16.666667});
    expect(score().patchOnly).toMatchObject({unknown:1,deltaPp:null});
    delete input.summary.explicit;
    expect(() => normalize(input)).toThrow(/SWE-bench grade/);
  });

  it("separates protocol drift, wrong order, duplicate and clustered samples", () => {
    const input = fixture();
    const sample = normalize(input);
    expect(() => assertComparable(sample, normalize(input))).not.toThrow();
    const second = fixture(["astropy__astropy-14096"]);
    expect(studyReport([sample, normalize(second)]).combined).toMatchObject({tasks:7,repositories:7});
    second.config.timeoutMs++;
    expect(studyReport([sample, normalize(second)]).combined).toBeNull();
    expect(() => studyReport([sample, sample])).toThrow(/Duplicate issue/);
    const cluster = normalize(fixture([ids[0]!, "django__django-1"]));
    expect(studyReport([cluster]).cohorts[0].primary).toMatchObject({interval95Pp:null, twoSidedP:null});
    input.tasks[0]!.tree = "1".repeat(40);
    expect(() => assertComparable(sample, normalize(input))).toThrow(/matching protocol/);
    input.tasks[0]!.executionOrder.reverse();
    expect(() => normalize(input)).toThrow(/order/);
    input.config.protocol.revision = "swebench-verified-v1";
    expect(() => normalize(input)).toThrow(/matching protocol/);
  });

  it("checks the uncertainty and sample size calculations at the boundaries", () => {
    expect(differenceInterval(0,0,6)).toEqual([-51.825376,51.825376]);
    expect(differenceInterval(1,0,12)).toEqual([-30.48729,42.679152]);
    expect(differenceInterval(12,0,12)[1]).toBe(100);
    expect(planPairs(0)).toBeNull();
    expect(planPairs(0.10)).toEqual({ pairs:78, power:0.804175 });
    expect(planPairs(0.25)).toEqual({ pairs:207, power:0.801766 });
  });

  it("checks every saved prediction including the explicit arm before regrading", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "study-check-"));
    const file = path.join(dir,"data.json");
    try {
      const data = fixture();
      fs.writeFileSync(file, JSON.stringify(data));
      expect(loadPairs(file).tasks).toHaveLength(6);
      const artifacts: Record<string,string> = {};
      for (const k of arms) {
        const target = path.join(dir, k + ".jsonl");
        writePredictions(target, data.tasks, k);
        artifacts["predictions" + k[0].toUpperCase() + k.slice(1) + "Jsonl"] = target;
      }
      fs.writeFileSync(file, JSON.stringify({...data, artifacts}));
      expect(loadPairs(file).tasks[0].explicit.modelPatch).toBe("patch");
      const third = artifacts.predictionsExplicitJsonl!;
      fs.writeFileSync(third, fs.readFileSync(third,"utf8").replace('"patch"', '"other"'));
      expect(() => loadPairs(file)).toThrow(/explicit/);
    } finally { fs.rmSync(dir,{recursive:true,force:true}); }
  });
});
