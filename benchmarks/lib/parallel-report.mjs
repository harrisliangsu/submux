import { report } from "./report.mjs";
import { finishPins } from "./module-cases.mjs";
import { parallelTiming } from "./parallel-timing.mjs";

const arms = ["solo", "before", "after"];
const total = values => values.length && values.every(Number.isFinite) ?
  Number(values.reduce((s, v) => s + v, 0).toFixed(3)) : null;
const by = (keys, f) => Object.fromEntries(keys.map(k => [k, f(k)]));

function summarize(group) {
  const a = by(arms, arm => {
    const rows = group.filter(r => r.arm === arm);
    const measured = rows.flatMap(r => r.parallel ? [r.parallel] : []);
    const count = fn => rows.filter(fn).length;
    return {
      assigned: rows.length, answeredOnTime: count(r => r.answeredOnTime), clean: count(r => r.clean),
      citedBoth: count(r => r.citations.every(Boolean)),
      withWorker: count(r => r.workers.length), completedWorker: count(r => r.workers.some(w => w.status === "completed")),
      ...by(["wallMs", "tools", "turns", "denied", "submuxDenied", "waitMs", "waitBytes", "waitCalls",
        "afterLastToolMs", "hostReads", "answerBytes"], k => total(rows.map(r => r[k]))),
      complete: count(r => r.complete),
      units: total(rows.map(r => r.complete ? r.units : null)),
      hostUnits: total(rows.map(r => r.complete ? r.hostUnits : null)),
      timedWorkerAssignments: measured.length,
      ...by(["firstDispatchMs", "firstQueueMs", "activeMs", "gapMs", "inWaitMs", "outsideWaitMs",
        "afterWorkersMs", "pickupMs", "afterPickupMs", "readsOfCitedFilesAfterPickup",
        "hostToolsDuringWorkers", "toolsAfterPickup", "firstWaitAfterDispatchMs"],
        k => total(measured.map(p => p[k])))
    };
  });
  return { ...a,
    changeMs: a.after.wallMs - a.before.wallMs,
    changeVsSoloMs: a.after.wallMs - a.solo.wallMs
  };
}

function repairSummary(sample, data) {
  const protocol = sample.config.protocol;
  if (protocol?.revision !== "swebench-finish-v1" || sample.buildSha256 !== data.candidate ||
      protocol.baseline.buildSha256 !== data.settings.before || sample.pairs.length !== Object.keys(finishPins).length) {
    throw new Error("Expected the complete finish study on the same two builds.");
  }
  const pairs = report(sample).pairs;
  return { protocol, budget: sample.config.timeoutMs, rows: sample.pairs.map((p, i) => {
    const arm = (a, b) => ({
      outcome: a.hostOutcome, wallMs: a.wallMs, passed: a.graderError ? null : a.resolved,
      delivered: b.delivered, tools: a.hostToolCalls, turns: a.agentTurns, workers: a.delegatedRunCount,
      units: b.complete ? b.equalRateUnits : null, ...a.finish
    });
    return { id: p.id, order: p.order, before: arm(p.control, pairs[i].left), after: arm(p.treatment, pairs[i].right) };
  }) };
}

export function parallelReport(data, repairs, repeat) {
  if (repeat) {
    const conditions = s => JSON.stringify([s.config, s.pairs.map(p => [p.id, p.tree, p.imageId, p.order])]);
    if (!repairs || conditions(repairs) !== conditions(repeat)) throw new Error("Repair conditions changed.");
  }
  const rows = data.rows.map(({ round, id, arm, record }) => {
    const { calls, events, ...rest } = record;
    return { round, id, arm, ...rest,
      answeredOnTime: record.outcome === "answered" && record.answerBytes > 0 && record.wallMs <= data.settings.budget,
      ...parallelTiming(record) };
  });
  return {
    format: "submux.parallel.report.v1", candidate: data.candidate, settings: data.settings,
    tasks: data.settings.inputs.length, assignments: rows.length, all: summarize(rows),
    perTask: by(data.settings.inputs.map(i => i.id), id => summarize(rows.filter(r => r.id === id))),
    perRound: by([1, 2], n => summarize(rows.filter(r => r.round === n))), rows,
    ...(repairs ? { repairs: repairSummary(repairs, data) } : {}),
    ...(repeat ? { repeat: repairSummary(repeat, data) } : {})
  };
}

export function formatParallel(data) {
  const seconds = n => n == null ? "n/a" : (n / 1000).toFixed(1);
  const lines = [
    "Two read-only tasks, two rounds in reverse order, host alone and two plugin builds.",
    "All assignments count. Citations check source locations only. Usage includes workers in the total.",
    "task arm answered clean cited-both with-worker seconds wait-s tools turns host-units total-units"
  ];
  for (const [task, summary] of Object.entries({ ...data.perTask, all: data.all })) {
    for (const name of arms) {
      const a = summary[name];
      lines.push([task, name, a.answeredOnTime + "/" + a.assigned, a.clean, a.citedBoth, a.withWorker, seconds(a.wallMs),
        seconds(a.waitMs), a.tools, a.turns, a.hostUnits ?? "n/a", a.units ?? "n/a"].join(" "));
    }
  }
  lines.push("Seconds on timed worker assignments only, except queue in ms. Outside a wait need not imply useful work.",
    "arm n pre-dispatch queue-ms active in-wait outside-wait after-worker after-pickup");
  for (const name of ["before", "after"]) {
    const a = data.all[name];
    lines.push([name, a.timedWorkerAssignments, seconds(a.firstDispatchMs), a.firstQueueMs ?? "n/a",
      ...[a.activeMs, a.inWaitMs, a.outsideWaitMs, a.afterWorkersMs, a.afterPickupMs].map(seconds)].join(" "));
  }
  for (const [key, title] of [["repairs", "Separate SWE-bench checks"], ["repeat", "Follow-up on the same issues"]]) {
    if (!data[key]) continue;
    lines.push(title + ". Delivery needs a passing patch and a timely answer.",
      "issue arm outcome passed delivered seconds tools workers seconds-after-edit-tool");
    for (const row of data[key].rows) for (const name of ["before", "after"]) {
      const a = row[name];
      lines.push([row.id, name, a.outcome, a.passed ?? "n/a", a.delivered ?? "n/a", seconds(a.wallMs), a.tools,
        a.workers, seconds(a.afterEditToolMs)].join(" "));
    }
  }
  return lines.join("\n");
}
