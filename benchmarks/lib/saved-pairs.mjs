import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export function patchDigest(patch) {
  return createHash("sha256").update(patch).digest("hex");
}

// A paired checkpoint embeds patches. A finished report keeps them in adjacent
// JSONL files. Resolve even legacy absolute names relative to the chosen report.
export function loadPairs(reportPath) {
  const report = JSON.parse(fs.readFileSync(reportPath, "utf8"));
  const tasks = report.tasks;
  if (!tasks?.length || new Set(tasks.map(t => t.instanceId)).size !== tasks.length) {
    throw new Error("Expected unique, nonempty SWE-bench pairs.");
  }
  const arms = [["control", "predictionsControlJsonl"], ["treatment", "predictionsTreatmentJsonl"]];
  if ((report.settings ?? report.config)?.withExplicit) arms.push(["explicit", "predictionsExplicitJsonl"]);
  for (const [arm, key] of arms) {
    const name = report.artifacts?.[key];
    let saved;
    if (name) {
      const file = path.join(path.dirname(reportPath), path.basename(name));
      const rows = fs.readFileSync(file, "utf8").trim().split(/\r?\n/).map(line => JSON.parse(line));
      saved = new Map(rows.map(r => [r.instance_id, r.model_patch]));
      if (saved.size !== rows.length || rows.length !== tasks.length) {
        throw new Error("Prediction count or unique IDs do not match the saved pairs.");
      }
    }
    for (const row of tasks) {
      const entry = row[arm];
      const patch = saved ? saved.get(row.instanceId) : entry?.modelPatch;
      if (!row.instanceId || !entry || typeof patch !== "string" ||
          Buffer.byteLength(patch) !== entry.patchBytes ||
          (entry.patchSha256 && entry.patchSha256 !== patchDigest(patch)) ||
          (entry.modelPatchPreview && !patch.startsWith(entry.modelPatchPreview))) {
        throw new Error(`Missing or inconsistent prediction for ${arm} ${row.instanceId}`);
      }
      entry.modelPatch = patch;
    }
  }
  return report;
}

export function writePredictions(file, tasks, arm) {
  const lines = tasks.map(row => JSON.stringify({
    instance_id: row.instanceId,
    model_name_or_path: "agy_" + arm,
    model_patch: row[arm].modelPatch
  }));
  fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
}
