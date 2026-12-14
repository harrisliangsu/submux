import fs from "node:fs";
import { describe, expect, it } from "vitest";

const lib = "../benchmarks/lib/";
const { parallelTiming } = await import(lib + "parallel-timing.mjs");
const { observeFinish } = await import(lib + "module-cases.mjs");
const { observeHost } = await import(lib + "overlap-observer.mjs");
const { parallelEvidence } = await import(lib + "parallel-evidence.mjs");
const { parallelReport, formatParallel } = await import(lib + "parallel-report.mjs");
const { normalize } = await import(lib + "evidence.mjs");
const { discoveryReport } = await import(lib + "discovery-report.mjs");
const read = (name: string) => JSON.parse(fs.readFileSync("benchmarks/results/" + name + ".json", "utf8"));

function fixture() {
  const call = (kind: string, start: number, end: number, done = false) =>
    [{ kind, start }, { kind, start, end, done, evidence: done, bytes: 50 }];
  const worker = (start: number, end: number) => ({ queued: start - 3, start, end, files: [0] });
  return {
    wallMs: 200, stages: { wait: 3 },
    calls: [...call("assist", 5, 10), ...call("wait", 30, 65), ...call("wait", 50, 90), ...call("wait", 125, 155, true)],
    workers: [worker(10, 60), worker(40, 80), worker(120, 150)],
    events: [{ kind: "other", at: 18 }, { kind: "read", at: 155, files: [0, 1] }, { kind: "turn", at: 190 }]
  };
}

describe("parallel execution and finish observations", () => {
  it("intersects unions without counting overlapping workers, waits or idle gaps twice", () => {
    expect(parallelTiming(fixture())).toMatchObject({
      firstObservationMs: 5, longestObservedGap: { start: 90, end: 125, ms: 35 },
      waitMs: 90, waitCalls: 3, waitBytes: 150, afterLastToolMs: 45, hostReads: 1,
      parallel: { firstDispatchMs: 7, firstQueueMs: 3, activeMs: 100, gapMs: 40,
        inWaitMs: 75, outsideWaitMs: 25, afterWorkersMs: 50, pickupMs: 5, afterPickupMs: 45,
        hostToolsDuringWorkers: 1, readsOfCitedFilesAfterPickup: 1, toolsAfterPickup: 1 }
    });
  });

  it("distinguishes no assist, missing timings, broken replies and missing evidence", () => {
    expect(parallelTiming({ ...fixture(), workers: [], calls: [], stages: null }))
      .toMatchObject({ waitMs: 0, parallel: null });
    const data = fixture();
    expect(parallelTiming({ ...data, workers: [{ ...data.workers[0], end: null }] }))
      .toMatchObject({ waitMs: 90, parallel: null });
    expect(parallelTiming({ ...data, stages: { wait: 4 } })).toMatchObject({ waitMs: null, parallel: null });
    data.calls.at(-1)!.evidence = false;
    expect(parallelTiming(data).parallel).toMatchObject({ pickupMs: null, toolsAfterPickup: null });
    data.calls.at(-1)!.start++;
    expect(parallelTiming(data)).toMatchObject({ waitMs: null, parallel: null });
  });

  it("keeps only known file indexes and successful edit tool timestamps", () => {
    const host = observeHost(), finish = observeFinish();
    const step = (name: string, at: number, state = "DONE") => {
      const evt = { step_update: { state, step_type: "tool", tool_name: name,
        tool_info: { parameters: { path: "private/sphinx/domains/python.py" } } } };
      host.observe(evt, at);
      finish.observe(evt, at);
    };
    step("replace_file_content", 20);
    step("edit_file", 25, "ERROR");
    step("view_file", 30);
    step("call_mcp_tool", 35);
    expect(host.events).toEqual([{ kind: "other", at: 20 }, { kind: "other", at: 25 },
      { kind: "read", at: 30, files: [0] }]);
    expect(finish.summary({ startedAtMs: 10, wallMs: 30 })).toEqual({
      afterLastToolMs: 5, afterEditToolMs: 20, toolsAfterEdit: 3
    });
  });

  it("replays the full mirrored study with separate grading and removes arbitrary text", () => {
    const raw = read("parallel-v0.28.0");
    raw.rows[0].record.prompt = "private";
    raw.rows[0].record.events[0].notes = "private";
    const data = parallelEvidence(raw);
    expect(JSON.stringify(data)).not.toContain("private");
    const checks = normalize(read("finish-v0.28.0"));
    const repeat = normalize(read("finish-repeat-v0.28.0"));
    const out = parallelReport(data, checks, repeat);
    expect(out).toMatchObject({ tasks: 2, assignments: 12,
      all: { solo: { assigned: 4, withWorker: 0 }, before: { assigned: 4 }, after: { assigned: 4 } } });
    expect(out.repairs.rows).toHaveLength(2);
    expect(out.repeat.rows).toHaveLength(2);
    repeat.config.timeoutMs++;
    expect(() => parallelReport(data, checks, repeat)).toThrow("conditions changed");
    expect(formatParallel(out)).toContain("sphinx-doc__sphinx-9461");
    expect(() => discoveryReport(checks, read("module-checks-v0.26.0"))).toThrow();
    raw.rows.reverse();
    expect(() => parallelEvidence(raw)).toThrow();
    raw.rows.reverse();
    raw.rows[1].record.calls = [{ kind: "status", start: 1, limit: null, watch: false }];
    expect(() => parallelEvidence(raw)).toThrow();
  });

  it("rejects a different baseline, impossible finish times or a changed build", () => {
    const data = parallelEvidence(read("parallel-v0.28.0"));
    const source = read("finish-v0.28.0");
    expect(() => parallelReport({ ...data, candidate: "0".repeat(64) }, normalize(source))).toThrow();
    source.pairs[0].control.finish.afterLastToolMs = source.pairs[0].control.wallMs + 1;
    expect(() => normalize(source)).toThrow();
    const wrong = read("finish-v0.28.0");
    wrong.config.protocol.baseline.version = "0.26.0";
    expect(() => normalize(wrong)).toThrow();
  });
});
