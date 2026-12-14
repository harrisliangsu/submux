import fs from "node:fs";
import path from "node:path";
import { patchDigest } from "./saved-pairs.mjs";

// Fixed before generation. At even indices each arm occupies each position
// once in the cross-module stratum. The odd indices do the same for controls.
// Only the outcome sentence is shown to a host. Paths are for preflight only.
export const moduleCases = {
  "django__django-16938": {
    base: "1136aa5005f0ae70fea12796b7e37d6f027b9263",
    outcome: "Serialization should handle the reported manager with both JSON and XML output.",
    parts: [["django/core/serializers/python.py"], ["django/core/serializers/xml_serializer.py"]]
  },
  "sphinx-doc__sphinx-7889": {
    base: "ec9af606c6cfa515f946d74da9b51574f2f9b16f",
    outcome: "Mocking a generic class in autodoc should work without the reported type error."
  },
  "sympy__sympy-19783": {
    base: "586a43201d0357e92e8c93548d69a9f42bf548f4",
    outcome: "Multiplying a dagger expression by the identity should preserve it in either operand order.",
    parts: [["sympy/physics/quantum/dagger.py"], ["sympy/physics/quantum/operator.py"]]
  },
  "django__django-15104": {
    base: "a7e7043c8746933dafce652507d3b821801cdc7d",
    outcome: "Migration detection should handle the custom foreign key described in the issue."
  },
  "sphinx-doc__sphinx-9461": {
    base: "939c7bb7ff7c53a4d27df067cea637540f0e1dad",
    outcome: "Class properties should work in the Python domain's property directive and in generated autodoc output.",
    parts: [["sphinx/domains/python.py"], ["sphinx/ext/autodoc/__init__.py", "sphinx/util/inspect.py"]]
  },
  "sympy__sympy-13647": {
    base: "67e3c956083d0128a621f65ee86a7dacd4f9f19f",
    outcome: "Inserting columns should preserve all the original matrix entries in the correct positions."
  }
};

export const modulePins = Object.fromEntries(Object.entries(moduleCases).map(([id, c]) => [id, c.base]));

// Each repository contributes one old-first and one new-first assignment.
export const discoveryBaseline = {
  version: "0.26.0",
  buildSha256: "36af2ae4a0896f74602f97209c5e152cc68ff6c6a183b23ba8b25d6edbeb195d"
};

export const finishBaseline = {
  version: "0.27.0",
  buildSha256: "dbdff5bbfc0812ccdd5a568c3e5e1db9840cec60781073d3126be79535dacc53"
};
export const finishPins = Object.fromEntries(["sphinx-doc__sphinx-9461", "sphinx-doc__sphinx-7889"]
  .map(id => [id, modulePins[id]]));

// Observe only official host events. A successful named edit need not be
// the last change on disk. Commands can edit files too.
export function observeFinish() {
  let last, edit, later = 0;
  return {
    observe({ step_update: step }, at) {
      if (step?.step_type !== "tool" || !["DONE", "COMPLETED", "ERROR", "FAILED"].includes(step.state)) return;
      last = at;
      if (["DONE", "COMPLETED"].includes(step.state) &&
          /^(?:write_file|edit_file|write_to_file|(?:multi_)?replace_file_content)$/.test(step.tool_name)) {
        edit = at;
        later = 0;
      } else if (edit != null) later++;
    },
    summary({ startedAtMs, wallMs }) {
      const tail = at => at >= startedAtMs && at <= startedAtMs + wallMs ? startedAtMs + wallMs - at : null;
      return { afterLastToolMs: tail(last), afterEditToolMs: tail(edit), toolsAfterEdit: tail(edit) == null ? null : later };
    }
  };
}

export function discoveryOrder(index) {
  return [0, 4, 5].includes(index) ? ["control", "treatment"] : ["treatment", "control"];
}

export function modulePrompt(id, issuePrompt) {
  return issuePrompt + "\n\nExpected behavior: " + moduleCases[id].outcome;
}

// Read only the official targeted checks. Never export test names or logs.
export function readModuleTests(dir, runId, model, id) {
  if (!Object.hasOwn(moduleCases, id)) throw new Error("Unknown module case.");
  const file = path.join(dir, "logs/run_evaluation", runId, model, id, "report.json");
  if (!fs.existsSync(file)) return null;
  const score = JSON.parse(fs.readFileSync(file, "utf8"))[id];
  const result = score?.tests_status?.FAIL_TO_PASS;
  if (!score?.patch_successfully_applied || !result) return null;
  return { passed: result.success.map(patchDigest).sort(), failed: result.failure.map(patchDigest).sort() };
}
