import { matchedP } from "./paired.mjs";
import { assertComparable } from "./evidence.mjs";
import { computeCanonicalUsage, median, sumCanonicalUsages } from "./isolated-sandbox.mjs";

const sum = values => Number(values.reduce((a, b) => a + b, 0).toFixed(6));
const diff = (a, b) => a == null || b == null ? null : Number((b - a).toFixed(6));

// Union of actual running intervals. Concurrent workers must not inflate wall time.
function phases(row) {
  const runs = row.childTokens;
  const duration = row.wallMs - row.retryMs;
  if (!runs.length || runs.some(r => r.enqueuedMs == null || r.startedMs == null || r.finishedMs == null ||
    r.enqueuedMs > r.startedMs || r.startedMs > r.finishedMs || r.finishedMs > duration)) return null;
  let end = 0, active = 0;
  for (const r of [...runs].sort((a, b) => a.startedMs - b.startedMs)) {
    active += Math.max(0, r.finishedMs - Math.max(end, r.startedMs));
    end = Math.max(end, r.finishedMs);
  }
  return {
    firstDispatchMs: row.retryMs + Math.min(...runs.map(r => r.enqueuedMs)),
    workerActiveMs: active, hostTailMs: duration - end,
    workerQueueMs: runs.map(r => r.startedMs - r.enqueuedMs),
    workerFirstEventMs: runs.map(r => r.firstEventMs)
  };
}

// A daemon receipt, a registered worker process and a passing workspace
// answer different questions. Older reports may have only the receipt.
function delegation(row) {
  const children = row.childTokens;
  const stages = row.mcpStages;
  const registered = children.filter(c => c.processStartMs != null);
  const known = children.every(c => c.processStartMs !== undefined);
  const completed = registered.filter(c => c.status === "completed");
  const state = completed.length ? "worker_completed" :
    registered.length ? "process_observed" :
    children.length ? (known ? "no_process_observed" : "accepted_only") :
    stages?.submit_error ? "submission_error" :
    stages?.assist_skipped && stages.assist_skipped === stages.submit ? "assist_skipped" :
    stages?.submit ? "submitted_no_record" :
    stages?.direct ? "direct_advice" :
    stages?.single || stages?.plan ? "advice_only" :
    stages?.status ? "status_only" :
    row.toolEvents?.submuxDenied ? "permission_denied" :
    stages?.initialized ? "connected_no_call" :
    stages?.loaded ? "no_handshake_observed" :
    stages ? "no_load_observed" : "unobserved";
  const startTimes = registered.filter(c => c.startedMs != null).map(c => c.startedMs + c.processStartMs);
  return {
    state, accepted: children.length, processes: registered.length,
    missingProcessEvidence: children.filter(c => c.processStartMs === undefined).length,
    completed: completed.length,
    missingWorkerOutcome: registered.some(c => c.status === undefined),
    firstProcessMs: startTimes.length ? row.retryMs + Math.min(...startTimes) : null
  };
}

function measure(row, config) {
  const error = !!(row.graderError || row.gradeError);
  const passed = !error && (row.resolved ?? (row.checks[0] === row.checks[1]));
  const delivered = error || row.hostCompleted == null ? null : passed && row.hostCompleted &&
    !row.timedOut && row.wallMs <= config.timeoutMs;
  const writes = row.writes;
  const verifiedWrite = !writes || delivered == null ? null : delivered &&
    writes.sourceFiles > 0 && writes.testFiles > 0 && writes.testsOk && writes.testsPassed > 0;
  const workers = [{ model: config.host, tokens: row.hostTokens }, ...row.childTokens];
  const observed = workers.every(r => r.tokens?.some(Boolean));
  const usage = observed ? sumCanonicalUsages(workers.map(({ model, tokens }) => computeCanonicalUsage({
    model, uncachedInputTokens: tokens[0], cachedInputTokens: tokens[1], outputTokens: tokens[2]
  }))) : null;
  return {
    delegation: delegation(row), hostOutcome: row.hostOutcome, mcpStages: row.mcpStages, writes: row.writes,
    passed, error, checks: row.checks, nonempty: row.patchBytes == null ? null : row.patchBytes > 0,
    passedWithoutTimeout: passed && !row.timedOut,
    delivered, verifiedWrite,
    agentTurns: row.agentTurns, hostToolCalls: row.hostToolCalls, toolEvents: row.toolEvents,
    workspaceChanged: row.workspaceChanged, hostCompleted: row.hostCompleted,
    wallMs: row.wallMs, timedOut: row.timedOut, runs: row.delegatedRunCount, retries: row.retries,
    complete: observed && row.usageIncomplete === false && !row.timedOut && row.hostCompleted === true && !row.retries,
    estimatedUsd: usage?.estimatedUsd ?? null, equalRateUnits: usage?.equalRateUnits ?? null, phases: phases(row)
  };
}

function totals(rows) {
  const count = key => rows.filter(r => r[key]).length;
  const total = key => sum(rows.map(r => r[key]));
  const writesChecked = rows.filter(r => r.verifiedWrite != null).length;
  const processKnown = rows.every(r => !r.delegation.missingProcessEvidence);
  const outcomeKnown = processKnown && rows.every(r => !r.delegation.missingWorkerOutcome);
  return {
    passed: count("passed"), passedWithoutTimeout: count("passedWithoutTimeout"),
    delivered: rows.some(r => r.delivered === null) ? null : count("delivered"),
    graded: rows.length - count("error"),
    checks: rows[0].checks ? [0, 1].map(i => sum(rows.filter(r => !r.error).map(r => r.checks[i]))) : null,
    nonemptyPatches: rows[0].nonempty === null ? null : count("nonempty"),
    hostSuccessWithoutPass: rows.some(r => r.hostCompleted == null) ? null : rows.filter(r => !r.error && r.hostCompleted && !r.passed).length,
    gradeErrors: count("error"), timeouts: count("timedOut"), retries: total("retries"),
    wallMs: total("wallMs"), medianWallMs: median(rows.map(r => r.wallMs)),
    delegatedTasks: count("runs"), childRuns: total("runs"), timedWorkerGroups: count("phases"),
    writesChecked, verifiedWrites: writesChecked ? count("verifiedWrite") : null,
    tasksWithProcess: processKnown ? rows.filter(r => r.delegation.processes).length : null,
    tasksWithCompletedWorker: outcomeKnown ? rows.filter(r => r.delegation.completed).length : null,
    deliveredWithWorker: outcomeKnown && rows.every(r => r.delivered != null)
      ? rows.filter(r => r.delivered && r.delegation.completed).length : null,
    unknownProcessRuns: sum(rows.map(r => r.delegation.missingProcessEvidence))
  };
}

function pairedOutcome(pairs, key) {
  let wins = 0, losses = 0, bothPassed = 0, bothFailed = 0, ungraded = 0, unknown = 0;
  for (const { left, right } of pairs) {
    if (left.error || right.error) ungraded++;
    else if (left[key] == null || right[key] == null) unknown++;
    else if (left[key] && right[key]) bothPassed++;
    else if (left[key]) losses++;
    else if (right[key]) wins++;
    else bothFailed++;
  }
  return {
    compared: pairs.length - ungraded - unknown, ungraded, unknown,
    wins, ties: bothPassed + bothFailed, losses, bothPassed, bothFailed,
    discordant: wins + losses, twoSidedP: matchedP(wins, losses)
  };
}

function compareRows(pairs) {
  const left = totals(pairs.map(p => p.left));
  const right = totals(pairs.map(p => p.right));
  const grade = pairedOutcome(pairs, "passed");
  const delivery = pairedOutcome(pairs, "delivered");
  function usage(key, completeOnly, deliveredOnly = false) {
    const available = pairs.filter(p => [p.left, p.right].every(a =>
      a[key] != null && (!completeOnly || a.complete) && (!deliveredOnly || a.delivered)));
    const cost = side => available.length ? sum(available.map(p => p[side][key])) : null;
    const a = cost("left"), b = cost("right");
    return { n: available.length, left: a, right: b, delta: diff(a, b) };
  }
  return {
    n: pairs.length, left, right,
    delta: Object.fromEntries(["passed", "passedWithoutTimeout", "delivered", "timeouts", "gradeErrors", "wallMs",
      "medianWallMs", "childRuns", "tasksWithProcess", "tasksWithCompletedWorker", "deliveredWithWorker"].map(k => [k, diff(left[k], right[k])])),
    wins: grade.wins, ties: grade.ties, losses: grade.losses, ungraded: grade.ungraded,
    paired: { grade, delivery },
    observed: { estimatedUsd: usage("estimatedUsd", false), equalRateUnits: usage("equalRateUnits", false) },
    complete: { estimatedUsd: usage("estimatedUsd", true), equalRateUnits: usage("equalRateUnits", true) },
    deliveredComplete: { estimatedUsd: usage("estimatedUsd", true, true), equalRateUnits: usage("equalRateUnits", true, true) },
    pairs
  };
}

export function report(sample) {
  const { suite, source, version, buildSha256, stage, config } = sample;
  const arms = sample.pairs[0].explicit ? ["control", "treatment", "explicit"] : ["control", "treatment"];
  const rows = sample.pairs.map(p => ({
    id: p.id, order: p.order, left: measure(p.control, config), right: measure(p.treatment, config),
    ...(p.explicit ? { explicit: measure(p.explicit, config) } : {})
  }));
  const result = { suite, source, version, buildSha256, stage, config, arms, ...compareRows(rows) };
  if (arms.length === 3) {
    // Report all contrasts on the same assigned tasks, including non-triggers.
    for (const [key, left] of [["controlVsExplicit", "left"], ["autoVsExplicit", "right"]]) {
      const { pairs, ...stats } = compareRows(rows.map(row => ({ left: row[left], right: row.explicit })));
      result[key] = stats;
    }
  }
  return result;
}

export function compare(before, after) {
  assertComparable(before, after);
  function changes(arm) {
    return compareRows(before.pairs.map((p, i) => ({
      id: p.id, order: p.order, left: measure(p[arm], before.config), right: measure(after.pairs[i][arm], after.config)
    })));
  }
  return { suite: before.suite, arms: ["before", "after"], config: before.config,
    versions: [before.version, after.version], builds: [before.buildSha256, after.buildSha256],
    treatment: changes("treatment"), control: changes("control"),
    ...(before.pairs[0].explicit ? { explicit: changes("explicit") } : {}) };
}

const show = v => v ?? "n/a";
function display(label, result) {
  const { left, right, n, paired } = result;
  const outcome = (name, s) => "  " + name + " " + s.compared + "/" + n +
    " wins/ties/losses " + [s.wins, s.ties, s.losses].join("/") +
    " | ungraded " + s.ungraded + " | unknown " + s.unknown +
    " | discordant " + s.discordant + " | exact two-sided p " + show(s.twoSidedP);
  const trend = key => show(left[key]) + " -> " + show(right[key]);
  const cost = ({ n, left, right }) => show(left) + " -> " + show(right) + " (" + n + " pairs)";
  return [
    label + "  n=" + n,
    outcome("artifact", paired.grade), outcome("on time", paired.delivery),
    "  graded " + trend("graded"),
    "  passed " + trend("passed") + " | passed without timeout " + trend("passedWithoutTimeout") + " | delivered on time " + trend("delivered"),
    left.checks ? "  checks " + left.checks.join("/") + " -> " + right.checks.join("/") : "  nonempty patches " + trend("nonemptyPatches"),
    "  timeouts " + trend("timeouts") + " | grading errors " + trend("gradeErrors") + " | accepted runs " + trend("childRuns") + " | retries " + trend("retries"),
    "  host success without a pass " + trend("hostSuccessWithoutPass") + " | tasks with receipts " + trend("delegatedTasks"),
    "  tasks with observed processes " + trend("tasksWithProcess") + " | with a completed worker " + trend("tasksWithCompletedWorker") +
      " | delivered with a completed worker " + trend("deliveredWithWorker") + " | runs missing process evidence " + trend("unknownProcessRuns"),
    ...(left.writesChecked || right.writesChecked ? [
      "  verified writes " + trend("verifiedWrites") + " | write tasks checked " + trend("writesChecked")
    ] : []),
    "  total ms " + trend("wallMs") + " | median ms " + trend("medianWallMs"),
    "  observed estimates (may be partial) USD " + cost(result.observed.estimatedUsd) + " | units " + cost(result.observed.equalRateUnits),
    "  complete pairs only              USD " + cost(result.complete.estimatedUsd) + " | units " + cost(result.complete.equalRateUnits),
    "  both delivered with complete use USD " + cost(result.deliveredComplete.estimatedUsd) + " | units " + cost(result.deliveredComplete.equalRateUnits)
  ].join("\n");
}

export function formatReport(result) {
  if (result.versions) return [
    result.suite + " " + result.versions.join(" -> "),
    display("treatment, before -> after", result.treatment), display("control drift, before -> after", result.control),
    ...(result.explicit ? [display("explicit, before -> after", result.explicit)] : [])
  ].join("\n");
  const name = [result.suite, result.source, result.stage, result.version, result.config.protocol?.revision].filter(Boolean);
  if (result.config.protocol?.allowSubmuxTools != null) {
    name.push(result.config.protocol.allowSubmuxTools ? "MCP grants: status/run/wait" : "host default permissions");
  }
  if (!result.controlVsExplicit) return display(name.join(" ") + "  control -> treatment", result);
  return [
    display(name.join(" ") + "  control -> auto", result),
    display("control -> explicit", result.controlVsExplicit),
    display("auto -> explicit", result.autoVsExplicit),
    ...result.pairs.map(p => p.id + "  " + [["control", p.left], ["auto", p.right], ["explicit", p.explicit]]
      .map(([arm, r]) => arm + " " + r.hostOutcome + (arm === "control" ? "" : "/" + r.delegation.state) +
        " " + r.checks.join("/") + (r.writes ? " src/tests " + r.writes.sourceFiles + "/" + r.writes.testFiles +
          " tests passed " + (r.writes.testsOk ? show(r.writes.testsPassed) : "failed") : "")).join(" | "))
  ].join("\n");
}


// One row per assigned arm, including host failures and auto runs that stayed local.
export function formatDelegationReport(results) {
  const seconds = ms => ms == null ? "-" : (ms / 1000).toFixed(1);
  const rows = [["Trial", "Task", "Arm", "Host", "Checks", "Runs/PIDs/done", "Verified", "Wall", "Dispatch", "Tail", "Units"]];
  for (const result of results) {
    for (const task of result.pairs) {
      for (const [label, item] of [["host", task.left], ["auto", task.right], ["explicit", task.explicit]]) {
        const d = item.delegation;
        const observed = d.missingProcessEvidence === 0;
        rows.push([result.trial, task.id, label, item.hostOutcome, item.checks.join("/"),
          [d.accepted, observed ? d.processes : "?", observed && !d.missingWorkerOutcome ? d.completed : "?"].join("/"),
          item.verifiedWrite == null ? "?" : item.verifiedWrite ? "yes" : "no",
          seconds(item.wallMs), seconds(item.phases?.firstDispatchMs), seconds(item.phases?.hostTailMs),
          item.complete && item.equalRateUnits != null ? item.equalRateUnits.toFixed(1) : "-"]);
      }
    }
  }
  const widths = rows[0].map((_, i) => Math.max(...rows.map(row => row[i].length)));
  return [
    "Composite tasks with default host permissions and two trials with session grants.",
    ...rows.map(row => row.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd()),
    "Counts show receipts, registered processes and completed workers. Verified requires delivery, edits and tests.",
    "Seconds to first dispatch and after last finish are parts of wall time. Units use complete token records only.",
    "A dash indicates missing or inapplicable data. These samples do not establish a general speed or cost advantage."
  ].join("\n");
}
