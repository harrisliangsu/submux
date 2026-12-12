#!/usr/bin/env node
// Paired order-engine tasks. C1 is a read-only API inventory, C2 requests separate
// implementation scopes and C3 requires cross-module diagnosis and a fix.
import { observations, protocol, validateOptions, writeReport } from "./lib/protocol.mjs";
import { SUBMUX_VERSION } from "../dist/shared/schema.js";
import fs from "node:fs";
import os from "node:os";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { COMPOSITE_TASKS, createCompositeWorkspace, workspaceChanged } from "./fixtures/order-engine-builder.mjs";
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
    out: path.resolve("benchmarks", "results", "local", "composite.json")
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!["--dry-run", "--macos-keychain"].includes(a) && argv[i + 1]?.startsWith("--")) {
      throw new Error("Expected a value for " + a);
    }
    if (a === "--macos-keychain") opts.macosKeychain = true;
    else if (a === "--dry-run") opts.dryRun = true;
    else if (a === "--tasks" && argv[i + 1]) opts.tasks = argv[++i].split(",").map((s) => s.trim());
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
    mode: armMode, macosKeychain: opts.macosKeychain,
    label: `comp-${task.id}-${armMode}`,
    strategy: opts.strategy,
    hostRole: opts.hostRole,
    maxConcurrent: opts.maxConcurrent
  });
  let cwd, cleaned = false;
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

    // Stop background writers before grading the snapshot left by the host.
    await sandbox.cleanup();
    cleaned = true;
    let grade, changed = null;
    const gradeHome = fs.mkdtempSync(path.join(os.tmpdir(), "submux-grader-"));
    try {
      changed = workspaceChanged(cwd);
      const script = path.join(__dirname, "lib", "grade-composite.mjs");
      const env = { HOME: gradeHome, PATH: process.env.PATH, USERPROFILE: gradeHome,
        ...(process.platform === "win32" ? { SystemRoot: process.env.SystemRoot } : {}) };
      const result = execFileSync(process.execPath, [script], {
        cwd, env, shell: false, timeout: 60000, encoding: "utf8", stdio: "pipe",
        input: JSON.stringify({ id: task.id, responseText: run.responseText })
      });
      grade = JSON.parse(result);
    } catch {
      grade = { passed: false, passedCount: 0, totalCount: { C1: 12, C2: 13, C3: 6 }[task.id],
        score: "grade_error", failedChecks: ["Grader could not finish"] };
    } finally {
      fs.rmSync(gradeHome, { recursive: true, force: true });
    }

    console.log(
      `     [${armMode.toUpperCase()}] ${grade.passed ? "PASS" : "FAIL"} (${grade.score})` +
        ` | wall=${(run.wallMs / 1000).toFixed(1)}s` +
        ` | totalTok=${run.combinedUsage.totalTokens.toLocaleString()}` +
        ` (hostOut=${run.hostUsage.outputTokens}, subRuns=${run.delegatedRunCount}, subOut=${run.subagentUsage.outputTokens})` +
        ` | est=$${run.combinedUsage.estimatedUsd?.toFixed(4) ?? "n/a"} (${run.combinedUsage.equalRateUnits}u)`
    );
    if (!grade.passed && grade.failedChecks?.length) {
      console.log(`     Failed checks: ${grade.failedChecks.join("; ")}`);
    }

    return { arm: armMode, grade, workspaceChanged: changed, ...observations(run) };
  } finally {
    if (!cleaned) await sandbox.cleanup();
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

export async function main(argv) {
  const opts = parseArgs(argv);
  const tasks = opts.tasks
    ? COMPOSITE_TASKS.filter((t) => opts.tasks.includes(t.id))
    : COMPOSITE_TASKS;

  console.log(`\n=== Isolated Multi-Module Composite Benchmark (N=${tasks.length}) ===`);
  console.log(`Host Model (pinned identically): ${opts.hostModel}`);
  console.log(`Control:   Pure Antigravity CLI (0 rules, 0 skills, 0 plugins, 0 MCPs)`);
  console.log(
    `Treatment: Antigravity CLI + submux v${SUBMUX_VERSION} (ONLY codex enabled, strategy=${opts.strategy}, hostRole=${opts.hostRole}, maxConcurrent=${opts.maxConcurrent})\n`
  );

  validateOptions(opts);
  if (!tasks.length || (opts.tasks && opts.tasks.length !== tasks.length)) {
    throw new Error("Expected unique task IDs from C1, C2, C3.");
  }
  const ids = tasks.map(t => t.id);
  if (opts.dryRun) {
    console.log("Preview only. No models or credentials used.");
    for (const [i, t] of tasks.entries()) console.log(t.id, t.name, i % 2 ? "treatment first" : "control first");
    return;
  }
  const buildSha256 = buildDigest();
  const config = {
    hostModel: opts.hostModel, subagentBackend: "codex-only", strategy: opts.strategy,
    hostRole: opts.hostRole, maxConcurrent: opts.maxConcurrent, timeoutMs: opts.timeoutMs,
    isolation: "temporary HOME and isolated plugin settings",
    protocol: protocol("composite", opts, ids)
  };
  const settings = { submuxVersion: SUBMUX_VERSION, buildSha256, config };
  const checkpoint = opts.out + ".partial.json";
  if (fs.existsSync(opts.out)) throw new Error("Report exists. Use bench report or choose a new --out.");
  const saved = fs.existsSync(checkpoint) ? JSON.parse(fs.readFileSync(checkpoint, "utf8")) : undefined;
  if (saved && (JSON.stringify(saved.settings) !== JSON.stringify(settings) ||
      !Array.isArray(saved.tasks) || (saved.first && (!saved.first.grade || saved.tasks.length >= ids.length ||
        saved.first.arm !== (saved.tasks.length % 2 ? "treatment" : "control"))) || saved.tasks.some((row, i) => row.taskId !== ids[i] ||
        row.executionOrder?.join() !== (i % 2 ? "treatment,control" : "control,treatment") ||
        !row.control?.grade || !row.treatment?.grade))) {
    throw new Error("Composite checkpoint differs from this run. Select a new --out.");
  }
  const pairedRows = saved?.tasks ?? [];
  for (let i = pairedRows.length; i < tasks.length; i++) {
    const task = tasks[i];
    const order = i % 2 === 0 ? ["control", "treatment"] : ["treatment", "control"];
    console.log(`[Task ${i + 1}/${tasks.length}] ${task.id}: ${task.name} (order: ${order.join(" -> ")})`);

    const first = i === saved?.tasks.length ? saved.first : null;
    const byArm = first?.arm === order[0] && first.grade ? { [order[0]]: first } : {};
    for (const armMode of order) {
      if (byArm[armMode]) continue;
      if (buildDigest() !== buildSha256) throw new Error("Build changed during the run.");
      byArm[armMode] = await executeOneArm({ task, armMode, opts });
      if (armMode === order[0]) writeReport(checkpoint, { settings, tasks: pairedRows, first: byArm[armMode] });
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
        estimatedUsdDelta: ctrl.combinedUsage.estimatedUsd == null || treat.combinedUsage.estimatedUsd == null ? null : Number((treat.combinedUsage.estimatedUsd - ctrl.combinedUsage.estimatedUsd).toFixed(6)),
        estimatedUsdPctChange: !ctrl.combinedUsage.estimatedUsd || treat.combinedUsage.estimatedUsd == null ? null : Number(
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
    writeReport(checkpoint, { settings, tasks: pairedRows });
  }

  const controlSummary = summarizeCompositeArm(pairedRows.map((r) => r.control));
  const treatmentSummary = summarizeCompositeArm(pairedRows.map((r) => r.treatment));

  const report = {
    suite: "isolated-multi-module-composite",
    ...settings,
    generatedAt: new Date().toISOString(),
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
        estimatedUsdPctChange: !controlSummary.combinedUsage.estimatedUsd || treatmentSummary.combinedUsage.estimatedUsd == null ? null : Number(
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

  writeReport(opts.out, report);
  fs.rmSync(checkpoint, { force: true });
  console.log(`\nSaved composite benchmark report to: ${opts.out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).catch((err) => {
  console.error(err);
  process.exit(1);
});
