import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createDefaultConfig } from "../../dist/shared/schema.js";
import { TelemetryLedger } from "../../dist/daemon/telemetry.js";

// Regrade from counts. A missing verdict is not a failed test or a positive vote.
function report({ version, model, reasoningEffort, permission, trials }) {
  const sum = fn => trials.reduce((n, trial) => n + Number(fn(trial)), 0);
  let captured = 0, correct = 0, accepted = 0;
  for (const { grade, workers, review } of trials) {
    const [worker] = workers;
    if (workers.length !== 1 || worker.model !== model || worker.effort !== reasoningEffort ||
        worker.permission !== permission) throw Error("Incomparable worker");
    const passed = worker.status === "completed" && grade.total === 8 && grade.passed === 8 &&
      grade.filesChanged === 4 && grade.tests.length === 2 && grade.tests.every(n => n >= 42);
    const expected = passed ? "accepted" : "failed";
    if (review.expected !== expected) throw Error("Host grade mismatch");
    if (passed) accepted++;
    if (review.captured) captured++;
    if (review.captured === expected) correct++;
  }
  return { version, tasks:trials.length, accepted, captured, correct, mismatches:captured - correct,
    ratings:sum(t => t.review.rated), passed:sum(t => t.grade.passed), checks:sum(t => t.grade.total),
    workers:sum(t => t.workers.length), statusCalls:sum(t => t.review.traffic.submux_status),
    runCalls:sum(t => t.review.traffic.submux_run), waitCalls:sum(t => t.review.traffic.submux_wait),
    wallMs:sum(t => t.wallMs), totalTokens:sum(t => t.workers[0].usage.totalTokens) };
}

// Exercise the installed collector separately from the recorded observations.
async function replay() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "submux-verdict-"));
  const ledger = new TelemetryLedger(dir);
  try {
    const cfg = createDefaultConfig();
    const now = new Date().toISOString();
    const runId = "trial";
    const step = { stepId:"edit", executor:"submux", dependsOnSteps:[], latestRunId:runId, runIds:[runId] };
    const observe = (status, revision) => {
      ledger.recordPlan({ revision, steps:[{ ...step, status }] },
        { planPatch:{ updateSteps:[{ stepId:step.stepId, status }] } });
      return ledger.listRecent()[0]?.planVerdict?.status ?? "unknown";
    };
    ledger.recordRunOutcome({ runId, sessionId:runId, turnIndex:1, model:"sample", backend:"codex",
      reasoningEffort:"medium", permission:"workspace-write", startedAt:now, finishedAt:now, status:"completed" });
    const disabled = observe("accepted", 1);
    cfg.evolution.enabled = true;
    ledger.configure(cfg);
    const unreviewed = observe("completed", 2);
    const failed = observe("failed", 3);
    const accepted = observe("accepted", 4);
    observe("accepted", 5);
    const superseded = observe("superseded", 6);
    const events = ledger.readAllEntries().filter(r => r.kind === "plan_verdict").length;
    return { disabled, unreviewed, failed, accepted, superseded, events, runs:ledger.getSummary().totalRuns };
  } finally {
    await ledger.close();
    fs.rmSync(dir, { recursive:true, force:true });
  }
}

export async function qualityTrial() {
  const file = new URL("../results/quality-v0.22.0.json", import.meta.url);
  const arms = JSON.parse(fs.readFileSync(file,"utf8"));
  const { model, reasoningEffort, permission, strategy } = arms[0];
  if (arms.length !== 2 || arms.some(a => a.model !== model || a.reasoningEffort !== reasoningEffort ||
      a.permission !== permission || a.strategy !== strategy || a.trials.length !== 3)) throw Error("Incomparable trials");
  return { model, reasoningEffort, permission, strategy, recorded:arms.map(report), replay:await replay() };
}
