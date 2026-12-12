import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

describe("SWE-bench saved pairs", () => {
  let root: string, output: string;
  const instanceId = "sample__project-1";
  const patch = "local change\n";
  const control = { patchBytes: 0, modelPatch: "" };
  const treatment = { patchBytes: Buffer.byteLength(patch), modelPatch: patch };

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "submux-pairs-"));
    output = path.join(root, "results.json");
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  function inspect() {
    // No Docker, Python, dataset, network, or provider CLI is needed to validate saved pairs.
    return spawnSync(process.execPath, ["benchmarks/run-isolated-swebench.mjs",
      "--grade-only", "--dry-run", "--python", path.join(root, "absent"), "--out", output],
      { encoding: "utf8", timeout: 10000 });
  }

  it("uses the selected checkpoint without reselecting instances or dispatching work", () => {
    const json = JSON.stringify({ tasks: [{ instanceId, control, treatment }] });
    fs.writeFileSync(output + ".partial.json", json);
    const result = inspect();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Loaded 1 saved pairs");
    expect(fs.readFileSync(output + ".partial.json", "utf8")).toBe(json);
    expect(fs.existsSync(output)).toBe(false);
  });

  it("checks both prediction files after moving a report and detects same-size edits", () => {
    const artifacts = { predictionsControlJsonl: "old/control.jsonl", predictionsTreatmentJsonl: "old/treatment.jsonl" };
    const row = { instanceId, control: { patchBytes: 0 },
      treatment: { patchBytes: treatment.patchBytes, patchSha256: createHash("sha256").update(patch).digest("hex") } };
    const write = (name: string, model_patch: string) => fs.writeFileSync(path.join(root, name),
      JSON.stringify({ instance_id: instanceId, model_patch }) + "\n");
    fs.writeFileSync(output, JSON.stringify({ tasks: [row], artifacts }));
    write("control.jsonl", "");
    write("treatment.jsonl", patch);
    expect(inspect().status).toBe(0);
    write("treatment.jsonl", patch.toUpperCase());
    const result = inspect();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("inconsistent prediction");
  });
});
