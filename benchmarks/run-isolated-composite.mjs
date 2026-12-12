#!/usr/bin/env node
// Paired order-engine tasks. C1 is a read-only audit, C2 requests separate
// implementation scopes and C3 requires cross-module diagnosis and a fix.
import { SUBMUX_VERSION } from "../dist/shared/schema.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { COMPOSITE_TASKS, createCompositeWorkspace } from "./fixtures/order-engine-builder.mjs";
import {
  buildDigest,
  createIsolatedSandbox,
  mean,
  median,
  runIsolatedAgyTask,
  sumCanonicalUsages,
  verifySandboxPurity
} from "./lib/isolated-sandbox.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const opts = {
    tasks: null,
    hostModel: "gemini-4-neon-high",
    strategy: "balanced",
    hostRole: "sub-full",
    maxConcurrent: 4,
    timeoutMs: 480_000,
    out: path.join(__dirname, "results", "local", "composite.json")
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--tasks" && argv[i + 1]) opts.tasks = argv[++i].split(",").map((s) => s.trim());
    else if (a === "--host-model" && argv[i + 1]) opts.hostModel = argv[++i];
    else if (a === "--strategy" && argv[i + 1]) opts.strategy = argv[++i];
    else if (a === "--host-role" && argv[i + 1]) opts.hostRole = argv[++i];
    else if (a === "--max-concurrent" && argv[i + 1]) opts.maxConcurrent = Number(argv[++i]);
    else if (a === "--timeout-ms" && argv[i + 1]) opts.timeoutMs = Number(argv[++i]);
    else if (a === "--out" && argv[i + 1]) opts.out = path.resolve(argv[++i]);
    else throw new Error(`Unknown or incomplete option: ${a}`);
  }
  return opts;
}

async function executeOneArm({ task, armMode, opts }) {
  const sandbox = createIsolatedSandbox({
    mode: armMode,
    label: `comp-${task.id}-${armMode}`,
    strategy: opts.strategy,
    hostRole: opts.hostRole,
    maxConcurrent: opts.maxConcurrent
  });
  let cwd;
  try {
    cwd = createCompositeWorkspace(`${task.id}-${armMode}`);
    verifySandboxPurity(sandbox);
    console.log(`  -> Running [${armMode.toUpperCase()}] on ${task.id} (${task.name})...`);
    const run = await runIsolatedAgyTask({
      prompt: task.prompt,
      cwd,
      sandbox,
      hostModel: opts.hostModel,
      timeoutMs: opts.timeoutMs
    });

    let grade;
    try {
      grade = await task.grade({ cwd, responseText: run.responseText });
    } catch (err) {
      grade = {
        passed: false,
        passedCount: 0,
        totalCount: 1,
        score: "grade_error",
        failedChecks: [err instanceof Error ? err.message : String(err)]
      };
    }

    console.log(
      `     [${armMode.toUpperCase()}] ${grade.passed ? "PASS" : "FAIL"} (${grade.score})` +
        ` | wall=${(run.wallMs / 1000).toFixed(1)}s` +
        ` | totalTok=${run.combinedUsage.totalTokens.toLocaleString()}` +
        ` (hostOut=${run.hostUsage.outputTokens}, subRuns=${run.delegatedRunCount}, subOut=${run.subagentUsage.outputTokens})` +
        ` | est=$${run.combinedUsage.estimatedUsd.toFixed(4)} (${run.combinedUsage.equalRateUnits}u)`
    );
    if (!grade.passed && grade.failedChecks?.length) {
      console.log(`     Failed checks: ${grade.failedChecks.join("; ")}`);
    }

    return {
      arm: armMode,
      grade,
      wallMs: run.wallMs,
      timedOut: run.timedOut,
      resultStatus: run.resultStatus,
      agentTurns: run.agentTurns,
      hostToolCalls: run.hostToolCalls,
      delegatedRunCount: run.delegatedRunCount,
      usageIncomplete: run.usageIncomplete,
      zeroTokenRetries: run.zeroTokenRetries,
      hostUsage: run.hostUsage,
      subagentUsage: run.subagentUsage,
      combinedUsage: run.combinedUsage,
      subagentRuns: run.subagentRuns,
      plans: run.plans
    };
  } finally {
    await sandbox.cleanup();
    if (cwd) fs.rmSync(cwd, { recursive: true, force: true });
  }
}

function summarizeCompositeArm(results) {
  const passed = results.filter((r) => r.grade.passed).length;
  const totalChecksPassed = results.reduce((s, r) => s + (r.grade.passedCount ?? 0), 0);
  const totalChecks = results.reduce((s, r) => s + (r.grade.totalCount ?? 0), 0);
  const walls = results.map((r) => r.wallMs);
  const hostSum = sumCanonicalUsages(results.map((r) => r.hostUsage));
  const subSum = sumCanonicalUsages(results.map((r) => r.subagentUsage));
  const combinedSum = sumCanonicalUsages(results.map((r) => r.combinedUsage));

  return {
    incompleteUsageCount: results.filter(r => r.usageIncomplete).length,
    tasksPassed: passed,
    tasksTotal: results.length,
    passRate: Number((passed / Math.max(1, results.length)).toFixed(4)),
    checksPassed: totalChecksPassed,
    checksTotal: totalChecks,
    checkPassRate: Number((totalChecksPassed / Math.max(1, totalChecks)).toFixed(4)),
    timeouts: results.filter((r) => r.timedOut).length,
    totalWallMs: walls.reduce((s, v) => s + v, 0),
    meanWallMs: Math.round(mean(walls)),
    medianWallMs: Math.round(median(walls)),
    totalDelegatedRuns: results.reduce((s, r) => s + r.delegatedRunCount, 0),
    tasksWithPlan: results.filter((r) => r.plans.length > 0).length,
    hostUsage: hostSum,
    subagentUsage: subSum,
    combinedUsage: combinedSum
  };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const tasks = opts.tasks
    ? COMPOSITE_TASKS.filter((t) => opts.tasks.includes(t.id))
    : COMPOSITE_TASKS;

  console.log(`\n=== Isolated Multi-Module Composite Benchmark (N=${tasks.length}) ===`);
  console.log(`Host Model (pinned identically): ${opts.hostModel}`);
  console.log(`Control:   Pure Antigravity CLI (0 rules, 0 skills, 0 plugins, 0 MCPs)`);
  console.log(
    `Treatment: Antigravity CLI + submux v${SUBMUX_VERSION} (ONLY codex enabled, strategy=${opts.strategy}, hostRole=${opts.hostRole}, maxConcurrent=${opts.maxConcurrent})\n`
  );

  const pairedRows = [];
  for (let i = 0; i < tasks.length; i++) {
    const task = tasks[i];
    const order = i % 2 === 0 ? ["control", "treatment"] : ["treatment", "control"];
    console.log(`[Task ${i + 1}/${tasks.length}] ${task.id}: ${task.name} (order: ${order.join(" -> ")})`);

    const byArm = {};
    for (const armMode of order) {
      byArm[armMode] = await executeOneArm({ task, armMode, opts });
    }

    const ctrl = byArm.control;
    const treat = byArm.treatment;
    pairedRows.push({
      taskId: task.id,
      name: task.name,
      archetypeExpected: task.archetypeExpected,
      executionOrder: order,
      control: ctrl,
      treatment: treat,
      deltas: {
        wallMsDelta: treat.wallMs - ctrl.wallMs,
        wallPctChange: Number((((treat.wallMs - ctrl.wallMs) / Math.max(1, ctrl.wallMs)) * 100).toFixed(2)),
        estimatedUsdDelta: Number((treat.combinedUsage.estimatedUsd - ctrl.combinedUsage.estimatedUsd).toFixed(6)),
        estimatedUsdPctChange: Number(
          (
            ((treat.combinedUsage.estimatedUsd - ctrl.combinedUsage.estimatedUsd) /
              Math.max(0.000001, ctrl.combinedUsage.estimatedUsd)) *
            100
          ).toFixed(2)
        ),
        equalRateUnitsDelta: Number((treat.combinedUsage.equalRateUnits - ctrl.combinedUsage.equalRateUnits).toFixed(3)),
        equalRateUnitsPctChange: Number(
          (
            ((treat.combinedUsage.equalRateUnits - ctrl.combinedUsage.equalRateUnits) /
              Math.max(0.001, ctrl.combinedUsage.equalRateUnits)) *
            100
          ).toFixed(2)
        )
      }
    });
  }

  const controlSummary = summarizeCompositeArm(pairedRows.map((r) => r.control));
  const treatmentSummary = summarizeCompositeArm(pairedRows.map((r) => r.treatment));

  const report = {
    suite: "isolated-multi-module-composite",
    submuxVersion: SUBMUX_VERSION,
    buildSha256: buildDigest(),
    generatedAt: new Date().toISOString(),
    config: {
      hostModel: opts.hostModel,
      subagentBackend: "codex-only",
      strategy: opts.strategy,
      hostRole: opts.hostRole,
      maxConcurrent: opts.maxConcurrent,
      timeoutMs: opts.timeoutMs,
      isolation: "temporary HOME and isolated plugin settings"
    },
    summary: {
      control: controlSummary,
      treatment: treatmentSummary,
      comparison: {
        passRateDelta: Number((treatmentSummary.passRate - controlSummary.passRate).toFixed(4)),
        checkPassRateDelta: Number((treatmentSummary.checkPassRate - controlSummary.checkPassRate).toFixed(4)),
        totalWallPctChange: Number(
          (
            ((treatmentSummary.totalWallMs - controlSummary.totalWallMs) /
              Math.max(1, controlSummary.totalWallMs)) *
            100
          ).toFixed(2)
        ),
        estimatedUsdPctChange: Number(
          (
            ((treatmentSummary.combinedUsage.estimatedUsd - controlSummary.combinedUsage.estimatedUsd) /
              Math.max(0.000001, controlSummary.combinedUsage.estimatedUsd)) *
            100
          ).toFixed(2)
        ),
        equalRateUnitsPctChange: Number(
          (
            ((treatmentSummary.combinedUsage.equalRateUnits - controlSummary.combinedUsage.equalRateUnits) /
              Math.max(0.001, controlSummary.combinedUsage.equalRateUnits)) *
            100
          ).toFixed(2)
        )
      }
    },
    tasks: pairedRows
  };

  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, JSON.stringify(report, null, 2), { mode: 0o600 });
  console.log(`\nSaved composite benchmark report to: ${opts.out}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
