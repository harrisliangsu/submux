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

function measure(row, config) {
  const error = !!(row.graderError || row.gradeError);
  const passed = !error && (row.resolved ?? (row.checks[0] === row.checks[1]));
  const workers = [{ model: config.host, tokens: row.hostTokens }, ...row.childTokens];
  const observed = workers.every(r => r.tokens?.some(Boolean));
  const usage = observed ? sumCanonicalUsages(workers.map(({ model, tokens }) => computeCanonicalUsage({
    model, uncachedInputTokens: tokens[0], cachedInputTokens: tokens[1], outputTokens: tokens[2]
  }))) : null;
  return {
    passed, error, checks: row.checks, nonempty: row.patchBytes == null ? null : row.patchBytes > 0,
    passedWithoutTimeout: passed && !row.timedOut,
    delivered: row.hostCompleted == null ? null : passed && row.hostCompleted && !row.timedOut && row.wallMs <= config.timeoutMs,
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
  return {
    passed: count("passed"), passedWithoutTimeout: count("passedWithoutTimeout"),
    delivered: rows.some(r => r.delivered === null) ? null : count("delivered"),
    checks: rows[0].checks ? [0, 1].map(i => sum(rows.map(r => r.checks[i]))) : null,
    nonemptyPatches: rows[0].nonempty === null ? null : count("nonempty"),
    hostSuccessWithoutPass: rows.some(r => r.hostCompleted === null) ? null : rows.filter(r => r.hostCompleted && !r.passed).length,
    gradeErrors: count("error"), timeouts: count("timedOut"), retries: total("retries"),
    wallMs: total("wallMs"), medianWallMs: median(rows.map(r => r.wallMs)),
    delegatedTasks: count("runs"), childRuns: total("runs"), timedWorkerGroups: count("phases")
  };
}

function compareRows(pairs) {
  const left = totals(pairs.map(p => p.left));
  const right = totals(pairs.map(p => p.right));
  const changed = pairs.filter(p => p.left.passed !== p.right.passed);
  const wins = changed.filter(p => p.right.passed).length;
  function usage(key, completeOnly) {
    const available = pairs.filter(p => [p.left, p.right].every(a => a[key] != null && (!completeOnly || a.complete)));
    const cost = side => available.length ? sum(available.map(p => p[side][key])) : null;
    const a = cost("left"), b = cost("right");
    return { n: available.length, left: a, right: b, delta: diff(a, b) };
  }
  return {
    n: pairs.length, left, right,
    delta: Object.fromEntries(["passed", "passedWithoutTimeout", "delivered", "timeouts", "gradeErrors", "wallMs",
      "medianWallMs", "childRuns"].map(k => [k, diff(left[k], right[k])])),
    wins, ties: pairs.length - changed.length, losses: changed.length - wins,
    observed: { estimatedUsd: usage("estimatedUsd", false), equalRateUnits: usage("equalRateUnits", false) },
    complete: { estimatedUsd: usage("estimatedUsd", true), equalRateUnits: usage("equalRateUnits", true) },
    pairs
  };
}

export function report(sample) {
  const { suite, source, version, buildSha256, stage, config } = sample;
  return { suite, source, version, buildSha256, stage, config, arms: ["control", "treatment"],
    ...compareRows(sample.pairs.map(p => ({
      id: p.id, order: p.order, left: measure(p.control, config), right: measure(p.treatment, config)
    }))) };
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
    treatment: changes("treatment"), control: changes("control") };
}

const show = v => v ?? "n/a";
function display(label, result) {
  const { left, right, n, wins, ties, losses } = result;
  const trend = key => show(left[key]) + " -> " + show(right[key]);
  const cost = ({ n, left, right }) => show(left) + " -> " + show(right) + " (" + n + " pairs)";
  return [
    label + "  n=" + n + "  wins/ties/losses " + [wins, ties, losses].join("/"),
    "  passed " + trend("passed") + " | passed without timeout " + trend("passedWithoutTimeout") + " | delivered on time " + trend("delivered"),
    left.checks ? "  checks " + left.checks.join("/") + " -> " + right.checks.join("/") : "  nonempty patches " + trend("nonemptyPatches"),
    "  timeouts " + trend("timeouts") + " | grading errors " + trend("gradeErrors") + " | workers " + trend("childRuns") + " | retries " + trend("retries"),
    "  host success without a pass " + trend("hostSuccessWithoutPass") + " | tasks with workers " + trend("delegatedTasks"),
    "  total ms " + trend("wallMs") + " | median ms " + trend("medianWallMs"),
    "  observed estimates (may be partial) USD " + cost(result.observed.estimatedUsd) + " | units " + cost(result.observed.equalRateUnits),
    "  complete pairs only              USD " + cost(result.complete.estimatedUsd) + " | units " + cost(result.complete.equalRateUnits)
  ].join("\n");
}

export function formatReport(result) {
  if (result.versions) return [
    result.suite + " " + result.versions.join(" -> "),
    display("treatment, before -> after", result.treatment), display("control drift, before -> after", result.control)
  ].join("\n");
  const name = [result.suite, result.source, result.stage, result.version, result.config.protocol?.revision].filter(Boolean);
  return display(name.join(" ") + "  control -> treatment", result);
}
