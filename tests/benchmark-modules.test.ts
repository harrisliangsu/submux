import fs from "node:fs";
import { describe, expect, it } from "vitest";

const lib = "../benchmarks/lib/";
const { moduleCases, modulePrompt } = await import(lib + "module-cases.mjs");
const { calibrate, moduleReport, formatModules } = await import(lib + "module-report.mjs");
const { splitReference } = await import(lib + "module-preflight.mjs");
const { armOrder, arms, promptFor, holdout, repositoryStudy, cueIssues } = await import(lib + "repository-study.mjs");
const { eventInterval } = await import(lib + "study-statistics.mjs");
const { normalize } = await import(lib + "evidence.mjs");
const { studyReport } = await import(lib + "study-report.mjs");
const read = (name: string) => JSON.parse(fs.readFileSync("benchmarks/results/" + name + "-v0.26.0.json", "utf8"));
const ids = Object.keys(moduleCases);

describe("cross-module study", () => {
  it("balances positions separately and keeps the two primary prompts identical", () => {
    const old = { ...holdout, ...repositoryStudy, ...cueIssues };
    for (const [i, id] of ids.entries()) {
      expect(old[id]).toBeUndefined();
      const text = modulePrompt(id, "issue text");
      expect(promptFor("control", text)).toBe(promptFor("treatment", text));
      expect(text).not.toMatch(/submux|delegat|worker|parallel|\.py\b/i);
      expect(promptFor("explicit", text)).toMatch(/delegate/);
      expect(moduleCases[id].base).toMatch(/^[a-f0-9]{40}$/);
      expect(!!moduleCases[id].parts).toBe(i % 2 === 0);
    }
    for (const parity of [0, 1]) {
      const group = ids.map((_, i) => armOrder(i, true)).filter((_, i) => i % 2 === parity);
      for (const slot of [0, 1, 2]) expect(new Set(group.map(order => order[slot]))).toEqual(new Set(arms));
    }
  });

  it("preserves complete file edits and rejects omitted or duplicated reference paths", () => {
    const patch = (name: string) => "diff --git a/" + name + " b/" + name + "\n@@ -1 +1 @@\n-x\n+y\n";
    const full = patch("a") + patch("b") + patch("c");
    expect(splitReference(full, [["a"], ["b", "c"]])).toEqual([patch("a"), patch("b") + patch("c")]);
    expect(() => splitReference(full, [["a"], ["b"]])).toThrow(/file set/);
    expect(() => splitReference(full, [["a"], ["a", "b", "c"]])).toThrow(/file set/);
    expect(() => splitReference(full + patch("b"), [["a"], ["b", "c"]])).toThrow(/file set/);
  });

  it("distinguishes a joint check from two independent groups and ignores passing baseline tests", () => {
    const id = ids[0]!;
    const score = (pass: string, fail: string) => ({ resolved: !fail, passed: [...pass], failed: [...fail] });
    const proof = { full: score("abcd", ""), untouched: score("d", "abc"),
      left: score("ad", "bc"), right: score("bd", "ac") };
    expect(calibrate(id, proof)).toMatchObject({
      kind: "independent", groups: { left: ["a"], right: ["b"], joint: ["c"], either: [] }
    });
    expect(calibrate(id, { ...proof, right: proof.untouched }).kind).toBe("coupled");
    expect(() => calibrate(id, { ...proof, left: proof.full })).toThrow(/partial/);
    expect(() => calibrate(id, { ...proof, right: score("b", "a") })).toThrow(/partial/);
    expect(() => calibrate(id, { ...proof, untouched: proof.full })).toThrow(/untouched/);
    expect(eventInterval(0, 3)[1]).toBeCloseTo(70.7598, 3);
    expect(eventInterval(3, 3)[0]).toBeCloseTo(29.2402, 3);
  });

  it("recomputes the shipped assignments and refuses mismatched test or image evidence", () => {
    const sample = normalize(read("modules"));
    const checks = read("module-checks");
    const result = moduleReport(sample, checks);
    expect(result).toMatchObject({ assignments: 18, issues: 6, repositories: 3,
      cross: { tasks: 3, primary: { assigned: 3 } }, local: { tasks: 3, primary: { assigned: 3 } },
      automaticUse: { assigned: 3 } });
    expect(result.cross.tasks).toBe(result.independent.tasks + result.coupled.tasks);
    expect(result.independent.tasks).toBe(2);
    expect(result.coupled.tasks).toBe(1);
    expect(result.rows.map((r: {id: string}) => r.id)).toEqual(ids);
    expect(formatModules(result)).toContain("Explicit is diagnostic");
    expect(() => studyReport([sample])).toThrow(/bench modules/);
    const altered = structuredClone(checks);
    altered.cases[ids[0]!].imageId = "sha256:" + "0".repeat(64);
    expect(() => moduleReport(sample, altered)).toThrow(/image/);
    sample.config.protocol.moduleInputs[0][1] = "1".repeat(64);
    expect(() => moduleReport(sample, checks)).toThrow(/tests/);
    delete sample.config.protocol.moduleInputs;
    expect(() => normalize(sample)).toThrow(/module checks/);
  });

  it("keeps missing and silent assignments in the denominator without counting an empty answer", () => {
    const sample = normalize(read("modules"));
    const checks = read("module-checks");
    const arm = sample.pairs[0].treatment;
    Object.assign(arm, {
      hostOutcome: "answered", hostCompleted: true, timedOut: false, wallMs: 1000,
      moduleTests: null, resolved: false, graderError: true, mcpStages: null
    });
    const missing = moduleReport(normalize(sample), checks);
    expect(missing.rows[0].auto.delivered).toBeNull();
    expect(missing.rows[0].auto.parts.left.passed).toBeNull();
    expect(missing.cross.primary).toMatchObject({ assigned: 3, deltaPp: null, interval95Pp: null });
    arm.hostCompleted = false;
    arm.hostOutcome = "no_activity";
    const silent = moduleReport(normalize(sample), checks);
    expect(silent.rows[0].auto.delivered).toBe(false);
    expect(silent.cross.primary.startupSensitivity.affectedPairs).toBeGreaterThan(0);
    Object.assign(arm, {
      hostCompleted: true, hostOutcome: "empty", patchBytes: 10, resolved: true, graderError: false,
      moduleTests: { passed: checks.cases[ids[0]!].full.passed, failed: [] }
    });
    expect(moduleReport(normalize(sample), checks).rows[0].auto).toMatchObject({ grade: true, delivered: false });
    arm.moduleTests.passed = arm.moduleTests.passed.slice(1);
    expect(() => moduleReport(normalize(sample), checks)).toThrow(/disagree/);
  });
});
