import { assertComparable } from "./evidence.mjs";
import { cueCondition, cueIssues } from "./repository-study.mjs";
import { paired, studyReport, summarizeArm } from "./study-report.mjs";

// Keep assignment even if the plugin never initialized or the host did not
// delegate. A clock reaching the plugin does not prove the model acted on it.
function summarize(rows) {
  const count = test => rows.filter(test).length;
  return {
    ...summarizeArm(rows),
    hostSuccessAndPass: count(r => r.hostSuccessAndPass),
    statusRequests: count(r => r.mcp?.status),
    clockConfigured: count(r => r.mcp?.deadline),
    clockReceipts: count(r => r.mcp?.budget),
    clockReceiptCount: rows.reduce((sum, r) => sum + (r.mcp?.budget ?? 0), 0)
  };
}

function strict(arm) {
  return { ...arm, hostSuccessAndPass: arm.delivered,
    delivered: arm.host === "answered" ? arm.delivered : false };
}

function withoutPanel(sample) {
  const { cuePanel, ...protocol } = sample.config.protocol;
  return { ...sample, config: { ...sample.config, protocol } };
}

export function cueReport(first, second) {
  if (first.config.protocol?.cuePanel !== "a" || second.config.protocol?.cuePanel !== "b" ||
      first.buildSha256 !== second.buildSha256 || first.version !== second.version ||
      !first.config.protocol.catalogPinned || first.config.protocol.revision !== "swebench-triples-v1" ||
      JSON.stringify(first.config.protocol.ids) !== JSON.stringify(Object.keys(cueIssues))) {
    throw new Error("Expected matching A and B cue panels from one build.");
  }
  const a = withoutPanel(first), b = withoutPanel(second);
  assertComparable(a, b);
  const panels = [a, b].map(sample => studyReport([sample]).cohorts[0].rows);

  function compare(arm) {
    const rows = panels[0].map(({ id, repo }, i) => {
      // Report drift in the actual order of the two independent controls.
      const reverse = arm !== "control" && cueCondition("a", id, arm === "auto" ? "treatment" : arm).candidate;
      const [beforePanel, afterPanel] = reverse ? [1, 0] : [0, 1];
      return { id, repo, order: reverse ? "BA" : "AB",
        before: strict(panels[beforePanel][i][arm]), after: strict(panels[afterPanel][i][arm]) };
    });
    return {
      before: summarize(rows.map(row => row.before)), after: summarize(rows.map(row => row.after)),
      difference: paired(rows, "before", "after"), rows
    };
  }
  return {
    format: "submux.cues.v1", version: a.version, buildSha256: a.buildSha256, config: a.config,
    issues: a.pairs.length, assignments: 6 * a.pairs.length,
    control: compare("control"), discovery: compare("auto"), clock: compare("explicit")
  };
}

export function formatCues(result) {
  const lines = [
    result.issues + " independent issues, " + result.assignments + " host runs, " + result.config.timeoutMs / 1000 + " s each.",
    "Delivery requires an on-time nonempty answer and a Docker pass. Controls show repeat drift.",
    "Each row includes all assignments. Values show before -> after. Small pilot, no general benefit inferred."
  ];
  for (const key of ["control", "discovery", "clock"]) {
    const { before, after, difference } = result[key];
    const trend = fn => [before, after].map(a => fn(a) ?? "n/a").join(" -> ");
    lines.push("", key + " | delivered " + trend(a => a.delivered) +
      " | unknown " + trend(a => a.unknown) + " | patch pass " + trend(a => a.passed) +
      " | timeout " + trend(a => a.hostOutcomes.timeout) + " | no activity " + trend(a => a.hostOutcomes.no_activity),
      "  status " + trend(a => a.statusRequests) + " | submitted " + trend(a => a.submitted) +
      " | clock seen in receipts " + trend(a => a.clockReceipts) +
      " | unfinished workers " + trend(a => a.unfinishedWorkers),
      "  host tools " + trend(a => a.toolCalls) + " | wall seconds " + trend(a => (a.wallMs / 1000).toFixed(1)) +
      " | complete usage " + trend(a => a.usage.equalRateUnits.complete),
      "  change (pp) " + (difference.deltaPp ?? "unknown") +
      " | exploratory 95% interval " + (difference.interval95Pp?.join(" to ") ?? "n/a"));
    const sensitivity = difference.startupSensitivity;
    if (sensitivity.affectedPairs) lines.push("  treating silent starts as unknown (pp) " +
      sensitivity.boundsPp.join(" to ") + " | affected pairs " + sensitivity.affectedPairs);
    const units = difference.bothDelivered.equalRateUnits;
    lines.push("  weighted usage on jointly delivered, fully measured pairs (" + units.n + ") " +
      (units.n ? units.left + " -> " + units.right : "n/a"));
  }
  lines.push("", "Weights per 1k tokens: 1 input, 0.1 cached input, 6 output. Use --json for individual results.");
  return lines.join("\n");
}
