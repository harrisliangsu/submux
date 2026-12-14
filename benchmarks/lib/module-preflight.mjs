// Reference patches never enter a host workspace or the public report.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { moduleCases, readModuleTests } from "./module-cases.mjs";
import { patchDigest } from "./saved-pairs.mjs";
import { writeReport } from "./protocol.mjs";
import { ensureInstanceDockerImage, harnessVersion, runOfficialSweBenchGrading } from "../run-isolated-swebench.mjs";

export function splitReference(patch, parts) {
  const edits = patch.split(/(?=^diff --git )/m);
  const files = new Map(edits.map(edit => [/^diff --git a\/.* b\/(.+)$/m.exec(edit)?.[1], edit]));
  const expected = parts.flat();
  if (files.size !== edits.length || new Set(expected).size !== expected.length ||
      files.size !== expected.length || !expected.every(file => files.has(file))) {
    throw new Error("Reference file set changed.");
  }
  return parts.map(group => group.map(file => files.get(file)).join(""));
}

// The official runner skips empty predictions. Add one inert file so the
// original source also runs through the same regression tests.
const untouched = "diff --git a/submux-preflight.txt b/submux-preflight.txt\nnew file mode 100644\n" +
  "--- /dev/null\n+++ b/submux-preflight.txt\n@@ -0,0 +1 @@\n+control\n";

export function modulePreflight(out, pythonBin = process.env.SWEBENCH_PYTHON || "python3") {
  if (fs.existsSync(out)) throw new Error("Choose a fresh preflight output file.");
  const ids = Object.keys(moduleCases);
  const rows = JSON.parse(execFileSync(pythonBin, ["-c", `
import sys,json
from datasets import load_dataset
keys = ['instance_id','image','base_commit','patch','test_patch']
ids = json.loads(sys.argv[1])
rows = load_dataset("SWE-bench/SWE-bench_Verified",split="test")
print(json.dumps({x['instance_id']:{k:x[k] for k in keys} for x in rows if x["instance_id"] in ids}))
`, JSON.stringify(ids)], { encoding: "utf8" }));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-reference-"));
  const cases = {};
  const patches = {};
  try {
    for (const id of ids) {
      const spec = moduleCases[id], row = rows[id];
      if (row?.base_commit !== spec.base) throw new Error("Unexpected reference revision.");
      const [left, right] = spec.parts ? splitReference(row.patch, spec.parts) : [];
      patches[id] = { left, right, full: row.patch, untouched };
      cases[id] = { referenceSha256: patchDigest(row.patch), testSha256: patchDigest(row.test_patch) };
    }
    for (const variant of ["left", "right", "full", "untouched"]) {
      const instanceIds = ids.filter(id => patches[id][variant]);
      console.log("Official Docker preflight", variant, instanceIds.length);
      for (const id of instanceIds) {
        const { image } = ensureInstanceDockerImage(rows[id]);
        const digest = execFileSync("docker", ["image", "inspect", "--format", "{{.Id}}", image], { encoding: "utf8" }).trim();
        if (cases[id].imageId && digest !== cases[id].imageId) throw new Error("Preflight image changed.");
        cases[id].imageId = digest;
      }
      const predictionsPath = path.join(dir, variant + ".jsonl");
      fs.writeFileSync(predictionsPath, instanceIds.map(id => JSON.stringify({
        instance_id: id, model_name_or_path: "reference", model_patch: patches[id][variant]
      })).join("\n") + "\n", { mode: 0o600 });
      const runId = path.basename(dir) + "_" + variant;
      const report = runOfficialSweBenchGrading({ pythonBin, predictionsPath, instanceIds, runId, evalDir: dir });
      for (const id of instanceIds) {
        const tests = readModuleTests(dir, runId, "reference", id);
        const resolved = report.resolved_ids.includes(id);
        if (!tests || resolved === report.unresolved_ids.includes(id)) {
          throw new Error("Unscored preflight case " + id + " " + variant);
        }
        cases[id][variant] = { resolved, ...tests };
        console.log(id, variant, resolved, tests.passed.length, tests.failed.length);
      }
    }
    const record = { format: "submux.modules.preflight.v1", harnessVersion: harnessVersion(pythonBin), cases };
    writeReport(out, record);
    return record;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
