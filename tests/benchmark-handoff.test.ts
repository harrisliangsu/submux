import fs from "node:fs";
import { describe, expect, it } from "vitest";

const lib = "../benchmarks/lib/";
const { observeHost, locations } = await import(lib + "overlap-observer.mjs");
const { readHandoff, handoffReport, formatHandoff, windows, citedReads } = await import(lib + "handoff-report.mjs");
const { gradeControl, controls } = await import(lib + "handoff-controls.mjs");
const { parallelEvidence } = await import(lib + "parallel-evidence.mjs");
const file = "benchmarks/results/handoff-v0.29.0.json";

describe("handoff evidence", () => {
  it("retains ranges without paths and isolates successful history by file and host", () => {
    const h = observeHost(true);
    const view = (at: number, file: string, startLine?: number, endLine?: number, state = "DONE") =>
      h.observe({ step_update: { step_type: "tool", tool_name: "view_file", state,
        tool_info: { parameters: JSON.stringify({ AbsolutePath: file, startLine, endLine }) } } }, at);
    view(1, "private", 5, 15);
    view(5, "private", 1, 200, "ERROR");
    view(10, "private", 12, 15);
    view(11, "private", 5, 15);
    view(12, "private", 15, 25);
    view(13, "second", 5, 15);
    view(14, "second");
    view(15, "private", 21, 22);
    expect(JSON.stringify(h.events)).not.toMatch(/private|second/);
    expect(windows(h.events, 10)).toEqual({ reads: 6, bounded: 5, unknown: 1, overlap: 4, contained: 3, exact: 1 });
    expect(windows(h.events.slice(2, 3), 10).contained).toBe(0);
  });

  it("separates work during a slow worker from later verification without double counting", () => {
    const events = [2, 12, 26, 30, 40].map(at => ({ kind: "read", at, ok: at !== 40, files: [0, 1] }));
    const workers = [0, 1].map(id => ({ start: 10, end: 25, files: [id] }));
    expect(citedReads({ events, workers }, 30)).toEqual({
      citedTotal: 4, citedBeforePickup: 3, citedWhileRunning: 1, citedAfterPickup: 1
    });
  });

  it("checks coverage against public numbered references without retaining arbitrary paths", () => {
    const refs = locations("private/hidden.py:11 django/core/serializers/python.py:80-82 " +
      "django/core/serializers/python.py#L80 sphinx/util/inspect.py:394");
    expect(refs).toEqual([[2, 394], [3, 80]]);
    const workers = [{ start: 2, end: 10, files: [2, 3], locations: refs }];
    const events = [79, 80, 90].map(start => ({ kind: "read", ok: true, at: 11, files: [3], start, end: start + 5 }));
    expect(citedReads({ workers, events }, 10)).toMatchObject({ numbered: 2, covering: 2, coveringAfterPickup: 2 });
  });

  it("distinguishes a valid excerpt from a false inference and grades decisive locations separately", () => {
    const inference = controls.find((t: { id: string }) => t.id === "inference");
    expect(gradeControl(inference, "SUPPORTED policy.py:4")).toEqual({ verdict: "SUPPORTED", cited: false });
    expect(gradeControl(inference, "**REFUTED** policy.py:2-3")).toEqual({ verdict: "REFUTED", cited: true });
    expect(gradeControl(inference, "See policy.py:1-100")).toEqual({ verdict: "UNKNOWN", cited: false });
  });

  it("requires the assigned order and original inputs, keeps failed runs and drops free text", () => {
    const input = JSON.parse(fs.readFileSync(file, "utf8"));
    const first = input.rows[0].record;
    first.events[0].note = "private note";
    first.calls.push({ kind: "wait", start: 10, limit: 100, watch: false });
    first.outcome = "timeout";
    first.complete = false;
    const data = parallelEvidence(input, true);
    expect(JSON.stringify(data)).not.toContain("private note");
    const report = handoffReport(data);
    expect(report.all.before).toMatchObject({ assigned: 4, units: null });
    expect(report.rows[0]).toMatchObject({ pickup: null, answered: false });
    expect(report.pairedPickups.after.assigned).toBeLessThan(4);
    expect(() => parallelEvidence({ ...input, rows: input.rows.slice().reverse() }, true)).toThrow();
    first.events.push({ kind: "read", ok: true, at: first.wallMs, file: 1, start: 20, end: 10 });
    expect(() => parallelEvidence(input, true)).toThrow();
  });

  it("keeps the pilot separate and omits diagnostics that were not yet collected", () => {
    const pilot = handoffReport(readHandoff(file.replace("handoff-v", "handoff-pilot-v")));
    expect(pilot.all.after).toMatchObject({ numbered: null, covering: null, contained: 0, matched: 13 });
    expect(pilot.all.after.afterPickupMs).toBeGreaterThan(pilot.all.before.afterPickupMs);
    expect(pilot.candidate).not.toEqual(readHandoff(file).candidate);
  });

  it("distinguishes incomplete usage, measurable pickup, paired delivery and formatting alarms", () => {
    const interim = handoffReport(readHandoff(file.replace("handoff-v", "handoff-interim-v")));
    expect(interim.all.before).toMatchObject({ answered: 3, pickups: 4, units: null, hostUnits: null });
    expect(interim.all.after).toMatchObject({ answered: 4, mismatched: 4 });
    expect(interim.pairedPickups.after.assigned).toBe(3);
    expect(interim.pairedPickups.before.units).toBeGreaterThan(0);
  });

  it("replays two mirrored investigations and six separate pairs with scripted findings", () => {
    const report = handoffReport(readHandoff(file));
    expect(report).toMatchObject({ tasks: 2, assignments: 8, all: { before: { assigned: 4 }, after: { assigned: 4 } },
      controls: { before: { assigned: 6, matches: 0, mismatches: 0 }, after: { assigned: 6, matches: 4, mismatches: 2 } } });
    expect(formatHandoff(report)).toContain("Repeated line requests can be necessary");
    expect(report.settings.before).not.toBe(report.candidate);
  });
});
