import fs from "node:fs";
import { describe, expect, it } from "vitest";

const lib = "../benchmarks/lib/";
const { discoveryBaseline, discoveryOrder, moduleCases } = await import(lib + "module-cases.mjs");
const { discoveryReport, formatDiscovery } = await import(lib + "discovery-report.mjs");
const { moduleReport } = await import(lib + "module-report.mjs");
const { studyReport } = await import(lib + "study-report.mjs");
const { normalize } = await import(lib + "evidence.mjs");
const { receiptTrial } = await import(lib + "receipt-trial.mjs");
const { stages } = await import(lib + "mcp-observer.mjs");
const read = (name: string) => JSON.parse(fs.readFileSync("benchmarks/results/" + name + ".json", "utf8"));
const checks = read("module-checks-v0.26.0");
const sample = () => normalize(read("discovery-v0.27.0"));

describe("automatic discovery with two installed builds", () => {
  it("starts a single simulated worker per launch and compares both ordinary paths", async () => {
    const { starts, routes } = await receiptTrial();
    expect(starts).toBe(39);
    expect(routes.assist).toMatchObject({ requests: 1, samples: 12 });
    expect(routes.direct.requests).toBe(1);
    expect(routes.preview.requests).toBe(2);
    expect(routes.preview.minBytes).toBeGreaterThan(routes.direct.maxBytes);
    expect(routes.assist.maxBytes).toBeLessThan(routes.direct.minBytes);
    expect(routes.assist.medianWaitBytes).toBeLessThan(routes.direct.medianWaitBytes);
    expect(routes.assist.medianTotalBytes).toBeLessThan(routes.direct.medianTotalBytes);
  }, 30000);

  it("balances order within each repository, keeps all assignments and refuses triple-arm analysis", () => {
    const data = sample();
    const result = discoveryReport(data, checks);
    expect(result).toMatchObject({ format: "submux.discovery.v1", assignments: 12, issues: 6,
      cross: { tasks: 3, delivery: { assigned: 3 } }, local: { tasks: 3, delivery: { assigned: 3 } },
      independent: { tasks: 2 }, coupled: { tasks: 1 } });
    expect(data.config.protocol.baseline).toEqual(discoveryBaseline);
    expect(result.rows.map((r: {id: string}) => r.id)).toEqual(Object.keys(moduleCases));
    const first = new Map<string, Set<string>>();
    for (const [i, row] of result.rows.entries()) {
      expect(data.pairs[i].order).toEqual(discoveryOrder(i));
      if (!first.has(row.repo)) first.set(row.repo, new Set());
      first.get(row.repo)!.add(row.order[0]);
    }
    expect([...first.values()].map(s => s.size)).toEqual([2, 2, 2]);
    expect(formatDiscovery(result)).toContain("0.26.0 -> 0.27.0");
    expect(() => studyReport([data])).toThrow(/bench discovery/);
    expect(() => moduleReport(data, checks)).toThrow(/three-arm/);
    expect(() => discoveryReport(normalize(read("modules-v0.26.0")), checks)).toThrow(/discovery/);
  });

  it("checks baseline identity, matched inputs, order, no retries and the observed event counts", () => {
    const data = sample();
    const pair = data.pairs[0];
    pair.order.reverse();
    expect(() => normalize(data)).toThrow(/order/);
    pair.order.reverse();
    pair.control.retries++;
    expect(() => normalize(data)).toThrow(/observations/);
    pair.control.retries--;
    const zero = Object.fromEntries(stages.map((k: string) => [k, 0]));
    pair.control.mcpStages = { ...zero, assist: 1, submit: 1 };
    expect(() => normalize(data)).toThrow(/discovery/);
    pair.control.mcpStages = zero;
    pair.treatment.mcpStages = { ...zero, assist_skipped: 1 };
    expect(() => normalize(data)).toThrow(/discovery/);
    pair.treatment.mcpStages = zero;
    pair.imageId = "sha256:" + "0".repeat(64);
    expect(() => discoveryReport(normalize(data), checks)).toThrow(/image/);
    data.config.protocol.baseline.buildSha256 = "0".repeat(64);
    expect(() => normalize(data)).toThrow();
  });

  it("distinguishes optional skips, accepted work in either build, silent exits and unknown grades", () => {
    const data = sample();
    const { control, treatment } = data.pairs[0];
    const stagesOff = Object.fromEntries(stages.map((k: string) => [k, 0]));
    Object.assign(control, { delegatedRunCount: 1, childTokens: [{
      model: "unknown", tokens: null, startedMs: null, enqueuedMs: null, processStartMs: null,
      finishedMs: null, firstEventMs: null
    }], mcpStages: { ...stagesOff, submit: 1 } });
    Object.assign(treatment, { childTokens: [], delegatedRunCount: 0, hostOutcome: "answered",
      timedOut: false, wallMs: 1000, hostCompleted: true, moduleTests: null, resolved: false, graderError: true,
      mcpStages: { ...stagesOff, submit: 1, assist: 1, assist_skipped: 1 } });
    const res = discoveryReport(normalize(data), checks);
    expect(res.rows[0].before.delegation).toMatchObject({ accepted: 1, processes: 0, completed: 0 });
    expect(res.rows[0].after.delegation).toMatchObject({ accepted: 0, state: "assist_skipped" });
    expect(res.rows[0].after.delivered).toBeNull();
    expect(res.cross.after.skipped).toBeGreaterThanOrEqual(1);
    expect(res.cross.delivery).toMatchObject({ assigned: 3, deltaPp: null, interval95Pp: null });
    Object.assign(treatment, { hostOutcome: "no_activity", hostCompleted: false, mcpStages: null });
    const silent = discoveryReport(normalize(data), checks);
    expect(silent.rows[0].after.delivered).toBe(false);
    expect(silent.cross.delivery.startupSensitivity.affectedPairs).toBeGreaterThanOrEqual(1);
    expect(formatDiscovery(silent)).toContain("n/a");
  });
});
