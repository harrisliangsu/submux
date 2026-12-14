import { z } from "zod";
import { moduleCases } from "./module-cases.mjs";
import { studyRows, summarize } from "./study-report.mjs";
import { contrast, eventInterval } from "./study-statistics.mjs";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const score = z.object({ resolved: z.boolean(), passed: z.array(hash), failed: z.array(hash) });
const reference = z.object({
  format: z.literal("submux.modules.preflight.v1"),
  harnessVersion: z.string(),
  cases: z.record(z.string(), z.object({
    imageId: z.string().regex(/^sha256:[0-9a-f]{64}$/), referenceSha256: hash, testSha256: hash,
    full: score, untouched: score, left: score.optional(), right: score.optional()
  }))
});
const ids = Object.keys(moduleCases);
const names = ["control", "auto", "explicit"];

function sameChecks(result, expected) {
  const all = [...result.passed, ...result.failed];
  return new Set(all).size === all.length && all.length === expected.length && expected.every(id => all.includes(id));
}

// A failed partial patch alone is insufficient. Classify each originally
// failing check by which of the two disjoint partial fixes can satisfy it.
export function calibrate(id, c) {
  const all = c.full.passed;
  if (!c.full.resolved || c.full.failed.length || !all.length || !sameChecks(c.full, all) ||
      c.untouched.resolved || !c.untouched.failed.length || !sameChecks(c.untouched, all)) {
    throw new Error("Unverified full or untouched reference for " + id);
  }
  const target = c.untouched.failed;
  if (!moduleCases[id].parts) {
    if (c.left || c.right || target.length > 2) throw new Error("Unexpected local reference for " + id);
    return { kind: "local", all, groups: { local: target } };
  }
  if (![c.left, c.right].every(p => p && !p.resolved && sameChecks(p, all) &&
      p.failed.some(key => target.includes(key)))) throw new Error("Missing partial evidence for " + id);
  const groups = { left: [], right: [], joint: [], either: [] };
  for (const key of target) {
    const l = c.left.passed.includes(key), r = c.right.passed.includes(key);
    groups[l && r ? "either" : l ? "left" : r ? "right" : "joint"].push(key);
  }
  const kind = groups.left.length && groups.right.length ? "independent" : "coupled";
  return { kind, all, groups };
}

function measure(arm, raw, calibration) {
  const checks = raw.moduleTests;
  if ((checks && (!raw.patchBytes || !sameChecks(checks, calibration.all))) ||
      (arm.grade && (!checks || checks.failed.length))) {
    throw new Error("Official tests disagree with preflight.");
  }
  const parts = Object.fromEntries(Object.entries(calibration.groups).filter(([, keys]) => keys.length)
    .map(([group, keys]) => [group, {
      size: keys.length, passed: !checks || arm.grade == null ? null : keys.filter(key => checks.passed.includes(key)).length
    }]));
  return { ...arm, parts, delivered: arm.host === "answered" ? arm.delivered : false };
}

function stratum(label, rows) {
  if (!rows.length) return null;
  const summary = summarize(label, rows);
  for (const key of names) {
    const values = rows.map(row => row[key]);
    const count = fn => values.filter(fn).length;
    const arm = summary.arms[key];
    Object.assign(arm, {
      statusRequests: count(a => a.mcp?.status),
      directAdvice: count(a => a.mcp?.direct),
      handoffAdvice: count(a => a.mcp?.single || a.mcp?.plan),
      accepted95Pct: eventInterval(arm.accepted, arm.assigned),
      deliveredWithoutAcceptedWork: count(a => a.delivered && !a.delegation.accepted),
      submittedWithoutWorker: count(a => a.mcp?.submit && !a.delegation.accepted)
    });
  }
  return summary;
}

export function calibratedRows(sample, checks, discovery = false) {
  const ref = reference.parse(checks);
  const p = sample.config.protocol;
  if (!p?.catalogPinned || p.cuePanel || p.moduleInputs?.length !== ids.length ||
      p.harnessVersion !== ref.harnessVersion || JSON.stringify(p.ids) !== JSON.stringify(ids) ||
      Object.keys(ref.cases).length !== ids.length) throw new Error("Expected the full module study and matched preflight.");
  return studyRows(sample, discovery).map((row, i) => {
    const c = ref.cases[row.id], raw = sample.pairs[i];
    if (!c || c.imageId !== raw.imageId || c.referenceSha256 !== p.moduleInputs[i][0] ||
        c.testSha256 !== p.moduleInputs[i][1]) {
      throw new Error("Reference, tests or Docker image changed. Supply the matching preflight for " + row.id);
    }
    const calibration = calibrate(row.id, c);
    const result = { id: row.id, repo: row.repo, kind: calibration.kind, order: row.order };
    for (const key of discovery ? ["control", "auto"] : names) {
      result[key] = measure(row[key], raw[key === "auto" ? "treatment" : key], calibration);
    }
    return result;
  });
}

export function moduleReport(sample, checks) {
  const rows = calibratedRows(sample, checks);
  const cross = rows.filter(r => r.kind !== "local"), local = rows.filter(r => r.kind === "local");
  const accepted = row => ({ host: row.auto.host, accepted: row.auto.delegation.accepted > 0 });
  const matched = cross.map(row => {
    const other = local.find(r => r.repo === row.repo);
    return { repo: row.repo, cross: accepted(row), local: accepted(other) };
  });
  return {
    format: "submux.modules.v1", version: sample.version, buildSha256: sample.buildSha256, config: sample.config,
    repositories: matched.length, issues: rows.length, assignments: rows.length * names.length,
    cross: stratum("cross", cross), local: stratum("local", local),
    independent: stratum("independent", cross.filter(r => r.kind === "independent")),
    coupled: stratum("coupled", cross.filter(r => r.kind === "coupled")),
    automaticUse: contrast(matched, "local", "cross", "accepted"), rows
  };
}

export function formatModules(result) {
  const show = x => x ?? "n/a";
  const range = values => values ? values.map(x => x.toFixed(1)).join(" to ") : "n/a";
  const lines = [
    result.repositories + " repositories, " + result.issues + " issues, " + result.assignments + " host runs.",
    "Delivery requires a nonempty answer on time and an official Docker pass. Explicit is diagnostic.",
    "Each count is per assigned issue, including non-use. Independent tasks have a distinct check for each side."
  ];
  for (const group of [result.cross, result.local, result.independent, result.coupled].filter(Boolean)) {
    lines.push("", group.label + " | issues " + group.tasks,
      "arm         delivery  patch   ready  status  submit  accepted  worker*  timeout  silent  tools  seconds  usage**");
    for (const key of names) {
      const a = group.arms[key];
      const event = count => a.mcpObserved === a.assigned ? count : "n/a";
      const fields = [a.delivered + "/" + a.assigned + (a.unknown ? " +?" : ""), a.passed,
        event(a.initialized), event(a.statusRequests), event(a.submitted), a.accepted, a.completed,
        a.hostOutcomes.timeout, a.hostOutcomes.no_activity + a.hostOutcomes.launch_error,
        show(a.toolCalls), (a.wallMs / 1000).toFixed(1), a.usage.equalRateUnits.complete + "/" + a.assigned];
      lines.push(key.padEnd(10) + fields.map((f,i) => String(f).padStart([10,7,8,8,8,10,9,9,8,7,9,9][i])).join(""));
    }
    const d = group.primary;
    lines.push("Auto minus control (pp) " + show(d.deltaPp?.toFixed(1)) + " | exploratory 95% interval " + range(d.interval95Pp) +
      " | auto acceptance 95% interval (%) " + range(group.arms.auto.accepted95Pct));
    if (d.startupSensitivity.affectedPairs) lines.push("If silent starts were unknown (pp) " + range(d.startupSensitivity.boundsPp));
    for (const [name, pair] of [["auto", d], ["explicit", group.controlVsExplicit]]) {
      const { equalRateUnits: use, wallMs, toolCalls } = pair.bothDelivered;
      if (!wallMs.n) continue;
      lines.push("Control -> " + name + " on joint deliveries (" + wallMs.n + ") | seconds " +
        (wallMs.left / 1000).toFixed(1) + " -> " + (wallMs.right / 1000).toFixed(1) +
        " | tools " + show(toolCalls.left) + " -> " + show(toolCalls.right) +
        " | weighted use (" + use.n + ") " + show(use.left) + " -> " + show(use.right));
    }
  }
  const use = result.automaticUse;
  lines.push("", "Automatic acceptance, cross minus local within repositories (pp) " + show(use.deltaPp) +
    " | exploratory 95% interval " + range(use.interval95Pp),
    "", "Targeted checks passed by part (control / auto / explicit). A dash means no check result.");
  for (const row of result.rows) {
    const groups = Object.entries(row.control.parts).map(([key, { size }]) =>
      key + " (" + size + ") " + names.map(name => row[name].parts[key].passed ?? "-").join("/"));
    lines.push(row.id.padEnd(28) + " " + groups.join("  "));
  }
  lines.push("", "Ready means MCP initialized. Silent includes launch errors and exits without activity.",
    "* Completed worker. ** Complete usage. Arm totals include failed starts.",
    "Subsets overlap the cross-module group. A completed worker alone does not show causal benefit.",
    "Use --json for per-issue check coverage, paired changes and incomplete grades.");
  return lines.join("\n");
}
