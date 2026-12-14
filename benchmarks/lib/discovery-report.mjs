import { calibratedRows } from "./module-report.mjs";
import { paired, summarizeArm } from "./study-report.mjs";
import { contrast, eventInterval } from "./study-statistics.mjs";

const versions = ["before", "after"];

function summarizeDiscovery(arms) {
  const totals = summarizeArm(arms);
  const observed = arms.filter(a => a.mcp);
  const count = key => observed.filter(a => a.mcp[key]).length;
  return {
    ...totals,
    status: count("status"), assist: count("assist"), skipped: count("assist_skipped"),
    noRequest: observed.filter(a => a.mcp.initialized && !a.mcp.status && !a.mcp.submit).length,
    deliveredWithoutJob: arms.filter(a => a.delivered && !a.delegation.accepted).length,
    accepted95Pct: eventInterval(totals.accepted, totals.assigned)
  };
}

function group(rows) {
  if (!rows.length) return null;
  const usage = rows.map(r => ({
    repo: r.repo, before: { accepted: !!r.before.delegation.accepted },
    after: { accepted: !!r.after.delegation.accepted }
  }));
  return {
    tasks: rows.length,
    before: summarizeDiscovery(rows.map(r => r.before)),
    after: summarizeDiscovery(rows.map(r => r.after)),
    delivery: paired(rows, "before", "after"),
    acceptance: contrast(usage, "before", "after", "accepted")
  };
}

// Both builds see the same task and have working MCP access. Never pool
// cross-module and local cases or condition the primary contrast on tool use.
export function discoveryReport(sample, checks) {
  const rows = calibratedRows(sample, checks, true).map(({ control, auto, order, ...row }) => ({
    ...row, order: order.map(k => k === "control" ? "before" : "after"), before: control, after: auto
  }));
  const byKind = kind => rows.filter(row => row.kind === kind);
  const cross = rows.filter(row => row.kind !== "local");
  return {
    format: "submux.discovery.v1", version: sample.version, buildSha256: sample.buildSha256,
    config: sample.config, issues: rows.length, assignments: rows.length * 2,
    cross: group(cross), local: group(byKind("local")),
    independent: group(byKind("independent")), coupled: group(byKind("coupled")), rows
  };
}

export function formatDiscovery(data) {
  const show = n => n ?? "n/a";
  const range = xs => xs?.map(x => x.toFixed(1)).join(" to ") ?? "n/a";
  const lines = [
    "Automatic delegation, " + data.config.protocol.baseline.version + " -> " + data.version +
      ". " + data.issues + " paired issues, " + data.assignments + " assignments.",
    "Delivery requires text, an on-time host exit and an official passing patch.",
    "Counts include non-use. Connecting does not show what the model considered.",
    "Columns from ready to worker count tasks with each event. Tools and turns are host totals."
  ];
  for (const name of ["cross", "local", "independent", "coupled"]) {
    const g = data[name];
    if (!g) continue;
    const d = g.delivery;
    lines.push("", name + " | " + g.tasks + " pairs",
      "build    delivered  ready  status  assist  skip  submit  accepted  worker  tools  turns  seconds");
    for (const v of versions) {
      const a = g[v];
      const observed = x => a.mcpObserved === a.assigned ? x : "n/a";
      const fields = [a.delivered + "/" + a.assigned + (a.unknown ? " +?" : ""), observed(a.initialized),
        observed(a.status), observed(a.assist), observed(a.skipped), observed(a.submitted), a.accepted, a.completed,
        show(a.toolCalls), show(a.turns), (a.wallMs / 1000).toFixed(1)];
      lines.push(v.padEnd(8) + fields.map((x, i) => String(x).padStart([10, 7, 8, 8, 6, 8, 10, 8, 7, 7, 9][i])).join(""));
    }
    lines.push("Delivery change (pp) " + show(d.deltaPp?.toFixed(1)) + " | exploratory 95% interval " + range(d.interval95Pp));
    if (d.startupSensitivity.affectedPairs) lines.push("If silent exits were unknown (pp) " + range(d.startupSensitivity.boundsPp));
    const u = d.bothDelivered.equalRateUnits;
    lines.push("Weighted host + worker usage on jointly delivered complete pairs (" + u.n + ") " + show(u.left) + " -> " + show(u.right));
  }
  lines.push("", "Independent and coupled are subsets of cross. Worker means a completed worker.",
    "Usage uses fixed weights. Use --json for missing grades, denials, per-issue checks and timing.");
  return lines.join("\n");
}
