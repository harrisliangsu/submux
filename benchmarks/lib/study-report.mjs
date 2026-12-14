import { median } from "./isolated-sandbox.mjs";
import { report } from "./report.mjs";
import { contrast, planPairs } from "./study-statistics.mjs";

const names = ["control", "auto", "explicit"];
const sum = values => Number(values.reduce((a, b) => a + b, 0).toFixed(6));
const range = values => {
  const observed = values.filter(Number.isFinite).sort((a, b) => a - b);
  return { n: observed.length, median: observed.length ? median(observed) : null,
    p95: observed[Math.ceil(observed.length * 0.95) - 1] ?? null };
};
const group = (keys, fn) => Object.fromEntries(keys.map(k => [k, fn(k)]));
const metrics = ["equalRateUnits", "estimatedUsd"];
const observed = (rows, key) => rows.every(a => a[key] != null) ? sum(rows.map(a => a[key])) : null;

function arm(raw, result, budget) {
  // A timeout cannot become an on-time delivery, even if Docker is unavailable.
  const inTime = result.hostCompleted && !result.timedOut && result.wallMs <= budget;
  return {
    host: result.hostOutcome, wallMs: result.wallMs, turns: result.agentTurns, toolCalls: result.hostToolCalls,
    deniedActions: result.toolEvents?.deniedActions ?? null,
    submuxDenials: result.toolEvents?.submuxDenied ?? null, mcp: result.mcpStages,
    delegation: result.delegation, phases: result.phases,
    workers: raw.childTokens.map(({ status, permission, probeMs, routingMs, queuedMs, startedMs, finishedMs }) =>
      ({ status, permission, probeMs, routingMs, queuedMs, startedMs, finishedMs })),
    nonempty: result.nonempty, grade: result.error ? null : result.passed,
    delivered: inTime ? result.delivered : false,
    complete: result.complete, equalRateUnits: result.equalRateUnits, estimatedUsd: result.estimatedUsd
  };
}

export function summarizeArm(rows) {
  const count = fn => rows.filter(fn).length;
  const delivered = count(a => a.delivered), unknown = count(a => a.delivered == null);
  const workers = rows.flatMap(a => a.workers);
  const wallMs = observed(rows, "wallMs");
  function metric(key) {
    const available = rows.filter(a => a[key] != null);
    const complete = available.filter(a => a.complete);
    const total = complete.length === rows.length ? observed(complete, key) : null;
    return { observed: available.length, observedSum: available.length ? observed(available, key) : null,
      complete: complete.length, total, perDelivery: total != null && delivered && !unknown ? total / delivered : null };
  }
  return {
    assigned: rows.length, delivered, unknown, possibleDeliveries: [delivered, delivered + unknown],
    passed: count(a => a.grade), nonempty: count(a => a.nonempty), gradeUnknown: count(a => a.grade == null),
    hostOutcomes: group(["answered", "empty", "no_activity", "interrupted", "launch_error", "timeout"],
      key => count(a => a.host === key)),
    wallMs, latencyMs: range(rows.map(a => a.wallMs)),
    wallMsPerDelivery: delivered && !unknown ? wallMs / delivered : null,
    turns: observed(rows, "turns"), toolCalls: observed(rows, "toolCalls"),
    reportedDenials: observed(rows, "deniedActions"), submuxDenials: observed(rows, "submuxDenials"),
    mcpObserved: count(a => a.mcp != null), initialized: count(a => a.mcp?.initialized),
    submitted: count(a => a.mcp?.submit), accepted: count(a => a.delegation.accepted),
    process: count(a => a.delegation.processes), completed: count(a => a.delegation.completed),
    workersMissingProcessEvidence: sum(rows.map(a => a.delegation.missingProcessEvidence)),
    deliveredWithWorker: count(a => a.delegation.completed && a.delivered),
    unfinishedWorkers: workers.filter(w => ["running", "queued"].includes(w.status)).length,
    workerCount: workers.length,
    workerTiming: group(["probeMs", "routingMs", "queuedMs"], key => range(workers.map(w => w[key]))),
    taskTiming: group(["firstDispatchMs", "workerActiveMs", "hostTailMs"], key => range(rows.map(a => a.phases?.[key]))),
    usage: group(metrics, metric)
  };
}

export function paired(rows, left, right) {
  function costs(key, deliveredOnly) {
    const usable = rows.filter(r => [r[left], r[right]].every(a =>
      a.complete && a[key] != null && (!deliveredOnly || a.delivered)));
    const total = name => usable.length ? sum(usable.map(r => r[name][key])) : null;
    return { n: usable.length, left: total(left), right: total(right) };
  }
  const diff = rows.map(r => r[right].wallMs - r[left].wallMs);
  const both = rows.filter(r => r[left].delivered && r[right].delivered);
  function matched(key) {
    return { n: both.length, left: both.length ? observed(both.map(r => r[left]), key) : null,
      right: both.length ? observed(both.map(r => r[right]), key) : null };
  }
  return { ...contrast(rows, left, right), patchOnly: contrast(rows, left, right, "grade"),
    deltaWallMs: sum(diff), pairedLatencyDeltaMs: range(diff),
    complete: group(metrics, key => costs(key, false)),
    bothDelivered: { ...group(["wallMs", "turns", "toolCalls"], matched),
      ...group(metrics, key => costs(key, true)) } };
}

export function summarize(label, rows) {
  return {
    label, tasks: rows.length, repositories: new Set(rows.map(r => r.repo)).size,
    arms: group(names, name => summarizeArm(rows.map(r => r[name]))),
    primary: paired(rows, "control", "auto"),
    controlVsExplicit: paired(rows, "control", "explicit"),
    autoVsExplicit: paired(rows, "auto", "explicit")
  };
}

function context({ buildSha256, config }) {
  // Individual cohorts have distinct instance lists and dataset hashes.
  const { ids, datasetSha256, ...shared } = config.protocol;
  return JSON.stringify([buildSha256, { ...config, protocol: shared }]);
}

export function studyRows(sample, discovery = false) {
  const { config } = sample;
  if (discovery ? config.protocol?.revision !== "swebench-discovery-v1" : config.protocol?.revision !== "swebench-triples-v1") {
    throw new Error(discovery ? "Expected a discovery run." : "Expected a three-arm SWE-bench run.");
  }
  return report(sample).pairs.map(({ id, order, left, right, explicit }, j) => {
    const raw = sample.pairs[j];
    return {
      id, repo: id.replace(/-\d+$/, "").replace("__", "/"), order: order.map(k => k === "treatment" ? "auto" : k),
      control: arm(raw.control, left, config.timeoutMs),
      auto: arm(raw.treatment, right, config.timeoutMs),
      ...(discovery ? {} : { explicit: arm(raw.explicit, explicit, config.timeoutMs) })
    };
  });
}

export function studyReport(samples, labels = []) {
  const seen = new Set();
  const cohorts = samples.map((sample, i) => {
    const { config, buildSha256, version, source } = sample;
    if (config.protocol?.cuePanel) throw new Error("Use bench cues A B to pair crossover conditions.");
    if (config.protocol?.baseline) throw new Error("Use bench discovery for two plugin builds.");
    if (config.protocol?.moduleInputs) throw new Error("Use bench modules to keep task types separate.");
    const rows = studyRows(sample);
    for (const { id } of rows) {
      if (seen.has(id)) throw new Error("Duplicate issue across cohorts.");
      seen.add(id);
    }
    return { ...summarize(labels[i] ?? "sample-" + (i + 1), rows), config, buildSha256, version, source, rows };
  });
  const rows = cohorts.flatMap(c => c.rows);
  const combined = samples.length > 1 && samples.every(s => context(s) === context(samples[0]))
    ? summarize("supplementary", rows) : null;
  const first = cohorts[0].primary;
  const observedD = first.unknown || cohorts[0].repositories !== first.assigned ? null : first.discordant / first.assigned;
  const planning = { gainPp: 10, alpha: 0.05, power: 0.80, firstDiscordance: observedD,
    firstEstimate: observedD == null ? null : planPairs(observedD),
    scenarios: [0.10, 0.25, 0.50, 1].map(d => ({ discordance: d, ...planPairs(d) })) };
  return { format: "submux.study.v1", cohorts, combined, planning };
}

export function formatStudy(result) {
  const show = x => x ?? "n/a";
  const lines = ["Primary outcome: successful host exit within budget and a Docker-accepted patch.",
    "Each arm includes all assignments. Explicit requests are diagnostic. Durations are in seconds."];
  for (const c of [...result.cohorts, result.combined].filter(Boolean)) {
    lines.push("", c.label + " | repositories " + c.repositories + ", issues " + c.tasks,
      "arm          delivered  pass  timeout  no-activity  worker*  median   p95  usage**  tools");
    for (const k of names) {
      const a = c.arms[k];
      const values = [a.delivered + "/" + a.assigned + (a.unknown ? " +" + a.unknown + "?" : ""),
        a.passed, a.hostOutcomes.timeout, a.hostOutcomes.no_activity, a.completed,
        (a.latencyMs.median / 1000).toFixed(1), (a.latencyMs.p95 / 1000).toFixed(1),
        a.usage.equalRateUnits.complete + "/" + a.assigned, show(a.toolCalls)];
      lines.push(k.padEnd(10) + values.map((v,i) => String(v).padStart([12,6,9,13,9,8,6,9,7][i])).join(""));
    }
    const p = c.primary;
    lines.push("Auto minus control: " + show(p.deltaPp) + " pp | missing-data bounds [" + p.identificationPp.join(", ") +
      "] | exploratory 95% interval " + (p.interval95Pp ? "[" + p.interval95Pp.join(", ") + "]" : "n/a"),
      "Wins / losses / both / neither / unknown: " + [p.wins,p.losses,p.both,p.neither,p.unknown].join(" / ") +
      " | exact p " + show(p.twoSidedP) + " | total time difference " + (p.deltaWallMs / 1000).toFixed(1) + " s");
    const times = p.bothDelivered.wallMs;
    if (p.startupSensitivity.affectedPairs) lines.push("If launches without activity had unknown outcomes: [" +
      p.startupSensitivity.boundsPp.join(", ") + "] pp across " + p.assigned + " assignments");
    if (times.n) lines.push("Both delivered (" + times.n + "): host " + (times.left / 1000).toFixed(1) +
      " s, auto " + (times.right / 1000).toFixed(1) + " s");
  }
  if (result.cohorts.length > 1 && !result.combined) lines.push("Conditions differ. Cohorts shown separately.");
  lines.push("", "* Tasks with a completed worker. ** Complete usage records. Small-sample p95 may equal the maximum.",
    "Total time includes early exits. A faster failure does not imply a faster delivery.",
    "See --json for per-issue results, conditional costs, repository sensitivity and sample size scenarios.");
  return lines.join("\n");
}
