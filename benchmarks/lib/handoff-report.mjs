import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { parallelTiming } from "./parallel-timing.mjs";
import { readParallel } from "./parallel-evidence.mjs";
import { controls, gradeControl, order } from "./handoff-controls.mjs";

const count = z.int().nonnegative();
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const outcomes = ["timeout", "answered", "empty", "launch_error", "no_activity", "interrupted"];
const read = file => JSON.parse(fs.readFileSync(file, "utf8"));

function readControls(source, experiment) {
  const data = fs.statSync(source).isDirectory() ? {
    settings: read(path.join(source, "controls.json")),
    rows: order.map(({ id, arm }) => {
      const { record, answer } = read(path.join(source, id + "-" + arm + ".json"));
      return { id, arm, ...record, ...gradeControl(controls.find(t => t.id === id), answer) };
    })
  } : read(source).controls;
  if (!data) return;
  const s = experiment.settings;
  const settings = z.object({
    before: z.literal(s.before), candidate: z.literal(experiment.candidate), host: z.literal(s.host),
    budget: z.literal(120000), platform: z.literal(s.platform), arch: z.literal(s.arch), node: z.literal(s.node),
    agy: z.literal(s.agy), macosKeychain: z.literal(s.macosKeychain), runner: digest
  }).parse(data.settings);
  const row = z.object({
    outcome: z.enum(outcomes), wallMs: count, tools: count, denied: count, bytes: count, read: z.boolean(), clean: z.boolean(),
    comparison: z.enum(["match", "mismatch", "absent"]), verdict: z.enum(["SUPPORTED", "REFUTED", "UNKNOWN"]),
    cited: z.boolean()
  });
  if (data.rows.length !== order.length) throw new Error("Expected all controls.");
  const rows = order.map(({ id, arm }, i) => row.extend({ id: z.literal(id), arm: z.literal(arm) }).parse(data.rows[i]));
  return { settings, rows };
}

export function readHandoff(source, fixtures) {
  const data = readParallel(source, true);
  const extra = fixtures ?? (fs.statSync(source).isDirectory() ? undefined : source);
  if (extra) data.controls = readControls(extra, data);
  return data;
}

// Compare explicit, successful host read requests only. Opening the same file
// at a different location or with unknown bounds is never a contained window.
export function windows(events, pickup) {
  const history = new Map();
  let reads = 0, bounded = 0, overlap = 0, contained = 0, exact = 0;
  for (const e of events) {
    if (e.kind !== "read" || !e.ok) continue;
    if (e.at >= pickup) reads++;
    if (e.file == null || e.start == null || e.end == null) continue;
    const earlier = history.get(e.file) ?? [];
    if (e.at >= pickup) {
      bounded++;
      if (earlier.some(p => p.start <= e.end && e.start <= p.end)) overlap++;
      if (earlier.some(p => p.start <= e.start && e.end <= p.end)) contained++;
      if (earlier.some(p => p.start === e.start && p.end === e.end)) exact++;
    }
    earlier.push(e);
    history.set(e.file, earlier);
  }
  return { reads, bounded, unknown: reads - bounded, overlap, contained, exact };
}

const byArm = (rows, fn) => Object.fromEntries(["before", "after"].map(a => [a, fn(rows.filter(r => r.arm === a))]));
const sum = (rows, key) => rows.length && rows.every(r => Number.isFinite(r[key]))
  ? Number(rows.reduce((n, r) => n + r[key], 0).toFixed(3)) : null;
const totals = (rows, keys) => Object.fromEntries(keys.map(k => [k, sum(rows, k)]));

// Secondary timing split. A long wait can move source work ahead of pickup.
// Use successful reads throughout this split, including inside the worker span.
export function citedReads({ events, workers }, pickup) {
  const cited = new Set(workers.flatMap(w => w.files));
  const reads = events.filter(e => e.ok && e.kind === "read" && e.files?.some(f => cited.has(f)));
  const prior = reads.filter(e => e.at < pickup);
  const active = prior.filter(e => workers.some(w => w.start <= e.at && e.at < w.end));
  const anchored = workers.every(w => w.locations) ? workers.flatMap(w => w.locations) : null;
  const covers = e => anchored.some(([file, line]) => e.files.includes(file) && e.start <= line && line <= e.end);
  return { citedTotal: reads.length, citedBeforePickup: prior.length, citedWhileRunning: active.length,
    citedAfterPickup: reads.length - prior.length, ...(anchored ? {
      numbered: anchored.length, covering: reads.filter(covers).length,
      coveringAfterPickup: reads.filter(e => e.at >= pickup && covers(e)).length
    } : {}) };
}

function summarize(group) {
  return byArm(group, rows => {
    const count = test => rows.filter(test).length;
    const pickups = rows.flatMap(r => r.pickup ? [r.pickup] : []);
    return {
      assigned: rows.length, answered: count(r => r.answered), clean: count(r => r.clean),
      citedBoth: count(r => r.citations.every(Boolean)), withWorker: count(r => r.workers > 0),
      complete: count(r => r.complete), checks: count(r => r.matched + r.mismatched > 0),
      ...totals(rows, ["matched", "mismatched", "wallMs", "hostUnits", "units", "tools", "turns",
        "denied", "submuxDenied", "waitBytes", "waitMs", "waitCalls", "hostReads"]),
      pickups: pickups.length, ...totals(pickups, ["reads", "bounded", "unknown", "overlap", "contained", "exact",
        "readsOfCitedFilesAfterPickup", "toolsAfterPickup", "afterPickupMs", "activeMs",
        "citedTotal", "citedBeforePickup", "citedWhileRunning", "citedAfterPickup",
        "numbered", "covering", "coveringAfterPickup"])
    };
  });
}

function controlReport(sample) {
  const rows = sample.rows.map(r => {
    const task = controls.find(t => t.id === r.id);
    const correct = r.outcome === "answered" && r.wallMs <= sample.settings.budget &&
      r.verdict === (task.supported ? "SUPPORTED" : "REFUTED");
    return { ...r, correct, supported: task.supported };
  });
  return { settings: sample.settings, rows, ...byArm(rows, arm => ({
    assigned: arm.length, correct: arm.filter(r => r.correct).length,
    grounded: arm.filter(r => r.correct && r.read && r.cited && r.clean).length,
    falseAccepts: arm.filter(r => !r.supported && r.verdict === "SUPPORTED").length,
    read: arm.filter(r => r.read).length, clean: arm.filter(r => r.clean).length,
    matches: arm.filter(r => r.comparison === "match").length,
    mismatches: arm.filter(r => r.comparison === "mismatch").length,
    ...totals(arm, ["wallMs", "tools", "denied", "bytes"])
  })) };
}

export function handoffReport(data) {
  const rows = data.rows.map(({ round, id, arm, record: r }) => {
    const { calls, events, workers, units, hostUnits, ...rest } = r;
    const { parallel, ...timing } = parallelTiming(r);
    const pickup = parallel?.afterPickupMs == null ? null : {
      ...parallel, ...windows(events, r.wallMs - parallel.afterPickupMs), ...citedReads(r, r.wallMs - parallel.afterPickupMs)
    };
    const checks = key => calls.reduce((n, c) => n + (c[key] ?? 0), 0);
    return { round, id, arm, ...rest, workers: workers.length, efforts: workers.map(w => w.effort ?? null),
      completed: workers.filter(w => w.status === "completed").length,
      readOnly: workers.every(w => w.permission === "read-only"),
      answered: r.outcome === "answered" && r.answerBytes > 0 && r.wallMs <= data.settings.budget,
      hostUnits: r.complete ? hostUnits : null, units: r.complete ? units : null,
      ...timing, pickup, matched: checks("matched"), mismatched: checks("mismatched") };
  });
  const paired = rows.filter(r => r.answered && r.pickup && rows.some(b =>
    b.id === r.id && b.round === r.round && b.arm !== r.arm && b.answered && b.pickup));
  return {
    format: "submux.handoff.report.v1", candidate: data.candidate, settings: data.settings,
    tasks: data.settings.inputs.length, assignments: rows.length, all: summarize(rows),
    pairedPickups: summarize(paired), perTask: Object.fromEntries(data.settings.inputs.map(({ id }) =>
      [id, summarize(rows.filter(r => r.id === id))])), rows,
    ...(data.controls ? { controls: controlReport(data.controls) } : {})
  };
}

export function formatHandoff(report) {
  const lines = [
    "Two tasks, two rounds. All assignments count. Usage is unavailable on incomplete runs.",
    "Post-pickup counts use measured pickups only. Repeated line requests can be necessary.",
    "task arm answered assigned wall-ms host-units total-units pickups post-ms reads bounded contained checks"
  ];
  for (const [name, summary] of Object.entries({ ...report.perTask, all: report.all, paired: report.pairedPickups })) {
    for (const [arm, r] of Object.entries(summary)) {
      lines.push([name, arm, r.answered, r.assigned, r.wallMs, r.hostUnits, r.units, r.pickups, r.afterPickupMs,
        r.reads, r.bounded, r.contained, r.checks].map(v => v ?? "n/a").join(" "));
    }
  }
  if (report.controls) {
    lines.push("Scripted claims, real hosts. Arm, correct, read with correct verdict and citation, false accepts, assigned.");
    for (const arm of ["before", "after"]) {
      const c = report.controls[arm];
      lines.push([arm, c.correct, c.grounded, c.falseAccepts, c.assigned].join(" "));
    }
  }
  return lines.join("\n");
}
